// Base do perfil (spec 019): quem olha, o alvo pelo handle, o cartão de membro, a presença e os
// cursores das listas. Nenhuma forma daqui leva e-mail, documento ou dado de compra.

import { type RawBuilder, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound, validationFailed } from '../../errors/domain-error.ts';
import { emailNotVerified } from '../accounts/errors.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { imagePath } from '../images/image-url.ts';
import { isStaffRole, type Role } from '../permissions/roles.ts';
import { PROFILE_HANDLE_PATTERN } from './handle.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isProfileUserId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Selo de papel: `manager` e `admin` aparecem como "Equipe" (`staff`). */
export type ProfileBadge = 'student' | 'instructor' | 'staff';

export function profileBadge(role: string): ProfileBadge {
  if (role === 'student') return 'student';
  return role === 'instructor' ? 'instructor' : 'staff';
}

/** Minutos sem atividade até deixar de ser "online agora". */
export const PRESENCE_ONLINE_MINUTES = 2;
/** Dias sem atividade a partir dos quais nada é mostrado. */
export const PRESENCE_MAX_DAYS = 30;

/**
 * Presença de um membro. `null`: nada a mostrar (presença oculta, nunca visto ou visto há mais
 * de 30 dias). `online`: visto nos últimos 2 minutos; senão a tela mostra "ativo há" a partir
 * de `lastSeenAt`.
 */
export interface ProfilePresence {
  online: boolean;
  lastSeenAt: Date;
}

/** Colunas de presença para uma consulta com os apelidos `p` (profiles). */
export const PRESENCE_COLUMNS = sql`
  CASE WHEN p.presence_hidden OR p.last_seen_at IS NULL
            OR p.last_seen_at <= now() - make_interval(days => ${sql.lit(PRESENCE_MAX_DAYS)})
       THEN NULL ELSE p.last_seen_at END AS seen_at,
  (NOT p.presence_hidden AND p.last_seen_at IS NOT NULL
   AND p.last_seen_at > now() - make_interval(mins => ${sql.lit(PRESENCE_ONLINE_MINUTES)}))
    AS online`;

export function toPresence(row: { seenAt: Date | null; online: boolean }): ProfilePresence | null {
  return row.seenAt === null ? null : { online: row.online, lastSeenAt: row.seenAt };
}

/** Capa do perfil: variantes de 480 e 1600 px (spec 029, `profile_cover`). */
export interface ProfileCover {
  imageId: string;
  url: string;
  largeUrl: string;
}

export function profileCover(imageId: string | null): ProfileCover | null {
  if (imageId === null) return null;
  return { imageId, url: imagePath(imageId, 480), largeUrl: imagePath(imageId, 1600) };
}

/** Quem olha: o usuário da sessão do classroom, relido nesta requisição. */
export interface ProfileViewer {
  id: string;
  role: Role;
  /** Equipe não é alcançada por bloqueio. */
  staff: boolean;
  /** Suspensão `posting`. */
  postingSuspended: boolean;
}

/**
 * Carrega quem olha. Perfis e diretório exigem login com e-mail confirmado: sem confirmação,
 * `403 email_not_verified`. Conta removida ou com suspensão `full`: `404`.
 */
