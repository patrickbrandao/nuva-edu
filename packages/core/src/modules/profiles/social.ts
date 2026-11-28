// Seguir e bloquear (spec 019, "Seguir" e "Decisões da Fase 6"; spec 021, `user_blocks`).
// Dono de `follows` e `user_blocks`: classroom-api.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, type DomainError, notFound } from '../../errors/domain-error.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { notify } from '../notifications/central/notify.ts';
import { isStaffRole, type Role } from '../permissions/roles.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  isProfileUserId,
  loadProfileViewer,
  MEMBER_EXISTS,
  type MemberCard,
  type MemberCardRow,
  memberCardColumns,
  notBlockedBy,
  type ProfileBadge,
  type ProfilePage,
  profileBadge,
  readProfilePageLimit,
  requireProfileTarget,
  timestampCursorColumn,
  toMemberCard,
} from './common.ts';

/** `422 follow_self`. */
export function profileFollowSelf(): DomainError {
  return businessRule('follow_self', 'Não é possível seguir a si mesmo.');
}

/** `422 member_blocked`: seguir alguém que o próprio usuário bloqueou. */
export function profileMemberBlocked(): DomainError {
  return businessRule('member_blocked', 'Desbloqueie o membro para poder segui-lo.');
}

/** `422 block_self`. */
export function profileBlockSelf(): DomainError {
  return businessRule('block_self', 'Não é possível bloquear a si mesmo.');
}

/** `422 block_staff`: a equipe não pode ser bloqueada. */
export function profileBlockStaff(): DomainError {
  return businessRule('block_staff', 'Não é possível bloquear a equipe da escola.');
}

export interface FollowState {
  following: boolean;
  /** Seguidores do membro depois da operação. */
  followers: number;
}

async function countFollowers(db: Database, userId: string): Promise<number> {
  const result = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM follows f JOIN users u ON u.id = f.follower_id
     WHERE f.followed_id = ${userId}::uuid AND ${MEMBER_EXISTS}`.execute(db);
  return result.rows[0]?.count ?? 0;
}

/**
 * `PUT /members/{handle}/follow`: passa a seguir (idempotente). `404` para perfil que quem olha
 * não vê (inexistente, removido, suspensão `full`, bloqueou quem olha); `422 follow_self`;
 * `422 member_blocked` para quem o próprio usuário bloqueou. Suspensão `posting` não impede
 * seguir. Na primeira vez, notifica o seguido com `follow.created` na mesma transação.
 */
export async function followMember(
  db: Database,
  viewerId: string,
  handle: unknown,
): Promise<FollowState> {
  const viewer = await loadProfileViewer(db, viewerId);
  return db.transaction().execute(async (trx) => {
    const target = await requireProfileTarget(trx, viewer, handle);
    if (target.userId === viewer.id) throw profileFollowSelf();
    const blocked = await trx
      .selectFrom('userBlocks')
      .select('blockedId')
      .where('blockerId', '=', viewer.id)
      .where('blockedId', '=', target.userId)
      .executeTakeFirst();
    if (blocked) throw profileMemberBlocked();
    const inserted = await trx
      .insertInto('follows')
      .values({ followerId: viewer.id, followedId: target.userId })
      .onConflict((oc) => oc.columns(['followerId', 'followedId']).doNothing())
      .returning('followedId')
      .executeTakeFirst();
    if (inserted) {
      const follower = await trx
        .selectFrom('users')
        .innerJoin('profiles', 'profiles.userId', 'users.id')
        .select(['users.name', 'profiles.handle'])
        .where('users.id', '=', viewer.id)
        .executeTakeFirstOrThrow();
      await notify(trx, 'follow.created', target.userId, {
        actorId: viewer.id,
        targetType: 'profile',
        targetId: viewer.id,
        data: { followerName: follower.name, followerHandle: follower.handle },
      });
    }
    return { following: true, followers: await countFollowers(trx, target.userId) };
  });
}

/** `DELETE /members/{handle}/follow`: deixa de seguir (idempotente). `404` como em `followMember`. */
export async function unfollowMember(
  db: Database,
  viewerId: string,
  handle: unknown,
): Promise<FollowState> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  await db
    .deleteFrom('follows')
    .where('followerId', '=', viewer.id)
    .where('followedId', '=', target.userId)
    .execute();
  return { following: false, followers: await countFollowers(db, target.userId) };
}

export interface ProfileListInput {
  limit?: unknown;
  cursor?: unknown;
}

async function listFollowEdges(
  db: Database,
  viewerId: string,
  handle: unknown,
  input: ProfileListInput,
  side: 'followers' | 'following',
): Promise<ProfilePage<MemberCard>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  const limit = readProfilePageLimit(input.limit);
  const scope = `${side}:${target.userId}`;
  const [fixed, other] =
    side === 'followers'
      ? [sql.ref('f.followed_id'), sql.ref('f.follower_id')]
      : [sql.ref('f.follower_id'), sql.ref('f.followed_id')];
  let after = sql`TRUE`;
  if (input.cursor !== undefined) {
    const [at, id] = decodeProfileCursor(input.cursor, scope, 2);
    after = sql`(f.created_at, ${other}) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<MemberCardRow & { cursorAt: string }>`
    SELECT ${memberCardColumns(viewer.id)}, ${timestampCursorColumn(sql.ref('f.created_at'))} AS cursor_at
      FROM follows f
      JOIN profiles p ON p.user_id = ${other}
      JOIN users u ON u.id = p.user_id
     WHERE ${fixed} = ${target.userId}::uuid AND ${MEMBER_EXISTS}
       AND ${notBlockedBy(viewer, sql.ref('p.user_id'))} AND ${after}
     ORDER BY f.created_at DESC, ${other} DESC
     LIMIT ${limit + 1}`.execute(db);
  const page = result.rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toMemberCard),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor(scope, [last.cursorAt, last.userId])
        : null,
  };
}

