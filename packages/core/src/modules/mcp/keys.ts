import { type SqlBool, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, conflict, notFound, permissionDenied } from '../../errors/domain-error.ts';
import {
  loadTarget,
  type ManagementRequest,
  managementAuditContext,
  requirePermission,
} from '../accounts/management/common.ts';
import { recordAudit } from '../audit/record.ts';
import { can } from '../permissions/matrix.ts';
import type { Role } from '../permissions/roles.ts';
import { generateMcpKeyToken, hashMcpKeyToken, mcpKeyPrefixOf } from './format.ts';
import {
  AUDIT_MCP_KEY_CREATE,
  AUDIT_MCP_KEY_REVOKE,
  AUDIT_TARGET_MCP_KEY,
  mcpKeyAuditDetails,
} from './revocation.ts';

// Chaves MCP (spec 027, "Chaves"): emissão, listagem e revogação. Dono dos dados: admin-api.
// O valor da chave só existe no retorno de `issueMcpKey`; nenhuma consulta daqui lê `key_hash`.

/** Limite padrão de chaves ativas por usuário (`NUVA_MCP_MAX_KEYS`, spec 027, RNF-02). */
export const MCP_MAX_KEYS_DEFAULT = 20;
export const MCP_KEY_NAME_MAX_LENGTH = 60;

export const MCP_KEY_STATUSES = ['active', 'expired', 'revoked'] as const;
export type McpKeyStatus = (typeof MCP_KEY_STATUSES)[number];

/** Uma chave como a lista a mostra (esquema `McpKey` do contrato). Sem hash e sem valor. */
export interface McpKeyView {
  id: string;
  /** O emissor. */
  userId: string;
  name: string;
  /** Os 8 caracteres em claro depois de `nuva_mcp_`. */
  keyPrefix: string;
  /** Calculado na hora do banco: `revoked` tem precedência sobre `expired`. */
  status: McpKeyStatus;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  /** Quem revogou, nas revogadas. */
  revokedBy: { id: string; name: string } | null;
  lastUsedAt: Date | null;
  lastUsedIp: string | null;
}

/** A resposta da emissão: a única que traz o valor (`key`). */
export interface IssuedMcpKey extends McpKeyView {
  key: string;
}

export interface IssueMcpKeyInput {
  /** 1 a 60 caracteres, sem contar espaços nas pontas. */
  name: unknown;
  /** Opcional; `Date` ou texto ISO 8601, no futuro. */
  expiresAt?: unknown;
}

export interface IssueMcpKeyOptions {
  /** `config.mcp.maxKeys`. Padrão: 20. */
  maxKeys?: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keyNotFound() {
  return notFound('Chave MCP não encontrada.');
}

function readName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  const length = Array.from(name).length;
  if (length < 1 || length > MCP_KEY_NAME_MAX_LENGTH) {
    throw businessRule(
      'mcp_key_name_invalid',
      `O nome da chave precisa ter de 1 a ${MCP_KEY_NAME_MAX_LENGTH} caracteres.`,
    );
  }
  return name;
}

function expiresAtInvalid() {
  return businessRule('mcp_key_expires_at_invalid', 'A validade precisa ser uma data no futuro.');
}

function readExpiresAt(value: unknown): Date | null {
  if (value === undefined || value === null) {
    return null;
  }
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw expiresAtInvalid();
  }
  return date;
}

function selectKeys(db: Database) {
  return db
    .selectFrom('mcpKeys as k')
    .leftJoin('users as r', 'r.id', 'k.revokedBy')
    .select([
      'k.id',
      'k.userId',
      'k.name',
      'k.keyPrefix',
      'k.createdAt',
      'k.expiresAt',
      'k.revokedAt',
      'k.revokedBy',
      'k.lastUsedAt',
      'k.lastUsedIp',
      'r.name as revokedByName',
      'r.deletedAt as revokedByDeletedAt',
      sql<boolean>`k.expires_at IS NOT NULL AND k.expires_at <= now()`.as('expired'),
    ]);
}

type KeyRow = Awaited<ReturnType<ReturnType<typeof selectKeys>['execute']>>[number];

function toView(row: KeyRow): McpKeyView {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    keyPrefix: row.keyPrefix,
    status: row.revokedAt !== null ? 'revoked' : row.expired ? 'expired' : 'active',
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    // Forma do `UserRef` do contrato: conta excluída não expõe o nome guardado.
    revokedBy:
      row.revokedBy !== null
        ? {
            id: row.revokedBy,
            name: row.revokedByDeletedAt === null ? (row.revokedByName ?? '') : 'usuário removido',
          }
        : null,
    lastUsedAt: row.lastUsedAt,
    lastUsedIp: row.lastUsedIp,
  };
}

async function listKeysOf(db: Database, userId: string): Promise<{ items: McpKeyView[] }> {
  const rows = await selectKeys(db)
    .where('k.userId', '=', userId)
    .orderBy('k.createdAt', 'desc')
    .orderBy('k.id', 'desc')
    .execute();
  return { items: rows.map(toView) };
}

/**
 * `POST /mcp-keys` (`mcp_key.own`; a negação vai para a auditoria). Gera o valor, grava só o
 * SHA-256 e o `key_prefix` e devolve o valor uma única vez, em `key`. Erros: `422
 * mcp_key_name_invalid`, `422 mcp_key_expires_at_invalid` (formato inválido ou data que não
 * está no futuro, pela hora do banco) e `409 mcp_key_limit_reached` (conta só as ativas). O
 * papel é relido com a linha do emissor travada: emissão e rebaixamento não se cruzam. Grava
 * `mcp_key.create`.
 */
