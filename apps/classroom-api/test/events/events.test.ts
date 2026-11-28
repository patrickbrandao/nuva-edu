import { randomUUID } from 'node:crypto';
import { grantManualEntitlement, type Role } from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, createUser, type Reply, TEST_PASSWORD, type TestUser } from '../accounts.ts';
import { createTestApp, type TestApp } from '../helpers.ts';

// Calendário do aluno (spec 018; tarefa 610). Toda rota é chamada pelo HTTP: a validação de
// resposta do contrato roda em cada uma. Os eventos são gravados direto na tabela (a gestão é da
// admin-api) e o relógio é o do banco: cada teste posiciona o evento em relação a "agora".

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STREAM_HOST = 'sala-secreta-610.example.test';
const STREAM = `https://${STREAM_HOST}/ao-vivo`;

let test: TestApp;
let manager: TestUser;
let admin: TestUser;

/** O link de transmissão só pode aparecer na resposta `200` do join. */
let joinReplies = 0;
function scan(reply: Reply): void {
  const text = JSON.stringify(reply.headers) + reply.body;
  expect(text).not.toContain(TEST_PASSWORD);
  if (reply.body.includes(STREAM_HOST)) {
    expect(reply.statusCode).toBe(200);
    expect(Object.keys(reply.json()).sort()).toEqual(['endsAt', 'streamUrl']);
    joinReplies += 1;
  }
  expect(reply.body.includes('streamUrl')).toBe(reply.body.includes(STREAM_HOST));
}

async function loggedIn(user: TestUser): Promise<Browser> {
  const browser = new Browser(test.app, scan);
  expect((await browser.login(user.email)).statusCode).toBe(200);
  return browser;
}

async function student(): Promise<{ user: TestUser; browser: Browser }> {
  const user = await createUser(test.db);
  return { user, browser: await loggedIn(user) };
}

