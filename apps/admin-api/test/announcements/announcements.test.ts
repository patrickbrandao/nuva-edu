import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Actor, auditOf, type CallOptions, callAs, createActor } from '../actors.ts';
import { createTestApp, type TestApp } from '../helpers.ts';
import { uploadImage } from '../image-fixtures.ts';
import { makeCourse, type TestCourse } from '../learning-fixtures.ts';

// Novidades na admin-api (spec 025): as oito rotas, o alcance por papel (instrutor só nas
// novidades restritas aos próprios cursos, sem fixar), os estados, o limite de fixadas e as
// regras do núcleo vistas pelo HTTP, mais a capa `content_image` no envio de imagens.

let test: TestApp;
let admin: Actor;
let manager: Actor;
let instructor: Actor;
let outsider: Actor;
let student: Actor;
let course: TestCourse;
let otherCourse: TestCourse;

const DAY = 24 * 3_600_000;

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
const BASE = '/api/v1/announcements';
const url = (id: string) => `${BASE}/${id}`;

function body(overrides: Record<string, unknown> = {}) {
  return {
    title: `Novidade ${randomUUID().slice(0, 8)}`,
    bodyMd: 'Chegou um **curso novo**.',
    ...overrides,
  };
}

const ownProducts = () => ({
  audience: 'product',
  products: [{ productType: 'course', productId: course.id }],
});
const foreignProducts = () => ({
  audience: 'product',
  products: [{ productType: 'course', productId: otherCourse.id }],
});

const create = (as: Actor, overrides: Record<string, unknown> = {}) =>
  call({ method: 'POST', url: BASE, as, payload: body(overrides) });
const patch = (as: Actor, id: string, payload: object) =>
  call({ method: 'PATCH', url: url(id), as, payload });
const read = (as: Actor, id: string) => call({ method: 'GET', url: url(id), as });
const remove = (as: Actor, id: string) => call({ method: 'DELETE', url: url(id), as });
const publish = (as: Actor, id: string, payload?: object) =>
  call({
    method: 'POST',
    url: `${url(id)}/publish`,
    as,
    ...(payload === undefined ? {} : { payload }),
  });
const unschedule = (as: Actor, id: string) =>
  call({ method: 'POST', url: `${url(id)}/unschedule`, as });
const archive = (as: Actor, id: string) => call({ method: 'POST', url: `${url(id)}/archive`, as });

type Made = { id: string; [key: string]: unknown };

/** Cria um rascunho. */
async function made(as: Actor, overrides: Record<string, unknown> = {}): Promise<Made> {
  const response = await create(as, overrides);
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as Made;
}

/** Cria e publica na hora. */
async function published(as: Actor, overrides: Record<string, unknown> = {}): Promise<Made> {
  const draft = await made(as, overrides);
  const response = await publish(as, draft.id);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as Made;
}