export async function issueMcpKey(
  db: Database,
  request: ManagementRequest,
  input: IssueMcpKeyInput,
  options: IssueMcpKeyOptions = {},
): Promise<IssuedMcpKey> {
  await requirePermission(db, request, 'mcp_key.own', { action: AUDIT_MCP_KEY_CREATE });
  const name = readName(input.name);
  const expiresAt = readExpiresAt(input.expiresAt);
  const maxKeys = options.maxKeys ?? MCP_MAX_KEYS_DEFAULT;
  const token = generateMcpKeyToken();
  const id = await db.transaction().execute(async (trx) => {
    const owner = await trx
      .selectFrom('users')
      .select(['id', 'role'])
      .where('id', '=', request.actor.id)
      .where('deletedAt', 'is', null)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!owner || !can({ id: owner.id, role: owner.role as Role }, 'mcp_key.own')) {
      throw permissionDenied();
    }
    const state = await trx
      .selectFrom('mcpKeys')
      .select([
        sql<number>`count(*)::int`.as('active'),
        sql<boolean>`${expiresAt}::timestamptz IS NULL OR ${expiresAt}::timestamptz > now()`.as(
          'expiresOk',
        ),
      ])
      .where('userId', '=', owner.id)
      .where('revokedAt', 'is', null)
      .where(sql<SqlBool>`(expires_at IS NULL OR expires_at > now())`)
      .executeTakeFirstOrThrow();
    if (!state.expiresOk) {
      throw expiresAtInvalid();
    }
    if (state.active >= maxKeys) {
      throw conflict(
        'mcp_key_limit_reached',
        `O limite de ${maxKeys} chaves ativas foi atingido. Revogue uma chave para emitir outra.`,
      );
    }
    const keyPrefix = mcpKeyPrefixOf(token);
    const created = await trx
      .insertInto('mcpKeys')
      .values({
        userId: owner.id,
        name,
        keyPrefix,
        keyHash: hashMcpKeyToken(token),
        expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await recordAudit(trx, {
      context: managementAuditContext(request),
      action: AUDIT_MCP_KEY_CREATE,
      targetType: AUDIT_TARGET_MCP_KEY,
      targetId: created.id,
      details: {
        ...mcpKeyAuditDetails({ name, keyPrefix, userId: owner.id }),
        expiresAt,
      },
    });
    return created.id;
  });
  const row = await selectKeys(db).where('k.id', '=', id).executeTakeFirstOrThrow();
  return { ...toView(row), key: token };
}

/** `GET /mcp-keys` (`mcp_key.own`): as chaves de quem pede, mais novas primeiro. */
export async function listMcpKeys(
  db: Database,
  request: ManagementRequest,
): Promise<{ items: McpKeyView[] }> {
  await requirePermission(db, request, 'mcp_key.own', { action: 'mcp_key.own' });
  return listKeysOf(db, request.actor.id);
}

/**
 * `GET /users/{id}/mcp-keys` (`mcp_key.manage_all`): as chaves de outro usuário. Usuário
 * inexistente ou excluído: `404`.
 */
export async function listUserMcpKeys(
  db: Database,
  request: ManagementRequest,
  userId: string,
): Promise<{ items: McpKeyView[] }> {
  await requirePermission(db, request, 'mcp_key.manage_all', {
    action: 'mcp_key.manage_all',
    targetId: UUID_PATTERN.test(String(userId)) ? String(userId).toLowerCase() : null,
  });
  const target = await loadTarget(db, userId);
  return listKeysOf(db, target.id);
}

/**
 * `DELETE /mcp-keys/{id}` (`mcp_key.own`): revoga a própria chave, ativa ou expirada; com
 * `mcp_key.manage_all`, a de qualquer usuário. Chave de outro sem essa permissão, inexistente
 * ou com identificador fora do formato: `404`; já revogada: `409 mcp_key_already_revoked`.
 * Grava `mcp_key.revoke`. Vale na requisição seguinte: `authenticateMcpKey` lê a linha a cada
 * chamada.
 */
export async function revokeMcpKey(
  db: Database,
  request: ManagementRequest,
  keyId: string,
): Promise<McpKeyView> {
  await requirePermission(db, request, 'mcp_key.own', { action: AUDIT_MCP_KEY_REVOKE });
  if (typeof keyId !== 'string' || !UUID_PATTERN.test(keyId)) {
    throw keyNotFound();
  }
  const id = keyId.toLowerCase();
  await db.transaction().execute(async (trx) => {
    const key = await trx
      .selectFrom('mcpKeys')
      .select(['id', 'userId', 'name', 'keyPrefix', 'revokedAt'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!key || (key.userId !== request.actor.id && !can(request.actor, 'mcp_key.manage_all'))) {
      throw keyNotFound();
    }
    if (key.revokedAt !== null) {
      throw conflict('mcp_key_already_revoked', 'A chave já está revogada.');
    }
    await trx
      .updateTable('mcpKeys')
      .set({ revokedAt: sql<Date>`now()`, revokedBy: request.actor.id })
      .where('id', '=', key.id)
      .execute();
    await recordAudit(trx, {
      context: managementAuditContext(request),
      action: AUDIT_MCP_KEY_REVOKE,
      targetType: AUDIT_TARGET_MCP_KEY,
      targetId: key.id,
      details: mcpKeyAuditDetails(key),
    });
  });
  const row = await selectKeys(db).where('k.id', '=', id).executeTakeFirstOrThrow();
  return toView(row);
}
