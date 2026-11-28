import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Actor, auditOf, type CallOptions, callAs, createActor } from '../actors.ts';
import { createTestApp, type TestApp } from '../helpers.ts';
import { uploadImage } from '../image-fixtures.ts';
import { makeCourse, type TestCourse } from '../learning-fixtures.ts';

// Eventos na admin-api (spec 018): as seis rotas, o alcance por papel (instrutor só nos próprios
// cursos), a repetição semanal e as regras do núcleo vistas pelo HTTP, mais a capa `event_cover`
// no envio de imagens.

let test: TestApp;
let admin: Actor;
let manager: Actor;
let instructor: Actor;
let outsider: Actor;
let student: Actor;
let course: TestCourse;
let otherCourse: TestCourse;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STREAM = 'https://meet.example.test/sala-secreta';

beforeAll(async () => {
  test = createTestApp();
  [admin, manager, instructor, outsider, student] = await Promise.all([
    createActor(test, 'admin'),
    createActor(test, 'manager'),
    createActor(test, 'instructor'),
    createActor(test, 'instructor'),
    createActor(test, 'student'),
  ]);
  course = await makeCourse(test, { ownerId: instructor.id, lessons: 1 });
  otherCourse = await makeCourse(test, { ownerId: outsider.id, lessons: 1 });
  await test.app.ready();
}, 30_000);
afterAll(async () => {
  await test?.close();
});

const call = (options: CallOptions) => callAs(test, options);
const BASE = '/api/v1/events';
const url = (id: string) => `${BASE}/${id}`;

/** Corpo válido de um evento que começa daqui a `inDays` dias e dura uma hora. */
function body(overrides: Record<string, unknown> = {}, inDays = 3) {
  const startsAt = new Date(Date.now() + inDays * DAY);
  return {
    title: `Live ${randomUUID().slice(0, 8)}`,
    descriptionMd: 'Encontro **ao vivo** da turma.',
    kind: 'live',
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + HOUR).toISOString(),
    ...overrides,
  };
}

const create = (as: Actor, overrides: Record<string, unknown> = {}) =>
  call({ method: 'POST', url: BASE, as, payload: body(overrides) });
const patch = (as: Actor, id: string, payload: object) =>
  call({ method: 'PATCH', url: url(id), as, payload });
const cancel = (as: Actor, id: string) => call({ method: 'POST', url: `${url(id)}/cancel`, as });

/** Cria um evento e devolve o único item. */
async function made(as: Actor, overrides: Record<string, unknown> = {}) {
  const response = await create(as, overrides);
  expect(response.statusCode, response.body).toBe(201);
  return response.json().items[0] as { id: string; [key: string]: unknown };
}

describe('acesso às rotas', () => {
  it('recusa quem não tem event.manage, a falta de sessão e a escrita sem CSRF', async () => {
    const event = await made(manager);
    expect((await call({ method: 'GET', url: BASE, as: student })).statusCode).toBe(403);
    expect((await call({ method: 'GET', url: url(event.id), as: student })).statusCode).toBe(403);
    expect((await create(student)).statusCode).toBe(403);
    expect((await patch(student, event.id, { title: 'Outro' })).statusCode).toBe(403);
    expect((await cancel(student, event.id)).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: url(event.id), as: student })).statusCode).toBe(
      403,
    );
    expect((await test.app.inject({ method: 'GET', url: BASE })).statusCode).toBe(401);
    const noCsrf = await call({
      method: 'POST',
      url: `${url(event.id)}/cancel`,
      as: manager,
      csrf: null,
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(await auditOf(test, event.id, 'event.cancel')).toHaveLength(0);
  });
});

