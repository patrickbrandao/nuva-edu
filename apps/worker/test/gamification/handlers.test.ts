import { randomUUID } from 'node:crypto';
import {
  createAccount,
  type Database,
  enqueueGamificationAward,
  enqueueGamificationRelevel,
  GAMIFICATION_WEEKLY_HOUR,
  GAMIFICATION_WEEKLY_WEEKDAY,
  type GamificationAwardJobPayload,
  gamificationWeeklyKey,
  gamificationWeekStart,
  getJobCounts,
  type JobOf,
  type JobPayloads,
  type JobType,
  type Role,
  saveLessonProgress,
} from '@nuva-edu/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createGamificationHandlers,
  GAMIFICATION_RECURRING_JOBS,
} from '../../src/gamification/handlers.ts';
import { createHandlers } from '../../src/handlers.ts';
import { createScheduler, dueWindow, RECURRING_JOBS } from '../../src/scheduler.ts';
import { createWorker } from '../../src/worker.ts';
import {
  captureLogger,
  clearJobs,
  getJob,
  handlerDependencies,
  openDatabase,
  testDatabaseUrl,
  waitFor,
} from '../helpers.ts';

// Gamificação no worker (tarefa 917; specs 020 e 005): os três manipuladores com banco, a ordem
// das tarefas do mesmo objeto e a recorrente da virada da semana.
vi.setConfig({ testTimeout: 30_000 });

let db: Database;
let other: Database;
const signal = new AbortController().signal;
const AWARDED = 'Pontos da gamificação processados';
const WEEK_CLOSED = 'Semana da gamificação virada';
const RELEVELED = 'Níveis da gamificação recalculados';
const ZONE = 'America/Sao_Paulo';

interface TestUser {
  id: string;
  role: Role;
}

async function makeUser(role: Role = 'student'): Promise<TestUser> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `pontos-${randomUUID()}@example.test`,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      password: null,
      role,
      emailVerified: true,
    }),
  );
  return { id, role };
}

