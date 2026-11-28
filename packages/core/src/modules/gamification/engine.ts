// Motor da gamificação (spec 020, "Processamento" e "Decisões da Fase 6"; tarefa 911). Dono das
// escritas: o worker (`points_ledger`, `user_badges` automáticas e os totais derivados em
// `profiles`). O ajuste manual da `admin-api` (`admin.ts`) reutiliza `settleUserPoints`.
//
// Regras que a spec deixa em aberto, na forma mais conservadora:
// - "Lançamento ativo" é o positivo que ainda não tem estorno. Os limites (por objeto, por dia,
//   por semana) e a contagem das medalhas olham só os ativos: quem desmarca a aula e conclui de
//   novo volta a ter os pontos, uma vez só.
// - A repetição da mesma tarefa é reconhecida pelo instante do fato (`occurredAt`, gravado em
//   `created_at`), além da chave única do extrato.
// - O estorno nunca leva o total abaixo de zero: estorna até o que o total alcança.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import type { GamificationAwardJobPayload } from '../jobs/gamification.ts';
import { resolveUserTimezone } from '../learning/common.ts';
import { notify } from '../notifications/central/notify.ts';
import { getGamificationActions } from '../settings/community.ts';
import { getSchoolTimezone } from '../settings/settings.ts';
import {
  type GamificationAction,
  type GamificationAwardAction,
  type GamificationConfiguredAction,
  isGamificationAwardAction,
} from './actions.ts';
import {
  type GamificationLevel,
  gamificationLevelFor,
  isGamificationId,
  listGamificationLevels,
} from './common.ts';

export const GAMIFICATION_SKIP_REASONS = [
  'invalid_payload',
  'user_missing',
  'not_student',
  'duplicate',
  'limit_reached',
  'zero_points',
  'nothing_to_reverse',
] as const;
/** Por que a tarefa terminou sem lançamento. Nenhum deles é erro: a tarefa não é repetida. */
export type GamificationSkipReason = (typeof GAMIFICATION_SKIP_REASONS)[number];

export interface GamificationAwardResult {
  /** `awarded`: houve lançamento positivo; `reversed`: houve estorno; `skipped`: nada lançado. */
  status: 'awarded' | 'reversed' | 'skipped';
  /** Só com `skipped`. */
  reason: GamificationSkipReason | null;
  /** Lançamentos gravados nesta chamada (o da ação e, se houver, `daily.streak`). */
  entries: { action: GamificationAction; points: number }[];
  /** Soma dos lançamentos desta chamada. */
  points: number;
  /** Total do usuário depois da chamada; `null` quando a conta não pontua. */
  pointsTotal: number | null;
  /** O nível alcançado, quando subiu (com notificação `level.up`). */
  levelUp: GamificationLevel | null;
  /** Medalhas automáticas concedidas nesta chamada. */
  badgeIds: string[];
}

function skipped(
  reason: GamificationSkipReason,
  pointsTotal: number | null = null,
): GamificationAwardResult {
  return {
    status: 'skipped',
    reason,
    entries: [],
    points: 0,
    pointsTotal,
    levelUp: null,
    badgeIds: [],
  };
}

/** "Lançamento ativo" sobre o apelido `l` de `points_ledger`. */
const ACTIVE = sql`l.points > 0 AND NOT EXISTS (
  SELECT 1 FROM points_ledger r WHERE r.idempotency_key = l.idempotency_key || ':reverse')`;

interface TimeBounds {
  /** Data local do fato (`AAAA-MM-DD`) no fuso do usuário. */
  day: string;
  dayStart: Date;
  dayEnd: Date;
  weekStart: Date;
  weekEnd: Date;
}

async function timeBounds(trx: Database, at: Date, timezone: string): Promise<TimeBounds> {
  const iso = at.toISOString();
  const result = await sql<TimeBounds>`
    WITH local AS (
      SELECT (${iso}::timestamptz AT TIME ZONE ${timezone})::date AS d,
             date_trunc('week', ${iso}::timestamptz AT TIME ZONE ${timezone}) AS w)
    SELECT d::text AS day,
           d::timestamp AT TIME ZONE ${timezone} AS day_start,
           (d + 1)::timestamp AT TIME ZONE ${timezone} AS day_end,
           w AT TIME ZONE ${timezone} AS week_start,
           (w + interval '7 days') AT TIME ZONE ${timezone} AS week_end
      FROM local`.execute(trx);
  return result.rows[0] as TimeBounds;
}