async function makeCourse(): Promise<{ courseId: string; lessonId: string; slug: string }> {
  const slug = `curso-${randomUUID().slice(0, 13)}`;
  const course = await test.db
    .insertInto('courses')
    .values({
      slug,
      title: 'Curso dos eventos',
      summary: 'Resumo do curso dos eventos',
      accessMode: 'paid',
      priceCents: 9900,
      status: 'published',
      publishedAt: new Date(),
      level: 'beginner',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const module = await test.db
    .insertInto('modules')
    .values({ courseId: course.id, title: 'Módulo 1', position: 0 })
    .returning('id')
    .executeTakeFirstOrThrow();
  const lesson = await test.db
    .insertInto('lessons')
    .values({
      moduleId: module.id,
      title: 'Gravação da live',
      videoUrl: 'https://youtu.be/gravacao-610',
      videoProvider: 'youtube',
      durationSeconds: 60,
      isSample: false,
      status: 'published',
      position: 0,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { courseId: course.id, lessonId: lesson.id, slug };
}

async function grant(user: TestUser, courseId: string): Promise<void> {
  await grantManualEntitlement(
    test.db,
    {
      actor: { id: admin.id, role: 'admin' as Role },
      context: { ip: '127.0.0.1', userAgent: null, requestId: 'teste-610' },
    },
    user.id,
    { productType: 'course', productId: courseId, reason: 'Teste das rotas de eventos' },
  );
}

interface EventOptions {
  /** Início em relação a agora, em ms (negativo: já começou). */
  startsIn: number;
  durationMs?: number;
  streamUrl?: string | null;
  /** Curso do público `product`; ausente, o público é `all`. */
  productCourseId?: string;
  recordingLessonId?: string;
  canceled?: boolean;
  title?: string;
}

async function makeEvent(options: EventOptions): Promise<string> {
  const startsAt = new Date(Date.now() + options.startsIn);
  const event = await test.db
    .insertInto('events')
    .values({
      title: options.title ?? 'Live de abertura',
      descriptionMd: 'Encontro **ao vivo** com a turma.',
      descriptionHtml: '<p>Encontro <strong>ao vivo</strong> com a turma.</p>',
      kind: 'live',
      startsAt,
      endsAt: new Date(startsAt.getTime() + (options.durationMs ?? HOUR)),
      streamUrl: options.streamUrl === undefined ? STREAM : options.streamUrl,
      audience: options.productCourseId ? 'product' : 'all',
      recordingLessonId: options.recordingLessonId ?? null,
      canceledAt: options.canceled ? new Date() : null,
      createdBy: manager.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (options.productCourseId) {
    await test.db
      .insertInto('eventProducts')
      .values({ eventId: event.id, productType: 'course', productId: options.productCourseId })
      .execute();
  }
  return event.id;
}

function agendaUrl(fromIn: number, toIn: number): string {
  const from = new Date(Date.now() + fromIn).toISOString();
  const to = new Date(Date.now() + toIn).toISOString();
  return `/api/v1/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
}

// biome-ignore lint/suspicious/noExplicitAny: itens lidos do corpo JSON nos testes.
function find(items: any[], id: string): any {
  return items.find((item) => item.id === id);
}

beforeAll(async () => {
  test = createTestApp();
  manager = await createUser(test.db, { role: 'manager', name: 'Gerente dos Eventos' });
  admin = await createUser(test.db, { role: 'admin', name: 'Admin dos Eventos' });
}, 30_000);

afterAll(async () => {
  await test?.close();
});

describe('GET /events (agenda)', () => {
  it('lista os eventos do período com a hora do servidor, sem o link', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const open = await makeEvent({ startsIn: 2 * DAY });
    const restricted = await makeEvent({ startsIn: 3 * DAY, productCourseId: course.courseId });
    const canceled = await makeEvent({ startsIn: 4 * DAY, canceled: true });
    const outside = await makeEvent({ startsIn: 20 * DAY });

    const reply = await browser.request('GET', agendaUrl(DAY, 10 * DAY));
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.headers['cache-control']).toBe('private, no-cache');
    const agenda = reply.json();
    expect(Math.abs(new Date(agenda.serverTime).getTime() - Date.now())).toBeLessThan(MINUTE);
    expect(find(agenda.items, open)).toMatchObject({
      title: 'Live de abertura',
      kind: 'live',
      status: 'upcoming',
      audience: 'all',
      canJoin: true,
      courseId: null,
      seriesId: null,
      coverImageId: null,
      hasRecording: false,
    });
    expect(find(agenda.items, open).descriptionHtml).toContain('<strong>ao vivo</strong>');
    expect(find(agenda.items, restricted)).toMatchObject({ audience: 'product', canJoin: false });
    expect(find(agenda.items, canceled)).toMatchObject({ status: 'canceled' });
    expect(find(agenda.items, outside)).toBeUndefined();
    const starts = agenda.items.map((item: { startsAt: string }) => item.startsAt);
    expect(starts).toEqual([...starts].sort());

    // Com o direito ao produto, o mesmo evento passa a `canJoin: true`.
    await grant(user, course.courseId);
    const after = await browser.request('GET', agendaUrl(DAY, 10 * DAY));
    expect(find(after.json().items, restricted)).toMatchObject({ canJoin: true });
  });

  it('recusa período ausente, invertido ou maior que 62 dias com 400', async () => {
    const { browser } = await student();
    const missing = await browser.request('GET', '/api/v1/events');
    expect(missing.statusCode).toBe(400);
    const onlyFrom = await browser.request(
      'GET',
      `/api/v1/events?from=${encodeURIComponent(new Date().toISOString())}`,
    );
    expect(onlyFrom.statusCode).toBe(400);
    const notDate = await browser.request('GET', '/api/v1/events?from=ontem&to=hoje');
    expect(notDate.statusCode).toBe(400);

    const inverted = await browser.request('GET', agendaUrl(DAY, 0));
    expect(inverted.statusCode).toBe(400);
    expect(inverted.json()).toMatchObject({ code: 'validation_failed' });
    const tooLong = await browser.request('GET', agendaUrl(0, 63 * DAY));
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json()).toMatchObject({ code: 'validation_failed' });
    const limit = await browser.request('GET', agendaUrl(0, 62 * DAY));
    expect(limit.statusCode, limit.body).toBe(200);
  });

  it('sem sessão responde 401 em todas as rotas', async () => {
    const visitor = new Browser(test.app, scan);
    const id = await makeEvent({ startsIn: -MINUTE });
    for (const url of [
      agendaUrl(0, DAY),
      '/api/v1/events/live',
      '/api/v1/events/recordings',
      `/api/v1/events/${id}`,
      `/api/v1/events/${id}/join`,
    ]) {
      const reply = await visitor.request('GET', url);
      expect(reply.statusCode, url).toBe(401);
    }
  });
});

describe('GET /events/live', () => {
  it('traz só os eventos em andamento de cujo público o usuário faz parte', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const live = await makeEvent({ startsIn: -10 * MINUTE });
    const restricted = await makeEvent({
      startsIn: -10 * MINUTE,
      productCourseId: course.courseId,
    });
    const soon = await makeEvent({ startsIn: 5 * MINUTE });
    const ended = await makeEvent({ startsIn: -2 * HOUR });
    const canceled = await makeEvent({ startsIn: -10 * MINUTE, canceled: true });

    const reply = await browser.request('GET', '/api/v1/events/live');
    expect(reply.statusCode, reply.body).toBe(200);
    const { items, serverTime } = reply.json();
    expect(typeof serverTime).toBe('string');
    expect(find(items, live)).toMatchObject({ status: 'live', canJoin: true });
    for (const id of [restricted, soon, ended, canceled]) {
      expect(find(items, id)).toBeUndefined();
    }
    expect(items.every((item: { canJoin: boolean }) => item.canJoin)).toBe(true);

    await grant(user, course.courseId);
    const after = await browser.request('GET', '/api/v1/events/live');
    expect(find(after.json().items, restricted)).toMatchObject({ status: 'live', canJoin: true });

    // A equipe sempre pertence ao público.
    const staff = await loggedIn(manager);
    const forStaff = await staff.request('GET', '/api/v1/events/live');
    expect(find(forStaff.json().items, restricted)).toMatchObject({ canJoin: true });
  });
});

describe('GET /events/recordings', () => {
  it('pagina os eventos passados com gravação publicada, sem serverTime', async () => {
    const { browser } = await student();
    const course = await makeCourse();
    // Os mais recentes do banco: ficam no topo da lista, qualquer que seja o resto da suíte.
    const older = await makeEvent({
      startsIn: -3 * MINUTE,
      durationMs: MINUTE,
      recordingLessonId: course.lessonId,
      title: 'Gravada antes',
    });
    const newer = await makeEvent({
      startsIn: -2 * MINUTE,
      durationMs: MINUTE,
      recordingLessonId: course.lessonId,
      title: 'Gravada depois',
    });
    const noRecording = await makeEvent({ startsIn: -2 * MINUTE, durationMs: MINUTE });
    const canceled = await makeEvent({
      startsIn: -2 * MINUTE,
      durationMs: MINUTE,
      recordingLessonId: course.lessonId,
      canceled: true,
    });

    const first = await browser.request('GET', '/api/v1/events/recordings?limit=1');
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const page = first.json();
    expect(page).not.toHaveProperty('serverTime');
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: newer,
      status: 'past',
      hasRecording: true,
      recording: {
        lessonId: course.lessonId,
        lessonTitle: 'Gravação da live',
        courseId: course.courseId,
        courseTitle: 'Curso dos eventos',
        url: `/meus-cursos/${course.slug}/aulas/${course.lessonId}`,
      },
    });
    expect(typeof page.nextCursor).toBe('string');

    const second = await browser.request(
      'GET',
      `/api/v1/events/recordings?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
    );
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().items[0]).toMatchObject({ id: older });

    const all = await browser.request('GET', '/api/v1/events/recordings?limit=100');
    const ids = all.json().items.map((item: { id: string }) => item.id);
    expect(ids).not.toContain(noRecording);
    expect(ids).not.toContain(canceled);

    // Aula despublicada: o evento sai da aba.
    await test.db
      .updateTable('lessons')
      .set({ status: 'draft' })
      .where('id', '=', course.lessonId)
      .execute();
    const hidden = await browser.request('GET', '/api/v1/events/recordings?limit=100');
    const left = hidden.json().items.map((item: { id: string }) => item.id);
    expect(left).not.toContain(newer);
    expect(left).not.toContain(older);
  });

  it('recusa cursor e limit inválidos com 400', async () => {
    const { browser } = await student();
    const cursor = await browser.request('GET', '/api/v1/events/recordings?cursor=nao-e-cursor');
    expect(cursor.statusCode).toBe(400);
    const limit = await browser.request('GET', '/api/v1/events/recordings?limit=0');
    expect(limit.statusCode).toBe(400);
  });
});

describe('GET /events/{id}', () => {
  it('mostra o detalhe sem o link, com o bloqueio e os produtos fora do público', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const id = await makeEvent({ startsIn: HOUR, productCourseId: course.courseId });

    const reply = await browser.request('GET', `/api/v1/events/${id}`);
    expect(reply.statusCode, reply.body).toBe(200);
    const event = reply.json();
    expect(event).toMatchObject({
      id,
      status: 'upcoming',
      audience: 'product',
      canJoin: false,
      hasRecording: false,
      recording: null,
      products: [{ productType: 'course', productId: course.courseId, slug: course.slug }],
    });
    expect(new Date(event.startsAt).getTime() - new Date(event.joinOpensAt).getTime()).toBe(
      15 * MINUTE,
    );
    expect(typeof event.serverTime).toBe('string');

    await grant(user, course.courseId);
    const after = await browser.request('GET', `/api/v1/events/${id}`);
    expect(after.json()).toMatchObject({ canJoin: true });
  });

  it('traz a gravação do evento passado e nenhuma no cancelado', async () => {
    const { browser } = await student();
    const course = await makeCourse();
    const past = await makeEvent({ startsIn: -2 * HOUR, recordingLessonId: course.lessonId });
    const canceled = await makeEvent({
      startsIn: -2 * HOUR,
      recordingLessonId: course.lessonId,
      canceled: true,
    });

    const reply = await browser.request('GET', `/api/v1/events/${past}`);
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.json()).toMatchObject({
      status: 'past',
      hasRecording: true,
      products: [],
      recording: { lessonId: course.lessonId, courseId: course.courseId },
    });

    const off = await browser.request('GET', `/api/v1/events/${canceled}`);
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ status: 'canceled', hasRecording: false, recording: null });
  });

  it('inexistente responde 404 e id malformado 400', async () => {
    const { browser } = await student();
    const missing = await browser.request('GET', `/api/v1/events/${randomUUID()}`);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'not_found' });
    const malformed = await browser.request('GET', '/api/v1/events/nao-e-uuid');
    expect(malformed.statusCode).toBe(400);
  });
});

