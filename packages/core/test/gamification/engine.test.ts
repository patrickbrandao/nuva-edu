import { randomUUID } from 'node:crypto';
import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  adjustUserPoints,
  applyGamificationAward,
  awardUserBadge,
  closeDatabase,
  closeGamificationWeek,
  createAccount,
  createDatabase,
  createGamificationBadge,
  type Database,
  deleteGamificationBadge,
  type GamificationAwardAction,
  type GamificationAwardResult,
  gamificationLevelFor,
  gamificationNextLevel,
  getAllTimeRanking,
  getGamificationActionTable,
  getGamificationBadge,
  getGamificationLevels,
  getMemberAchievements,
  getMyPoints,
  getSchoolTimezone,
  getWeeklyRanking,
  isDomainError,
  listGamificationBadges,
  listMyPointsLedger,
  listUserBadges,
  loadFeaturedBadges,
  type Role,
  relevelAllUsers,
  revokeUserBadge,
  saveGamificationActionTable,
  saveGamificationLevels,
  setMyFeaturedBadges,
  updateGamificationBadge,
} from '../../src/index.ts';

// Gamificação (tarefa 911; spec 020). Banco próprio deste arquivo: os testes mexem na tabela de
// níveis, nos rankings e na virada da semana, que são da instalação inteira.
vi.setConfig({ testTimeout: 30_000 });

let testDb: TestDatabase;
let db: Database;
let admin: TestUser;
let manager: TestUser;
let timezone: string;

interface TestUser {
  id: string;
  handle: string;
  role: Role;
}

const DAY_MS = 86_400_000;
/** Meio-dia UTC de hoje: longe da virada do dia no fuso da escola. */
const BASE = new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00.000Z`).getTime();
let tick = 0;
/** Um instante único a cada chamada, `days` dias depois de hoje. */
function at(days = 0): Date {
  tick += 1;
  return new Date(BASE + days * DAY_MS + tick);
}

async function makeUser(role: Role = 'student'): Promise<TestUser> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `${role}-${randomUUID()}@example.test`,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      password: null,
      role,
      emailVerified: true,
    }),
  );
  const profile = await db
    .selectFrom('profiles')
    .select('handle')
    .where('userId', '=', id)
    .executeTakeFirstOrThrow();
  return { id, handle: profile.handle, role };
}

function award(
  user: TestUser,
  action: GamificationAwardAction,
  refId: string,
  options: { at?: Date; reverse?: boolean; refType?: string } = {},
): Promise<GamificationAwardResult> {
  return applyGamificationAward(db, {
    userId: user.id,
    action,
    refType: options.refType ?? action.split('.')[0] ?? 'ref',
    refId,
    occurredAt: (options.at ?? at()).toISOString(),
    ...(options.reverse ? { reverse: true as const } : {}),
  });
}

async function totals(user: TestUser) {
  return db
    .selectFrom('profiles')
    .select(['pointsTotal', 'pointsWeek', 'levelPosition', 'pointsTotalAt', 'pointsWeekAt'])
    .where('userId', '=', user.id)
    .executeTakeFirstOrThrow();
}

async function ledger(user: TestUser) {
  return db
    .selectFrom('pointsLedger')
    .select(['action', 'points', 'refId', 'idempotencyKey', 'note', 'createdBy'])
    .where('userId', '=', user.id)
    .orderBy('createdAt')
    .orderBy('id')
    .execute();
}

async function notifications(user: TestUser, type: string): Promise<number> {
  const result = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM jobs
     WHERE type = 'notify' AND payload->>'type' = ${type}
       AND payload->>'userId' = ${user.id}`.execute(db);
  return result.rows[0]?.count ?? 0;
}

async function badgeId(name: string): Promise<string> {
  const row = await db
    .selectFrom('badges')
    .select('id')
    .where('name', '=', name)
    .executeTakeFirstOrThrow();
  return row.id;
}

async function badgesOf(user: TestUser): Promise<string[]> {
  const rows = await db
    .selectFrom('userBadges')
    .innerJoin('badges', 'badges.id', 'userBadges.badgeId')
    .select('badges.name')
    .where('userBadges.userId', '=', user.id)
    .orderBy('badges.name')
    .execute();
  return rows.map((row) => row.name);
}

async function rejects(promise: Promise<unknown>, code: string, status: number): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(isDomainError(error), `esperava ${code}, veio ${String(error)}`).toBe(true);
  if (isDomainError(error)) {
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  }
}

async function audits(action: string, targetId: string) {
  return db
    .selectFrom('auditLog')
    .select(['actorUserId', 'actorRole', 'details', 'outcome'])
    .where('action', '=', action)
    .where('targetId', '=', targetId)
    .execute();
}

