// Gamificação para o aluno (spec 020; leituras da `classroom-api` e a escolha das medalhas em
// destaque, única escrita dela em `user_badges`). O extrato é só do dono (RF-06); os demais
// veem total, nível e medalhas.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound, validationFailed } from '../../errors/domain-error.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  loadProfileViewer,
  notBlockedBy,
  type ProfilePage,
  type ProfileViewer,
  readProfilePageLimit,
  requireProfileTarget,
  timestampCursorColumn,
} from '../profiles/common.ts';
import { FEATURED_BADGES_MAX } from './badges.ts';
import {
  badgeNotOwned,
  type GamificationLevel,
  type GamificationNextLevel,
  gamificationLevelAt,
  gamificationNextLevel,
  isGamificationId,
  listGamificationLevels,
  loadUserBadges,
  type UserBadgeView,
} from './common.ts';

/** `GET /me/points`: total, semana, nível, próximo nível e as próprias medalhas. */
export interface MyPoints {
  pointsTotal: number;
  /** Acumulado da semana corrente; pode ser negativo (estorno de ponto de outra semana). */
  pointsWeek: number;
  level: GamificationLevel;
  /** `null` no último nível. */
  nextLevel: GamificationNextLevel | null;
  badges: UserBadgeView[];
}

async function readTotals(db: Database, userId: string) {
  return db
    .selectFrom('profiles')
    .select(['pointsTotal', 'pointsWeek', 'levelPosition'])
    .where('userId', '=', userId)
    .executeTakeFirst();
}

/**
 * `GET /me/points`. O nível é o guardado em `profiles.level_position` (derivado do extrato pelo
 * worker). Conta removida, com suspensão `full` ou sem perfil: `404`; e-mail não confirmado:
 * `403 email_not_verified`.
 */
export async function getMyPoints(db: Database, userId: string): Promise<MyPoints> {
  const viewer = await loadProfileViewer(db, userId);
  const [totals, levels, badges] = await Promise.all([
    readTotals(db, viewer.id),
    listGamificationLevels(db),
    loadUserBadges(db, viewer.id),
  ]);
  if (!totals) throw notFound();
  return {
    pointsTotal: totals.pointsTotal,
    pointsWeek: totals.pointsWeek,
    level: gamificationLevelAt(levels, totals.levelPosition),
    nextLevel: gamificationNextLevel(levels, totals.pointsTotal),
    badges,
  };
}

/** Um lançamento do extrato, como o dono o vê. */
export interface PointsLedgerEntry {
  id: string;
  action: string;
  /** Positivo no lançamento, negativo no estorno. */
  points: number;
  refType: string | null;
  refId: string | null;
  /** Justificativa do ajuste manual; `null` nos automáticos. */
  note: string | null;
  createdAt: Date;
}

const LEDGER_SCOPE = 'gamification.ledger';

/**
 * `GET /me/points/ledger`: o extrato do próprio usuário, do mais recente ao mais antigo, por
 * cursor. Não devolve quem fez o ajuste manual. Erros de acesso como em `getMyPoints`; `limit`
 * (1 a 100, padrão 30) ou cursor fora do formato: `400 validation_failed`.
 */