async function countActive(
  trx: Database,
  userId: string,
  action: GamificationAction,
  filter: { ref?: { type: string; id: string }; from?: Date; to?: Date } = {},
): Promise<number> {
  const result = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM points_ledger l
     WHERE l.user_id = ${userId}::uuid AND l.action = ${action} AND ${ACTIVE}
       ${filter.ref ? sql`AND l.ref_type = ${filter.ref.type} AND l.ref_id = ${filter.ref.id}` : sql``}
       ${filter.from ? sql`AND l.created_at >= ${filter.from}` : sql``}
       ${filter.to ? sql`AND l.created_at < ${filter.to}` : sql``}`.execute(trx);
  return result.rows[0]?.count ?? 0;
}

async function limitReached(
  trx: Database,
  userId: string,
  action: GamificationAction,
  rule: GamificationConfiguredAction,
  ref: { type: string; id: string },
  bounds: TimeBounds,
): Promise<boolean> {
  if (rule.period === 'none' || rule.max === null) return false;
  const filter =
    rule.period === 'ref'
      ? { ref }
      : rule.period === 'day'
        ? { from: bounds.dayStart, to: bounds.dayEnd }
        : rule.period === 'week'
          ? { from: bounds.weekStart, to: bounds.weekEnd }
          : {};
  return (await countActive(trx, userId, action, filter)) >= rule.max;
}

async function insertEntry(
  trx: Database,
  entry: {
    userId: string;
    action: GamificationAction;
    points: number;
    refType: string;
    refId: string;
    key: string;
    at: Date;
  },
): Promise<boolean> {
  const result = await sql`
    INSERT INTO points_ledger (user_id, action, points, ref_type, ref_id, idempotency_key, created_at)
    VALUES (${entry.userId}::uuid, ${entry.action}, ${entry.points}, ${entry.refType},
            ${entry.refId}, ${entry.key}, ${entry.at.toISOString()}::timestamptz)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id`.execute(trx);
  return result.rows.length > 0;
}

export interface SettlePointsInput {
  userId: string;
  /** Soma dos lançamentos já gravados no extrato nesta transação. */
  delta: number;
  /** Instante dos lançamentos (`created_at`): decide a semana e o desempate. */
  at: Date;
  /** `profiles.level_position` antes da mudança. */
  levelBefore: number;
  /** Curso recém-concluído, para as medalhas `course_completed`. */
  completedCourseId?: string | null;
  /** Avalia as medalhas automáticas (não no estorno). */
  evaluateBadges: boolean;
  /** Quem causou a mudança (ajuste manual): autor das notificações. */
  actorId?: string | null;
}

export interface SettlePointsResult {
  pointsTotal: number;
  pointsWeek: number;
  level: GamificationLevel;
  levelUp: GamificationLevel | null;
  badgeIds: string[];
}

/**
 * Leva um lançamento aos valores derivados: soma em `points_total` e, se o instante cai na
 * semana corrente da escola, em `points_week`; atualiza as datas de desempate; recalcula
 * `level_position` (notifica `level.up` só na subida) e avalia as medalhas automáticas
 * (`badge.awarded`). Exige a transação que gravou o extrato e a linha de `profiles` travada.
 */
export async function settleUserPoints(
  trx: Database,
  input: SettlePointsInput,
): Promise<SettlePointsResult> {
  if (!trx.isTransaction) throw new TypeError('settleUserPoints exige uma transação aberta.');
  const at = input.at.toISOString();
  const schoolTimezone = await getSchoolTimezone(trx);
  const updated = await sql<{ pointsTotal: number; pointsWeek: number }>`
    UPDATE profiles p
       SET points_total = p.points_total + ${input.delta},
           points_total_at = CASE WHEN ${input.delta} = 0 THEN p.points_total_at
                                  ELSE ${at}::timestamptz END,
           points_week = p.points_week + CASE WHEN w.current THEN ${input.delta} ELSE 0 END,
           points_week_at = CASE WHEN w.current AND ${input.delta} <> 0 THEN ${at}::timestamptz
                                 ELSE p.points_week_at END
      FROM (SELECT ${at}::timestamptz >=
                   date_trunc('week', now() AT TIME ZONE ${schoolTimezone})
                     AT TIME ZONE ${schoolTimezone} AS current) w
     WHERE p.user_id = ${input.userId}::uuid
    RETURNING p.points_total, p.points_week`.execute(trx);
  const totals = updated.rows[0];
  if (!totals) throw new Error('profiles: a conta não tem perfil para receber pontos');

  const levels = await listGamificationLevels(trx);
  const level = gamificationLevelFor(levels, totals.pointsTotal);
  let levelUp: GamificationLevel | null = null;
  if (level.position !== input.levelBefore) {
    await trx
      .updateTable('profiles')
      .set({ levelPosition: level.position })
      .where('userId', '=', input.userId)
      .execute();
    if (level.position > input.levelBefore) {
      levelUp = level;
      await notify(trx, 'level.up', input.userId, {
        actorId: input.actorId ?? null,
        data: {
          levelPosition: level.position,
          levelName: level.name,
          pointsTotal: totals.pointsTotal,
        },
      });
    }
  }

  const badgeIds = input.evaluateBadges
    ? await awardAutomaticBadges(trx, {
        userId: input.userId,
        pointsTotal: totals.pointsTotal,
        at: input.at,
        completedCourseId: input.completedCourseId ?? null,
        actorId: input.actorId ?? null,
      })
    : [];
  return { ...totals, level, levelUp, badgeIds };
}

interface BadgeCandidate {
  id: string;
  name: string;
  icon: string;
  color: string;
  ruleType: string;
  ruleParams: Record<string, unknown>;
}

/** Dias consecutivos de estudo que terminam em `day` (data local), por `activity_days`. */
async function studyStreak(trx: Database, userId: string, day: string): Promise<number> {
  const result = await sql<{ count: number }>`
    SELECT count(*)::int AS count
      FROM (SELECT day, row_number() OVER (ORDER BY day DESC) AS rn
              FROM activity_days
             WHERE user_id = ${userId}::uuid AND lessons_completed > 0 AND day <= ${day}::date) s
     WHERE s.day = ${day}::date - (s.rn - 1)::int`.execute(trx);
  return result.rows[0]?.count ?? 0;
}

/**
 * Concede as medalhas automáticas ativas que o usuário ainda não tem e cuja regra ele cumpre.
 * Cada uma é concedida uma única vez (chave primária de `user_badges`) e nunca é retirada.
 */
async function awardAutomaticBadges(
  trx: Database,
  context: {
    userId: string;
    pointsTotal: number;
    at: Date;
    completedCourseId: string | null;
    actorId: string | null;
  },
): Promise<string[]> {
  const { userId } = context;
  const candidates = await sql<BadgeCandidate>`
    SELECT b.id, b.name, b.icon, b.color, b.rule_type, b.rule_params
      FROM badges b
     WHERE b.active AND b.rule_type <> 'manual'
       AND NOT EXISTS (SELECT 1 FROM user_badges ub
                        WHERE ub.badge_id = b.id AND ub.user_id = ${userId}::uuid)
     ORDER BY b.created_at, b.id`.execute(trx);
  if (candidates.rows.length === 0) return [];

  const counts = new Map<string, number>();
  let streak: number | null = null;
  const awarded: string[] = [];
  for (const badge of candidates.rows) {
    const params = badge.ruleParams ?? {};
    let earned = false;
    if (badge.ruleType === 'points') {
      earned = typeof params.points === 'number' && context.pointsTotal >= params.points;
    } else if (badge.ruleType === 'action_count') {
      const action = params.action;
      if (typeof action === 'string' && typeof params.count === 'number') {
        let count = counts.get(action);
        if (count === undefined) {
          count = await countActive(trx, userId, action as GamificationAction);
          counts.set(action, count);
        }
        earned = count >= params.count;
      }
    } else if (badge.ruleType === 'streak') {
      if (typeof params.days === 'number') {
        if (streak === null) {
          const timezone = await resolveUserTimezone(trx, userId);
          const bounds = await timeBounds(trx, context.at, timezone);
          streak = await studyStreak(trx, userId, bounds.day);
        }
        earned = streak >= params.days;
      }
    } else if (badge.ruleType === 'course_completed') {
      const courseId = typeof params.courseId === 'string' ? params.courseId.toLowerCase() : null;
      if (context.completedCourseId !== null) {
        earned = courseId === null || courseId === context.completedCourseId;
      }
      if (!earned) {
        const ref = courseId === null ? undefined : { type: 'course', id: courseId };
        earned = (await countActive(trx, userId, 'course.completed', ref ? { ref } : {})) > 0;
      }
    }
    if (!earned) continue;
    const inserted = await sql`
      INSERT INTO user_badges (user_id, badge_id) VALUES (${userId}::uuid, ${badge.id}::uuid)
      ON CONFLICT (user_id, badge_id) DO NOTHING
      RETURNING badge_id`.execute(trx);
    if (inserted.rows.length === 0) continue;
    awarded.push(badge.id);
    await notify(trx, 'badge.awarded', userId, {
      actorId: context.actorId,
      targetType: 'badge',
      targetId: badge.id,
      data: { badgeName: badge.name, badgeIcon: badge.icon, badgeColor: badge.color },
    });
  }
  return awarded;
}

interface ParsedAward {
  userId: string;
  action: GamificationAwardAction;
  refType: string;
  refId: string;
  at: Date;
  reverse: boolean;
}

function parseAward(payload: unknown): ParsedAward | null {
  if (payload === null || typeof payload !== 'object') return null;
  const { userId, action, refType, refId, occurredAt, reverse } =
    payload as Partial<GamificationAwardJobPayload>;
  if (!isGamificationId(userId) || !isGamificationAwardAction(action)) return null;
  if (typeof refType !== 'string' || refType.trim() === '') return null;
  if (typeof refId !== 'string' || refId.trim() === '') return null;
  if (typeof occurredAt !== 'string') return null;
  const at = new Date(occurredAt);
  if (Number.isNaN(at.getTime())) return null;
  return {
    userId: userId.toLowerCase(),
    action,
    refType,
    refId,
    at,
    reverse: reverse === true,
  };
}

/**
 * Aplica uma tarefa `gamification.award` (o worker chama; spec 020). Numa transação:
 *
 * - conta que não é `student`, removida ou sem perfil: termina sem lançamento;
 * - lançamento: aplica o limite da ação (por objeto, por dia ou por semana no fuso do usuário)
 *   sobre os lançamentos ativos e grava com a chave `ação:tipo:objeto:usuário` (mais `:data`
 *   nas ações com limite diário); `created_at` é o `occurredAt`;
 * - `reverse`: estorna o lançamento ativo do objeto, com a chave dele mais `:reverse`; ação
 *   que não pontuou não gera estorno;
 * - junto de `lesson.completed`, lança `daily.streak` quando `activity_days` tem aula concluída
 *   na véspera e ainda não há lançamento de sequência no dia;
 * - atualiza totais, nível (`level.up` só na subida) e medalhas automáticas (`badge.awarded`).
 *
 * Repetir a mesma tarefa não muda nada (`skipped`, `duplicate`). Payload fora do formato também
 * termina em `skipped` (`invalid_payload`): repetir não o consertaria. Aceita transação aberta.
 */
export async function applyGamificationAward(
  db: Database,
  payload: GamificationAwardJobPayload,
): Promise<GamificationAwardResult> {
  const award = parseAward(payload);
  if (!award) return skipped('invalid_payload');
  if (db.isTransaction) return applyAward(db, award);
  return db.transaction().execute((trx) => applyAward(trx, award));
}

async function applyAward(trx: Database, award: ParsedAward): Promise<GamificationAwardResult> {
  const { userId, action, refType, refId, at } = award;
  const locked = await sql<{
    role: string;
    deleted: boolean;
    pointsTotal: number;
    levelPosition: number;
  }>`
    SELECT u.role, u.deleted_at IS NOT NULL AS deleted, p.points_total, p.level_position
      FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ${userId}::uuid
       FOR UPDATE OF p`.execute(trx);
  const profile = locked.rows[0];
  if (!profile || profile.deleted) return skipped('user_missing');
  if (profile.role !== 'student') return skipped('not_student');

  const sign = award.reverse ? sql`l.points < 0` : sql`l.points > 0`;
  const repeated = await sql`
    SELECT 1 FROM points_ledger l
     WHERE l.user_id = ${userId}::uuid AND l.action = ${action}
       AND l.ref_type = ${refType} AND l.ref_id = ${refId}
       AND l.created_at = ${at.toISOString()}::timestamptz AND ${sign}
     LIMIT 1`.execute(trx);
  if (repeated.rows.length > 0) return skipped('duplicate', profile.pointsTotal);

  const entries: GamificationAwardResult['entries'] = [];

  if (award.reverse) {
    const original = await sql<{ idempotencyKey: string; points: number }>`
      SELECT l.idempotency_key, l.points FROM points_ledger l
       WHERE l.user_id = ${userId}::uuid AND l.action = ${action}
         AND l.ref_type = ${refType} AND l.ref_id = ${refId} AND ${ACTIVE}
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 1`.execute(trx);
    const target = original.rows[0];
    // O total nunca fica abaixo de zero: estorna até onde ele alcança.
    const points = target ? Math.min(target.points, profile.pointsTotal) : 0;
    if (!target || points <= 0) return skipped('nothing_to_reverse', profile.pointsTotal);
    const inserted = await insertEntry(trx, {
      userId,
      action,
      points: -points,
      refType,
      refId,
      key: `${target.idempotencyKey}:reverse`,
      at,
    });
    if (!inserted) return skipped('duplicate', profile.pointsTotal);
    entries.push({ action, points: -points });
    const settled = await settleUserPoints(trx, {
      userId,
      delta: -points,
      at,
      levelBefore: profile.levelPosition,
      evaluateBadges: false,
    });
    return {
      status: 'reversed',
      reason: null,
      entries,
      points: -points,
      pointsTotal: settled.pointsTotal,
      levelUp: null,
      badgeIds: [],
    };
  }

  const table = await getGamificationActions(trx);
  const timezone = await resolveUserTimezone(trx, userId);
  const bounds = await timeBounds(trx, at, timezone);
  const rule = table[action];
  let reason: GamificationSkipReason | null = null;

  if (rule.points <= 0) {
    reason = 'zero_points';
  } else if (await limitReached(trx, userId, action, rule, { type: refType, id: refId }, bounds)) {
    reason = 'limit_reached';
  } else {
    const base = `${action}:${refType}:${refId}:${userId}${rule.period === 'day' ? `:${bounds.day}` : ''}`;
    // Chave já usada por um lançamento estornado (aula desmarcada e concluída de novo): a nova
    // leva o instante do fato, que continua o mesmo na repetição da tarefa.
    const taken = await trx
      .selectFrom('pointsLedger')
      .select('id')
      .where('idempotencyKey', '=', base)
      .executeTakeFirst();
    const key = taken ? `${base}:${at.toISOString()}` : base;
    const inserted = await insertEntry(trx, {
      userId,
      action,
      points: rule.points,
      refType,
      refId,
      key,
      at,
    });
    if (inserted) entries.push({ action, points: rule.points });
    else reason = 'duplicate';
  }

  if (action === 'lesson.completed' && table['daily.streak'].points > 0) {
    const days = await sql<{ today: number; yesterday: number }>`
      SELECT count(*) FILTER (WHERE day = ${bounds.day}::date)::int AS today,
             count(*) FILTER (WHERE day = ${bounds.day}::date - 1)::int AS yesterday
        FROM activity_days
       WHERE user_id = ${userId}::uuid AND lessons_completed > 0
         AND day IN (${bounds.day}::date, ${bounds.day}::date - 1)`.execute(trx);
    const activity = days.rows[0];
    if (
      activity &&
      activity.today > 0 &&
      activity.yesterday > 0 &&
      (await countActive(trx, userId, 'daily.streak', {
        from: bounds.dayStart,
        to: bounds.dayEnd,
      })) === 0
    ) {
      const inserted = await insertEntry(trx, {
        userId,
        action: 'daily.streak',
        points: table['daily.streak'].points,
        refType: 'activity_day',
        refId: bounds.day,
        key: `daily.streak:activity_day:${bounds.day}:${userId}:${bounds.day}`,
        at,
      });
      if (inserted) {
        entries.push({ action: 'daily.streak', points: table['daily.streak'].points });
      }
    }
  }

  const points = entries.reduce((sum, entry) => sum + entry.points, 0);
  const settled = await settleUserPoints(trx, {
    userId,
    delta: points,
    at,
    levelBefore: profile.levelPosition,
    evaluateBadges: true,
    completedCourseId:
      action === 'course.completed' && refType === 'course' ? refId.toLowerCase() : null,
  });
  const awarded = entries.length > 0;
  return {
    status: awarded ? 'awarded' : 'skipped',
    reason: awarded ? null : reason,
    entries,
    points,
    pointsTotal: settled.pointsTotal,
    levelUp: settled.levelUp,
    badgeIds: settled.badgeIds,
  };
}

/**
 * Virada da semana (`gamification.weekly`; spec 020, "Decisões da Fase 6"): numa transação, o
 * acumulado da semana de todos volta a zero. Para a tarefa atrasada não apagar o que já foi
 * ganho na semana nova, o valor gravado é a soma do extrato desde a segunda-feira 00:00 no fuso
 * da escola, que é zero quando a tarefa roda na hora. O ranking geral não muda. Idempotente.
 */
export async function closeGamificationWeek(db: Database): Promise<{ updated: number }> {
  const run = async (trx: Database): Promise<{ updated: number }> => {
    // Espera os lançamentos em andamento e segura os novos até o fim: sem isso, um lançamento
    // simultâneo poderia ficar fora da soma.
    await sql`LOCK TABLE profiles IN EXCLUSIVE MODE`.execute(trx);
    const timezone = await getSchoolTimezone(trx);
    const result = await sql`
      WITH cur AS (
        SELECT l.user_id, sum(l.points)::int AS points, max(l.created_at) AS at
          FROM points_ledger l
         WHERE l.created_at >= date_trunc('week', now() AT TIME ZONE ${timezone})
                                 AT TIME ZONE ${timezone}
         GROUP BY l.user_id)
      UPDATE profiles p
         SET points_week = COALESCE(cur.points, 0),
             points_week_at = CASE WHEN COALESCE(cur.points, 0) = 0 THEN NULL ELSE cur.at END
        FROM profiles q LEFT JOIN cur ON cur.user_id = q.user_id
       WHERE p.user_id = q.user_id
         AND (p.points_week <> COALESCE(cur.points, 0)
              OR (COALESCE(cur.points, 0) = 0 AND p.points_week_at IS NOT NULL))
      RETURNING p.user_id`.execute(trx);
    return { updated: result.rows.length };
  };
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}

export const GAMIFICATION_RELEVEL_BATCH_SIZE = 500;

/**
 * Recalcula `level_position` de todos pela tabela de níveis em vigor (`gamification.relevel`),
 * em lotes por `user_id`, sem notificar `level.up`. Idempotente: rodar de novo não muda nada.
 */
export async function relevelAllUsers(
  db: Database,
  options: { batchSize?: number } = {},
): Promise<{ scanned: number; changed: number }> {
  const size = Math.max(1, Math.floor(options.batchSize ?? GAMIFICATION_RELEVEL_BATCH_SIZE));
  const levelOf = sql`COALESCE((SELECT l.position FROM levels l
                                 WHERE l.min_points <= p.points_total
                                 ORDER BY l.min_points DESC LIMIT 1), 1)`;
  let cursor = '00000000-0000-0000-0000-000000000000';
  let scanned = 0;
  let changed = 0;
  for (;;) {
    const result = await sql<{ last: string | null; scanned: number; changed: number }>`
      WITH batch AS (
        SELECT user_id FROM profiles WHERE user_id > ${cursor}::uuid
         ORDER BY user_id LIMIT ${sql.lit(size)}),
      upd AS (
        UPDATE profiles p SET level_position = ${levelOf}
         WHERE p.user_id IN (SELECT user_id FROM batch) AND p.level_position <> ${levelOf}
        RETURNING 1)
      SELECT (SELECT user_id FROM batch ORDER BY user_id DESC LIMIT 1) AS last,
             (SELECT count(*)::int FROM batch) AS scanned,
             (SELECT count(*)::int FROM upd) AS changed`.execute(db);
    const row = result.rows[0];
    if (!row || row.last === null) break;
    scanned += row.scanned;
    changed += row.changed;
    cursor = row.last;
    if (row.scanned < size) break;
  }
  return { scanned, changed };
}