beforeAll(async () => {
  loadEnvFiles();
  testDb = await createTestDatabase();
  db = createDatabase({ connectionString: testDb.url, maxConnections: 6 });
  admin = await makeUser('admin');
  manager = await makeUser('manager');
  timezone = await getSchoolTimezone(db);
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

describe('instalação nova', () => {
  it('vem com a tabela de pontos, os níveis e as medalhas da spec 020', async () => {
    const actions = await getGamificationActionTable(db, admin.id);
    expect(actions.map((row) => [row.action, row.points, row.max])).toEqual([
      ['lesson.completed', 10, 1],
      ['course.completed', 100, 1],
      ['profile.completed', 30, 1],
      ['forum.topic.created', 5, 3],
      ['forum.post.created', 3, 10],
      ['forum.solution.accepted', 25, null],
      ['reaction.received', 1, 20],
      ['case.published', 50, 1],
      ['case.liked', 2, 30],
      ['daily.streak', 5, 1],
    ]);
    const levels = await getGamificationLevels(db, admin.id);
    expect(levels.map((level) => [level.position, level.name, level.minPoints])).toEqual([
      [1, 'Semente', 0],
      [2, 'Broto', 100],
      [3, 'Raiz', 300],
      [4, 'Tronco', 700],
      [5, 'Copa', 1500],
      [6, 'Floresta', 3000],
      [7, 'Farol', 6000],
    ]);
    const badges = await listGamificationBadges(db, admin.id);
    expect(badges.map((badge) => [badge.name, badge.ruleType]).sort()).toEqual(
      [
        ['Autor de case', 'action_count'],
        ['Destaque da equipe', 'manual'],
        ['Mil pontos', 'points'],
        ['Primeiro curso concluído', 'course_completed'],
        ['Sete dias seguidos', 'streak'],
        ['Solucionador', 'action_count'],
      ].sort(),
    );
  });

  it('nível e próximo nível são funções do total', () => {
    const levels = [
      { position: 1, name: 'A', minPoints: 0 },
      { position: 2, name: 'B', minPoints: 100 },
    ];
    expect(gamificationLevelFor(levels, 99).name).toBe('A');
    expect(gamificationLevelFor(levels, 100).name).toBe('B');
    expect(gamificationNextLevel(levels, 40)).toMatchObject({ name: 'B', pointsToGo: 60 });
    expect(gamificationNextLevel(levels, 100)).toBeNull();
    expect(gamificationLevelFor([], 10)).toMatchObject({ position: 1 });
  });
});

describe('applyGamificationAward', () => {
  it('concluir a mesma aula duas vezes pontua uma só; desmarcar gera lançamento negativo', async () => {
    const user = await makeUser();
    const lesson = randomUUID();
    const first = await award(user, 'lesson.completed', lesson);
    expect(first).toMatchObject({ status: 'awarded', points: 10, pointsTotal: 10 });
    const second = await award(user, 'lesson.completed', lesson);
    expect(second).toMatchObject({ status: 'skipped', reason: 'limit_reached', points: 0 });
    expect(await totals(user)).toMatchObject({ pointsTotal: 10, pointsWeek: 10 });

    const undone = await award(user, 'lesson.completed', lesson, { reverse: true });
    expect(undone).toMatchObject({ status: 'reversed', points: -10, pointsTotal: 0 });
    const rows = await ledger(user);
    expect(rows.map((row) => row.points)).toEqual([10, -10]);
    expect(rows[1]?.idempotencyKey).toBe(`${rows[0]?.idempotencyKey}:reverse`);
    expect(rows[0]?.idempotencyKey).toBe(`lesson.completed:lesson:${lesson}:${user.id}`);
    expect(await totals(user)).toMatchObject({ pointsTotal: 0, pointsWeek: 0 });
  });

  it('repetir a mesma tarefa não duplica lançamento; o estorno repetido também não', async () => {
    const user = await makeUser();
    const lesson = randomUUID();
    const when = at();
    await award(user, 'lesson.completed', lesson, { at: when });
    expect(await award(user, 'lesson.completed', lesson, { at: when })).toMatchObject({
      status: 'skipped',
      reason: 'duplicate',
    });
    const undo = at();
    await award(user, 'lesson.completed', lesson, { at: undo, reverse: true });
    // Concluiu de novo depois de desmarcar: volta a ter os pontos, uma vez.
    const again = at();
    expect(await award(user, 'lesson.completed', lesson, { at: again })).toMatchObject({
      status: 'awarded',
      pointsTotal: 10,
    });
    // As três tarefas antigas repetidas não mudam nada.
    for (const [time, reverse] of [
      [when, false],
      [undo, true],
      [again, false],
    ] as const) {
      expect(await award(user, 'lesson.completed', lesson, { at: time, reverse })).toMatchObject({
        status: 'skipped',
        reason: 'duplicate',
      });
    }
    expect((await ledger(user)).map((row) => row.points)).toEqual([10, -10, 10]);
    expect((await totals(user)).pointsTotal).toBe(10);
  });

  it('tarefas simultâneas do mesmo fato pontuam uma vez; aceita transação aberta', async () => {
    const user = await makeUser();
    const lesson = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => award(user, 'lesson.completed', lesson)),
    );
    expect(results.filter((result) => result.status === 'awarded')).toHaveLength(1);
    expect((await totals(user)).pointsTotal).toBe(10);
    await db
      .transaction()
      .execute(async (trx) => {
        const inside = await applyGamificationAward(trx, {
          userId: user.id,
          action: 'profile.completed',
          refType: 'profile',
          refId: user.id,
          occurredAt: at().toISOString(),
        });
        expect(inside).toMatchObject({ status: 'awarded', points: 30 });
        throw new Error('desfaz');
      })
      .catch(() => undefined);
    expect((await totals(user)).pointsTotal).toBe(10);
  });

  it('estorno de ação que não pontuou não lança nada', async () => {
    const user = await makeUser();
    expect(await award(user, 'forum.post.created', randomUUID(), { reverse: true })).toMatchObject({
      status: 'skipped',
      reason: 'nothing_to_reverse',
    });
    expect(await ledger(user)).toEqual([]);
  });

  it('a 11ª resposta do dia não pontua; no dia seguinte volta a pontuar', async () => {
    const user = await makeUser();
    const posts = Array.from({ length: 11 }, () => randomUUID());
    const results: GamificationAwardResult[] = [];
    for (const post of posts) results.push(await award(user, 'forum.post.created', post));
    expect(results.slice(0, 10).every((result) => result.status === 'awarded')).toBe(true);
    expect(results[10]).toMatchObject({ status: 'skipped', reason: 'limit_reached' });
    expect((await totals(user)).pointsTotal).toBe(30);
    // A 11ª não pontuou: apagá-la não estorna nada.
    expect(
      await award(user, 'forum.post.created', posts[10] as string, { reverse: true }),
    ).toMatchObject({ status: 'skipped', reason: 'nothing_to_reverse' });
    // Apagar uma das que pontuaram abre vaga no limite do dia.
    await award(user, 'forum.post.created', posts[0] as string, { reverse: true });
    expect(await award(user, 'forum.post.created', randomUUID())).toMatchObject({
      status: 'awarded',
    });
    expect(await award(user, 'forum.post.created', randomUUID(), { at: at(1) })).toMatchObject({
      status: 'awarded',
    });
    const keys = (await ledger(user)).map((row) => row.idempotencyKey);
    expect(keys[0]).toMatch(/^forum\.post\.created:forum:[0-9a-f-]+:[0-9a-f-]+:\d{4}-\d{2}-\d{2}$/);
  });

  it('só `student` pontua; conta inexistente e payload inválido terminam sem lançamento', async () => {
    const instructor = await makeUser('instructor');
    expect(await award(instructor, 'lesson.completed', randomUUID())).toMatchObject({
      status: 'skipped',
      reason: 'not_student',
      pointsTotal: null,
    });
    expect(await award(admin, 'forum.topic.created', randomUUID())).toMatchObject({
      reason: 'not_student',
    });
    expect(
      await award({ id: randomUUID(), handle: 'x', role: 'student' }, 'lesson.completed', 'a'),
    ).toMatchObject({ reason: 'user_missing' });
    const bad = { userId: 'x', action: 'lesson.completed', refType: 'lesson', refId: 'a' };
    expect(await applyGamificationAward(db, bad as never)).toMatchObject({
      reason: 'invalid_payload',
    });
    expect(
      await applyGamificationAward(db, {
        userId: admin.id,
        action: 'manual.adjust' as never,
        refType: 'x',
        refId: 'y',
        occurredAt: new Date().toISOString(),
      }),
    ).toMatchObject({ reason: 'invalid_payload' });
  });

  it('atingir 100 pontos muda o nível para "Broto" e notifica uma vez', async () => {
    const user = await makeUser();
    for (let index = 0; index < 9; index += 1) {
      await award(user, 'lesson.completed', randomUUID());
    }
    expect(await totals(user)).toMatchObject({ pointsTotal: 90, levelPosition: 1 });
    expect(await notifications(user, 'level.up')).toBe(0);
    const lesson = randomUUID();
    const when = at();
    const result = await award(user, 'lesson.completed', lesson, { at: when });
    expect(result.levelUp).toMatchObject({ position: 2, name: 'Broto' });
    expect(await totals(user)).toMatchObject({ pointsTotal: 100, levelPosition: 2 });
    expect(await notifications(user, 'level.up')).toBe(1);
    // Repetição da tarefa: nem lançamento, nem nível, nem notificação.
    await award(user, 'lesson.completed', lesson, { at: when });
    expect(await notifications(user, 'level.up')).toBe(1);
    // Cair e voltar: o nível acompanha; só a subida notifica.
    await award(user, 'lesson.completed', lesson, { reverse: true });
    expect(await totals(user)).toMatchObject({ pointsTotal: 90, levelPosition: 1 });
    expect(await notifications(user, 'level.up')).toBe(1);
    expect((await getMyPoints(db, user.id)).nextLevel).toMatchObject({
      name: 'Broto',
      pointsToGo: 10,
    });
  });

  it('medalha por pontos é concedida uma vez e permanece se os pontos caírem', async () => {
    const user = await makeUser();
    await adjustUserPoints(db, admin.id, user.id, { points: 1000, reason: 'Carga de teste' });
    expect(await badgesOf(user)).toEqual(['Mil pontos']);
    expect(await notifications(user, 'badge.awarded')).toBe(1);
    await adjustUserPoints(db, admin.id, user.id, { points: -600, reason: 'Correção do teste' });
    expect(await totals(user)).toMatchObject({ pointsTotal: 400, levelPosition: 3 });
    expect(await badgesOf(user)).toEqual(['Mil pontos']);
    await adjustUserPoints(db, admin.id, user.id, { points: 700, reason: 'Sobe de novo' });
    expect(await badgesOf(user)).toEqual(['Mil pontos']);
    expect(await notifications(user, 'badge.awarded')).toBe(1);
  });

  it('medalhas por curso concluído, por contagem de ações e por sequência de estudo', async () => {
    const user = await makeUser();
    const course = randomUUID();
    const done = await award(user, 'course.completed', course);
    expect(done).toMatchObject({ status: 'awarded', points: 100 });
    expect(done.badgeIds).toEqual([await badgeId('Primeiro curso concluído')]);
    expect(await award(user, 'course.completed', course)).toMatchObject({
      reason: 'limit_reached',
      badgeIds: [],
    });

    for (let index = 0; index < 9; index += 1) {
      await award(user, 'forum.solution.accepted', randomUUID());
    }
    expect(await badgesOf(user)).not.toContain('Solucionador');
    const tenth = await award(user, 'forum.solution.accepted', randomUUID());
    expect(tenth.badgeIds).toEqual([await badgeId('Solucionador')]);

    // Sete dias de estudo seguidos, terminando hoje.
    await sql`
      INSERT INTO activity_days (user_id, day, lessons_completed)
      SELECT ${user.id}::uuid,
             (${new Date(BASE).toISOString()}::timestamptz AT TIME ZONE ${timezone})::date - n, 1
        FROM generate_series(0, 6) AS n`.execute(db);
    const lesson = await award(user, 'lesson.completed', randomUUID());
    expect(lesson.entries).toEqual([
      { action: 'lesson.completed', points: 10 },
      { action: 'daily.streak', points: 5 },
    ]);
    expect(lesson.badgeIds).toEqual([await badgeId('Sete dias seguidos')]);
    // Segunda aula do dia: a sequência já foi lançada hoje.
    expect((await award(user, 'lesson.completed', randomUUID())).entries).toEqual([
      { action: 'lesson.completed', points: 10 },
    ]);
    expect(await badgesOf(user)).toEqual([
      'Primeiro curso concluído',
      'Sete dias seguidos',
      'Solucionador',
    ]);
  });

  it('sem aula na véspera não há `daily.streak`', async () => {
    const user = await makeUser();
    await sql`
      INSERT INTO activity_days (user_id, day, lessons_completed)
      VALUES (${user.id}::uuid,
              (${new Date(BASE).toISOString()}::timestamptz AT TIME ZONE ${timezone})::date, 1)`.execute(
      db,
    );
    expect((await award(user, 'lesson.completed', randomUUID())).entries).toEqual([
      { action: 'lesson.completed', points: 10 },
    ]);
  });

  it('o estorno não leva o total abaixo de zero', async () => {
    const user = await makeUser();
    const lesson = randomUUID();
    await award(user, 'lesson.completed', lesson);
    await adjustUserPoints(db, admin.id, user.id, { points: -4, reason: 'Ajuste do teste' });
    expect(await award(user, 'lesson.completed', lesson, { reverse: true })).toMatchObject({
      status: 'reversed',
      points: -6,
      pointsTotal: 0,
    });
  });
});

