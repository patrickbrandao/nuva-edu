import { randomUUID } from 'node:crypto';
import {
  announcementPublishKey,
  archiveAnnouncement,
  type CatalogRequest,
  type ChannelListener,
  countUnreadAnnouncements,
  createAnnouncement,
  createCourse,
  type Database,
  deleteAnnouncement,
  getJobCounts,
  grantEntitlement,
  type JobOf,
  type JobType,
  listenChannel,
  PENDING_HANDLER_JOB_TYPES,
  publishAnnouncement,
  publishCourse,
  type Role,
  readAnnouncement,
  USER_EVENTS_CHANNEL,
  unscheduleAnnouncement,
} from '@nuva-edu/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ANNOUNCEMENT_SWEEPS } from '../../src/announcements/publish.ts';
import { createHandlers } from '../../src/handlers.ts';
import { createScheduler, SCHEDULER_INTERVAL_MS, SWEEPS } from '../../src/scheduler.ts';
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
let listener: ChannelListener;
const events: { userId: string; kind: string; data: Record<string, unknown> }[] = [];
const signal = new AbortController().signal;
const DONE = 'Publicação agendada de novidade processada';
const SWEPT = 'Novidades agendadas vencidas publicadas pela varredura';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

async function user(role: Role = 'student') {
  return db
    .insertInto('users')
    .values({
      name: 'Pessoa de teste',
      email: `news-${randomUUID()}@escola.test`,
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
  await publishCourse(db, adminRequest, course.id).catch(() => undefined);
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
      grantedReason: 'Teste de novidades',
      notify: false,
    }),
  );
  return entitlement;
}

/** Sessão válida no classroom: só quem a tem recebe o SSE do contador. */
async function online(userId: string) {
  await db
    .insertInto('sessions')
    .values({
      userId,
      idHash: randomUUID().replaceAll('-', '').repeat(2),
      csrfToken: randomUUID(),
      ip: '127.0.0.1',
      site: 'classroom',
      expiresAt: new Date(Date.now() + HOUR),
    })
    .execute();
}

/** Novidade agendada para daqui a `inMs`, com a tarefa na fila. */
async function scheduled(extra: Record<string, unknown> = {}, inMs = 2 * HOUR) {
  const draft = await createAnnouncement(db, admin.id, {
    title: 'Curso novo no ar',
    bodyMd: 'Confira o **novo curso**.',
    ...extra,
  });
  const item = await publishAnnouncement(db, admin.id, draft.id, {
    publishAt: new Date(Date.now() + inMs),
  });
  if (item.status !== 'scheduled' || !item.publishAt) throw new Error('Novidade não agendada.');
  return { id: item.id, publishAt: item.publishAt };
}

/** O horário chegou: recua o agendamento e a tarefa da fila, como se o tempo tivesse passado. */
async function makeDue(id: string, agoMs = 5_000) {
  const publishAt = new Date(Date.now() - agoMs);
  await db.updateTable('announcements').set({ publishAt }).where('id', '=', id).execute();
  const rows = await publishJobs(id);
  for (const row of rows) {
    await db
      .updateTable('jobs')
      .set({
        runAt: publishAt,
        uniqueKey: announcementPublishKey(id, publishAt),
        payload: JSON.stringify({ announcementId: id, publishAt: publishAt.toISOString() }),
      })
      .where('id', '=', row.id)
      .execute();
  }
  return publishAt;
}

async function publishJobs(announcementId: string) {
  const rows = await db
    .selectFrom('jobs')
    .selectAll()
    .where('type', '=', 'announcement.publish')
    .orderBy('runAt')
    .execute();
  return (rows as unknown as JobOf<'announcement.publish'>[]).filter(
    ({ payload }) => payload.announcementId === announcementId,
  );
}

/** Avisos `notify` da publicação da novidade. */
async function notices(announcementId: string) {
  const rows = await db.selectFrom('jobs').selectAll().where('type', '=', 'notify').execute();
  return (rows as unknown as JobOf<'notify'>[]).filter(
    ({ payload }) =>
      payload.type === 'announcement.published' && payload.targetId === announcementId,
  );
}

async function status(announcementId: string) {
  return (await readAnnouncement(db, admin.id, announcementId)).status;
}

async function unread(userId: string) {
  return (await countUnreadAnnouncements(db, userId)).unreadCount;
}

function streamed(announcementId: string) {
  return events.filter(
    (event) =>
      event.kind === 'announcement.published' && event.data.announcementId === announcementId,
  );
}