describe('createEvent', () => {
  it('cria um evento, devolve a lista de um item e grava a auditoria sem o link', async () => {
    const response = await create(manager, { streamUrl: STREAM, kind: 'workshop' });
    expect(response.statusCode, response.body).toBe(201);
    const { items } = response.json();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'workshop',
      status: 'upcoming',
      streamUrl: STREAM,
      audience: 'all',
      products: [],
      courseId: null,
      recordingLessonId: null,
      seriesId: null,
      coverImageId: null,
      canceledAt: null,
      createdBy: manager.id,
    });
    expect(items[0].descriptionHtml).toContain('<strong>ao vivo</strong>');
    const audit = await auditOf(test, items[0].id, 'event.create');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: manager.id, actorRole: 'manager' });
    expect(JSON.stringify(audit[0])).not.toContain('sala-secreta');
  });

  it('com repeatWeeks 4 cria quatro eventos semanais independentes, com o mesmo seriesId', async () => {
    const response = await create(admin, { repeatWeeks: 4 });
    expect(response.statusCode, response.body).toBe(201);
    const items = response.json().items as Array<{
      id: string;
      startsAt: string;
      endsAt: string;
      seriesId: string;
      title: string;
    }>;
    expect(items).toHaveLength(4);
    expect(new Set(items.map((item) => item.seriesId)).size).toBe(1);
    expect(items[0]?.seriesId).toEqual(expect.any(String));
    for (const [index, item] of items.entries()) {
      expect(Date.parse(item.endsAt) - Date.parse(item.startsAt)).toBe(HOUR);
      const previous = items[index - 1];
      if (previous) {
        // Mesma hora local: sete dias, com folga de uma hora na troca de horário de verão.
        const gap = Date.parse(item.startsAt) - Date.parse(previous.startsAt);
        expect(Math.abs(gap - 7 * DAY)).toBeLessThanOrEqual(HOUR);
      }
      expect(await auditOf(test, item.id, 'event.create')).toHaveLength(1);
    }

    // Editar um não mexe nos outros.
    const second = items[1] as (typeof items)[number];
    const edited = await patch(admin, second.id, { title: 'Só a segunda semana' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      title: 'Só a segunda semana',
      seriesId: second.seriesId,
    });
    const first = await call({ method: 'GET', url: url(items[0]?.id as string), as: admin });
    expect(first.json().title).toBe(items[0]?.title);
  });

  it('público product devolve os produtos com título e slug', async () => {
    const event = await made(manager, {
      audience: 'product',
      products: [{ productType: 'course', productId: course.id }],
    });
    expect(event).toMatchObject({
      audience: 'product',
      products: [
        {
          productType: 'course',
          productId: course.id,
          title: course.title,
          slug: expect.any(String),
        },
      ],
    });
    const missing = await create(manager, {
      audience: 'product',
      products: [{ productType: 'course', productId: randomUUID() }],
    });
    expect(missing.statusCode, missing.body).toBe(422);
    expect(missing.json().code).toBe('event_products_invalid');
  });

  it('instrutor só cria com curso próprio: sem curso ou com curso alheio, 403', async () => {
    const own = await create(instructor, { courseId: course.id });
    expect(own.statusCode, own.body).toBe(201);
    expect(own.json().items[0]).toMatchObject({ courseId: course.id, createdBy: instructor.id });
    const noCourse = await create(instructor);
    expect(noCourse.statusCode, noCourse.body).toBe(403);
    expect(noCourse.json().code).toBe('permission_denied');
    const foreign = await create(instructor, { courseId: otherCourse.id });
    expect(foreign.statusCode, foreign.body).toBe(403);
  });

  it('erros da regra: 422 com o código; fora do contrato: 400', async () => {
    const starts = new Date(Date.now() + 2 * DAY);
    const reversed = await create(manager, {
      startsAt: starts.toISOString(),
      endsAt: new Date(starts.getTime() - HOUR).toISOString(),
    });
    expect(reversed.statusCode, reversed.body).toBe(422);
    expect(reversed.json().code).toBe('event_time_invalid');
    const tooLong = await create(manager, {
      startsAt: starts.toISOString(),
      endsAt: new Date(starts.getTime() + 13 * HOUR).toISOString(),
    });
    expect(tooLong.statusCode, tooLong.body).toBe(422);
    expect(tooLong.json().code).toBe('event_time_invalid');

    const blank = await create(manager, { descriptionMd: '   ' });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json().code).toBe('markdown_invalid');
    const blankTitle = await create(manager, { title: '   ' });
    expect(blankTitle.statusCode, blankTitle.body).toBe(422);
    expect(blankTitle.json().code).toBe('event_title_invalid');
    const http = await create(manager, { streamUrl: 'http://meet.example.test/sala' });
    expect(http.statusCode, http.body).toBe(422);
    expect(http.json().code).toBe('event_stream_url_invalid');
    const noCourse = await create(manager, { courseId: randomUUID() });
    expect(noCourse.statusCode, noCourse.body).toBe(422);
    expect(noCourse.json().code).toBe('event_course_invalid');
    const noLesson = await create(manager, { recordingLessonId: randomUUID() });
    expect(noLesson.statusCode, noLesson.body).toBe(422);
    expect(noLesson.json().code).toBe('event_recording_invalid');

    for (const invalid of [
      { repeatWeeks: 27 },
      { repeatWeeks: 0 },
      { kind: 'festa' },
      { audience: 'ninguem' },
      { startsAt: 'amanhã' },
      { title: 'x'.repeat(161) },
      { extra: true },
    ]) {
      const response = await create(manager, invalid);
      expect(response.statusCode, JSON.stringify(invalid)).toBe(400);
      expect(response.json().code).toBe('validation_failed');
    }
  });
});