describe('GET /events/{id}/join', () => {
  it('entrega o link de 15 minutos antes do início até o fim, sem cache', async () => {
    const { browser } = await student();
    const before = joinReplies;
    const opening = await makeEvent({ startsIn: 14 * MINUTE });
    const live = await makeEvent({ startsIn: -30 * MINUTE });

    const early = await browser.request('GET', `/api/v1/events/${opening}/join`);
    expect(early.statusCode, early.body).toBe(200);
    expect(early.headers['cache-control']).toBe('no-store');
    expect(early.json().streamUrl).toBe(STREAM);
    expect(new Date(early.json().endsAt).getTime()).toBeGreaterThan(Date.now());

    const during = await browser.request('GET', `/api/v1/events/${live}/join`);
    expect(during.statusCode, during.body).toBe(200);
    expect(during.json().streamUrl).toBe(STREAM);
    expect(joinReplies).toBe(before + 2);
  });

  it('antes da janela responde 409 event_not_open com opensAt no corpo', async () => {
    const { browser } = await student();
    const id = await makeEvent({ startsIn: 16 * MINUTE });
    const row = await test.db
      .selectFrom('events')
      .select('startsAt')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

    const reply = await browser.request('GET', `/api/v1/events/${id}/join`);
    expect(reply.statusCode, reply.body).toBe(409);
    expect(reply.headers['content-type']).toContain('application/problem+json');
    expect(reply.headers['cache-control']).toBe('no-store');
    const problem = reply.json();
    expect(problem).toMatchObject({ status: 409, code: 'event_not_open' });
    expect(new Date(problem.opensAt).getTime()).toBe(row.startsAt.getTime() - 15 * MINUTE);
  });

  it('depois do fim responde 409 event_ended e sem link 409 event_link_unavailable', async () => {
    const { browser } = await student();
    const ended = await makeEvent({ startsIn: -2 * HOUR });
    const noLink = await makeEvent({ startsIn: -MINUTE, streamUrl: null });

    const late = await browser.request('GET', `/api/v1/events/${ended}/join`);
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json()).toMatchObject({ code: 'event_ended' });
    expect(late.json()).not.toHaveProperty('opensAt');

    const empty = await browser.request('GET', `/api/v1/events/${noLink}/join`);
    expect(empty.statusCode, empty.body).toBe(409);
    expect(empty.json()).toMatchObject({ code: 'event_link_unavailable' });
  });

  it('fora do público responde 403 event_forbidden; com o direito ou na equipe, entrega', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const id = await makeEvent({ startsIn: -MINUTE, productCourseId: course.courseId });

    const refused = await browser.request('GET', `/api/v1/events/${id}/join`);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'event_forbidden' });

    await grant(user, course.courseId);
    const allowed = await browser.request('GET', `/api/v1/events/${id}/join`);
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.json().streamUrl).toBe(STREAM);

    const staff = await loggedIn(manager);
    const forStaff = await staff.request('GET', `/api/v1/events/${id}/join`);
    expect(forStaff.statusCode, forStaff.body).toBe(200);
  });

  it('cancelado ou inexistente responde 404', async () => {
    const { browser } = await student();
    const canceled = await makeEvent({ startsIn: -MINUTE, canceled: true });
    const off = await browser.request('GET', `/api/v1/events/${canceled}/join`);
    expect(off.statusCode, off.body).toBe(404);
    const missing = await browser.request('GET', `/api/v1/events/${randomUUID()}/join`);
    expect(missing.statusCode).toBe(404);
  });

  it('conta com suspensão full perde a sessão: 401', async () => {
    const { user, browser } = await student();
    const id = await makeEvent({ startsIn: -MINUTE });
    await test.db
      .updateTable('users')
      .set({ suspendedKind: 'full', suspendedAt: new Date(), suspendedReason: 'teste 610' })
      .where('id', '=', user.id)
      .execute();
    const reply = await browser.request('GET', `/api/v1/events/${id}/join`);
    expect(reply.statusCode, reply.body).toBe(401);
  });
});
