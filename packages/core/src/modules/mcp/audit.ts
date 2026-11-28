import type { Database } from '../../db/database.ts';
import {
  type AuditContext,
  type RecordedAudit,
  recordAudit,
  recordDenied,
} from '../audit/record.ts';

// Auditoria das chamadas de ferramenta do MCP (spec 028, "Regras"; spec 027, RF-09): um
// `mcp.tool_call` por chamada, de leitura ou de escrita, aceita, negada ou com erro, além dos
// registros que a própria ação grava com `origin = mcp`. Dono dos dados: admin-api.

export const AUDIT_MCP_TOOL_CALL = 'mcp.tool_call';
/** Texto de argumento acima deste tamanho é trocado pelo tamanho (spec 028). */
export const MCP_AUDIT_TEXT_MAX_LENGTH = 500;
/** `details.result` da chamada negada por permissão. */
export const MCP_TOOL_RESULT_DENIED = 'permission_denied';

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const RESULT_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_DEPTH = 12;

export interface McpToolCallBase {
  /** Contexto da chamada: `origin = 'mcp'`, o emissor da chave e `mcpKeyId`. */
  context: AuditContext;
  /** Nome da ferramenta do catálogo, como `users_list`. */
  tool: string;
  /** Os argumentos recebidos. Não precisa limpar: a máscara é aplicada aqui. */
  arguments?: unknown;
  /** O alvo da operação espelhada, quando ela tem um `id` no caminho. */
  target?: { type: string; id: string } | null;
}

export type McpToolCallInput =
  | (McpToolCallBase & {
      outcome: 'ok';
      result?: 'ok';
    })
  | (McpToolCallBase & {
      outcome: 'error';
      /** O `code` do erro da operação (`not_found`, `validation_failed`, `internal_error`...). */
      result: string;
    })
  | (McpToolCallBase & {
      outcome: 'denied';
      /** A permissão (`x-permission`) que o papel atual do emissor não tem. */
      permission: string;
      result?: string;
    });

/**
 * Cópia dos argumentos para a auditoria: texto com mais de 500 caracteres vira
 * `"[N caracteres]"`, em qualquer profundidade. Os campos sensíveis (a lista da redação de
 * logs: `password`, `token`, `secret`, `key`, `authorization`, CPF...) viram `"[alterado]"`
 * na gravação, por `recordAudit`.
 */
export function maskMcpToolArguments(value: unknown): unknown {
  return maskValue(value, 0, new WeakSet());
}

function maskValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    const length = Array.from(value).length;
    return length > MCP_AUDIT_TEXT_MAX_LENGTH ? `[${length} caracteres]` : value;
  }
  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  if (seen.has(value) || depth >= MAX_DEPTH) {
    // Ciclo e profundidade ficam com a redação da auditoria, que os marca.
    return value;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => maskValue(item, depth + 1, seen));
    }
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = maskValue(item, depth + 1, seen);
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

/**
 * Grava o `mcp.tool_call` de uma chamada de ferramenta. `details` leva `tool`, `result` (`ok`
 * ou o código do erro) e `arguments` mascarados; o corpo da resposta nunca entra. Chamada
 * negada por permissão (`outcome = 'denied'`) sai por `recordDenied`, com a permissão em
 * `details.permission`. O limite de 8 KB de `recordAudit` continua valendo: `tool` e `result`
 * vêm antes dos argumentos, que são os primeiros a sair.
 *
 * Passe o Kysely, não a transação da ação: a chamada recusada ou com erro também é registrada,
 * e a transação dela foi desfeita. Contexto fora de `origin = 'mcp'` ou sem `mcpKeyId`, e nome
 * de ferramenta fora do formato, são erro de programação (`TypeError`).
 */
export async function recordMcpToolCall(
  db: Database,
  input: McpToolCallInput,
): Promise<RecordedAudit> {
  const { context, tool } = input;
  if (context.origin !== 'mcp' || !context.mcpKeyId) {
    throw new TypeError('recordMcpToolCall exige contexto de origem mcp com mcpKeyId.');
  }
  if (typeof tool !== 'string' || !TOOL_NAME_PATTERN.test(tool)) {
    throw new TypeError('Nome de ferramenta MCP inválido.');
  }
  const args = input.arguments === undefined ? {} : maskMcpToolArguments(input.arguments);
  const target = input.target ?? null;
  if (input.outcome === 'denied') {
    return recordDenied(db, {
      context,
      permission: input.permission,
      action: AUDIT_MCP_TOOL_CALL,
      targetType: target?.type ?? null,
      targetId: target?.id ?? null,
      details: { tool, result: resultCode(input.result, MCP_TOOL_RESULT_DENIED), arguments: args },
    });
  }
  const result = input.outcome === 'ok' ? 'ok' : resultCode(input.result, 'error');
  return recordAudit(db, {
    context,
    action: AUDIT_MCP_TOOL_CALL,
    targetType: target?.type ?? null,
    targetId: target?.id ?? null,
    outcome: input.outcome,
    details: { tool, result, arguments: args },
  });
}

/** Só código em `snake_case`: mensagem de erro livre não entra no registro. */
function resultCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && RESULT_PATTERN.test(value) ? value : fallback;
}