describe('acesso às rotas', () => {
  it('recusa quem não tem announcement.publish, a falta de sessão e a escrita sem CSRF', async () => {
    const draft = await made(manager);
    expect((await call({ method: 'GET', url: BASE, as: student })).statusCode).toBe(403);
    expect((await read(student, draft.id)).statusCode).toBe(403);
    expect((await create(student)).statusCode).toBe(403);
    expect((await patch(student, draft.id, { title: 'Outro título' })).statusCode).toBe(403);
    expect((await publish(student, draft.id)).statusCode).toBe(403);
    expect((await unschedule(student, draft.id)).statusCode).toBe(403);
    expect((await archive(student, draft.id)).statusCode).toBe(403);
    expect((await remove(student, draft.id)).statusCode).toBe(403);
    expect((await test.app.inject({ method: 'GET', url: BASE })).statusCode).toBe(401);
    const noCsrf = await call({
      method: 'POST',
      url: `${url(draft.id)}/publish`,
      as: manager,
      csrf: null,
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(await auditOf(test, draft.id, 'announcement.publish')).toHaveLength(0);
    expect((await read(manager, draft.id)).json().status).toBe('draft');
  });
});

describe('createAnnouncement', () => {
  it('cria sempre como rascunho, com os padrões, o HTML saneado e a auditoria', async () => {
    const response = await create(manager, {
      bodyMd: 'Texto com **destaque** e <script>alert(1)</script>.',
      linkUrl: '/cursos/novo',
      linkLabel: 'Ver o curso',
      notify: true,
    });
    expect(response.statusCode, response.body).toBe(201);
    const item = response.json();
    expect(item).toMatchObject({
      status: 'draft',
      audience: 'all',
      products: [],
      pinned: false,
      notify: true,
      linkUrl: '/cursos/novo',
      linkLabel: 'Ver o curso',
      coverImageId: null,
      publishAt: null,
      publishedAt: null,
      archivedAt: null,
      authorId: manager.id,
    });
    expect(item.bodyHtml).toContain('<strong>destaque</strong>');
    expect(item.bodyHtml).not.toContain('<script');
    const audit = await auditOf(test, item.id, 'announcement.create');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: manager.id, actorRole: 'manager' });
  });

  it('público product devolve os produtos com título e slug', async () => {
    const item = await made(manager, ownProducts());
    expect(item).toMatchObject({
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
    expect(missing.json().code).toBe('announcement_products_invalid');
  });

  it('instrutor só cria para os próprios cursos e não fixa: fora disso, 403', async () => {
    const own = await create(instructor, ownProducts());
    expect(own.statusCode, own.body).toBe(201);
    expect(own.json()).toMatchObject({ audience: 'product', authorId: instructor.id });
    for (const denied of [
      {},
      { audience: 'active' },
      foreignProducts(),
      { audience: 'product', products: [] },
      { ...ownProducts(), pinned: true },
    ]) {
      const response = await create(instructor, denied);
      expect(response.statusCode, JSON.stringify(denied)).toBe(403);
      expect(response.json().code).toBe('permission_denied');
    }
  });

  it('erros da regra: 422 com o código; fora do contrato: 400', async () => {
    const rules: Array<[Record<string, unknown>, string]> = [
      [{ title: '    abc    ' }, 'announcement_title_invalid'],
      [{ bodyMd: '   \n ' }, 'markdown_invalid'],
      [{ linkUrl: 'http://exemplo.test/pagina' }, 'announcement_link_invalid'],
      [{ linkUrl: '//exemplo.test' }, 'announcement_link_invalid'],
      [{ linkLabel: 'Sem link' }, 'announcement_link_invalid'],
      [{ coverImageId: randomUUID() }, 'cover_image_invalid'],
    ];
    for (const [overrides, code] of rules) {
      const response = await create(manager, overrides);
      expect(response.statusCode, `${code}: ${response.body}`).toBe(422);
      expect(response.json().code).toBe(code);
    }

    for (const invalid of [
      { title: 'abcd' },
      { title: 'x'.repeat(151) },
      { bodyMd: '' },
      { bodyMd: 'x'.repeat(20_001) },
      { audience: 'ninguem' },
      { pinned: 'sim' },
      { notify: 1 },
      { status: 'published' },
      { notifyAgain: true },
      { extra: true },
      {
        audience: 'product',
        products: Array.from({ length: 51 }, () => ({
          productType: 'course',
          productId: randomUUID(),
        })),
      },
    ]) {
      const response = await create(manager, invalid);
      expect(response.statusCode, JSON.stringify(invalid).slice(0, 80)).toBe(400);
      expect(response.json().code).toBe('validation_failed');
    }
  });
});

describe('listAnnouncements e getAnnouncement', () => {
  it('lista da mais nova para a mais antiga, com filtro de estado e paginação', async () => {
    const draft = await made(manager);
    const live = await published(manager);

    const all = await call({ method: 'GET', url: `${BASE}?limit=100`, as: admin });
    expect(all.statusCode, all.body).toBe(200);
    const ids = all.json().items.map((item: Made) => item.id) as string[];
    expect(ids.indexOf(live.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(live.id)).toBeLessThan(ids.indexOf(draft.id));

    const drafts = await call({ method: 'GET', url: `${BASE}?status=draft&limit=100`, as: admin });
    expect(drafts.statusCode, drafts.body).toBe(200);
    const draftItems = drafts.json().items as Made[];
    expect(draftItems.map((item) => item.id)).toContain(draft.id);
    expect(draftItems.every((item) => item.status === 'draft')).toBe(true);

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

    const invalid = await call({ method: 'GET', url: `${BASE}?status=sumida`, as: manager });
    expect(invalid.statusCode, invalid.body).toBe(400);
    expect(invalid.json().code).toBe('validation_failed');
  });

  it('o instrutor só vê e lê as novidades restritas aos próprios cursos', async () => {
    const own = await made(manager, ownProducts());
    const foreign = await made(manager, foreignProducts());
    const open = await made(manager);

    const mine = await call({ method: 'GET', url: `${BASE}?limit=100`, as: instructor });
    expect(mine.statusCode, mine.body).toBe(200);
    const ids = mine.json().items.map((item: Made) => item.id);
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(foreign.id);
    expect(ids).not.toContain(open.id);

    const got = await read(instructor, own.id);
    expect(got.statusCode, got.body).toBe(200);
    expect(got.json().id).toBe(own.id);
    expect((await read(instructor, foreign.id)).statusCode).toBe(404);
    expect((await read(instructor, open.id)).statusCode).toBe(404);
    expect((await read(admin, randomUUID())).statusCode).toBe(404);
    expect((await read(admin, 'nao-e-uuid')).statusCode).toBe(400);
  });
});

describe('updateAnnouncement', () => {
  it('altera campos, limpa o link com null, troca o público e audita só os nomes', async () => {
    const draft = await made(manager, { linkUrl: 'https://exemplo.test/a', linkLabel: 'Abrir' });
    const edited = await patch(manager, draft.id, {
      title: 'Título novo da novidade',
      bodyMd: 'Texto _novo_ e reservado.',
      linkUrl: null,
      notify: true,
      ...ownProducts(),
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      id: draft.id,
      status: 'draft',
      title: 'Título novo da novidade',
      linkUrl: null,
      linkLabel: null,
      notify: true,
      audience: 'product',
      products: [{ productId: course.id }],
    });
    expect(edited.json().bodyHtml).toContain('<em>novo</em>');
    const back = await patch(manager, draft.id, { audience: 'active' });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ audience: 'active', products: [] });
    const audit = await auditOf(test, draft.id, 'announcement.update');
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('reservado');
  });

  it('instrutor edita a própria, não a tira dos cursos dele, não fixa e não alcança as alheias', async () => {
    const own = await made(manager, ownProducts());
    const foreign = await made(manager, foreignProducts());
    const edited = await patch(instructor, own.id, { bodyMd: 'Pauta **nova**.' });
    expect(edited.statusCode, edited.body).toBe(200);
    for (const denied of [{ audience: 'all' }, foreignProducts(), { pinned: true }]) {
      const response = await patch(instructor, own.id, denied);
      expect(response.statusCode, JSON.stringify(denied)).toBe(403);
      expect(response.json().code).toBe('permission_denied');
    }
    expect((await patch(instructor, foreign.id, { title: 'Invasão total' })).statusCode).toBe(404);
  });

  it('notifyAgain: 422 fora de publicada; na publicada, renova o publishedAt', async () => {
    const draft = await made(manager);
    const early = await patch(manager, draft.id, { notifyAgain: true });
    expect(early.statusCode, early.body).toBe(422);
    expect(early.json().code).toBe('announcement_not_published');

    const live = await publish(manager, draft.id);
    expect(live.statusCode, live.body).toBe(200);
    const quiet = await patch(manager, draft.id, { title: 'Edição sem novo aviso' });
    expect(quiet.statusCode, quiet.body).toBe(200);
    expect(quiet.json().publishedAt).toBe(live.json().publishedAt);

    const again = await patch(manager, draft.id, { notifyAgain: true });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().status).toBe('published');
    expect(Date.parse(again.json().publishedAt)).toBeGreaterThan(
      Date.parse(live.json().publishedAt),
    );
    expect(again.json()).not.toHaveProperty('notifyAgain');
  });

  it('erros: 422 no corpo só com notifyAgain false, 400 no corpo vazio, 409 na arquivada, 404', async () => {
    const live = await published(manager);
    const nothing = await patch(manager, live.id, { notifyAgain: false });
    expect(nothing.statusCode, nothing.body).toBe(422);
    expect(nothing.json().code).toBe('announcement_patch_empty');
    const empty = await patch(manager, live.id, {});
    expect(empty.statusCode, empty.body).toBe(400);
    expect(empty.json().code).toBe('validation_failed');
    const blank = await patch(manager, live.id, { bodyMd: ' \n ' });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json().code).toBe('markdown_invalid');
    const label = await patch(manager, live.id, { linkLabel: 'Sem link' });
    expect(label.statusCode, label.body).toBe(422);
    expect(label.json().code).toBe('announcement_link_invalid');
    for (const invalid of [{ notifyAgain: 'sim' }, { pinned: 0 }, { status: 'draft' }]) {
      expect((await patch(manager, live.id, invalid)).statusCode, JSON.stringify(invalid)).toBe(
        400,
      );
    }
    expect((await patch(manager, randomUUID(), { title: 'Nada aqui' })).statusCode).toBe(404);

    expect((await archive(manager, live.id)).statusCode).toBe(200);
    const late = await patch(manager, live.id, { title: 'Tarde demais' });
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json().code).toBe('announcement_archived');
  });
});