describe('semana e rankings', () => {
  it('lançamento de semana passada entra no total, não na semana; a virada zera só a semana', async () => {
    const old = await makeUser();
    const current = await makeUser();
    expect(await award(old, 'course.completed', randomUUID(), { at: at(-10) })).toMatchObject({
      status: 'awarded',
    });
    expect(await totals(old)).toMatchObject({ pointsTotal: 100, pointsWeek: 0 });
    await award(current, 'lesson.completed', randomUUID());
    // Sobra da semana anterior, como estaria antes da tarefa `gamification.weekly`.
    await sql`UPDATE profiles SET points_week = 80, points_week_at = now() - interval '8 days'
               WHERE user_id = ${old.id}`.execute(db);

    const closed = await closeGamificationWeek(db);
    expect(closed.updated).toBeGreaterThanOrEqual(1);
    expect(await totals(old)).toMatchObject({
      pointsTotal: 100,
      pointsWeek: 0,
      pointsWeekAt: null,
    });
    // Quem já pontuou na semana nova não perde o que ganhou (tarefa atrasada).
    expect(await totals(current)).toMatchObject({ pointsTotal: 10, pointsWeek: 10 });
    expect((await closeGamificationWeek(db)).updated).toBe(0);

    const weekly = await getWeeklyRanking(db, old.id);
    expect(weekly.items.map((item) => item.userId)).not.toContain(old.id);
    expect(weekly.me).toBeNull();
    const allTime = await getAllTimeRanking(db, old.id);
    expect(allTime.items.map((item) => item.userId)).toContain(old.id);
    expect(allTime.me).toMatchObject({ userId: old.id, points: 100 });
  });

  it('ordena por pontos e por quem chegou primeiro; equipe, suspensos e ocultos ficam fora', async () => {
    await sql`UPDATE profiles SET points_week = 0, points_week_at = NULL`.execute(db);
    const [first, second, third, hidden, suspended] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const staff = await makeUser('instructor');
    // `second` chega a 20 depois de `first`; `third` fica com 10.
    await award(first as TestUser, 'lesson.completed', randomUUID());
    await award(first as TestUser, 'lesson.completed', randomUUID());
    await award(second as TestUser, 'lesson.completed', randomUUID());
    await award(second as TestUser, 'lesson.completed', randomUUID());
    await award(third as TestUser, 'lesson.completed', randomUUID());
    for (const user of [hidden, suspended] as TestUser[]) {
      for (let index = 0; index < 3; index += 1) {
        await award(user, 'lesson.completed', randomUUID());
      }
    }
    await award(staff, 'lesson.completed', randomUUID());
    await sql`UPDATE profiles SET directory_visible = false WHERE user_id = ${(hidden as TestUser).id}`.execute(
      db,
    );
    await sql`
      UPDATE users SET suspended_kind = 'posting', suspended_at = now(), suspended_reason = 'Teste'
       WHERE id = ${(suspended as TestUser).id}`.execute(db);

    const weekly = await getWeeklyRanking(db, (third as TestUser).id);
    expect(weekly.items.map((item) => item.userId)).toEqual([
      (first as TestUser).id,
      (second as TestUser).id,
      (third as TestUser).id,
    ]);
    expect(weekly.items[0]).toMatchObject({
      position: 1,
      handle: (first as TestUser).handle,
      points: 20,
      levelPosition: 1,
      levelName: 'Semente',
    });
    expect(weekly.me).toMatchObject({ position: 3, points: 10 });

    // Fora das posições listadas, a própria posição continua vindo.
    const short = await getWeeklyRanking(db, (third as TestUser).id, { limit: 2 });
    expect(short.items).toHaveLength(2);
    expect(short.me).toMatchObject({ position: 3, userId: (third as TestUser).id });

    // Oculto do diretório: fora da lista, mas vê a própria posição (à frente dos de 20).
    const own = await getWeeklyRanking(db, (hidden as TestUser).id);
    expect(own.items.map((item) => item.userId)).not.toContain((hidden as TestUser).id);
    expect(own.me).toMatchObject({ position: 1, points: 30 });
    // Suspenso e equipe não concorrem.
    expect((await getWeeklyRanking(db, (suspended as TestUser).id)).me).toBeNull();
    expect((await getWeeklyRanking(db, staff.id)).me).toBeNull();
    expect((await getAllTimeRanking(db, admin.id)).me).toBeNull();

    const allTime = await getAllTimeRanking(db, (first as TestUser).id);
    const ids = allTime.items.map((item) => item.userId);
    expect(ids).not.toContain(staff.id);
    expect(ids).not.toContain((hidden as TestUser).id);
    expect(ids).not.toContain((suspended as TestUser).id);
    expect(ids.indexOf((first as TestUser).id)).toBeLessThan(ids.indexOf((second as TestUser).id));
    await rejects(getWeeklyRanking(db, admin.id, { limit: 101 }), 'validation_failed', 400);
  });
});

