import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { type AuditContext, recordAudit } from '../audit/record.ts';
import type { Role } from '../permissions/roles.ts';

// Revogação das chaves de um usuário dentro da transação de outra ação (spec 027,
// "Autenticação de uma chamada", passo 3). Fica separada de `keys.ts` para a gestão de contas
// importá-la sem depender da gestão de chaves. Dono dos dados: admin-api.

/** `target_type` dos registros de auditoria cujo alvo é uma chave MCP. */
export const AUDIT_TARGET_MCP_KEY = 'mcp_key';
export const AUDIT_MCP_KEY_CREATE = 'mcp_key.create';
export const AUDIT_MCP_KEY_REVOKE = 'mcp_key.revoke';

/** Papéis que emitem e usam chaves MCP (spec 027, RF-02). */
export const MCP_KEY_ROLES = ['manager', 'admin'] as const satisfies readonly Role[];

export function roleCanHoldMcpKeys(role: Role): boolean {
  return (MCP_KEY_ROLES as readonly Role[]).includes(role);
}

/**
 * `details` de `mcp_key.create` e `mcp_key.revoke`: nome, prefixo e dono (spec 028). O campo se
 * chama `prefix` porque a redação da auditoria mascara todo nome com `key`; o valor e o hash da
 * chave nunca entram aqui.
 */
export function mcpKeyAuditDetails(key: {
  name: string;
  keyPrefix: string;
  userId: string;
}): Record<string, unknown> {
  return { name: key.name, prefix: key.keyPrefix, userId: key.userId };
}

/**
 * Marca como revogadas as chaves ainda não revogadas do usuário (ativas e expiradas) e grava um
 * `mcp_key.revoke` por chave, com `details.reason`. Rode na transação da ação que tirou do
 * usuário o direito às chaves. Devolve quantas revogou.
 */
export async function revokeMcpKeysOfUser(
  trx: Database,
  input: { userId: string; revokedBy: string; context: AuditContext; reason: 'role_changed' },
): Promise<number> {
  const revoked = await trx
    .updateTable('mcpKeys')
    .set({ revokedAt: sql<Date>`now()`, revokedBy: input.revokedBy })
    .where('userId', '=', input.userId)
    .where('revokedAt', 'is', null)
    .returning(['id', 'name', 'keyPrefix', 'userId'])
    .execute();
  for (const key of revoked) {
    await recordAudit(trx, {
      context: input.context,
      action: AUDIT_MCP_KEY_REVOKE,
      targetType: AUDIT_TARGET_MCP_KEY,
      targetId: key.id,
      details: { ...mcpKeyAuditDetails(key), reason: input.reason },
    });
  }
  return revoked.length;
}