function job<T extends JobType>(type: T, payload: JobOf<T>['payload']): JobOf<T> {
  return { id: randomUUID(), type, payload, attempts: 1, maxAttempts: 3 } as JobOf<T>;
}

function setup() {
  const { logger, lines } = captureLogger();
  const mailer = memoryMailer();
  const handlers = createHandlers(handlerDependencies(db, logger, { mailer }));
  const publish = handlers['announcement.publish'];
  if (!publish) throw new Error('Manipulador announcement.publish não registrado.');
  const run = (entry: JobOf<'announcement.publish'>, context = { signal }) =>
    publish(entry, context);
  const outcomes = () => lines.filter((line) => line.msg === DONE);
  return { handlers, lines, mailer, run, outcomes };
}

beforeAll(async () => {
  db = openDatabase();
  admin = await user('admin');
  adminRequest = { actor: { id: admin.id, role: 'admin' }, context: { ip: '127.0.0.1' } };
  listener = listenChannel({
    connectionString: testDatabaseUrl(),
    channel: USER_EVENTS_CHANNEL,
    onNotification: (payload) => {
      events.push(JSON.parse(payload));
    },
  });
  await listener.whenConnected();
});

afterAll(async () => {
  await listener.close();
  await db.destroy();
});

beforeEach(async () => {
  await clearJobs(db);
  // Cada teste parte sem agendada de outro teste ao alcance da varredura.
  await db
    .updateTable('announcements')
    .set({ status: 'draft', publishAt: null })
    .where('status', '=', 'scheduled')
    .execute();
});