export async function loadProfileViewer(db: Database, userId: string): Promise<ProfileViewer> {
  const row = isProfileUserId(userId)
    ? await db
        .selectFrom('users')
        .select(['id', 'role', 'emailVerifiedAt', 'suspendedKind'])
        .where('id', '=', userId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst()
    : undefined;
  if (!row || row.suspendedKind === 'full') throw notFound();
  if (row.emailVerifiedAt === null) throw emailNotVerified();
  const role = row.role as Role;
  return {
    id: row.id,
    role,
    staff: isStaffRole(role),
    postingSuspended: row.suspendedKind !== null,
  };
}

/**
 * Condição "o membro `userColumn` não bloqueou quem olha". Para a equipe é sempre verdadeira:
 * ninguém bloqueia a equipe, e um bloqueio antigo de quem virou equipe não a esconde.
 */
export function notBlockedBy(viewer: ProfileViewer, userColumn: RawBuilder<string>) {
  return viewer.staff
    ? sql<boolean>`TRUE`
    : sql<boolean>`NOT EXISTS (
        SELECT 1 FROM user_blocks ub
         WHERE ub.blocker_id = ${userColumn} AND ub.blocked_id = ${viewer.id}::uuid)`;
}

/** Condição "conta que existe para os outros": não removida e sem suspensão `full`. */
export const MEMBER_EXISTS = sql<boolean>`(u.deleted_at IS NULL
  AND (u.suspended_kind IS NULL OR u.suspended_kind <> 'full'))`;

/** O alvo de uma ação por handle. */
export interface ProfileTarget {
  userId: string;
  handle: string;
  role: Role;
}

/**
 * O dono do handle, visto por quem olha. `404` para handle fora do formato ou inexistente,
 * conta removida, suspensão `full` e para quem foi bloqueado pelo dono (spec 019).
 */
export async function requireProfileTarget(
  db: Database,
  viewer: ProfileViewer,
  handle: unknown,
): Promise<ProfileTarget> {
  const clean = typeof handle === 'string' ? handle.replace(/^@/, '') : '';
  if (!PROFILE_HANDLE_PATTERN.test(clean)) throw notFound();
  const result = await sql<{ userId: string; handle: string; role: Role }>`
    SELECT p.user_id, p.handle, u.role
      FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE p.handle = ${clean} AND ${MEMBER_EXISTS}
       AND (p.user_id = ${viewer.id}::uuid OR ${notBlockedBy(viewer, sql.ref('p.user_id'))})`.execute(
    db,
  );
  const row = result.rows[0];
  if (!row) throw notFound();
  return row;
}

/** Cartão de membro (diretório, seguidores, seguidos, destaques). */
export interface MemberCard {
  userId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  badge: ProfileBadge;
  headline: string | null;
  city: string | null;
  available: boolean;
  /** "Aceito mensagens de alunos"; a regra de quem pode enviar é da spec 021. */
  acceptsDm: boolean;
  pointsTotal: number;
  pointsWeek: number;
  levelPosition: number;
  presence: ProfilePresence | null;
  /** Quem olha segue este membro. */
  following: boolean;
  /** Quem olha bloqueou este membro. */
  blocked: boolean;
}

export interface MemberCardRow {
  userId: string;
  handle: string;
  name: string;
  role: string;
  avatarImageId: string | null;
  headline: string | null;
  city: string | null;
  available: boolean;
  acceptsDm: boolean;
  pointsTotal: number;
  pointsWeek: number;
  levelPosition: number;
  seenAt: Date | null;
  online: boolean;
  following: boolean;
  blocked: boolean;
}

/** Colunas do cartão, sobre os apelidos `p` (profiles) e `u` (users). */
export function memberCardColumns(viewerId: string) {
  return sql`
    p.user_id, p.handle, u.name, u.role, p.avatar_image_id, p.headline, p.city, p.available,
    p.accepts_dm, p.points_total, p.points_week, p.level_position, ${PRESENCE_COLUMNS},
    EXISTS (SELECT 1 FROM follows f
             WHERE f.follower_id = ${viewerId}::uuid AND f.followed_id = p.user_id) AS following,
    EXISTS (SELECT 1 FROM user_blocks mb
             WHERE mb.blocker_id = ${viewerId}::uuid AND mb.blocked_id = p.user_id) AS blocked`;
}

export function toMemberCard(row: MemberCardRow): MemberCard {
  return {
    userId: row.userId,
    handle: row.handle,
    name: row.name,
    avatarUrl: avatarUrlFor(row.avatarImageId),
    badge: profileBadge(row.role),
    headline: row.headline,
    city: row.city,
    available: row.available,
    acceptsDm: row.acceptsDm,
    pointsTotal: row.pointsTotal,
    pointsWeek: row.pointsWeek,
    levelPosition: row.levelPosition,
    presence: toPresence(row),
    following: row.following,
    blocked: row.blocked,
  };
}

/** Página por cursor opaco. */
export interface ProfilePage<T> {
  items: T[];
  nextCursor: string | null;
}

export const PROFILE_PAGE_DEFAULT_LIMIT = 30;
export const PROFILE_PAGE_MAX_LIMIT = 100;

export function readProfilePageLimit(limit: unknown): number {
  const value = limit ?? PROFILE_PAGE_DEFAULT_LIMIT;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > PROFILE_PAGE_MAX_LIMIT
  ) {
    throw validationFailed([
      { path: 'query.limit', message: `Use de 1 a ${PROFILE_PAGE_MAX_LIMIT}.` },
    ]);
  }
  return value;
}

export function encodeProfileCursor(scope: string, values: readonly unknown[]): string {
  return Buffer.from(JSON.stringify([scope, ...values]), 'utf8').toString('base64url');
}

/** Os valores do cursor; cursor de outra listagem ou fora do formato: `400 validation_failed`. */
export function decodeProfileCursor(cursor: unknown, scope: string, size: number): unknown[] {
  try {
    if (typeof cursor !== 'string') throw new TypeError('cursor');
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed[0] === scope && parsed.length === size + 1) {
      return parsed.slice(1);
    }
  } catch {
    // Cai no erro comum abaixo.
  }
  throw validationFailed([{ path: 'query.cursor', message: 'Cursor inválido.' }]);
}

/**
 * Instante com os microssegundos do banco, em texto (o `Date` do JavaScript perderia precisão
 * e o cursor pularia ou repetiria linhas). Use com `cursorTimestamp` na volta.
 */
export function timestampCursorColumn(column: RawBuilder<unknown>) {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export function cursorTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !TIMESTAMP_PATTERN.test(value)) {
    throw validationFailed([{ path: 'query.cursor', message: 'Cursor inválido.' }]);
  }
  return value;
}

export function cursorUuid(value: unknown): string {
  if (!isProfileUserId(value)) {
    throw validationFailed([{ path: 'query.cursor', message: 'Cursor inválido.' }]);
  }
  return value.toLowerCase();
}
