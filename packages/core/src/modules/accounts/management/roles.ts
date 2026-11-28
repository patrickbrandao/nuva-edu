import { sql } from 'kysely';
import type { Database } from '../../../db/database.ts';
import { validationFailed } from '../../../errors/domain-error.ts';
import { recordAudit } from '../../audit/record.ts';
import { revokeMcpKeysOfUser, roleCanHoldMcpKeys } from '../../mcp/revocation.ts';
import { enqueueEmail } from '../../notifications/outbox.ts';
import { assertUserManagement } from '../../permissions/management.ts';
import { isRole } from '../../permissions/roles.ts';
import { assertNotLastActiveAdmin } from '../admin.ts';
import { revokeUserSessions } from '../sessions.ts';
import {
  loadTarget,
  type ManagementRequest,
  managementAuditContext,
  requireUserManagement,
} from './common.ts';
import { readUserDetail, type UserDetail } from './views.ts';

// Mudança de papel (spec 008, "Mudança de papel"). Dono: admin-api.

/**
 * `PATCH /users/{id}/role` (só `admin`, `staff.manage`; a negação vai para a auditoria). Mudar
 * o próprio papel: `422 self_action_not_allowed`; rebaixar o último admin ativo: `422
 * last_admin`; papel desconhecido: `400 validation_failed`. Grava o papel, encerra as sessões
 * do usuário no site admin, enfileira `account.role_changed` e grava `user.set_role` com o antes
 * e o depois. O mesmo papel de antes não muda nada e só devolve a ficha.
 *
 * Rebaixar para `instructor` ou `student` revoga, na mesma transação, as chaves MCP ainda não
 * revogadas do usuário, com `revoked_by` igual ao ator e um `mcp_key.revoke` por chave
 * (`details.reason = role_changed`); `admin` para `manager` mantém as chaves (spec 027).
 */
export async function setUserRole(
  db: Database,
  request: ManagementRequest,
  userId: string,
  role: unknown,
): Promise<UserDetail> {
  const target = await loadTarget(db, userId);
  await requireUserManagement(db, request, 'role.change', target, 'user.set_role');
  if (!isRole(role)) {
    throw validationFailed([{ path: 'body.role', message: 'Papel desconhecido.' }]);
  }
  return db.transaction().execute(async (trx) => {
    if (role !== 'admin') {
      // Trava dos admins antes da linha: a mesma ordem do admin inicial e do `create-admin`.
      await assertNotLastActiveAdmin(trx, target.id);
    }
    const current = await loadTarget(trx, target.id, { forUpdate: true });
    assertUserManagement(request.actor, 'role.change', current);
    if (current.role === role) {
      return readUserDetail(trx, current.id);
    }
    await trx
      .updateTable('users')
      .set({ role, version: sql<number>`version + 1`, updatedAt: sql<Date>`now()` })
      .where('id', '=', current.id)
      .execute();
    const sessionsRevoked = await revokeUserSessions(trx, current.id, { site: 'admin' });
    await enqueueEmail(trx, { userId: current.id, type: 'account.role_changed', data: { role } });
    const auditContext = managementAuditContext(request);
    const mcpKeysRevoked = roleCanHoldMcpKeys(role)
      ? 0
      : await revokeMcpKeysOfUser(trx, {
          userId: current.id,
          revokedBy: request.actor.id,
          context: auditContext,
          reason: 'role_changed',
        });
    await recordAudit(trx, {
      context: auditContext,
      action: 'user.set_role',
      targetType: 'user',
      targetId: current.id,
      details: {
        before: { role: current.role },
        after: { role },
        sessionsRevoked,
        // Nome sem `key`: a redação da auditoria mascara todo campo que o contenha.
        mcpRevoked: mcpKeysRevoked,
      },
    });
    return readUserDetail(trx, current.id);
  });
}
