import { randomUUID } from 'node:crypto';
import {
  type Database,
  getJobCounts,
  type JobOf,
  type JobType,
  openTicket,
  PENDING_HANDLER_JOB_TYPES,
  type Role,
  readMyTicket,
  recurringKey,
  replyToMyTicket,
  TICKET_AUTOCLOSE_SETTING_KEY,
  updateTicket,
} from '@nuva-edu/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers } from '../../src/handlers.ts';
import { createScheduler, dueWindow, RECURRING_JOBS } from '../../src/scheduler.ts';
import { TICKET_RECURRING_JOBS } from '../../src/tickets/autoclose.ts';
import { createWorker } from '../../src/worker.ts';
import {
  captureLogger,
  clearJobs,
  handlerDependencies,
  memoryMailer,
  openDatabase,
  testDatabaseUrl,
  waitFor,
} from '../helpers.ts';

let db: Database;
let manager: { id: string };
const signal = new AbortController().signal;
const DONE = 'Chamados resolvidos fechados automaticamente';
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

async function user(role: Role = 'student') {
  return db
    .insertInto('users')
    .values({
      name: 'Pessoa de teste',
      email: `ticket-${randomUUID()}@escola.test`,
      role,
      emailVerifiedAt: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Chamado `resolved` pela equipe, com `resolved_at` recuado `ago` milissegundos. */
async function resolvedTicket(userId: string, ago: number) {
  const ticket = await openTicket(db, userId, {
    kind: 'question',
    subject: `Dúvida ${randomUUID()}`,
    bodyMd: 'Como faço para começar?',
  });
  await updateTicket(db, manager.id, ticket.id, { status: 'resolved' });
  await db
    .updateTable('tickets')
    .set({ resolvedAt: new Date(Date.now() - ago) })
    .where('id', '=', ticket.id)
    .execute();
  return ticket;
}

async function status(userId: string, ticketId: string) {
  return (await readMyTicket(db, userId, ticketId)).status;
}

/** Tarefas `notify` do aviso de fechamento (`status: closed`) de um chamado. */
async function closedNotices(ticketId: string) {
  const rows = await db.selectFrom('jobs').selectAll().where('type', '=', 'notify').execute();
  return (rows as unknown as JobOf<'notify'>[]).filter(
    ({ payload }) =>
      payload.type === 'ticket.status_changed' &&
      payload.targetId === ticketId &&
      (payload.data as { status?: string } | undefined)?.status === 'closed',
  );
}

async function closeAudits(ticketId: string) {
  const rows = await db
    .selectFrom('auditLog')
    .select(['actorUserId', 'origin', 'details'])
    .where('action', '=', 'ticket.set_status')
    .where('targetId', '=', ticketId)
    .execute();
  return rows.filter(({ details }) => (details as { to?: string } | null)?.to === 'closed');
}

function job<T extends JobType>(type: T, payload: JobOf<T>['payload']): JobOf<T> {
  return { id: randomUUID(), type, payload, attempts: 1, maxAttempts: 5 } as JobOf<T>;
}

function setup() {
  const { logger, lines } = captureLogger();
  const mailer = memoryMailer();
  const handlers = createHandlers(handlerDependencies(db, logger, { mailer }));
  const autoclose = handlers['ticket.autoclose'];
  if (!autoclose) throw new Error('Manipulador ticket.autoclose não registrado.');
  const run = (context = { signal }) => autoclose(job('ticket.autoclose', {}), context);
  return { handlers, lines, mailer, run };
}

beforeAll(async () => {
  db = openDatabase();
  manager = await user('manager');
});

afterAll(() => db.destroy());

beforeEach(async () => {
  await clearJobs(db);
  // Cada teste parte sem chamado vencido de outro teste.
  await db
    .updateTable('tickets')
    .set({ status: 'closed', closedAt: new Date() })
    .where('status', '=', 'resolved')
    .execute();
});

afterEach(async () => {
  await db.deleteFrom('settings').where('key', '=', TICKET_AUTOCLOSE_SETTING_KEY).execute();
});

describe('manipulador ticket.autoclose', () => {
  it('está registrado, embora o núcleo ainda o liste como pendente', () => {
    expect(PENDING_HANDLER_JOB_TYPES).toContain('ticket.autoclose');
    expect(setup().handlers['ticket.autoclose']).toBeTypeOf('function');
  });

  it('fecha só o resolved vencido; o recente e o reaberto pela resposta ficam', async () => {
    const student = await user();
    const expired = await resolvedTicket(student.id, 8 * DAY);
    const recent = await resolvedTicket(student.id, 3 * DAY);
    const answered = await resolvedTicket(student.id, 6 * DAY);
    // A resposta dentro do prazo reabre; mesmo recuada depois, não é `resolved` e não fecha.
    await replyToMyTicket(db, student.id, answered.id, { bodyMd: 'Voltou a acontecer.' });
    expect(await readMyTicket(db, student.id, answered.id)).toMatchObject({
      status: 'open',
      resolvedAt: null,
    });

    const { lines, run } = setup();
    await run();

    expect(await status(student.id, expired.id)).toBe('closed');
    expect((await readMyTicket(db, student.id, expired.id)).closedAt).not.toBeNull();
    expect(await status(student.id, recent.id)).toBe('resolved');
    expect(await status(student.id, answered.id)).toBe('open');
    expect(lines.find((line) => line.msg === DONE)).toMatchObject({ closed: 1, days: 7 });
    expect(await closeAudits(expired.id)).toEqual([
      expect.objectContaining({
        origin: 'worker',
        actorUserId: null,
        details: expect.objectContaining({ from: 'resolved', to: 'closed', automatic: true }),
      }),
    ]);
    // Chamado fechado não aceita resposta (spec 023, "Casos de erro").
    await expect(
      replyToMyTicket(db, student.id, expired.id, { bodyMd: 'Ainda preciso de ajuda.' }),
    ).rejects.toMatchObject({ code: 'ticket_closed' });
  });

  it('não fecha antes do prazo: sete dias contados de resolved_at', async () => {
    const student = await user();
    const almost = await resolvedTicket(student.id, 7 * DAY - 5 * MINUTE);
    const due = await resolvedTicket(student.id, 7 * DAY + 5 * MINUTE);
    const { run } = setup();
    await run();
    expect(await status(student.id, almost.id)).toBe('resolved');
    expect(await status(student.id, due.id)).toBe('closed');
  });

  it('usa o prazo de settings (tickets.autoclose_days)', async () => {
    const student = await user();
    const ticket = await resolvedTicket(student.id, 3 * DAY);
    const { lines, run } = setup();
    await run();
    expect(await status(student.id, ticket.id)).toBe('resolved');

    await db
      .insertInto('settings')
      .values({ key: TICKET_AUTOCLOSE_SETTING_KEY, value: JSON.stringify(2) })
      .execute();
    await run();
    expect(await status(student.id, ticket.id)).toBe('closed');
    expect(lines.filter((line) => line.msg === DONE).at(-1)).toMatchObject({ closed: 1, days: 2 });
  });

  it('repetir a tarefa não fecha de novo nem duplica auditoria e aviso', async () => {
    const student = await user();
    const follower = await user();
    const ticket = await resolvedTicket(student.id, 10 * DAY);
    await db
      .insertInto('ticketFollowers')
      .values({ ticketId: ticket.id, userId: follower.id })
      .execute();

    const { handlers, lines, mailer, run } = setup();
    await run();
    await run();

    expect(lines.filter((line) => line.msg === DONE).map((line) => line.closed)).toEqual([1, 0]);
    expect(await closeAudits(ticket.id)).toHaveLength(1);
    // Um aviso para quem abriu e um para quem acompanha.
    const notices = await closedNotices(ticket.id);
    expect(notices.map((notice) => notice.payload.userId).sort()).toEqual(
      [student.id, follower.id].sort(),
    );

    // A entrega segue pelo `notify`: sino e e-mail (categoria `support`, não desligável).
    for (const notice of notices) {
      await handlers.notify?.(notice, { signal });
      await handlers.notify?.(notice, { signal });
    }
    const bell = await db
      .selectFrom('notifications')
      .select(['type', 'count'])
      .where('userId', '=', student.id)
      .where('type', '=', 'ticket.status_changed')
      .where('targetId', '=', ticket.id)
      .execute();
    expect(bell.length).toBeGreaterThan(0);
    const outbox = await db
      .selectFrom('emailOutbox')
      .select('id')
      .where('userId', 'in', [student.id, follower.id])
      .orderBy('id')
      .execute();
    expect(outbox.length).toBeGreaterThan(0);
    for (const { id } of outbox) {
      await handlers['email.send'](job('email.send', { outboxId: id }), { signal });
    }
    expect(mailer.sent).toHaveLength(outbox.length);
    expect(mailer.sent[0]?.subject).toContain('chamado');
  });

  it('encerramento do worker: não fecha nada e devolve a tarefa à fila', async () => {
    const student = await user();
    const ticket = await resolvedTicket(student.id, 9 * DAY);
    const stopping = new AbortController();
    stopping.abort(new Error('encerrando'));
    const { run } = setup();
    await expect(run({ signal: stopping.signal })).rejects.toThrow('encerrando');
    expect(await status(student.id, ticket.id)).toBe('resolved');
    await run();
    expect(await status(student.id, ticket.id)).toBe('closed');
  });
});

describe('recorrente ticket.autoclose', () => {
  const at = (iso: string) => () => new Date(iso);

  it('é diária às 04:00 do fuso da escola e está entre as recorrentes do worker', () => {
    expect(TICKET_RECURRING_JOBS).toEqual([
      { type: 'ticket.autoclose', schedule: { kind: 'daily', hour: 4, minute: 0 }, payload: {} },
    ]);
    expect(RECURRING_JOBS).toEqual(expect.arrayContaining([...TICKET_RECURRING_JOBS]));
    const schedule = TICKET_RECURRING_JOBS[0]?.schedule;
    if (!schedule) throw new Error('Recorrente ausente.');
    // 04:00 em São Paulo são 07:00 UTC.
    expect(dueWindow(schedule, new Date('2026-11-24T06:59:59Z'), 'America/Sao_Paulo')).toBeNull();
    expect(dueWindow(schedule, new Date('2026-11-24T07:00:00Z'), 'America/Sao_Paulo')).toBe(
      '2026-11-24',
    );
  });

  it('não entra antes das 04:00 e entra uma única vez por dia, com 5 tentativas', async () => {
    const logger = captureLogger().logger;
    const early = createScheduler({
      db,
      logger,
      jobs: TICKET_RECURRING_JOBS,
      now: at('2026-11-24T06:30:00Z'),
    });
    expect(await early.runOnce()).toEqual([]);

    const scheduler = createScheduler({
      db,
      logger,
      jobs: TICKET_RECURRING_JOBS,
      now: at('2026-11-24T07:01:00Z'),
    });
    const [created, ...others] = await scheduler.runOnce();
    expect(others).toEqual([]);
    expect(created).toMatchObject({
      type: 'ticket.autoclose',
      maxAttempts: 5,
      uniqueKey: recurringKey('ticket.autoclose', '2026-11-24'),
    });
    expect(await scheduler.runOnce()).toEqual([]);

    // No dia seguinte, janela nova.
    const next = createScheduler({
      db,
      logger,
      jobs: TICKET_RECURRING_JOBS,
      now: at('2026-11-25T08:00:00Z'),
    });
    expect((await next.runOnce()).map((entry) => entry.uniqueKey)).toEqual([
      recurringKey('ticket.autoclose', '2026-11-25'),
    ]);
  });

  it('agendada, roda no worker, fecha o vencido e não volta na mesma janela', async () => {
    const student = await user();
    const expired = await resolvedTicket(student.id, 8 * DAY);
    const recent = await resolvedTicket(student.id, 2 * DAY);
    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const scheduler = createScheduler({
      db,
      logger,
      jobs: TICKET_RECURRING_JOBS,
      now: at('2026-11-24T12:00:00Z'),
      intervalMs: 20,
    });
    const worker = createWorker({
      db,
      databaseUrl: testDatabaseUrl(),
      logger,
      // Só a recorrente: os avisos `notify` ficam na fila, conferidos no teste do manipulador.
      handlers: { ...handlers, notify: async () => {} },
      concurrency: 2,
      sweepIntervalMs: 50,
    });
    await worker.start();
    await scheduler.start();
    try {
      await waitFor(async () => lines.some((line) => line.msg === DONE));
      await waitFor(async () => (await getJobCounts(db)).queued === 0);
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      await scheduler.stop();
      await worker.stop({ timeoutMs: 1_000 });
    }
    const runs = lines.filter((line) => line.msg === DONE);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ closed: 1, unique_key: 'ticket.autoclose:2026-11-24' });
    expect(await status(student.id, expired.id)).toBe('closed');
    expect(await status(student.id, recent.id)).toBe('resolved');
    expect(await getJobCounts(db)).toMatchObject({ queued: 0, running: 0, failed: 0 });
  });
});