/**
 * `GET /members/{handle}/followers`: quem segue o membro, do mais recente ao mais antigo. Fora
 * da lista: conta removida, suspensão `full` e quem bloqueou quem olha.
 */
export function listMemberFollowers(
  db: Database,
  viewerId: string,
  handle: unknown,
  input: ProfileListInput = {},
): Promise<ProfilePage<MemberCard>> {
  return listFollowEdges(db, viewerId, handle, input, 'followers');
}

/** `GET /members/{handle}/following`: quem o membro segue, na mesma ordem e com os mesmos cortes. */
export function listMemberFollowing(
  db: Database,
  viewerId: string,
  handle: unknown,
  input: ProfileListInput = {},
): Promise<ProfilePage<MemberCard>> {
  return listFollowEdges(db, viewerId, handle, input, 'following');
}

/** Um membro bloqueado por mim (`GET /me/blocks`). */
export interface BlockedMember {
  userId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  badge: ProfileBadge;
  blockedAt: Date;
}

interface BlockedRow {
  userId: string;
  handle: string;
  name: string;
  role: string;
  avatarImageId: string | null;
  deletedAt: Date | null;
  blockedAt: Date;
  cursorAt: string;
}

function toBlocked(row: BlockedRow): BlockedMember {
  return {
    userId: row.userId,
    handle: row.handle,
    name: row.deletedAt === null ? row.name : 'Usuário removido',
    avatarUrl: row.deletedAt === null ? avatarUrlFor(row.avatarImageId) : null,
    badge: profileBadge(row.role),
    blockedAt: row.blockedAt,
  };
}

/**
 * `POST /me/blocks` com `{ userId }`: bloqueia (idempotente) e, na mesma transação, desfaz o
 * seguir nos dois sentidos. `404` para conta inexistente ou removida; `422 block_self`;
 * `422 block_staff` para `instructor`, `manager` e `admin`. O bloqueado não é avisado.
 */