describe('manipulador announcement.publish', () => {
  it('está registrado, embora o núcleo ainda o liste como pendente', () => {
    expect(PENDING_HANDLER_JOB_TYPES).toContain('announcement.publish');
    expect(setup().handlers['announcement.publish']).toBeTypeOf('function');
  });

  it('publica no horário só ao público, com contador, SSE, sino e e-mail', async () => {
    const holder = await user();
    const lost = await user();
    const outsider = await user();
    const course = await paidCourse();
    await grant(holder.id, course.id);
    const lostGrant = await grant(lost.id, course.id);
    for (const { id } of [holder, lost, outsider]) await online(id);
    const item = await scheduled({
      audience: 'product',
      products: [{ productType: 'course', productId: course.id }],
      notify: true,
    });

    // O núcleo agendou a tarefa para o horário marcado; antes dele ninguém vê nada.
    const [queued, ...others] = await publishJobs(item.id);
    expect(others).toEqual([]);
    if (!queued) throw new Error('Publicação não agendada.');
    expect(queued).toMatchObject({
      status: 'queued',
      maxAttempts: 3,
      uniqueKey: announcementPublishKey(item.id, item.publishAt),
    });
    expect(queued.runAt.getTime()).toBe(item.publishAt.getTime());
    expect(await unread(holder.id)).toBe(0);

    // Quem perdeu o acesso depois do agendamento não é avisado nem vê a novidade.
    await db
      .updateTable('entitlements')
      .set({ revokedAt: new Date(), revokeReason: 'manual' })
      .where('id', '=', lostGrant.id)
      .execute();

    await makeDue(item.id);
    const [due] = await publishJobs(item.id);
    if (!due) throw new Error('Publicação fora da fila.');
    const { handlers, mailer, run, outcomes } = setup();
    await run(due);
    expect(outcomes()).toEqual([
      expect.objectContaining({
        announcement_id: item.id,
        published: true,
        skipped: null,
        unique_key: due.uniqueKey,
      }),
    ]);
    expect(await status(item.id)).toBe('published');
    expect(await unread(holder.id)).toBe(1);
    expect(await unread(lost.id)).toBe(0);
    expect(await unread(outsider.id)).toBe(0);

    // Auditoria com origem no worker, sem ator.
    const audit = await db
      .selectFrom('auditLog')
      .select(['origin', 'actorUserId'])
      .where('targetId', '=', item.id)
      .where('action', '=', 'announcement.publish')
      .execute();
    expect(audit).toEqual([{ origin: 'worker', actorUserId: null }]);

    // SSE do contador: só quem vê a novidade e está no classroom.
    await waitFor(() => streamed(item.id).length > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streamed(item.id).map(({ userId }) => userId)).toEqual([holder.id]);
    expect(streamed(item.id)[0]).toMatchObject({
      data: { announcementId: item.id, unreadCount: 1 },
    });

    // Aviso `announcement.published` só ao público; a entrega segue pelo `notify`.
    const queuedNotices = await notices(item.id);
    const recipients = queuedNotices.map(({ payload }) => payload.userId);
    expect(recipients).toContain(holder.id);
    expect(recipients).not.toContain(lost.id);
    expect(recipients).not.toContain(outsider.id);
    expect(new Set(recipients).size).toBe(recipients.length);
    const notice = queuedNotices.find(({ payload }) => payload.userId === holder.id);
    if (!notice) throw new Error('Aviso do titular ausente.');
    await handlers.notify?.(notice, { signal });
    await handlers.notify?.(notice, { signal });
    const bell = await db
      .selectFrom('notifications')
      .select(['type', 'count'])
      .where('userId', '=', holder.id)
      .where('type', '=', 'announcement.published')
      .where('targetId', '=', item.id)
      .execute();
    expect(bell).toEqual([{ type: 'announcement.published', count: 1 }]);
    const outbox = await db
      .selectFrom('emailOutbox')
      .select('id')
      .where('userId', '=', holder.id)
      .execute();
    for (const { id } of outbox) {
      await handlers['email.send'](job('email.send', { outboxId: id }), { signal });
    }
    expect(mailer.sent).toHaveLength(outbox.length);
    if (mailer.sent.length > 0) {
      expect(mailer.sent[0]?.subject).toContain('Novidade da escola');
    }
  });

  it('sem "avisar": publica e conta, mas não enfileira notificação', async () => {
    const student = await user();
    const item = await scheduled();
    const publishAt = await makeDue(item.id);
    const { run, outcomes } = setup();
    await run(
      job('announcement.publish', {
        announcementId: item.id,
        publishAt: publishAt.toISOString(),
      }),
    );
    expect(outcomes().at(-1)).toMatchObject({ published: true, skipped: null });
    expect(await status(item.id)).toBe('published');
    expect(await unread(student.id)).toBe(1);
    expect(await notices(item.id)).toEqual([]);
  });

  it('repetir a tarefa não publica nem avisa de novo', async () => {
    const student = await user();
    await online(student.id);
    const item = await scheduled({ notify: true });
    await makeDue(item.id);
    const [due] = await publishJobs(item.id);
    if (!due) throw new Error('Publicação fora da fila.');

    const { run, outcomes } = setup();
    await run(due);
    const first = await notices(item.id);
    expect(first.map(({ payload }) => payload.userId)).toContain(student.id);
    const { publishedAt } = await readAnnouncement(db, admin.id, item.id);
    await waitFor(() => streamed(item.id).length > 0);
    const sse = streamed(item.id).length;

    // Nova tentativa (worker morto depois de publicar) e tarefa repetida com outro id.
    await run(due);
    await run(job('announcement.publish', due.payload));
    expect(outcomes().map((line) => [line.published, line.skipped])).toEqual([
      [true, null],
      [false, 'not_scheduled'],
      [false, 'not_scheduled'],
    ]);
    expect(await notices(item.id)).toHaveLength(first.length);
    expect((await readAnnouncement(db, admin.id, item.id)).publishedAt).toEqual(publishedAt);
    expect(await unread(student.id)).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(streamed(item.id)).toHaveLength(sse);
    const audit = await db
      .selectFrom('auditLog')
      .select('id')
      .where('targetId', '=', item.id)
      .where('action', '=', 'announcement.publish')
      .execute();
    expect(audit).toHaveLength(1);
  });

  it('reagendada: a tarefa antiga sai da fila e, se rodar, não publica; a nova publica', async () => {
    const item = await scheduled({ notify: true });
    const [old] = await publishJobs(item.id);
    if (!old) throw new Error('Publicação não agendada.');

    const later = new Date(Date.now() + 5 * HOUR);
    await publishAnnouncement(db, admin.id, item.id, { publishAt: later });
    const [requeued, ...others] = await publishJobs(item.id);
    expect(others).toEqual([]);
    if (!requeued) throw new Error('Publicação não refeita.');
    expect(requeued.uniqueKey).toBe(announcementPublishKey(item.id, later));
    expect(requeued.runAt.getTime()).toBe(later.getTime());

    // Tarefa do horário antigo já reservada por um worker quando o horário mudou.
    const { run, outcomes } = setup();
    await run(old);
    expect(outcomes().at(-1)).toMatchObject({ published: false, skipped: 'rescheduled' });
    // A do horário novo, antes da hora, também não publica.
    await run(requeued);
    expect(outcomes().at(-1)).toMatchObject({ published: false, skipped: 'not_due' });
    expect(await status(item.id)).toBe('scheduled');
    expect(await notices(item.id)).toEqual([]);

    await makeDue(item.id);
    const [due] = await publishJobs(item.id);
    if (!due) throw new Error('Publicação fora da fila.');
    await run(due);
    expect(outcomes().at(-1)).toMatchObject({ published: true, skipped: null });
    expect(await status(item.id)).toBe('published');
  });

  it('desagendada, apagada, publicada à mão ou arquivada: a tarefa não publica', async () => {
    const student = await user();
    const before = await unread(student.id);
    const canceled = await scheduled({ notify: true });
    const removed = await scheduled({ notify: true });
    const manual = await scheduled({ notify: true });
    const [canceledJob] = await publishJobs(canceled.id);
    const [removedJob] = await publishJobs(removed.id);
    const [manualJob] = await publishJobs(manual.id);
    if (!canceledJob || !removedJob || !manualJob) throw new Error('Publicação não agendada.');

    await unscheduleAnnouncement(db, admin.id, canceled.id);
    await deleteAnnouncement(db, admin.id, removed.id);
    await publishAnnouncement(db, admin.id, manual.id);
    await archiveAnnouncement(db, admin.id, manual.id);
    expect(await publishJobs(canceled.id)).toEqual([]);
    expect(await publishJobs(removed.id)).toEqual([]);
    expect(await publishJobs(manual.id)).toEqual([]);
    const manualNotices = (await notices(manual.id)).length;

    // Mesmo que a tarefa já estivesse reservada, o manipulador descarta sem erro.
    const { run, outcomes } = setup();
    await run(canceledJob);
    await run(removedJob);
    await run(manualJob);
    expect(outcomes().map((line) => line.skipped)).toEqual([
      'not_scheduled',
      'not_found',
      'not_scheduled',
    ]);
    expect(outcomes().every((line) => line.published === false)).toBe(true);
    expect(await status(canceled.id)).toBe('draft');
    expect(await status(manual.id)).toBe('archived');
    expect(await notices(canceled.id)).toEqual([]);
    expect(await notices(removed.id)).toEqual([]);
    expect(await notices(manual.id)).toHaveLength(manualNotices);
    expect(await unread(student.id)).toBe(before);
  });

  it('encerramento do worker: não publica e devolve a tarefa à fila', async () => {
    const item = await scheduled();
    await makeDue(item.id);
    const [due] = await publishJobs(item.id);
    if (!due) throw new Error('Publicação fora da fila.');
    const stopping = new AbortController();
    stopping.abort(new Error('encerrando'));
    const { run } = setup();
    await expect(run(due, { signal: stopping.signal })).rejects.toThrow('encerrando');
    expect(await status(item.id)).toBe('scheduled');
    await run(due);
    expect(await status(item.id)).toBe('published');
  });

  it('na fila: roda no horário marcado, uma só vez, e conclui a tarefa', async () => {
    // A de daqui a 1,5 s espera o horário; a de daqui a 3 h fica na fila.
    const soon = await scheduled({ notify: true }, 1_500);
    const later = await scheduled({ notify: true }, 3 * HOUR);
    const [soonJob] = await publishJobs(soon.id);
    const [laterJob] = await publishJobs(later.id);
    if (!soonJob || !laterJob) throw new Error('Publicação não agendada.');

    const { logger, lines } = captureLogger();
    const handlers = createHandlers(handlerDependencies(db, logger));
    const worker = createWorker({
      db,
      databaseUrl: testDatabaseUrl(),
      logger,
      // Só a publicação: os avisos `notify` ficam na fila.
      handlers: { ...handlers, notify: async () => {} },
      concurrency: 2,
      sweepIntervalMs: 50,
    });
    await worker.start();
    try {
      expect(await status(soon.id)).toBe('scheduled');
      await waitFor(async () => (await getJob(db, soonJob.id)).status === 'done');
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      await worker.stop({ timeoutMs: 1_000 });
    }
    expect(lines.filter((line) => line.msg === DONE)).toEqual([
      expect.objectContaining({ announcement_id: soon.id, published: true, skipped: null }),
    ]);
    const live = await readAnnouncement(db, admin.id, soon.id);
    expect(live.status).toBe('published');
    // Atraso bem abaixo do máximo de 1 minuto da spec 025.
    expect(live.publishedAt).toBeInstanceOf(Date);
    const delay = (live.publishedAt as Date).getTime() - soon.publishAt.getTime();
    expect(delay).toBeGreaterThanOrEqual(0);
    expect(delay).toBeLessThan(MINUTE);
    expect(await getJob(db, laterJob.id)).toMatchObject({ status: 'queued' });
    expect(await status(later.id)).toBe('scheduled');
    expect(await notices(later.id)).toEqual([]);
    expect(await getJobCounts(db)).toMatchObject({ running: 0, failed: 0 });
  });
});