describe('publishAnnouncement', () => {
  it('sem corpo e sem Content-Type publica na hora, com auditoria; repetir não avisa de novo', async () => {
    const draft = await made(manager);
    // `publish` sem `payload`: a requisição sai sem corpo e sem `Content-Type`.
    const response = await publish(manager, draft.id);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ id: draft.id, status: 'published', publishAt: null });
    expect(response.json().publishedAt).toEqual(expect.any(String));
    const audit = await auditOf(test, draft.id, 'announcement.publish');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: manager.id, actorRole: 'manager' });

    const again = await publish(manager, draft.id, {});
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().publishedAt).toBe(response.json().publishedAt);
    expect(await auditOf(test, draft.id, 'announcement.publish')).toHaveLength(1);
  });

  it('corpo vazio, publishAt nulo ou já passado também publicam na hora', async () => {
    for (const payload of [
      {},
      { publishAt: null },
      { publishAt: new Date(Date.now() - DAY).toISOString() },
    ]) {
      const draft = await made(admin);
      const response = await publish(admin, draft.id, payload);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().status, JSON.stringify(payload)).toBe('published');
    }
  });

  it('data futura agenda, chamar de novo troca o horário ou publica; unschedule devolve a rascunho', async () => {
    const draft = await made(manager);
    const when = new Date(Date.now() + 2 * DAY).toISOString();
    const scheduled = await publish(manager, draft.id, { publishAt: when });
    expect(scheduled.statusCode, scheduled.body).toBe(200);
    expect(scheduled.json()).toMatchObject({ status: 'scheduled', publishedAt: null });
    expect(Date.parse(scheduled.json().publishAt)).toBe(Date.parse(when));
    expect(await auditOf(test, draft.id, 'announcement.schedule')).toHaveLength(1);

    const later = new Date(Date.now() + 5 * DAY).toISOString();
    const moved = await publish(manager, draft.id, { publishAt: later });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(Date.parse(moved.json().publishAt)).toBe(Date.parse(later));

    const back = await unschedule(manager, draft.id);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ status: 'draft', publishAt: null });
    expect(await auditOf(test, draft.id, 'announcement.unschedule')).toHaveLength(1);
    // Em rascunho, devolve como está, sem novo registro.
    const idle = await unschedule(manager, draft.id);
    expect(idle.statusCode, idle.body).toBe(200);
    expect(await auditOf(test, draft.id, 'announcement.unschedule')).toHaveLength(1);

    expect((await publish(manager, draft.id, { publishAt: when })).json().status).toBe('scheduled');
    const now = await publish(manager, draft.id);
    expect(now.statusCode, now.body).toBe(200);
    expect(now.json()).toMatchObject({ status: 'published' });

    const tooLate = await unschedule(manager, draft.id);
    expect(tooLate.statusCode, tooLate.body).toBe(409);
    expect(tooLate.json().code).toBe('announcement_not_scheduled');
  });

  it('publishAt malformado é barrado pelo formato do contrato: 400, sem mudar o estado', async () => {
    const draft = await made(manager);
    for (const publishAt of [
      'amanhã',
      '2027-13-01T10:00:00Z',
      '2027-02-30T10:00:00Z',
      '2027-01-01',
      '2027-01-01T25:00:00Z',
      '',
      1_800_000_000_000,
      true,
    ]) {
      const response = await publish(manager, draft.id, { publishAt });
      expect(response.statusCode, `${String(publishAt)}: ${response.body}`).toBe(400);
      expect(response.json().code).toBe('validation_failed');
    }
    const extra = await publish(manager, draft.id, { when: 'agora' });
    expect(extra.statusCode, extra.body).toBe(400);
    expect((await read(manager, draft.id)).json().status).toBe('draft');
  });

  it('arquivada: 409; instrutor publica a própria e não alcança a alheia; inexistente: 404', async () => {
    const live = await published(manager);
    expect((await archive(manager, live.id)).statusCode).toBe(200);
    const dead = await publish(manager, live.id);
    expect(dead.statusCode, dead.body).toBe(409);
    expect(dead.json().code).toBe('announcement_archived');

    const own = await made(instructor, ownProducts());
    const mine = await publish(instructor, own.id);
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().status).toBe('published');
    const foreign = await made(manager, foreignProducts());
    expect((await publish(instructor, foreign.id)).statusCode).toBe(404);
    expect((await unschedule(instructor, foreign.id)).statusCode).toBe(404);
    expect((await publish(manager, randomUUID())).statusCode).toBe(404);
    expect((await unschedule(manager, randomUUID())).statusCode).toBe(404);
  });
});