describe('leituras do aluno', () => {
  it('o extrato é só do dono, paginado; terceiros veem total, nível e medalhas', async () => {
    const user = await makeUser();
    const other = await makeUser();
    // O extrato ordena por `created_at`, que nos lançamentos automáticos é o `occurredAt` e no
    // ajuste manual é o `now()` do banco. As aulas ficam no passado do relógio real (e não em
    // `at()`, que antes do meio-dia UTC está no futuro) para o ajuste ser sempre o mais recente.
    const past = Date.now() - 60_000;
    for (let index = 0; index < 5; index += 1) {
      await award(user, 'lesson.completed', randomUUID(), { at: new Date(past + index) });
    }
    await adjustUserPoints(db, admin.id, user.id, { points: 7, reason: 'Bônus do teste' });
    const page = await listMyPointsLedger(db, user.id, { limit: 4 });
    expect(page.items).toHaveLength(4);
    expect(page.items[0]).toMatchObject({
      action: 'manual.adjust',
      points: 7,
      note: 'Bônus do teste',
    });
    expect(page.items[0]).not.toHaveProperty('createdBy');
    const rest = await listMyPointsLedger(db, user.id, { limit: 4, cursor: page.nextCursor });
    expect(rest.items).toHaveLength(2);
    expect(rest.nextCursor).toBeNull();
    expect((await listMyPointsLedger(db, other.id)).items).toEqual([]);
    await rejects(listMyPointsLedger(db, user.id, { cursor: 'x' }), 'validation_failed', 400);

    const seen = await getMemberAchievements(db, other.id, user.handle);
    expect(seen).toMatchObject({ userId: user.id, pointsTotal: 57, level: { name: 'Semente' } });
    expect(seen).not.toHaveProperty('ledger');
    await rejects(getMemberAchievements(db, other.id, 'nao-existe-aqui'), 'not_found', 404);
    await sql`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES (${user.id}, ${other.id})`.execute(
      db,
    );
    await rejects(getMemberAchievements(db, other.id, user.handle), 'not_found', 404);
  });

  it('medalhas em destaque: até 3, só as próprias', async () => {
    const user = await makeUser();
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const badge = await createGamificationBadge(db, admin.id, {
        name: `Destaque ${index} ${randomUUID().slice(0, 6)}`,
        icon: 'star',
        color: 'blue',
        ruleType: 'manual',
      });
      await awardUserBadge(db, manager.id, user.id, badge.id);
      ids.push(badge.id);
    }
    const foreign = await createGamificationBadge(db, admin.id, {
      name: `Alheia ${randomUUID().slice(0, 6)}`,
      icon: 'star',
      color: 'blue',
      ruleType: 'manual',
    });
    await rejects(setMyFeaturedBadges(db, user.id, ids), 'validation_failed', 400);
    await rejects(setMyFeaturedBadges(db, user.id, [ids[0], ids[0]]), 'validation_failed', 400);
    await rejects(setMyFeaturedBadges(db, user.id, 'x'), 'validation_failed', 400);
    await rejects(setMyFeaturedBadges(db, user.id, [foreign.id]), 'badge_not_owned', 422);
    const set = await setMyFeaturedBadges(db, user.id, ids.slice(0, 3));
    expect(
      set
        .filter((badge) => badge.featured)
        .map((badge) => badge.badgeId)
        .sort(),
    ).toEqual(ids.slice(0, 3).sort());
    const replaced = await setMyFeaturedBadges(db, user.id, [ids[3] as string]);
    expect(replaced.filter((badge) => badge.featured).map((badge) => badge.badgeId)).toEqual([
      ids[3],
    ]);
    const featured = await loadFeaturedBadges(db, [user.id, manager.id, 'x']);
    expect(featured.get(user.id)).toEqual([
      expect.objectContaining({ badgeId: ids[3], icon: 'star', color: 'blue' }),
    ]);
    expect(featured.has(manager.id)).toBe(false);
    expect((await getMyPoints(db, user.id)).badges).toHaveLength(4);
    expect(await setMyFeaturedBadges(db, user.id, [])).toSatisfy((list: { featured: boolean }[]) =>
      list.every((badge) => !badge.featured),
    );
  });
});