/** Curso aberto e publicado, com uma aula. */
async function openLesson(): Promise<string> {
  const course = await db
    .insertInto('courses')
    .values({
      slug: `curso-${randomUUID().slice(0, 13)}`,
      title: `Curso ${randomUUID().slice(0, 6)}`,
      accessMode: 'open',
      priceCents: null,
      status: 'published',
      publishedAt: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const module = await db
    .insertInto('modules')
    .values({ courseId: course.id, title: 'Módulo 1', position: 0 })
    .returning('id')
    .executeTakeFirstOrThrow();
  // Duas aulas: concluir a primeira não conclui o curso.
  const lessons: string[] = [];
  for (const position of [0, 1]) {
    const lesson = await db
      .insertInto('lessons')
      .values({
        moduleId: module.id,
        title: `Aula ${position + 1}`,
        videoUrl: 'https://youtu.be/abc12345678',
        videoProvider: 'youtube',
        durationSeconds: 600,
        status: 'published',
        position,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    lessons.push(lesson.id);
  }
  return lessons[0] as string;
}

async function totals(user: TestUser) {
  return db
    .selectFrom('profiles')
    .select(['pointsTotal', 'pointsWeek', 'levelPosition'])
    .where('userId', '=', user.id)
    .executeTakeFirstOrThrow();
}

async function ledger(user: TestUser) {
  return db
    .selectFrom('pointsLedger')
    .select(['action', 'points', 'refId'])
    .where('userId', '=', user.id)
    .orderBy('createdAt')
    .orderBy('id')
    .execute();
}

async function notifyJobs(user: TestUser, type: string) {
  const rows = await db.selectFrom('jobs').selectAll().where('type', '=', 'notify').execute();
  return (rows as unknown as JobOf<'notify'>[]).filter(
    ({ payload }) => payload.type === type && payload.userId === user.id,
  );
}

function fakeJob<T extends JobType>(type: T, payload: JobPayloads[T]): JobOf<T> {
  return {
    id: randomUUID(),
    type,
    payload,
    attempts: 1,
    maxAttempts: 5,
    uniqueKey: null,
  } as JobOf<T>;
}

function lessonPayload(
  user: TestUser,
  refId: string,
  extra: Partial<GamificationAwardJobPayload> = {},
): GamificationAwardJobPayload {
  return {
    userId: user.id,
    action: 'lesson.completed',
    refType: 'lesson',
    refId,
    occurredAt: new Date().toISOString(),
    ...extra,
  };
}

function setup(orderWaitMs?: number) {
  const { logger, lines } = captureLogger();
  const handlers = createGamificationHandlers(
    db,
    logger,
    orderWaitMs === undefined ? {} : { orderWaitMs },
  );
  const results = () => lines.filter((line) => line.msg === AWARDED);
  return { handlers, lines, logger, results };
}

beforeAll(() => {
  db = openDatabase();
  other = openDatabase();
});

afterAll(async () => {
  await db.destroy();
  await other.destroy();
});

beforeEach(async () => {
  await clearJobs(db);
});

describe('registro', () => {
  it('os três manipuladores estão no worker', () => {
    const { logger } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    expect(handlers['gamification.award']).toBeTypeOf('function');
    expect(handlers['gamification.weekly']).toBeTypeOf('function');
    expect(handlers['gamification.relevel']).toBeTypeOf('function');
  });
});

describe('gamification.award', () => {
  it('concede, não duplica na repetição e estorna', async () => {
    const student = await makeUser();
    const lessonId = randomUUID();
    const { handlers, results } = setup();
    const award = fakeJob('gamification.award', lessonPayload(student, lessonId));

    await handlers['gamification.award'](award, { signal });
    expect(await ledger(student)).toEqual([
      { action: 'lesson.completed', points: 10, refId: lessonId },
    ]);
    expect(await totals(student)).toMatchObject({ pointsTotal: 10, levelPosition: 1 });
    expect(results().at(-1)).toMatchObject({
      job_id: award.id,
      action: 'lesson.completed',
      reverse: false,
      status: 'awarded',
      reason: null,
      points: 10,
    });

    // A mesma tarefa de novo (nova tentativa, worker morto): termina sem erro e sem lançamento.
    await handlers['gamification.award'](award, { signal });
    expect(await ledger(student)).toHaveLength(1);
    expect((await totals(student)).pointsTotal).toBe(10);
    expect(results().at(-1)).toMatchObject({ status: 'skipped', reason: 'duplicate', points: 0 });

    const reverse = fakeJob(
      'gamification.award',
      lessonPayload(student, lessonId, { reverse: true }),
    );
    await handlers['gamification.award'](reverse, { signal });
    expect((await ledger(student)).map((entry) => entry.points)).toEqual([10, -10]);
    expect((await totals(student)).pointsTotal).toBe(0);
    expect(results().at(-1)).toMatchObject({ reverse: true, status: 'reversed', points: -10 });

    // O estorno repetido também não duplica.
    await handlers['gamification.award'](reverse, { signal });
    expect(await ledger(student)).toHaveLength(2);
    expect((await totals(student)).pointsTotal).toBe(0);
  });

  it('subir de nível enfileira level.up uma vez', async () => {
    const student = await makeUser();
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 95 })
      .where('userId', '=', student.id)
      .execute();
    const { handlers, results } = setup();
    const award = fakeJob('gamification.award', lessonPayload(student, randomUUID()));
    await handlers['gamification.award'](award, { signal });
    await handlers['gamification.award'](award, { signal });
    expect(await totals(student)).toMatchObject({ pointsTotal: 105, levelPosition: 2 });
    expect(results()[0]).toMatchObject({ status: 'awarded', level_up: 2 });
    expect(await notifyJobs(student, 'level.up')).toHaveLength(1);
  });

  it('o que não pontua termina sem erro: equipe, conta inexistente e payload inválido', async () => {
    const instructor = await makeUser('instructor');
    const { handlers, results } = setup();
    const run = (payload: GamificationAwardJobPayload) =>
      handlers['gamification.award'](fakeJob('gamification.award', payload), { signal });

    await run(lessonPayload(instructor, randomUUID()));
    expect(results().at(-1)).toMatchObject({ status: 'skipped', reason: 'not_student' });
    await run(lessonPayload({ id: randomUUID(), role: 'student' }, randomUUID()));
    expect(results().at(-1)).toMatchObject({ status: 'skipped', reason: 'user_missing' });
    await run({ userId: instructor.id } as GamificationAwardJobPayload);
    expect(results().at(-1)).toMatchObject({ status: 'skipped', reason: 'invalid_payload' });
    expect(await ledger(instructor)).toEqual([]);
  });

  it('tarefa cancelada não aplica nada', async () => {
    const student = await makeUser();
    const { handlers } = setup();
    const aborted = AbortSignal.abort(new Error('encerrando'));
    await expect(
      handlers['gamification.award'](
        fakeJob('gamification.award', lessonPayload(student, randomUUID())),
        { signal: aborted },
      ),
    ).rejects.toThrow('encerrando');
    expect(await ledger(student)).toEqual([]);
  });

  it('o estorno espera o lançamento anterior do mesmo objeto', async () => {
    const student = await makeUser();
    const refId = randomUUID();
    const input = {
      userId: student.id,
      action: 'lesson.completed' as const,
      refType: 'lesson',
      refId,
    };
    const award = await enqueueGamificationAward(db, input);
    const reverse = await enqueueGamificationAward(db, { ...input, reverse: true });
    // Outro objeto do mesmo usuário não entra na ordem.
    const unrelated = await enqueueGamificationAward(db, { ...input, refId: randomUUID() });

    // Sem espera: o estorno devolve a vez (erro comum, segue as tentativas) e nada é gravado.
    const impatient = setup(0);
    await expect(impatient.handlers['gamification.award'](reverse, { signal })).rejects.toThrow(
      'tarefa anterior do mesmo objeto ainda pendente',
    );
    expect(await ledger(student)).toEqual([]);

    const { handlers, results } = setup(10_000);
    await handlers['gamification.award'](unrelated, { signal });
    expect((await totals(student)).pointsTotal).toBe(10);

    // O estorno chega primeiro (dois workers) e fica à espera; o lançamento conclui depois.
    const pending = handlers['gamification.award'](reverse, { signal });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(results().some((line) => line.job_id === reverse.id)).toBe(false);
    await handlers['gamification.award'](award, { signal });
    await db
      .updateTable('jobs')
      .set({ status: 'done', finishedAt: new Date() })
      .where('id', '=', award.id)
      .execute();
    await pending;

    expect(results().find((line) => line.job_id === reverse.id)).toMatchObject({
      status: 'reversed',
      points: -10,
    });
    expect((await ledger(student)).filter((entry) => entry.refId === refId)).toEqual([
      { action: 'lesson.completed', points: 10, refId },
      { action: 'lesson.completed', points: -10, refId },
    ]);
    expect((await totals(student)).pointsTotal).toBe(10);
  });

  it('a anterior que falhou de vez não segura a seguinte', async () => {
    const student = await makeUser();
    const input = {
      userId: student.id,
      action: 'lesson.completed' as const,
      refType: 'lesson',
      refId: randomUUID(),
    };
    const award = await enqueueGamificationAward(db, input);
    const reverse = await enqueueGamificationAward(db, { ...input, reverse: true });
    await db
      .updateTable('jobs')
      .set({ status: 'failed', finishedAt: new Date() })
      .where('id', '=', award.id)
      .execute();
    const { handlers, results } = setup(0);
    await handlers['gamification.award'](reverse, { signal });
    expect(results().at(-1)).toMatchObject({ status: 'skipped', reason: 'nothing_to_reverse' });
  });

  it('aula concluída vira lançamento, nível e notificação em até 5 s, sem duplicar (RNF-01)', async () => {
    const student = await makeUser();
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 95 })
      .where('userId', '=', student.id)
      .execute();
    const lessonId = await openLesson();
    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const workers = [db, other].map((connection) =>
      createWorker({
        db: connection,
        databaseUrl: testDatabaseUrl(),
        logger,
        handlers,
        concurrency: 2,
        sweepIntervalMs: 50,
      }),
    );
    for (const worker of workers) await worker.start();
    let elapsed = Number.POSITIVE_INFINITY;
    try {
      const started = performance.now();
      await saveLessonProgress(db, student, lessonId, { completed: true, completedVia: 'manual' });
      await waitFor(async () => {
        const notified = await db
          .selectFrom('notifications')
          .select('id')
          .where('userId', '=', student.id)
          .where('type', '=', 'level.up')
          .executeTakeFirst();
        return notified !== undefined;
      }, 5_000);
      elapsed = performance.now() - started;

      // A mesma tarefa de novo, com os dois workers no ar.
      const original = await db
        .selectFrom('jobs')
        .select('payload')
        .where('type', '=', 'gamification.award')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('jobs')
        .values({ type: 'gamification.award', payload: JSON.stringify(original.payload) })
        .execute();
      await waitFor(async () => {
        const counts = await getJobCounts(db);
        return counts.queued === 0 && counts.running === 0;
      });
    } finally {
      for (const worker of workers) await worker.stop({ timeoutMs: 1_000 });
    }

    expect(elapsed).toBeLessThan(5_000);
    expect(await ledger(student)).toEqual([
      { action: 'lesson.completed', points: 10, refId: lessonId },
    ]);
    expect(await totals(student)).toMatchObject({ pointsTotal: 105, levelPosition: 2 });
    const awards = lines.filter((line) => line.msg === AWARDED);
    expect(awards.map((line) => line.status).sort()).toEqual(['awarded', 'skipped']);
    const levelUps = await db
      .selectFrom('notifications')
      .select('id')
      .where('userId', '=', student.id)
      .where('type', '=', 'level.up')
      .execute();
    expect(levelUps).toHaveLength(1);
    expect(await getJobCounts(db)).toMatchObject({ queued: 0, running: 0, failed: 0 });
  });
});