describe('archiveAnnouncement', () => {
  it('arquiva a publicada, solta a fixação, é idempotente e audita uma vez', async () => {
    const live = await published(manager, { pinned: true });
    expect(live.pinned).toBe(true);
    const first = await archive(manager, live.id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ id: live.id, status: 'archived', pinned: false });
    expect(first.json().archivedAt).toEqual(expect.any(String));
    const again = await archive(admin, live.id);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().archivedAt).toBe(first.json().archivedAt);
    expect(await auditOf(test, live.id, 'announcement.archive')).toHaveLength(1);
  });

  it('rascunho ou agendada: 409 announcement_not_published; fora do alcance: 404', async () => {
    const draft = await made(manager, foreignProducts());
    const early = await archive(manager, draft.id);
    expect(early.statusCode, early.body).toBe(409);
    expect(early.json().code).toBe('announcement_not_published');
    const when = new Date(Date.now() + DAY).toISOString();
    expect((await publish(manager, draft.id, { publishAt: when })).statusCode).toBe(200);
    const scheduled = await archive(manager, draft.id);
    expect(scheduled.statusCode, scheduled.body).toBe(409);
    expect(scheduled.json().code).toBe('announcement_not_published');
    expect((await archive(instructor, draft.id)).statusCode).toBe(404);
    expect((await archive(manager, randomUUID())).statusCode).toBe(404);
  });
});

