import { createHash, randomBytes } from 'node:crypto';

// Formato da chave MCP (spec 027, "Chaves"): `nuva_mcp_` + 40 caracteres base62. O valor existe
// só na resposta da emissão e no cabeçalho `Authorization` de quem a usa: o banco guarda o
// SHA-256 e os 8 primeiros caracteres aleatórios. Nenhuma função daqui registra o valor.

export const MCP_KEY_TOKEN_PREFIX = 'nuva_mcp_';
/** Caracteres aleatórios depois do prefixo. */
export const MCP_KEY_RANDOM_LENGTH = 40;
/** Caracteres do `key_prefix`, guardado em claro. */
export const MCP_KEY_PREFIX_LENGTH = 8;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Maior múltiplo de 62 que cabe num byte: acima dele o byte é descartado (sem viés). */
const BASE62_UNBIASED_LIMIT = 248;
const MCP_KEY_PATTERN = /^nuva_mcp_[0-9A-Za-z]{40}$/;

/** O texto tem a forma de uma chave MCP. Não diz se ela existe. */
export function isMcpKeyFormat(value: unknown): value is string {
  return typeof value === 'string' && MCP_KEY_PATTERN.test(value);
}

/** Valor novo, com fonte criptográfica (`randomBytes`) e amostragem sem viés. */
export function generateMcpKeyToken(): string {
  let random = '';
  while (random.length < MCP_KEY_RANDOM_LENGTH) {
    for (const byte of randomBytes(MCP_KEY_RANDOM_LENGTH * 2)) {
      if (byte < BASE62_UNBIASED_LIMIT && random.length < MCP_KEY_RANDOM_LENGTH) {
        random += BASE62[byte % BASE62.length];
      }
    }
  }
  return `${MCP_KEY_TOKEN_PREFIX}${random}`;
}

/** SHA-256 do valor completo, em hexadecimal minúsculo (`mcp_keys.key_hash`). */
export function hashMcpKeyToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Os 8 caracteres em claro que identificam a chave na interface e nos logs. */
export function mcpKeyPrefixOf(token: string): string {
  return token.slice(
    MCP_KEY_TOKEN_PREFIX.length,
    MCP_KEY_TOKEN_PREFIX.length + MCP_KEY_PREFIX_LENGTH,
  );
}