describe('varredura das novidades agendadas vencidas', () => {
  it('está no agendador, que confere a cada minuto', () => {
    expect(ANNOUNCEMENT_SWEEPS.map(({ name }) => name)).toEqual(['announcement.publish_due']);
    expect(SWEEPS).toEqual(expect.arrayContaining([...ANNOUNCEMENT_SWEEPS]));
    expect(SCHEDULER_INTERVAL_MS).toBe(MINUTE);
  });

  it('recupera a tarefa perdida, avisa uma só vez e deixa em paz a que não venceu', async () => {
    const student = await user();
    await online(student.id);
    const lost = await scheduled({ notify: true });
    const future = await scheduled({ notify: true });
    const draft = await createAnnouncement(db, admin.id, {
      title: 'Rascunho guardado',
      bodyMd: 'Ainda não.',
    });
    const before = await unread(student.id);
    // Tarefa perdida: saiu da fila sem publicar, e o horário passou.
    await db.deleteFrom('jobs').where('type', '=', 'announcement.publish').execute();
    await makeDue(lost.id);

    const { logger, lines } = captureLogger();
    const scheduler = createScheduler({ db, logger, jobs: [] });
    await scheduler.sweepOnce();
    expect(lines.filter((line) => line.msg === SWEPT)).toEqual([
      expect.objectContaining({ published: 1 }),
    ]);
    expect(await status(lost.id)).toBe('published');
    expect(await status(future.id)).toBe('scheduled');
    expect(await status(draft.id)).toBe('draft');
    expect(await unread(student.id)).toBe(before + 1);
    const first = await notices(lost.id);
    expect(first.map(({ payload }) => payload.userId)).toContain(student.id);
    expect(await notices(future.id)).toEqual([]);
    await waitFor(() => streamed(lost.id).length > 0);
    const sse = streamed(lost.id).length;

    // Varreduras seguintes, e a tarefa original que reaparece, não repetem nada.
    await scheduler.sweepOnce();
    await scheduler.sweepOnce();
    expect(lines.filter((line) => line.msg === SWEPT)).toHaveLength(1);
    expect(await notices(lost.id)).toHaveLength(first.length);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(streamed(lost.id)).toHaveLength(sse);
    expect(await getJobCounts(db)).toMatchObject({ running: 0, failed: 0 });
  });

  it('roda em cada conferência do agendador, e a falha de uma não derruba as outras', async () => {
    const lost = await scheduled();
    await db.deleteFrom('jobs').where('type', '=', 'announcement.publish').execute();
    await makeDue(lost.id);

    const { logger, lines } = captureLogger();
    const scheduler = createScheduler({
      db,
      logger,
      jobs: [],
      sweeps: [
        {
          name: 'quebrada',
          run: async () => {
            throw new Error('falhou');
          },
        },
        ...ANNOUNCEMENT_SWEEPS,
      ],
      intervalMs: 3_600_000,
    });
    await scheduler.start();
    await scheduler.stop();
    expect(await status(lost.id)).toBe('published');
    expect(lines.filter((line) => line.msg === 'Falha na varredura do agendador')).toEqual([
      expect.objectContaining({ sweep: 'quebrada' }),
    ]);

    // Depois de parado, o agendador não varre mais.
    const late = await scheduled();
    await db.deleteFrom('jobs').where('type', '=', 'announcement.publish').execute();
    await makeDue(late.id);
    await scheduler.sweepOnce();
    expect(await status(late.id)).toBe('scheduled');
  });

  it('dois workers varrendo ao mesmo tempo publicam e avisam uma só vez', async () => {
    const lost = await scheduled({ notify: true });
    await user();
    await db.deleteFrom('jobs').where('type', '=', 'announcement.publish').execute();
    await makeDue(lost.id);
    const other = openDatabase(2);
    try {
      const { logger } = captureLogger();
      const first = createScheduler({ db, logger, jobs: [] });
      const second = createScheduler({ db: other, logger, jobs: [] });
      await Promise.all([first.sweepOnce(), second.sweepOnce()]);
    } finally {
      await other.destroy();
    }
    expect(await status(lost.id)).toBe('published');
    const recipients = (await notices(lost.id)).map(({ payload }) => payload.userId);
    expect(recipients.length).toBeGreaterThan(0);
    expect(new Set(recipients).size).toBe(recipients.length);
    const audit = await db
      .selectFrom('auditLog')
      .select('id')
      .where('targetId', '=', lost.id)
      .where('action', '=', 'announcement.publish')
      .execute();
    expect(audit).toHaveLength(1);
  });
});
