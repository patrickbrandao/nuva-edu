/** Valor que substitui todo dado proibido nos logs (spec 033, RNF-02). */
export const REDACTED = '[REDACTED]';

/**
 * Trechos que tornam um campo proibido, comparados sem caixa e sem separadores: `password`
 * cobre `newPassword`, `key` cobre `apiKey`, `mcp_key` e `keyId`. Os nove primeiros são a lista
 * da spec 033; os demais são equivalentes em português e dados de cartão.
 * Mascarar a mais é aceitável; deixar passar, não.
 */
export const SENSITIVE_KEY_PARTS: readonly string[] = [
  'password',
  'token',
  'secret',
  'authorization',
  'cookie',
  'cpf',
  'cnpj',
  'document',
  'key',
  'passwd',
  'senha',
  'segredo',
  'credential',
  'cardnumber',
  'cvv',
];

/**
 * Nomes com `key` que não guardam segredo, já sem caixa e sem separadores: a chave de unicidade
 * de uma tarefa (`unique_key`), o nome de uma configuração (`setting_key`) e a chave de um texto
 * traduzido (`translation_key`, `i18n_key`). Só o trecho `key` é perdoado, e só nestes nomes:
 * `key` sozinho, `apiKey`, `secretKey`, `privateKey`, `accessKey` e `keyId` seguem mascarados, e
 * um nome daqui que também contenha outro trecho proibido (`unique_key_token`) também.
 * Nome novo só entra nesta lista se o valor nunca for credencial.
 */
export const NON_SENSITIVE_KEY_NAMES: readonly string[] = [
  'uniquekey',
  'settingskey',
  'settingkey',
  'translationkey',
  'i18nkey',
];

/**
 * Campos de conteúdo privado, já sem caixa e sem separadores: o corpo e a prévia de uma mensagem
 * direta (spec 021: o corpo nunca vai para log). Só o nome exato, e só quando o valor é texto:
 * `body` com um objeto dentro (o corpo de uma requisição) continua sendo percorrido campo a
 * campo.
 */
export const PRIVATE_TEXT_KEY_NAMES: readonly string[] = [
  'body',
  'messagebody',
  'preview',
  'lastbody',
];

const MAX_DEPTH = 8;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_KEY_PARTS.some((part) => part !== 'key' && normalized.includes(part))) {
    return true;
  }
  // Sobra `key`: vale em qualquer nome, menos dentro dos nomes sabidamente inofensivos.
  let rest = normalized;
  for (const name of NON_SENSITIVE_KEY_NAMES) {
    rest = rest.replaceAll(name, ' ');
  }
  return rest.includes('key');
}