describe('gamification.weekly', () => {
  const at = (iso: string) => () => new Date(iso);

  it('zera a sobra da semana anterior e mantém o que já foi ganho na semana nova', async () => {
    const stale = await makeUser();
    const active = await makeUser();
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 50, pointsWeek: 50, pointsWeekAt: new Date() })
      .where('userId', '=', stale.id)
      .execute();
    const { handlers, lines } = setup();
    await handlers['gamification.award'](
      fakeJob('gamification.award', lessonPayload(active, randomUUID())),
      { signal },
    );
    expect((await totals(active)).pointsWeek).toBe(10);

    const weekly = fakeJob('gamification.weekly', {});
    await handlers['gamification.weekly'](weekly, { signal });
    expect(await totals(stale)).toMatchObject({ pointsTotal: 50, pointsWeek: 0 });
    expect(await totals(active)).toMatchObject({ pointsTotal: 10, pointsWeek: 10 });
    expect(lines.find((line) => line.msg === WEEK_CLOSED)).toMatchObject({ job_id: weekly.id });

    // Repetir não muda nada.
    await handlers['gamification.weekly'](weekly, { signal });
    expect(await totals(active)).toMatchObject({ pointsTotal: 10, pointsWeek: 10 });
    expect(lines.filter((line) => line.msg === WEEK_CLOSED).at(-1)).toMatchObject({ updated: 0 });
  });

  it('é recorrente na segunda-feira 00:00 do fuso da escola', () => {
    expect(GAMIFICATION_RECURRING_JOBS).toEqual([
      {
        type: 'gamification.weekly',
        schedule: {
          kind: 'weekly',
          weekday: GAMIFICATION_WEEKLY_WEEKDAY,
          hour: GAMIFICATION_WEEKLY_HOUR,
          minute: 0,
        },
        payload: {},
      },
    ]);
    expect(GAMIFICATION_RECURRING_JOBS[0]?.schedule).toMatchObject({ weekday: 1, hour: 0 });
    expect(RECURRING_JOBS).toEqual(expect.arrayContaining([...GAMIFICATION_RECURRING_JOBS]));
    const schedule = GAMIFICATION_RECURRING_JOBS[0]?.schedule;
    if (!schedule) throw new Error('Recorrente gamification.weekly ausente.');
    // 2026-11-23 é segunda-feira; 00:00 em São Paulo é 03:00 UTC.
    const monday = new Date('2026-11-23T03:00:00Z');
    expect(dueWindow(schedule, new Date('2026-11-23T02:59:00Z'), ZONE)).toBeNull();
    expect(dueWindow(schedule, monday, ZONE)).toBe('2026-11-23');
    expect(dueWindow(schedule, new Date('2026-11-24T03:00:00Z'), ZONE)).toBeNull();
    // A janela é a segunda-feira da semana do ranking, a mesma do núcleo.
    expect(dueWindow(schedule, monday, ZONE)).toBe(gamificationWeekStart(monday, ZONE));
    // Em outro fuso a virada acompanha a meia-noite local.
    expect(dueWindow(schedule, new Date('2026-11-22T15:00:00Z'), 'Asia/Tokyo')).toBe('2026-11-23');
  });

  it('dois workers enfileiram a virada uma vez por semana', async () => {
    const { logger } = captureLogger();
    const scheduler = (connection: Database, iso: string) =>
      createScheduler({
        db: connection,
        logger,
        jobs: GAMIFICATION_RECURRING_JOBS,
        sweeps: [],
        now: at(iso),
      });
    const created = await Promise.all([
      scheduler(db, '2026-11-23T03:00:00Z').runOnce(),
      scheduler(other, '2026-11-23T03:00:30Z').runOnce(),
    ]);
    expect(created.flat().map((job) => job.uniqueKey)).toEqual([
      gamificationWeeklyKey('2026-11-23'),
    ]);
    expect(created.flat()[0]).toMatchObject({ type: 'gamification.weekly', maxAttempts: 5 });
    // Mais tarde no mesmo dia e no resto da semana: nada novo.
    expect(await scheduler(db, '2026-11-23T20:00:00Z').runOnce()).toEqual([]);
    expect(await scheduler(db, '2026-11-26T12:00:00Z').runOnce()).toEqual([]);
    // Na segunda seguinte, a janela nova.
    expect(
      (await scheduler(other, '2026-11-30T03:00:00Z').runOnce()).map((job) => job.uniqueKey),
    ).toEqual([gamificationWeeklyKey('2026-11-30')]);
  });

  it('agendada, roda uma vez com dois workers no ar', async () => {
    const stale = await makeUser();
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 30, pointsWeek: 30, pointsWeekAt: new Date() })
      .where('userId', '=', stale.id)
      .execute();
    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const pairs = [db, other].map((connection) => ({
      scheduler: createScheduler({
        db: connection,
        logger,
        jobs: GAMIFICATION_RECURRING_JOBS,
        sweeps: [],
        now: at('2026-11-23T03:00:00Z'),
        intervalMs: 20,
      }),
      worker: createWorker({
        db: connection,
        databaseUrl: testDatabaseUrl(),
        logger,
        handlers,
        concurrency: 2,
        sweepIntervalMs: 50,
      }),
    }));
    for (const { worker } of pairs) await worker.start();
    await Promise.all(pairs.map(({ scheduler }) => scheduler.start()));
    try {
      await waitFor(async () => lines.some((line) => line.msg === WEEK_CLOSED));
      await waitFor(async () => (await getJobCounts(db)).queued === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      for (const { scheduler, worker } of pairs) {
        await scheduler.stop();
        await worker.stop({ timeoutMs: 1_000 });
      }
    }
    const runs = lines.filter((line) => line.msg === WEEK_CLOSED);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ unique_key: 'gamification.weekly:2026-11-23' });
    expect((await totals(stale)).pointsWeek).toBe(0);
    expect(await getJobCounts(db)).toMatchObject({ queued: 0, running: 0, failed: 0 });
  });
});

