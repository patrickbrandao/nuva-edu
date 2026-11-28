import type { AdminSchemas } from '@nuva-edu/api-client/admin';
import { ADMIN_ID } from './api';

type McpKey = AdminSchemas['McpKey'];
type McpKeyCreated = AdminSchemas['McpKeyCreated'];

export const MCP_KEY_ID = '0193a5b2-0000-7000-8000-00000000c001';
export const MCP_KEY_ID_2 = '0193a5b2-0000-7000-8000-00000000c002';
export const MCP_KEY_ID_3 = '0193a5b2-0000-7000-8000-00000000c003';

/** Valor de teste no formato da spec 027: `nuva_mcp_` + 40 caracteres base62. */
export const MCP_KEY_VALUE = 'nuva_mcp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0';

/** Uma chave no formato do esquema `McpKey`: ativa, sem validade e nunca usada. */
export function mcpKey(overrides: Partial<McpKey> = {}): McpKey {
  return {
    id: MCP_KEY_ID,
    userId: ADMIN_ID,
    name: 'Agente de suporte',
    keyPrefix: 'a1B2c3D4',
    status: 'active',
    createdAt: '2026-11-20T12:00:00.000Z',
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
    lastUsedAt: null,
    lastUsedIp: null,
    ...overrides,
  };
}

/** Resposta de `POST /api/v1/mcp-keys` (`McpKeyCreated`): a chave mais o valor. */
export function mcpKeyCreated(overrides: Partial<McpKeyCreated> = {}): McpKeyCreated {
  return { ...mcpKey(), key: MCP_KEY_VALUE, ...overrides };
}

export function mcpKeyList(items: McpKey[] = [mcpKey()]): AdminSchemas['McpKeyList'] {
  return { items };
}