describe('listEvents e getEvent', () => {
  it('lista com filtros e paginação; o instrutor só vê e lê os eventos dos próprios cursos', async () => {
    const own = await made(manager, { courseId: course.id });
    const foreign = await made(manager, { courseId: otherCourse.id });
    const loose = await made(manager);

    const byCourse = await call({ method: 'GET', url: `${BASE}?courseId=${course.id}`, as: admin });
    expect(byCourse.statusCode, byCourse.body).toBe(200);
    const ids = byCourse.json().items.map((item: { id: string }) => item.id);
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(foreign.id);
    expect(byCourse.json().serverTime).toEqual(expect.any(String));

    const mine = await call({ method: 'GET', url: BASE, as: instructor });
    expect(mine.statusCode, mine.body).toBe(200);
    const mineIds = mine.json().items.map((item: { id: string }) => item.id);
    expect(mineIds).toContain(own.id);
    expect(mineIds).not.toContain(foreign.id);
    expect(mineIds).not.toContain(loose.id);
    for (const item of mine.json().items) expect(item.courseId).toBe(course.id);

    // Período: `from` inclusive, `to` exclusivo.
    const from = encodeURIComponent(own.startsAt as string);
    const window = await call({
      method: 'GET',
      url: `${BASE}?courseId=${course.id}&from=${from}&to=${from}`,
      as: manager,
    });
    expect(window.statusCode, window.body).toBe(200);
    expect(window.json().items).toHaveLength(0);

    const page = await call({ method: 'GET', url: `${BASE}?limit=1`, as: manager });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().items).toHaveLength(1);
    expect(page.json().nextCursor).toEqual(expect.any(String));
    const next = await call({
      method: 'GET',
      url: `${BASE}?limit=1&cursor=${encodeURIComponent(page.json().nextCursor)}`,
      as: manager,
    });
    expect(next.statusCode, next.body).toBe(200);
    expect(next.json().items[0].id).not.toBe(page.json().items[0].id);

    expect((await call({ method: 'GET', url: `${BASE}?from=ontem`, as: manager })).statusCode).toBe(
      400,
    );

    const read = await call({ method: 'GET', url: url(own.id), as: instructor });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().id).toBe(own.id);
    expect((await call({ method: 'GET', url: url(foreign.id), as: instructor })).statusCode).toBe(
      404,
    );
    expect((await call({ method: 'GET', url: url(loose.id), as: instructor })).statusCode).toBe(
      404,
    );
    expect((await call({ method: 'GET', url: url(randomUUID()), as: admin })).statusCode).toBe(404);
    expect((await call({ method: 'GET', url: url('nao-e-uuid'), as: admin })).statusCode).toBe(400);
  });
});

describe('updateEvent', () => {
  it('altera campos, limpa com null, troca o público e audita só os nomes dos campos', async () => {
    const event = await made(manager, { streamUrl: STREAM, courseId: course.id });
    const edited = await patch(manager, event.id, {
      title: 'Título novo',
      streamUrl: null,
      courseId: null,
      recordingLessonId: course.lessons[0],
      audience: 'product',
      products: [{ productType: 'course', productId: course.id }],
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      id: event.id,
      title: 'Título novo',
      streamUrl: null,
      courseId: null,
      recordingLessonId: course.lessons[0],
      audience: 'product',
      products: [{ productId: course.id }],
    });
    const back = await patch(manager, event.id, { audience: 'active', streamUrl: STREAM });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ audience: 'active', products: [], streamUrl: STREAM });
    const audit = await auditOf(test, event.id, 'event.update');
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('sala-secreta');
  });

  it('instrutor edita o evento do próprio curso, não o tira dele e não alcança os alheios', async () => {
    const own = await made(manager, { courseId: course.id });
    const foreign = await made(manager, { courseId: otherCourse.id });
    const edited = await patch(instructor, own.id, { descriptionMd: 'Pauta _nova_.' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().descriptionHtml).toContain('<em>nova</em>');
    const detach = await patch(instructor, own.id, { courseId: null });
    expect(detach.statusCode, detach.body).toBe(403);
    expect(detach.json().code).toBe('permission_denied');
    expect((await patch(instructor, own.id, { courseId: otherCourse.id })).statusCode).toBe(403);
    expect((await patch(instructor, foreign.id, { title: 'Invasão' })).statusCode).toBe(404);
  });

  it('erros: 422 da regra para o par resultante, 409 no cancelado, 400 no corpo vazio, 404', async () => {
    const event = await made(manager);
    const reversed = await patch(manager, event.id, {
      endsAt: new Date(Date.parse(event.startsAt as string) - HOUR).toISOString(),
    });
    expect(reversed.statusCode, reversed.body).toBe(422);
    expect(reversed.json().code).toBe('event_time_invalid');
    const blank = await patch(manager, event.id, { descriptionMd: ' \n ' });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json().code).toBe('markdown_invalid');
    const empty = await patch(manager, event.id, {});
    expect(empty.statusCode, empty.body).toBe(400);
    expect((await patch(manager, randomUUID(), { title: 'Nada' })).statusCode).toBe(404);

    expect((await cancel(manager, event.id)).statusCode).toBe(200);
    const canceled = await patch(manager, event.id, { title: 'Tarde demais' });
    expect(canceled.statusCode, canceled.body).toBe(409);
    expect(canceled.json().code).toBe('event_canceled');
  });
});

