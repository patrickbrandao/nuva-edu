import { isIP } from 'node:net';
import { type SqlBool, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { permissionDenied, unauthenticated } from '../../errors/domain-error.ts';
import type { AccountActor } from '../accounts/context.ts';
import type { Role } from '../permissions/roles.ts';
import { hashMcpKeyToken, isMcpKeyFormat } from './format.ts';
import { roleCanHoldMcpKeys } from './revocation.ts';

// Autenticação de uma chamada MCP (spec 027, "Autenticação de uma chamada", passos 2, 3 e 6).
// Nada é guardado entre chamadas: cada uma relê a chave e o papel do emissor (RF-06).

/** Intervalo mínimo entre duas escritas de `last_used_at` da mesma chave. */
export const MCP_KEY_LAST_USED_INTERVAL_SECONDS = 60;

export interface AuthenticateMcpKeyInput {
  /** O que veio depois de `Bearer ` no cabeçalho `Authorization`. Nunca o registre. */
  token: unknown;
  /** IP real do cliente (`TRUSTED_PROXIES` já resolvido); texto que não é IP não é gravado. */
  ip?: string | null;
}

export interface AuthenticatedMcpKey {
  /** Para `ManagementRequest.mcpKeyId` e para a auditoria. */
  keyId: string;
  /** Para identificar a chave em log, no lugar do valor. */
  keyPrefix: string;
  /** O emissor, com o papel lido agora. */
  actor: AccountActor;
}

/**
 * Confere a chave de uma requisição a `/mcp`. O formato é conferido antes de ir ao banco e a
 * busca é pelo SHA-256. `401 unauthenticated`, sem dizer o motivo, para valor ausente, fora do
 * formato, inexistente, revogado ou expirado; `403 permission_denied` para emissor suspenso
 * (qualquer tipo), excluído ou com papel fora de `admin` e `manager`. Atualiza `last_used_at` e
 * `last_used_ip` no máximo uma vez por minuto por chave. Nenhum erro repete o valor recebido.
 */
export async function authenticateMcpKey(
  db: Database,
  input: AuthenticateMcpKeyInput,
): Promise<AuthenticatedMcpKey> {
  const { token } = input;
  if (!isMcpKeyFormat(token)) {
    throw unauthenticated();
  }
  const row = await db
    .selectFrom('mcpKeys as k')
    .innerJoin('users as u', 'u.id', 'k.userId')
    .select([
      'k.id',
      'k.keyPrefix',
      'k.revokedAt',
      'u.id as userId',
      'u.role',
      'u.suspendedAt',
      'u.deletedAt',
      sql<boolean>`k.expires_at IS NOT NULL AND k.expires_at <= now()`.as('expired'),
      sql<boolean>`k.last_used_at IS NULL OR k.last_used_at <= now() - make_interval(secs => ${MCP_KEY_LAST_USED_INTERVAL_SECONDS})`.as(
        'stale',
      ),
    ])
    .where('k.keyHash', '=', hashMcpKeyToken(token))
    .executeTakeFirst();
  if (!row || row.revokedAt !== null || row.expired) {
    throw unauthenticated();
  }
  const role = row.role as Role;
  if (row.deletedAt !== null || row.suspendedAt !== null || !roleCanHoldMcpKeys(role)) {
    throw permissionDenied();
  }
  if (row.stale) {
    const ip = typeof input.ip === 'string' && isIP(input.ip.trim()) !== 0 ? input.ip.trim() : null;
    await db
      .updateTable('mcpKeys')
      .set({ lastUsedAt: sql<Date>`now()`, lastUsedIp: ip })
      .where('id', '=', row.id)
      .where(
        sql<SqlBool>`(last_used_at IS NULL OR last_used_at <= now() - make_interval(secs => ${MCP_KEY_LAST_USED_INTERVAL_SECONDS}))`,
      )
      .execute();
  }
  return { keyId: row.id, keyPrefix: row.keyPrefix, actor: { id: row.userId, role } };
}