describe('equipe', () => {
  it('ajuste manual: só admin, com justificativa, auditado; `manager` recebe recusa', async () => {
    const user = await makeUser();
    await rejects(
      adjustUserPoints(db, manager.id, user.id, { points: 10, reason: 'Sem permissão' }),
      'permission_denied',
      403,
    );
    await rejects(
      adjustUserPoints(db, randomUUID(), user.id, { points: 10, reason: 'Sem conta' }),
      'unauthenticated',
      401,
    );
    await rejects(
      adjustUserPoints(db, admin.id, user.id, { points: 10, reason: 'abc' }),
      'validation_failed',
      400,
    );
    await rejects(
      adjustUserPoints(db, admin.id, user.id, { points: 0, reason: 'Zero não vale' }),
      'validation_failed',
      400,
    );
    await rejects(
      adjustUserPoints(db, admin.id, user.id, { points: -1, reason: 'Abaixo de zero' }),
      'points_total_negative',
      422,
    );
    await rejects(
      adjustUserPoints(db, admin.id, manager.id, { points: 5, reason: 'Equipe não pontua' }),
      'gamification_target_not_student',
      422,
    );
    await rejects(
      adjustUserPoints(db, admin.id, randomUUID(), { points: 5, reason: 'Ninguém aqui' }),
      'not_found',
      404,
    );
    expect(await ledger(user)).toEqual([]);

    const result = await adjustUserPoints(
      db,
      admin.id,
      user.id,
      { points: 120, reason: '  Campanha de boas-vindas  ' },
      { origin: 'mcp' },
    );
    expect(result).toMatchObject({ points: 120, pointsTotal: 120, level: { name: 'Broto' } });
    expect(await ledger(user)).toEqual([
      expect.objectContaining({
        action: 'manual.adjust',
        points: 120,
        note: 'Campanha de boas-vindas',
        createdBy: admin.id,
        refId: null,
      }),
    ]);
    expect(await notifications(user, 'level.up')).toBe(1);
    const down = await adjustUserPoints(db, admin.id, user.id, {
      points: -50,
      reason: 'Rebaixa sem avisar',
    });
    expect(down.level.name).toBe('Semente');
    expect(await notifications(user, 'level.up')).toBe(1);
    const log = await audits('gamification.points_adjusted', user.id);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ actorUserId: admin.id, actorRole: 'admin', outcome: 'ok' });
    expect(log.map((entry) => entry.details)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          points: 120,
          reason: 'Campanha de boas-vindas',
          pointsBefore: 0,
          pointsAfter: 120,
        }),
      ]),
    );
  });

  it('tabela de pontos: só diferenças em `settings`, vale para as ações futuras', async () => {
    const user = await makeUser();
    await award(user, 'forum.topic.created', randomUUID());
    await rejects(getGamificationActionTable(db, manager.id), 'permission_denied', 403);
    await rejects(saveGamificationActionTable(db, manager.id, {}), 'permission_denied', 403);
    await rejects(
      saveGamificationActionTable(db, admin.id, { 'lesson.completed': { max: 2 } }),
      'validation_failed',
      400,
    );
    const table = await saveGamificationActionTable(db, admin.id, {
      'forum.topic.created': { points: 8, max: 1 },
      'lesson.completed': { points: 10 },
    });
    expect(table.find((row) => row.action === 'forum.topic.created')).toMatchObject({
      points: 8,
      max: 1,
      defaultPoints: 5,
      defaultMax: 3,
    });
    const stored = await db
      .selectFrom('settings')
      .select('value')
      .where('key', '=', 'gamification.actions')
      .executeTakeFirstOrThrow();
    expect(stored.value).toEqual({ 'forum.topic.created': { points: 8, max: 1 } });
    // O lançamento antigo fica como está; o limite novo (1 por dia) já foi atingido por ele.
    expect(await award(user, 'forum.topic.created', randomUUID())).toMatchObject({
      reason: 'limit_reached',
    });
    expect(await award(user, 'forum.topic.created', randomUUID(), { at: at(1) })).toMatchObject({
      status: 'awarded',
      points: 8,
    });
    expect((await ledger(user)).map((row) => row.points)).toEqual([5, 8]);
    // Ação com 0 ponto não lança nada.
    await saveGamificationActionTable(db, admin.id, { 'reaction.received': { points: 0 } });
    expect(await award(user, 'reaction.received', randomUUID())).toMatchObject({
      reason: 'zero_points',
    });
    await saveGamificationActionTable(db, admin.id, {});
    expect(
      await db
        .selectFrom('auditLog')
        .select('id')
        .where('action', '=', 'gamification.actions_updated')
        .execute(),
    ).toHaveLength(3);
  });

  it('medalhas: criar, editar, desativar e apagar', async () => {
    const base = { name: `Medalha ${randomUUID().slice(0, 6)}`, icon: 'gem', color: 'mint' };
    await rejects(
      createGamificationBadge(db, manager.id, { ...base, ruleType: 'manual' }),
      'permission_denied',
      403,
    );
    await rejects(
      createGamificationBadge(db, admin.id, { ...base, icon: 'unicorn', ruleType: 'manual' }),
      'badge_icon_invalid',
      422,
    );
    await rejects(
      createGamificationBadge(db, admin.id, { ...base, color: 'pink', ruleType: 'manual' }),
      'badge_color_invalid',
      422,
    );
    for (const invalid of [
      { ...base, name: '', ruleType: 'manual' },
      { ...base, ruleType: 'sorte' },
      { ...base, ruleType: 'points', ruleParams: { points: 0 } },
      { ...base, ruleType: 'streak', ruleParams: {} },
      { ...base, ruleType: 'action_count', ruleParams: { action: 'manual.adjust', count: 2 } },
      { ...base, ruleType: 'course_completed', ruleParams: { courseId: randomUUID() } },
      { ...base, ruleType: 'manual', ruleParams: [] },
      { ...base, ruleType: 'manual', description: 'x'.repeat(501) },
    ]) {
      await rejects(
        createGamificationBadge(db, admin.id, invalid as never),
        'validation_failed',
        400,
      );
    }

    const badge = await createGamificationBadge(db, admin.id, {
      ...base,
      description: 'Chegou a 40 pontos.',
      ruleType: 'points',
      ruleParams: { points: 40, sobra: true },
    });
    expect(badge).toMatchObject({
      ruleType: 'points',
      ruleParams: { points: 40 },
      active: true,
      awardedCount: 0,
    });
    expect(await getGamificationBadge(db, manager.id, badge.id)).toMatchObject({ id: badge.id });
    await rejects(getGamificationBadge(db, admin.id, randomUUID()), 'not_found', 404);
    await rejects(listGamificationBadges(db, (await makeUser()).id), 'permission_denied', 403);

    const user = await makeUser();
    await adjustUserPoints(db, admin.id, user.id, { points: 40, reason: 'Ganha a medalha' });
    expect(await badgesOf(user)).toContain(base.name);

    const edited = await updateGamificationBadge(db, admin.id, badge.id, {
      name: `${base.name} II`,
      icon: 'crown',
      ruleParams: { points: 45 },
      active: false,
    });
    expect(edited).toMatchObject({
      name: `${base.name} II`,
      icon: 'crown',
      color: 'mint',
      ruleParams: { points: 45 },
      active: false,
      awardedCount: 1,
    });
    await rejects(
      updateGamificationBadge(db, admin.id, badge.id, { color: 'pink' }),
      'badge_color_invalid',
      422,
    );
    await rejects(
      updateGamificationBadge(db, admin.id, badge.id, { name: ' ' }),
      'validation_failed',
      400,
    );
    expect(await updateGamificationBadge(db, admin.id, badge.id, {})).toMatchObject({
      name: `${base.name} II`,
    });
    // Desativada: quem tem continua com ela; quem chega aos pontos depois não recebe.
    expect(await badgesOf(user)).toContain(`${base.name} II`);
    const late = await makeUser();
    await adjustUserPoints(db, admin.id, late.id, { points: 60, reason: 'Medalha desativada' });
    expect(await badgesOf(late)).toEqual([]);
    expect(
      (await listGamificationBadges(db, admin.id, { active: false })).map((b) => b.id),
    ).toEqual([badge.id]);

    await rejects(deleteGamificationBadge(db, admin.id, badge.id), 'badge_in_use', 409);
    const unused = await createGamificationBadge(db, admin.id, {
      name: `Sem uso ${randomUUID().slice(0, 6)}`,
      icon: 'flag',
      color: 'red',
      ruleType: 'streak',
      ruleParams: { days: 3 },
    });
    await deleteGamificationBadge(db, admin.id, unused.id);
    await rejects(getGamificationBadge(db, admin.id, unused.id), 'not_found', 404);
    for (const action of ['badge_created', 'badge_updated']) {
      expect(await audits(`gamification.${action}`, badge.id)).toHaveLength(1);
    }
    expect(await audits('gamification.badge_deleted', unused.id)).toHaveLength(1);
  });

  it('conceder e retirar medalha manual; o instrutor só alcança aluno dos próprios cursos', async () => {
    const manual = await badgeId('Destaque da equipe');
    const automatic = await badgeId('Mil pontos');
    const instructor = await makeUser('instructor');
    const mine = await makeUser();
    const stranger = await makeUser();
    const course = await db
      .insertInto('courses')
      .values({
        slug: `curso-${randomUUID().slice(0, 13)}`,
        title: 'Curso do instrutor',
        accessMode: 'paid',
        priceCents: 9900,
        ownerId: instructor.id,
        status: 'published',
        publishedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`
      INSERT INTO entitlements (user_id, product_type, product_id, source, source_id, granted_reason)
      VALUES (${mine.id}, 'course', ${course.id}, 'grant', ${admin.id}, 'teste')`.execute(db);

    await rejects(awardUserBadge(db, mine.id, stranger.id, manual), 'permission_denied', 403);
    await rejects(awardUserBadge(db, instructor.id, stranger.id, manual), 'not_found', 404);
    await rejects(listUserBadges(db, instructor.id, stranger.id), 'not_found', 404);
    await rejects(awardUserBadge(db, manager.id, randomUUID(), manual), 'not_found', 404);
    await rejects(awardUserBadge(db, manager.id, mine.id, randomUUID()), 'not_found', 404);
    await rejects(awardUserBadge(db, manager.id, mine.id, automatic), 'badge_not_manual', 422);
    await rejects(
      awardUserBadge(db, manager.id, instructor.id, manual),
      'gamification_target_not_student',
      422,
    );
    await rejects(
      awardUserBadge(db, manager.id, mine.id, manual, { note: 'x'.repeat(501) }),
      'validation_failed',
      400,
    );

    const given = await awardUserBadge(db, instructor.id, mine.id, manual, {
      note: ' Ótima participação ',
    });
    expect(given).toMatchObject({
      created: true,
      badge: { badgeId: manual, awardedBy: instructor.id, note: 'Ótima participação' },
    });
    expect(await awardUserBadge(db, manager.id, mine.id, manual)).toMatchObject({
      created: false,
      badge: { awardedBy: instructor.id },
    });
    expect(await notifications(mine, 'badge.awarded')).toBe(1);
    expect(await audits('gamification.badge_awarded', mine.id)).toEqual([
      expect.objectContaining({
        actorUserId: instructor.id,
        actorRole: 'instructor',
        details: expect.objectContaining({ badgeId: manual, note: 'Ótima participação' }),
      }),
    ]);
    expect(await listUserBadges(db, instructor.id, mine.id)).toHaveLength(1);
    expect(await awardUserBadge(db, manager.id, stranger.id, manual)).toMatchObject({
      created: true,
    });

    // Medalha desativada não é mais concedida.
    const off = await createGamificationBadge(db, admin.id, {
      name: `Desligada ${randomUUID().slice(0, 6)}`,
      icon: 'star',
      color: 'accent',
      ruleType: 'manual',
      active: false,
    });
    await rejects(awardUserBadge(db, manager.id, mine.id, off.id), 'badge_inactive', 422);

    // Retirar: só manual, só de quem tem.
    await adjustUserPoints(db, admin.id, mine.id, { points: 1000, reason: 'Medalha automática' });
    await rejects(revokeUserBadge(db, manager.id, mine.id, automatic), 'badge_not_manual', 422);
    await rejects(revokeUserBadge(db, instructor.id, stranger.id, manual), 'not_found', 404);
    await rejects(revokeUserBadge(db, manager.id, mine.id, off.id), 'not_found', 404);
    await revokeUserBadge(db, instructor.id, mine.id, manual);
    expect(await badgesOf(mine)).toEqual(['Mil pontos']);
    expect(await audits('gamification.badge_revoked', mine.id)).toHaveLength(1);
    await rejects(revokeUserBadge(db, manager.id, mine.id, manual), 'not_found', 404);
  });

  it('níveis: validação, troca da tabela, `gamification.relevel` e recálculo sem notificar', async () => {
    const user = await makeUser();
    await adjustUserPoints(db, admin.id, user.id, { points: 60, reason: 'Para o recálculo' });
    expect((await totals(user)).levelPosition).toBe(1);
    const before = await getGamificationLevels(db, admin.id);
    await rejects(getGamificationLevels(db, manager.id), 'permission_denied', 403);
    await rejects(saveGamificationLevels(db, manager.id, before), 'permission_denied', 403);
    for (const invalid of [
      [],
      'x',
      [{ name: 'A', minPoints: 5 }],
      [
        { name: 'A', minPoints: 0 },
        { name: 'B', minPoints: 0 },
      ],
      [
        { name: 'A', minPoints: 0 },
        { name: '', minPoints: 10 },
      ],
      [{ name: 'A', minPoints: 0 }, null],
      Array.from({ length: 21 }, (_, index) => ({ name: `N${index}`, minPoints: index })),
    ]) {
      await rejects(saveGamificationLevels(db, admin.id, invalid), 'validation_failed', 400);
    }
    expect(await getGamificationLevels(db, admin.id)).toEqual(before);

    const jobsBefore = await db
      .selectFrom('jobs')
      .select('id')
      .where('type', '=', 'gamification.relevel')
      .execute();
    const saved = await saveGamificationLevels(db, admin.id, [
      { name: ' Início ', minPoints: 0 },
      { name: 'Meio', minPoints: 50 },
      { name: 'Topo', minPoints: 5000 },
    ]);
    expect(saved).toEqual([
      { position: 1, name: 'Início', minPoints: 0 },
      { position: 2, name: 'Meio', minPoints: 50 },
      { position: 3, name: 'Topo', minPoints: 5000 },
    ]);
    const jobsAfter = await db
      .selectFrom('jobs')
      .select('id')
      .where('type', '=', 'gamification.relevel')
      .execute();
    expect(jobsAfter).toHaveLength(jobsBefore.length + 1);
    // Até a tarefa rodar, o nível guardado é o antigo.
    expect((await totals(user)).levelPosition).toBe(1);
    const notified = await notifications(user, 'level.up');
    const first = await relevelAllUsers(db, { batchSize: 7 });
    expect(first.scanned).toBeGreaterThan(7);
    expect(first.changed).toBeGreaterThanOrEqual(1);
    expect((await totals(user)).levelPosition).toBe(2);
    expect(await notifications(user, 'level.up')).toBe(notified);
    expect((await relevelAllUsers(db)).changed).toBe(0);
    expect((await getMyPoints(db, user.id)).level).toMatchObject({ position: 2, name: 'Meio' });
    expect(
      await db
        .selectFrom('auditLog')
        .select('id')
        .where('action', '=', 'gamification.levels_updated')
        .execute(),
    ).toHaveLength(1);

    await saveGamificationLevels(db, admin.id, before);
    await relevelAllUsers(db);
    expect((await totals(user)).levelPosition).toBe(1);
  });
});

describe('consistência', () => {
  it('o total recalculado a partir do extrato é igual ao guardado, para todos', async () => {
    const result = await sql<{ userId: string; pointsTotal: number; sum: number }>`
      SELECT p.user_id, p.points_total,
             COALESCE((SELECT sum(l.points) FROM points_ledger l WHERE l.user_id = p.user_id), 0)::int
               AS sum
        FROM profiles p
       WHERE p.points_total <> COALESCE(
               (SELECT sum(l.points) FROM points_ledger l WHERE l.user_id = p.user_id), 0)`.execute(
      db,
    );
    expect(result.rows).toEqual([]);
    const any = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM points_ledger`.execute(db);
    expect(any.rows[0]?.count).toBeGreaterThan(50);
    // O nível guardado é o da tabela para o total.
    const levels = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM profiles p
       WHERE p.level_position <> COALESCE((SELECT l.position FROM levels l
                                             WHERE l.min_points <= p.points_total
                                             ORDER BY l.min_points DESC LIMIT 1), 1)`.execute(db);
    expect(levels.rows[0]?.count).toBe(0);
  });
});
