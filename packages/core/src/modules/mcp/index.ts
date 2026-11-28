// Chaves MCP (spec 027, ADR 0031): emissão, listagem e revogação para a admin-api, a
// autenticação de cada chamada a `/mcp` e o expurgo do worker. Tarefa 802.

export {
  type AuthenticatedMcpKey,
  type AuthenticateMcpKeyInput,
  authenticateMcpKey,
  MCP_KEY_LAST_USED_INTERVAL_SECONDS,
} from './authenticate.ts';
export {
  generateMcpKeyToken,
  hashMcpKeyToken,
  isMcpKeyFormat,
  MCP_KEY_PREFIX_LENGTH,
  MCP_KEY_RANDOM_LENGTH,
  MCP_KEY_TOKEN_PREFIX,
  mcpKeyPrefixOf,
} from './format.ts';
export {
  type IssuedMcpKey,
  type IssueMcpKeyInput,
  type IssueMcpKeyOptions,
  issueMcpKey,
  listMcpKeys,
  listUserMcpKeys,
  MCP_KEY_NAME_MAX_LENGTH,
  MCP_KEY_STATUSES,
  MCP_MAX_KEYS_DEFAULT,
  type McpKeyStatus,
  type McpKeyView,
  revokeMcpKey,
} from './keys.ts';
export { MCP_KEY_PURGE_BATCH, type PurgeMcpKeysInput, purgeMcpKeys } from './purge.ts';
export {
  AUDIT_MCP_KEY_CREATE,
  AUDIT_MCP_KEY_REVOKE,
  AUDIT_TARGET_MCP_KEY,
  MCP_KEY_ROLES,
  roleCanHoldMcpKeys,
} from './revocation.ts';