describe('gamification.relevel', () => {
  it('recalcula o nível de todos pela tabela em vigor, sem notificar', async () => {
    const low = await makeUser();
    const high = await makeUser();
    // Como ficariam depois de a tabela de níveis mudar: nível gravado fora do lugar.
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 0, levelPosition: 2 })
      .where('userId', '=', low.id)
      .execute();
    await db
      .updateTable('profiles')
      .set({ pointsTotal: 150, levelPosition: 1 })
      .where('userId', '=', high.id)
      .execute();

    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const queued = await enqueueGamificationRelevel(db);
    const worker = createWorker({
      db,
      databaseUrl: testDatabaseUrl(),
      logger,
      handlers,
      concurrency: 2,
      sweepIntervalMs: 50,
    });
    await worker.start();
    try {
      await waitFor(async () => (await getJob(db, queued.id)).status === 'done');
    } finally {
      await worker.stop({ timeoutMs: 1_000 });
    }
    expect((await totals(low)).levelPosition).toBe(1);
    expect((await totals(high)).levelPosition).toBe(2);
    const first = lines.find((line) => line.msg === RELEVELED);
    expect(first).toMatchObject({ job_id: queued.id });
    expect(first?.changed).toBeGreaterThanOrEqual(2);
    expect(await notifyJobs(high, 'level.up')).toEqual([]);

    // De novo: nada a mudar.
    const direct = createGamificationHandlers(db, logger);
    await direct['gamification.relevel'](fakeJob('gamification.relevel', {}), { signal });
    expect(lines.filter((line) => line.msg === RELEVELED).at(-1)).toMatchObject({ changed: 0 });
  });
});