export async function listMyPointsLedger(
  db: Database,
  userId: string,
  input: { limit?: number; cursor?: string | null } = {},
): Promise<ProfilePage<PointsLedgerEntry>> {
  const viewer = await loadProfileViewer(db, userId);
  const limit = readProfilePageLimit(input.limit);
  let after = sql``;
  if (input.cursor != null) {
    const [at, id] = decodeProfileCursor(input.cursor, LEDGER_SCOPE, 2);
    after = sql`AND (l.created_at, l.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<PointsLedgerEntry & { at: string }>`
    SELECT l.id, l.action, l.points, l.ref_type, l.ref_id, l.note, l.created_at,
           ${timestampCursorColumn(sql.ref('l.created_at'))} AS at
      FROM points_ledger l
     WHERE l.user_id = ${viewer.id}::uuid ${after}
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT ${sql.lit(limit + 1)}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  return {
    items: rows.map(({ at: _at, ...entry }) => entry),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor(LEDGER_SCOPE, [last.at, last.id])
        : null,
  };
}

/** `GET /members/{handle}/achievements`: o que os outros veem (sem extrato). */
export interface MemberAchievements {
  userId: string;
  handle: string;
  pointsTotal: number;
  level: GamificationLevel;
  badges: UserBadgeView[];
}

/**
 * Conquistas de um membro pelo handle: total, nível e medalhas. `404` para perfil que quem olha
 * não vê (inexistente, removido, suspensão `full`, bloqueou quem olha), como no perfil (019).
 */
export async function getMemberAchievements(
  db: Database,
  viewerId: string,
  handle: unknown,
): Promise<MemberAchievements> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  const [totals, levels, badges] = await Promise.all([
    readTotals(db, target.userId),
    listGamificationLevels(db),
    loadUserBadges(db, target.userId),
  ]);
  if (!totals) throw notFound();
  return {
    userId: target.userId,
    handle: target.handle,
    pointsTotal: totals.pointsTotal,
    level: gamificationLevelAt(levels, totals.levelPosition),
    badges,
  };
}

export const RANKING_KINDS = ['weekly', 'all_time'] as const;
export type RankingKind = (typeof RANKING_KINDS)[number];

/** Posições de uma página de ranking (spec 020: 100). */
export const RANKING_MAX_POSITIONS = 100;

export interface RankingEntry {
  position: number;
  userId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  levelPosition: number;
  levelName: string;
  /** Pontos da semana ou o total, conforme o ranking. */
  points: number;
}

export interface Ranking {
  kind: RankingKind;
  items: RankingEntry[];
  /**
   * A posição de quem olha, mesmo fora das posições listadas ou com `directory_visible = false`.
   * `null` para quem não concorre: equipe, conta suspensa ou sem pontos no ranking.
   */
  me: RankingEntry | null;
}

interface RankingRow {
  userId: string;
  handle: string;
  name: string;
  avatarImageId: string | null;
  levelPosition: number;
  points: number;
}

/** Quem concorre: aluno, não removido e sem suspensão (apelidos `p` e `u`). */
const COMPETES = sql`u.role = 'student' AND u.deleted_at IS NULL AND u.suspended_kind IS NULL`;

async function readRanking(
  db: Database,
  viewer: ProfileViewer,
  kind: RankingKind,
  limit: number,
): Promise<Ranking> {
  const points = kind === 'weekly' ? sql.ref('p.points_week') : sql.ref('p.points_total');
  const at = kind === 'weekly' ? sql.ref('p.points_week_at') : sql.ref('p.points_total_at');
  const otherPoints = sql.ref(kind === 'weekly' ? 'p2.points_week' : 'p2.points_total');
  const otherAt = sql.ref(kind === 'weekly' ? 'p2.points_week_at' : 'p2.points_total_at');
  // Fora da lista: quem saiu do diretório e quem bloqueou quem olha (019).
  const listed = sql`${COMPETES} AND ${points} > 0 AND p.directory_visible
    AND ${notBlockedBy(viewer, sql.ref('p.user_id'))}`;
  const [top, levels, own] = await Promise.all([
    sql<RankingRow>`
      SELECT p.user_id, p.handle, u.name, p.avatar_image_id, p.level_position,
             ${points} AS points
        FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE ${listed}
       ORDER BY ${points} DESC, ${at} ASC NULLS LAST, p.user_id
       LIMIT ${sql.lit(limit)}`.execute(db),
    listGamificationLevels(db),
    sql<RankingRow & { position: number }>`
      SELECT p.user_id, p.handle, u.name, p.avatar_image_id, p.level_position,
             ${points} AS points,
             (SELECT count(*)::int + 1
                FROM profiles p2 JOIN users u2 ON u2.id = p2.user_id
               WHERE p2.user_id <> p.user_id
                 AND u2.role = 'student' AND u2.deleted_at IS NULL AND u2.suspended_kind IS NULL
                 AND p2.directory_visible
                 AND ${notBlockedBy(viewer, sql.ref('p2.user_id'))}
                 AND ${otherPoints} > 0
                 AND (${otherPoints} > ${points}
                      OR (${otherPoints} = ${points}
                          AND (COALESCE(${otherAt}, 'infinity'::timestamptz), p2.user_id)
                            < (COALESCE(${at}, 'infinity'::timestamptz), p.user_id))
                 )) AS position
        FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE p.user_id = ${viewer.id}::uuid AND ${COMPETES} AND ${points} > 0`.execute(db),
  ]);
  const shape = (row: RankingRow, position: number): RankingEntry => ({
    position,
    userId: row.userId,
    handle: row.handle,
    name: row.name,
    avatarUrl: avatarUrlFor(row.avatarImageId),
    levelPosition: row.levelPosition,
    levelName: gamificationLevelAt(levels, row.levelPosition).name,
    points: row.points,
  });
  const mine = own.rows[0];
  return {
    kind,
    items: top.rows.map((row, index) => shape(row, index + 1)),
    me: mine ? shape(mine, mine.position) : null,
  };
}

