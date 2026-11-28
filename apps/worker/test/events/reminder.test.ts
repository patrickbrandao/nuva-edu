import { randomUUID } from 'node:crypto';
import {
  type CatalogRequest,
  cancelEvent,
  createCourse,
  createEvent,
  createLesson,
  createModule,
  type Database,
  deleteEvent,
  EVENT_REMINDER_LEAD_MS,
  eventReminderKey,
  getJobCounts,
  grantEntitlement,
  type JobOf,
  type JobType,
  publishCourse,
  type Role,
  updateEvent,
} from '@nuva-edu/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHandlers } from '../../src/handlers.ts';
import { createWorker } from '../../src/worker.ts';
import {
  captureLogger,
  clearJobs,
  getJob,
  handlerDependencies,
  memoryMailer,
  openDatabase,
  testDatabaseUrl,
  waitFor,
} from '../helpers.ts';

let db: Database;
let admin: { id: string };
let adminRequest: CatalogRequest;
const signal = new AbortController().signal;
const DONE = 'Lembrete de evento processado';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STREAM = 'https://meet.example.test/sala-secreta';

async function user(role: Role = 'student') {
  return db
    .insertInto('users')
    .values({
      name: 'Pessoa de teste',
      email: `event-${randomUUID()}@escola.test`,
      role,
      emailVerifiedAt: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

async function paidCourse() {
  const course = await createCourse(db, adminRequest, {
    title: `Curso ${randomUUID()}`,
    accessMode: 'paid',
    priceCents: 500,
  });
  const module = await createModule(db, adminRequest, course.id, { title: 'Módulo' });
  await createLesson(db, adminRequest, module.id, {
    title: 'Aula',
    videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
    status: 'published',
  });
  await publishCourse(db, adminRequest, course.id);
  return course;
}

async function grant(userId: string, courseId: string) {
  const { entitlement } = await db.transaction().execute((trx) =>
    grantEntitlement(trx, {
      userId,
      productType: 'course',
      productId: courseId,
      source: 'grant',
      sourceId: admin.id,
      grantedReason: 'Teste de lembrete',
      notify: false,
    }),
  );
  return entitlement;
}

/** Evento restrito a quem tem o curso, começando daqui a `startsInMs`. */
async function restrictedEvent(courseId: string, startsInMs: number) {
  const startsAt = new Date(Date.now() + startsInMs);
  const [event] = await createEvent(db, admin.id, {
    title: 'Live de abertura',
    descriptionMd: 'Encontro **ao vivo** com a turma.',
    kind: 'live',
    startsAt,
    endsAt: new Date(startsAt.getTime() + HOUR),
    streamUrl: STREAM,
    audience: 'product',
    products: [{ productType: 'course', productId: courseId }],
  });
  if (!event) throw new Error('Evento não criado.');
  return event;
}

/** Lembretes do evento na fila, do mais cedo ao mais tarde. */
async function reminderJobs(eventId: string) {
  const rows = await db
    .selectFrom('jobs')
    .selectAll()
    .where('type', '=', 'event.reminder')
    .orderBy('runAt')
    .execute();
  return (rows as unknown as JobOf<'event.reminder'>[]).filter(
    ({ payload }) => payload.eventId === eventId,
  );
}

/** Avisos `notify` do lembrete do evento. */
async function reminderNotices(eventId: string) {
  const rows = await db.selectFrom('jobs').selectAll().where('type', '=', 'notify').execute();
  return (rows as unknown as JobOf<'notify'>[]).filter(
    ({ payload }) => payload.type === 'event.reminder' && payload.targetId === eventId,
  );
}

function job<T extends JobType>(type: T, payload: JobOf<T>['payload']): JobOf<T> {
  return { id: randomUUID(), type, payload, attempts: 1, maxAttempts: 3 } as JobOf<T>;
}

function setup() {
  const { logger, lines } = captureLogger();
  const mailer = memoryMailer();
  const handlers = createHandlers(handlerDependencies(db, logger, { mailer }));
  const reminder = handlers['event.reminder'];
  if (!reminder) throw new Error('Manipulador event.reminder não registrado.');
  const run = (entry: JobOf<'event.reminder'>, context = { signal }) => reminder(entry, context);
  const outcomes = () => lines.filter((line) => line.msg === DONE);
  return { handlers, lines, mailer, run, outcomes };
}

beforeAll(async () => {
  db = openDatabase();
  admin = await user('admin');
  adminRequest = { actor: { id: admin.id, role: 'admin' }, context: { ip: '127.0.0.1' } };
});

afterAll(() => db.destroy());

beforeEach(async () => {
  await clearJobs(db);
});

describe('manipulador event.reminder', () => {
  it('está registrado em createHandlers', () => {
    expect(setup().handlers['event.reminder']).toBeTypeOf('function');
  });

  it('avisa só o público atual, com sino e e-mail, sem expor o link da transmissão', async () => {
    const holder = await user();
    const lost = await user();
    const outsider = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const lostGrant = await grant(lost.id, course.id);
    const event = await restrictedEvent(course.id, 3 * HOUR);

    // O núcleo agendou o lembrete para 30 minutos antes do início.
    const [queued, ...others] = await reminderJobs(event.id);
    expect(others).toEqual([]);
    if (!queued) throw new Error('Lembrete não agendado.');
    expect(queued).toMatchObject({
      status: 'queued',
      maxAttempts: 3,
      uniqueKey: eventReminderKey(event.id, event.startsAt),
    });
    expect(queued.runAt.getTime()).toBe(event.startsAt.getTime() - EVENT_REMINDER_LEAD_MS);

    // Quem perdeu o acesso depois do agendamento não é lembrado.
    await db
      .updateTable('entitlements')
      .set({ revokedAt: new Date(), revokeReason: 'manual' })
      .where('id', '=', lostGrant.id)
      .execute();

    const { handlers, lines, mailer, run, outcomes } = setup();
    await run(queued);
    expect(outcomes()).toEqual([
      expect.objectContaining({ event_id: event.id, skipped: null, unique_key: queued.uniqueKey }),
    ]);

    const notices = await reminderNotices(event.id);
    const recipients = notices.map((notice) => notice.payload.userId);
    expect(recipients).toContain(holder.id);
    expect(recipients).not.toContain(lost.id);
    expect(recipients).not.toContain(outsider.id);
    expect(new Set(recipients).size).toBe(recipients.length);
    expect(outcomes()[0]?.notified).toBe(recipients.length);

    // A entrega segue pelo `notify`: sino e e-mail (categoria `events`, ligada por padrão).
    const notice = notices.find(({ payload }) => payload.userId === holder.id);
    if (!notice) throw new Error('Aviso do titular ausente.');
    await handlers.notify?.(notice, { signal });
    await handlers.notify?.(notice, { signal });
    const bell = await db
      .selectFrom('notifications')
      .select(['type', 'count'])
      .where('userId', '=', holder.id)
      .where('type', '=', 'event.reminder')
      .where('targetId', '=', event.id)
      .execute();
    expect(bell).toEqual([{ type: 'event.reminder', count: 1 }]);
    const outbox = await db
      .selectFrom('emailOutbox')
      .select('id')
      .where('userId', '=', holder.id)
      .execute();
    expect(outbox).toHaveLength(1);
    for (const { id } of outbox) {
      await handlers['email.send'](job('email.send', { outboxId: id }), { signal });
    }
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.subject).toContain('Lembrete de evento');
    expect(JSON.stringify(mailer.sent)).toContain('Live de abertura');

    // O link só sai pela rota de entrada, dentro da janela: nem aviso, nem e-mail, nem log.
    const leaked = JSON.stringify([notices.map(({ payload }) => payload), mailer.sent, lines]);
    expect(leaked).not.toContain('sala-secreta');
    for (const student of [lost, outsider]) {
      expect(
        await db
          .selectFrom('notifications')
          .select('id')
          .where('userId', '=', student.id)
          .where('targetId', '=', event.id)
          .where('type', '=', 'event.reminder')
          .execute(),
      ).toEqual([]);
    }
  });

  it('repetir a tarefa não avisa de novo', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const event = await restrictedEvent(course.id, 2 * HOUR);
    const [queued] = await reminderJobs(event.id);
    if (!queued) throw new Error('Lembrete não agendado.');

    const { run, outcomes } = setup();
    await run(queued);
    const first = await reminderNotices(event.id);
    expect(first.map(({ payload }) => payload.userId)).toContain(holder.id);

    // Nova tentativa (worker morto depois do envio) e tarefa repetida com outro id.
    await run(queued);
    await run(job('event.reminder', queued.payload));
    expect(await reminderNotices(event.id)).toHaveLength(first.length);
    expect(outcomes().map((line) => line.skipped)).toEqual([null, 'already_sent', 'already_sent']);
    expect(outcomes().map((line) => line.notified)).toEqual([first.length, 0, 0]);
  });

  it('horário alterado: o lembrete antigo sai da fila e, se rodar, não avisa; o novo avisa', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const event = await restrictedEvent(course.id, 3 * HOUR);
    const [old] = await reminderJobs(event.id);
    if (!old) throw new Error('Lembrete não agendado.');

    const startsAt = new Date(Date.now() + 5 * HOUR);
    const moved = await updateEvent(db, admin.id, event.id, {
      startsAt,
      endsAt: new Date(startsAt.getTime() + HOUR),
    });
    const [rescheduled, ...others] = await reminderJobs(event.id);
    expect(others).toEqual([]);
    if (!rescheduled) throw new Error('Lembrete não refeito.');
    expect(rescheduled.uniqueKey).toBe(eventReminderKey(event.id, moved.startsAt));
    expect(rescheduled.runAt.getTime()).toBe(startsAt.getTime() - EVENT_REMINDER_LEAD_MS);

    // Tarefa do horário antigo já reservada por um worker quando o horário mudou.
    const { run, outcomes } = setup();
    await run(old);
    expect(outcomes().at(-1)).toMatchObject({ notified: 0, skipped: 'rescheduled' });
    expect(await reminderNotices(event.id)).toEqual([]);

    await run(rescheduled);
    expect(outcomes().at(-1)).toMatchObject({ skipped: null });
    const notices = await reminderNotices(event.id);
    expect(notices.map(({ payload }) => payload.userId)).toContain(holder.id);
    expect(notices.every(({ payload }) => payload.data?.startsAt === startsAt.toISOString())).toBe(
      true,
    );
  });

  it('evento cancelado ou apagado não lembra', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const canceled = await restrictedEvent(course.id, 2 * HOUR);
    const removed = await restrictedEvent(course.id, 4 * HOUR);
    const [canceledJob] = await reminderJobs(canceled.id);
    const [removedJob] = await reminderJobs(removed.id);
    if (!canceledJob || !removedJob) throw new Error('Lembrete não agendado.');

    await cancelEvent(db, admin.id, canceled.id);
    await deleteEvent(db, admin.id, removed.id);
    expect(await reminderJobs(canceled.id)).toEqual([]);
    expect(await reminderJobs(removed.id)).toEqual([]);

    // Mesmo que a tarefa já estivesse reservada, o manipulador descarta sem erro.
    const { run, outcomes } = setup();
    await run(canceledJob);
    await run(removedJob);
    expect(outcomes().map((line) => line.skipped)).toEqual(['event_canceled', 'event_not_found']);
    expect(await reminderNotices(canceled.id)).toEqual([]);
    expect(await reminderNotices(removed.id)).toEqual([]);
  });

  it('atraso: lembrete que chega depois do início não sai', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const event = await restrictedEvent(course.id, 2 * HOUR);
    const startsAt = new Date(Date.now() - 5 * MINUTE);
    await db
      .updateTable('events')
      .set({ startsAt, endsAt: new Date(startsAt.getTime() + HOUR) })
      .where('id', '=', event.id)
      .execute();

    const { run, outcomes } = setup();
    await run(job('event.reminder', { eventId: event.id, startsAt: startsAt.toISOString() }));
    expect(outcomes()).toEqual([
      expect.objectContaining({ notified: 0, skipped: 'already_started' }),
    ]);
    expect(await reminderNotices(event.id)).toEqual([]);
  });

  it('encerramento do worker: não avisa e devolve a tarefa à fila', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const event = await restrictedEvent(course.id, 2 * HOUR);
    const [queued] = await reminderJobs(event.id);
    if (!queued) throw new Error('Lembrete não agendado.');
    const stopping = new AbortController();
    stopping.abort(new Error('encerrando'));
    const { run } = setup();
    await expect(run(queued, { signal: stopping.signal })).rejects.toThrow('encerrando');
    expect(await reminderNotices(event.id)).toEqual([]);
    await run(queued);
    expect((await reminderNotices(event.id)).length).toBeGreaterThan(0);
  });

  it('na fila: roda no horário marcado, uma só vez, e conclui a tarefa', async () => {
    const holder = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    // Faltando menos de 30 minutos, o lembrete nasce para já; o de daqui a 3 h fica esperando.
    const soon = await restrictedEvent(course.id, 10 * MINUTE);
    const later = await restrictedEvent(course.id, 3 * HOUR);
    const [soonJob] = await reminderJobs(soon.id);
    const [laterJob] = await reminderJobs(later.id);
    if (!soonJob || !laterJob) throw new Error('Lembrete não agendado.');

    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const worker = createWorker({
      db,
      databaseUrl: testDatabaseUrl(),
      logger,
      // Só o lembrete: os avisos `notify` ficam na fila, conferidos nos testes do manipulador.
      handlers: { ...handlers, notify: async () => {} },
      concurrency: 2,
      sweepIntervalMs: 50,
    });
    await worker.start();
    try {
      await waitFor(async () => (await getJob(db, soonJob.id)).status === 'done');
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      await worker.stop({ timeoutMs: 1_000 });
    }
    const runs = lines.filter((line) => line.msg === DONE);
    expect(runs).toEqual([
      expect.objectContaining({ event_id: soon.id, skipped: null, unique_key: soonJob.uniqueKey }),
    ]);
    expect((await reminderNotices(soon.id)).map(({ payload }) => payload.userId)).toContain(
      holder.id,
    );
    expect(await getJob(db, laterJob.id)).toMatchObject({ status: 'queued' });
    expect(await reminderNotices(later.id)).toEqual([]);
    expect(await getJobCounts(db)).toMatchObject({ running: 0, failed: 0 });
  });
});