describe('fixadas', () => {
  it('a quarta fixada é recusada na criação e na edição; arquivar uma abre a vaga', async () => {
    const pinned: Made[] = [];
    for (let index = 0; index < 3; index += 1) {
      pinned.push(await published(manager, { pinned: true }));
    }
    const fourth = await create(admin, { pinned: true });
    expect(fourth.statusCode, fourth.body).toBe(422);
    expect(fourth.json().code).toBe('announcement_pinned_limit');
    const plain = await made(admin);
    const viaPatch = await patch(admin, plain.id, { pinned: true });
    expect(viaPatch.statusCode, viaPatch.body).toBe(422);
    expect(viaPatch.json().code).toBe('announcement_pinned_limit');
    // Quem já está fixada continua editável.
    const kept = await patch(admin, (pinned[1] as Made).id, {
      pinned: true,
      title: 'Segue fixada',
    });
    expect(kept.statusCode, kept.body).toBe(200);

    expect((await archive(admin, (pinned[0] as Made).id)).statusCode).toBe(200);
    const now = await patch(admin, plain.id, { pinned: true });
    expect(now.statusCode, now.body).toBe(200);
    expect(now.json().pinned).toBe(true);

    // Solta as vagas para os outros testes do arquivo.
    expect((await patch(admin, plain.id, { pinned: false })).statusCode).toBe(200);
    for (const item of pinned.slice(1)) {
      expect((await remove(admin, item.id)).statusCode).toBe(204);
    }
  });
});