function readRankingLimit(limit: unknown): number {
  const value = limit ?? RANKING_MAX_POSITIONS;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > RANKING_MAX_POSITIONS
  ) {
    throw validationFailed([
      { path: 'query.limit', message: `Use de 1 a ${RANKING_MAX_POSITIONS}.` },
    ]);
  }
  return value;
}

/**
 * `GET /rankings/weekly`: os pontos da semana corrente (segunda a domingo no fuso da escola),
 * lidos de `profiles`. Ordem: pontos decrescentes, depois quem chegou primeiro ao valor
 * (`points_week_at`). Ficam fora a equipe, suspensos, removidos, quem saiu do diretório e quem
 * não tem pontos na semana; quem olha vê a própria posição em `me` mesmo fora da lista.
 */
export async function getWeeklyRanking(
  db: Database,
  viewerId: string,
  input: { limit?: number } = {},
): Promise<Ranking> {
  const limit = readRankingLimit(input.limit);
  return readRanking(db, await loadProfileViewer(db, viewerId), 'weekly', limit);
}

/** `GET /rankings/all-time`: o total acumulado, com as mesmas regras do semanal. */
export async function getAllTimeRanking(
  db: Database,
  viewerId: string,
  input: { limit?: number } = {},
): Promise<Ranking> {
  const limit = readRankingLimit(input.limit);
  return readRanking(db, await loadProfileViewer(db, viewerId), 'all_time', limit);
}

/**
 * `PUT /me/featured-badges`: as medalhas que aparecem ao lado do nome, até 3, só as próprias. A
 * lista enviada substitui a anterior (lista vazia tira todas). Mais de 3, repetidas ou id fora
 * do formato: `400 validation_failed`; medalha que o usuário não tem: `422 badge_not_owned`.
 * Devolve as medalhas do usuário com o destaque atualizado.
 */
export async function setMyFeaturedBadges(
  db: Database,
  userId: string,
  badgeIds: unknown,
): Promise<UserBadgeView[]> {
  const viewer = await loadProfileViewer(db, userId);
  if (
    !Array.isArray(badgeIds) ||
    badgeIds.length > FEATURED_BADGES_MAX ||
    !badgeIds.every(isGamificationId) ||
    new Set(badgeIds.map((id: string) => id.toLowerCase())).size !== badgeIds.length
  ) {
    throw validationFailed([
      {
        path: 'body.badgeIds',
        message: `Informe até ${FEATURED_BADGES_MAX} medalhas, sem repetir.`,
      },
    ]);
  }
  const ids = (badgeIds as string[]).map((id) => id.toLowerCase());
  const run = async (trx: Database): Promise<UserBadgeView[]> => {
    const owned = await sql<{ badgeId: string }>`
      SELECT badge_id FROM user_badges
       WHERE user_id = ${viewer.id}::uuid
         FOR UPDATE`.execute(trx);
    const mine = new Set(owned.rows.map((row) => row.badgeId));
    if (!ids.every((id) => mine.has(id))) throw badgeNotOwned();
    await sql`
      UPDATE user_badges SET featured = (badge_id = ANY(${ids}::uuid[]))
       WHERE user_id = ${viewer.id}::uuid
         AND featured <> (badge_id = ANY(${ids}::uuid[]))`.execute(trx);
    return loadUserBadges(trx, viewer.id);
  };
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}