describe('cancelEvent', () => {
  it('cancela, é idempotente e audita uma vez; fora do alcance do instrutor, 404', async () => {
    const event = await made(manager, { courseId: otherCourse.id });
    expect((await cancel(instructor, event.id)).statusCode).toBe(404);
    const first = await cancel(outsider, event.id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ id: event.id, status: 'canceled' });
    expect(first.json().canceledAt).toEqual(expect.any(String));
    const again = await cancel(manager, event.id);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().canceledAt).toBe(first.json().canceledAt);
    const audit = await auditOf(test, event.id, 'event.cancel');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: outsider.id, actorRole: 'instructor' });
    expect((await cancel(manager, randomUUID())).statusCode).toBe(404);

    const listed = await call({
      method: 'GET',
      url: `${BASE}?courseId=${otherCourse.id}`,
      as: manager,
    });
    expect(listed.json().items.find((item: { id: string }) => item.id === event.id)).toMatchObject({
      status: 'canceled',
    });
  });
});

describe('deleteEvent', () => {
  it('apaga (também o cancelado) com auditoria; depois, 404; instrutor alheio, 404', async () => {
    const event = await made(manager, { courseId: course.id });
    expect((await call({ method: 'DELETE', url: url(event.id), as: outsider })).statusCode).toBe(
      404,
    );
    expect((await cancel(manager, event.id)).statusCode).toBe(200);
    const removed = await call({ method: 'DELETE', url: url(event.id), as: instructor });
    expect(removed.statusCode, removed.body).toBe(204);
    expect(removed.body).toBe('');
    expect(await auditOf(test, event.id, 'event.delete')).toHaveLength(1);
    expect((await call({ method: 'GET', url: url(event.id), as: admin })).statusCode).toBe(404);
    expect((await call({ method: 'DELETE', url: url(event.id), as: admin })).statusCode).toBe(404);
  });
});

describe('POST /api/v1/images (event_cover)', () => {
  it('gerente e admin enviam a capa 16:9 e a usam no evento; instrutor recebe 403', async () => {
    for (const actor of [manager, admin]) {
      const sent = await uploadImage(test, actor, { purpose: 'event_cover' });
      expect(sent.statusCode, sent.body).toBe(201);
      const image = sent.json();
      expect(image).toMatchObject({ purpose: 'event_cover', width: 32, height: 18 });
      expect(image.variants).toEqual([
        { width: 480, height: 270, url: `/api/v1/images/${image.id}/480.webp` },
        { width: 1280, height: 720, url: `/api/v1/images/${image.id}/1280.webp` },
      ]);
      const event = await made(actor, { coverImageId: image.id });
      expect(event.coverImageId).toBe(image.id);
      const cleared = await patch(actor, event.id, { coverImageId: null });
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect(cleared.json().coverImageId).toBeNull();
    }

    const denied = await uploadImage(test, instructor, { purpose: 'event_cover' });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().code).toBe('permission_denied');
  });

  it('imagem de outra finalidade não serve de capa do evento: 422 cover_image_invalid', async () => {
    const sent = await uploadImage(test, manager, { purpose: 'product_cover' });
    expect(sent.statusCode, sent.body).toBe(201);
    const wrong = await create(manager, { coverImageId: sent.json().id });
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.json().code).toBe('cover_image_invalid');
  });
});