/** `true` para os nomes de `PRIVATE_TEXT_KEY_NAMES` (`body`, `message_body`, `preview`...). */
export function isPrivateTextKey(key: string): boolean {
  return PRIVATE_TEXT_KEY_NAMES.includes(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

// As expressões abaixo rodam em toda linha de log e recebem texto vindo de fora: cada uma precisa
// levar tempo linear no tamanho do texto, também em entrada feita para travá-la (tarefa 325).
// A regra: nenhuma tentativa pode recomeçar no meio de uma sequência que outra já percorreu, e
// nenhuma repetição pode devolver caracteres para outra repetição da mesma classe.
//
// Par `nome=valor`. O nome é sempre a sequência inteira de `[\w.-]` (o separador nunca é dessa
// classe), por isso a tentativa só começa no início da sequência (`(?<![\w.-])`), exige um trecho
// proibido dentro dela (verificação que não sai da sequência) e a consome de uma vez, sem
// retrocesso, com o truque do grupo atômico (`(?=(...))\1`). O separador `:` só vale seguido de
// espaço ou depois de aspas, para não comer `arquivo.ts:10:5` nas pilhas de erro.
const KEY_VALUE = new RegExp(
  `(?<![\\w.-])(?=[\\w.-]*?(?:${SENSITIVE_KEY_PARTS.join('|')}))(?=([\\w.-]+))\\1(\\s?=\\s?|["']\\s?:\\s?|:\\s+)(?!\\[REDACTED\\])(?:"[^"]*"|'[^']*'|[^\\s&,;"'}]+)`,
  'gi',
);
// Credencial em URL (`esquema://usuario:senha@`). A busca ancora no `://` literal e só então
// confere o esquema para trás: o esquema não contém `/`, então cada conferência para no `://`
// anterior e o texto é percorrido uma vez só.
const URL_CREDENTIALS = /:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)([^\s/:@]*):[^\s/@]+@/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w.~+/=-]+/gi;
// Chave MCP solta (spec 027, RF-11): `nuva_mcp_` + 40 caracteres base62, o formato de
// `modules/mcp/format.ts`, em qualquer posição do texto. Prefixo literal seguido de uma única
// repetição gulosa, sem nada depois que a faça devolver caracteres: cada tentativa falha ou
// consome a sequência inteira, e a busca seguinte recomeça depois dela. Sequência mais longa que
// 40 é mascarada inteira (a chave pode estar colada a outro texto); mais curta não é chave.
const MCP_KEY = /nuva_mcp_[0-9A-Za-z]{40,}/g;
const CNPJ_FORMATTED = /(?<![\w.])[A-Z\d]{2}\.[A-Z\d]{3}\.[A-Z\d]{3}\/[A-Z\d]{4}-\d{2}(?!\d)/gi;
const CPF_FORMATTED = /(?<![\w.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/g;
const BARE_DIGITS = /(?<![\w.])(\d{14}|\d{11})(?!\w)/g;

/**
 * Mascara, dentro de um texto livre, o que é reconhecível pela forma: credencial em URL,
 * `Bearer`/`Basic`, pares `senha=valor` (com a mesma regra de nomes de `isSensitiveKey`), CPF e
 * CNPJ com pontuação, sequências de 11 ou 14 dígitos com dígitos verificadores válidos e a chave
 * MCP (`nuva_mcp_...`) em qualquer posição. Uma senha solta no meio de uma frase não é
 * reconhecível: nunca a interpole numa mensagem.
 */
export function redactString(text: string): string {
  return text
    .replace(MCP_KEY, REDACTED)
    .replace(URL_CREDENTIALS, `://$1:${REDACTED}@`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(KEY_VALUE, (match: string, name: string, separator: string) =>
      isSensitiveKey(name) ? `${name}${separator}${REDACTED}` : match,
    )
    .replace(CNPJ_FORMATTED, REDACTED)
    .replace(CPF_FORMATTED, REDACTED)
    .replace(BARE_DIGITS, (digits) => (isCpf(digits) || isCnpj(digits) ? REDACTED : digits));
}

/**
 * Cópia segura para log: campos proibidos viram `[REDACTED]` em qualquer profundidade, textos
 * passam por `redactString`, e o resultado é sempre serializável em JSON (sem ciclos, sem
 * `bigint`, sem bytes crus).
 */
export function redact(value: unknown): unknown {
  return redactValue(value, 0, new WeakSet());
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  switch (typeof value) {
    case 'string':
      return redactString(value);
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'boolean':
      return value;
    case 'bigint':
      return redactString(value.toString());
    case 'object':
      return value === null ? null : redactObject(value, depth, seen);
    default:
      // undefined, função e símbolo não vão para o log.
      return undefined;
  }
}

function redactObject(value: object, depth: number, seen: WeakSet<object>): unknown {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return `[${value.byteLength} bytes]`;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_DEPTH) {
    return '[Truncated]';
  }
  seen.add(value);
  try {
    if (value instanceof Error) {
      return redactError(value, depth, seen);
    }
    if ('toJSON' in value && typeof value.toJSON === 'function') {
      return redactValue(value.toJSON(), depth + 1, seen);
    }
    if (Array.isArray(value) || value instanceof Set) {
      return Array.from(value, (item) => redactValue(item, depth + 1, seen) ?? null);
    }
    const entries = value instanceof Map ? value.entries() : Object.entries(value);
    const output: Record<string, unknown> = {};
    for (const [key, item] of entries) {
      output[String(key)] = redactEntry(String(key), item, depth, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

function redactEntry(key: string, item: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (isSensitiveKey(key)) {
    return item === null || item === undefined ? item : REDACTED;
  }
  if (typeof item === 'string' && isPrivateTextKey(key)) {
    return REDACTED;
  }
  return redactValue(item, depth + 1, seen);
}

/**
 * Campos de erro do PostgreSQL que reproduzem valores das linhas ("Failing row contains (...)",
 * "Key (email)=(...)"). Como a senha fica em texto legível no banco, nunca vão para o log.
 */
const DATABASE_ERROR_VALUE_FIELDS = new Set(['detail', 'where', 'internalQuery']);

function isDatabaseError(error: Error): boolean {
  return 'severity' in error && 'routine' in error;
}

/** Erros incluem a pilha (spec 033) e os campos próprios, como `code` e `status`. */
function redactError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const output: Record<string, unknown> = {
    type: error.name,
    message: redactString(error.message),
  };
  if (error.stack) {
    output.stack = redactString(error.stack);
  }
  const fromDatabase = isDatabaseError(error);
  for (const [key, item] of Object.entries(error)) {
    if (key in output || item === undefined) {
      continue;
    }
    output[key] =
      fromDatabase && DATABASE_ERROR_VALUE_FIELDS.has(key)
        ? REDACTED
        : redactEntry(key, item, depth, seen);
  }
  if (error.cause !== undefined) {
    output.cause = redactValue(error.cause, depth + 1, seen);
  }
  return output;
}

function checkDigit(digits: readonly number[], weights: readonly number[]): number {
  const sum = weights.reduce((total, weight, index) => total + weight * (digits[index] ?? 0), 0);
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

function isCpf(text: string): boolean {
  if (text.length !== 11 || /^(\d)\1+$/.test(text)) {
    return false;
  }
  const digits = Array.from(text, Number);
  const first = checkDigit(digits, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(digits, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === digits[9] && second === digits[10];
}

function isCnpj(text: string): boolean {
  if (text.length !== 14 || /^(\d)\1+$/.test(text)) {
    return false;
  }
  const digits = Array.from(text, Number);
  const first = checkDigit(digits, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(digits, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === digits[12] && second === digits[13];
}