export async function blockMember(
  db: Database,
  viewerId: string,
  targetUserId: unknown,
): Promise<BlockedMember> {
  const viewer = await loadProfileViewer(db, viewerId);
  if (!isProfileUserId(targetUserId)) throw notFound();
  const targetId = targetUserId.toLowerCase();
  if (targetId === viewer.id) throw profileBlockSelf();
  return db.transaction().execute(async (trx) => {
    const target = await trx
      .selectFrom('users')
      .select(['id', 'role'])
      .where('id', '=', targetId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!target) throw notFound();
    if (isStaffRole(target.role as Role)) throw profileBlockStaff();
    await trx
      .insertInto('userBlocks')
      .values({ blockerId: viewer.id, blockedId: targetId })
      .onConflict((oc) => oc.columns(['blockerId', 'blockedId']).doNothing())
      .execute();
    await sql`
      DELETE FROM follows
       WHERE (follower_id = ${viewer.id}::uuid AND followed_id = ${targetId}::uuid)
          OR (follower_id = ${targetId}::uuid AND followed_id = ${viewer.id}::uuid)`.execute(trx);
    const rows = await blockedRows(trx, viewer.id, sql`b.blocked_id = ${targetId}::uuid`, 1);
    return toBlocked(rows[0] as BlockedRow);
  });
}

/** `DELETE /me/blocks/{userId}`: desbloqueia (idempotente; não refaz o seguir). */
export async function unblockMember(
  db: Database,
  viewerId: string,
  targetUserId: unknown,
): Promise<void> {
  const viewer = await loadProfileViewer(db, viewerId);
  if (!isProfileUserId(targetUserId)) throw notFound();
  await db
    .deleteFrom('userBlocks')
    .where('blockerId', '=', viewer.id)
    .where('blockedId', '=', targetUserId.toLowerCase())
    .execute();
}

async function blockedRows(
  db: Database,
  viewerId: string,
  condition: ReturnType<typeof sql>,
  limit: number,
): Promise<BlockedRow[]> {
  const result = await sql<BlockedRow>`
    SELECT b.blocked_id AS user_id, p.handle, u.name, u.role, p.avatar_image_id, u.deleted_at,
           b.created_at AS blocked_at,
           ${timestampCursorColumn(sql.ref('b.created_at'))} AS cursor_at
      FROM user_blocks b
      JOIN users u ON u.id = b.blocked_id
      JOIN profiles p ON p.user_id = b.blocked_id
     WHERE b.blocker_id = ${viewerId}::uuid AND ${condition}
     ORDER BY b.created_at DESC, b.blocked_id DESC
     LIMIT ${limit}`.execute(db);
  return result.rows;
}

/** `GET /me/blocks`: quem eu bloqueei, do mais recente ao mais antigo. */
export async function listMyBlocks(
  db: Database,
  viewerId: string,
  input: ProfileListInput = {},
): Promise<ProfilePage<BlockedMember>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const limit = readProfilePageLimit(input.limit);
  const scope = 'blocks';
  let after = sql`TRUE`;
  if (input.cursor !== undefined) {
    const [at, id] = decodeProfileCursor(input.cursor, scope, 2);
    after = sql`(b.created_at, b.blocked_id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const rows = await blockedRows(db, viewer.id, after, limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toBlocked),
    nextCursor:
      rows.length > limit && last ? encodeProfileCursor(scope, [last.cursorAt, last.userId]) : null,
  };
}

/**
 * Há bloqueio entre os dois, em qualquer sentido? Usado pelas mensagens diretas (spec 021) e
 * pelos cases, sem revelar a quem pergunta quem bloqueou quem.
 */
export async function isBlockedBetween(db: Database, a: string, b: string): Promise<boolean> {
  if (!isProfileUserId(a) || !isProfileUserId(b)) return false;
  const result = await sql<{ blocked: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM user_blocks
       WHERE (blocker_id = ${a}::uuid AND blocked_id = ${b}::uuid)
          OR (blocker_id = ${b}::uuid AND blocked_id = ${a}::uuid)) AS blocked`.execute(db);
  return result.rows[0]?.blocked ?? false;
}