describe('deleteAnnouncement', () => {
  it('apaga em qualquer estado, com auditoria; depois, 404; instrutor alheio, 404', async () => {
    const scheduled = await made(manager, ownProducts());
    const when = new Date(Date.now() + DAY).toISOString();
    expect((await publish(manager, scheduled.id, { publishAt: when })).statusCode).toBe(200);
    expect((await remove(outsider, scheduled.id)).statusCode).toBe(404);
    const removed = await remove(instructor, scheduled.id);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(removed.body).toBe('');
    expect(await auditOf(test, scheduled.id, 'announcement.delete')).toHaveLength(1);
    expect((await read(admin, scheduled.id)).statusCode).toBe(404);
    expect((await remove(admin, scheduled.id)).statusCode).toBe(404);

    const archived = await published(manager);
    expect((await archive(manager, archived.id)).statusCode).toBe(200);
    expect((await remove(manager, archived.id)).statusCode).toBe(204);
  });
});

describe('POST /api/v1/images (content_image)', () => {
  it('instrutor, gerente e admin enviam a capa na proporção original e a usam na novidade', async () => {
    for (const actor of [instructor, manager, admin]) {
      const sent = await uploadImage(test, actor, { purpose: 'content_image' });
      expect(sent.statusCode, sent.body).toBe(201);
      const image = sent.json();
      expect(image).toMatchObject({ purpose: 'content_image', width: 32, height: 18 });
      expect(image.variants).toHaveLength(1);
      expect(image.variants[0]).toMatchObject({
        width: 1600,
        url: `/api/v1/images/${image.id}/1600.webp`,
      });
      const item = await made(
        actor,
        actor === instructor
          ? { ...ownProducts(), coverImageId: image.id }
          : { coverImageId: image.id },
      );
      expect(item.coverImageId).toBe(image.id);
      const cleared = await patch(actor, item.id, { coverImageId: null });
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect(cleared.json().coverImageId).toBeNull();
      const restored = await patch(actor, item.id, { coverImageId: image.id });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(restored.json().coverImageId).toBe(image.id);
    }

    const denied = await uploadImage(test, student, { purpose: 'content_image' });
    expect(denied.statusCode, denied.body).toBe(403);
  });

  it('imagem de outra finalidade não serve de capa da novidade: 422 cover_image_invalid', async () => {
    const sent = await uploadImage(test, manager, { purpose: 'product_cover' });
    expect(sent.statusCode, sent.body).toBe(201);
    const wrong = await create(manager, { coverImageId: sent.json().id });
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.json().code).toBe('cover_image_invalid');
    const draft = await made(manager);
    const viaPatch = await patch(manager, draft.id, { coverImageId: sent.json().id });
    expect(viaPatch.statusCode, viaPatch.body).toBe(422);
    expect(viaPatch.json().code).toBe('cover_image_invalid');
  });
});
