import { randomUUID } from 'node:crypto';
import {
  grantManualEntitlement,
  publishAnnouncement,
  type Role,
  revokeManualEntitlement,
} from '@nuva-edu/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Browser,
  COOKIE,
  createUser,
  isolatedDatabase,
  type Reply,
  TEST_PASSWORD,
  type TestUser,
} from '../accounts.ts';
import { createTestApp, type TestApp } from '../helpers.ts';
import { openSse, type SseConnection } from '../sse-client.ts';

// Mural de novidades do aluno (spec 025; tarefa 617). Banco só deste arquivo: o contador, a
// ordem da lista e o limite de três fixadas dependem de todas as linhas da tabela, que cada teste
// esvazia antes de começar. Toda rota é chamada pelo HTTP: a validação de resposta do contrato
// roda em cada uma. As novidades são gravadas direto na tabela (a gestão é da admin-api).

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Marca no Markdown das novidades: o aluno só recebe o HTML. */
const MARKDOWN_ONLY = 'so-no-markdown-617';
const KEYS = [
  'bodyHtml',
  'coverImageId',
  'id',
  'linkLabel',
  'linkUrl',
  'pinned',
  'publishedAt',
  'title',
  'unread',
];

let database: Awaited<ReturnType<typeof isolatedDatabase>>;
let test: TestApp;
let baseUrl: string;
let manager: TestUser;
let admin: TestUser;

function scan(reply: Reply): void {
  const text = JSON.stringify(reply.headers) + reply.body;
  expect(text).not.toContain(TEST_PASSWORD);
  expect(text).not.toContain(MARKDOWN_ONLY);
}

async function loggedIn(user: TestUser): Promise<Browser> {
  const browser = new Browser(test.app, scan);
  expect((await browser.login(user.email)).statusCode).toBe(200);
  return browser;
}

/**
 * Aluno cadastrado há 30 dias (ou `createdAgo`): novidade publicada antes do cadastro não conta
 * como não lida, então os testes recuam o cadastro para enxergar as que eles mesmos gravam.
 */
async function student(
  createdAgo: number = 30 * DAY,
  role: Role = 'student',
): Promise<{ user: TestUser; browser: Browser }> {
  const user = await createUser(test.db, { role });
  await test.db
    .updateTable('users')
    .set({ createdAt: new Date(Date.now() - createdAgo) })
    .where('id', '=', user.id)
    .execute();
  return { user, browser: await loggedIn(user) };
}

async function makeCourse(): Promise<string> {
  const course = await test.db
    .insertInto('courses')
    .values({
      slug: `curso-${randomUUID().slice(0, 13)}`,
      title: 'Curso das novidades',
      summary: 'Resumo do curso das novidades',
      accessMode: 'paid',
      priceCents: 9900,
      status: 'published',
      publishedAt: new Date(),
      level: 'beginner',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return course.id;
}

function asAdmin() {
  return {
    actor: { id: admin.id, role: 'admin' as Role },
    context: { ip: '127.0.0.1', userAgent: null, requestId: 'teste-617' },
  };
}

/** Concede o curso e devolve o id do direito, para a revogação. */
async function grant(user: TestUser, courseId: string): Promise<string> {
  const granted = await grantManualEntitlement(test.db, asAdmin(), user.id, {
    productType: 'course',
    productId: courseId,
    reason: 'Teste das rotas de novidades',
  });
  return granted.entitlement.id;
}

interface AnnouncementOptions {
  status?: 'draft' | 'scheduled' | 'published' | 'archived';
  /** Há quanto tempo foi publicada, em ms. Padrão: 1 hora. */
  publishedAgo?: number;
  pinned?: boolean;
  audience?: 'all' | 'active';
  /** Curso do público `product`. */
  productCourseId?: string;
  title?: string;
  linkUrl?: string;
  linkLabel?: string;
}

async function makeAnnouncement(options: AnnouncementOptions = {}): Promise<string> {
  const status = options.status ?? 'published';
  const publishedAt = new Date(Date.now() - (options.publishedAgo ?? 60 * MINUTE));
  const wasPublished = status === 'published' || status === 'archived';
  const row = await test.db
    .insertInto('announcements')
    .values({
      title: options.title ?? 'Turma nova aberta',
      bodyMd: `Inscrições **abertas**. <!-- ${MARKDOWN_ONLY} -->`,
      bodyHtml: '<p>Inscrições <strong>abertas</strong>.</p>',
      audience: options.productCourseId ? 'product' : (options.audience ?? 'all'),
      linkUrl: options.linkUrl ?? null,
      linkLabel: options.linkLabel ?? null,
      status,
      pinned: options.pinned ?? false,
      publishAt: status === 'scheduled' ? new Date(Date.now() + DAY) : null,
      publishedAt: wasPublished ? publishedAt : null,
      archivedAt: status === 'archived' ? new Date() : null,
      authorId: manager.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (options.productCourseId) {
    await test.db
      .insertInto('announcementProducts')
      .values({
        announcementId: row.id,
        productType: 'course',
        productId: options.productCourseId,
      })
      .execute();
  }
  return row.id;
}

interface Item {
  id: string;
  pinned: boolean;
  unread: boolean;
  publishedAt: string;
}

async function list(browser: Browser, query = ''): Promise<{ items: Item[]; nextCursor: string }> {
  const reply = await browser.request('GET', `/api/v1/announcements${query}`);
  expect(reply.statusCode, reply.body).toBe(200);
  return reply.json();
}

async function ids(browser: Browser): Promise<string[]> {
  return (await list(browser)).items.map((item) => item.id);
}

async function unread(browser: Browser): Promise<number> {
  const reply = await browser.request('GET', '/api/v1/announcements/unread-count');
  expect(reply.statusCode, reply.body).toBe(200);
  expect(Object.keys(reply.json())).toEqual(['unreadCount']);
  return reply.json().unreadCount;
}

beforeAll(async () => {
  database = await isolatedDatabase();
  test = createTestApp({ DATABASE_URL: database.url });
  // O teste do contador em tempo real usa o fluxo SSE de verdade: a API escuta numa porta, e o
  // `inject` continua valendo para o resto.
  baseUrl = await test.app.listen({ port: 0, host: '127.0.0.1' });
  manager = await createUser(test.db, { role: 'manager', name: 'Gerente das Novidades' });
  admin = await createUser(test.db, { role: 'admin', name: 'Admin das Novidades' });
}, 120_000);

beforeEach(async () => {
  await test.db.deleteFrom('announcementProducts').execute();
  await test.db.deleteFrom('announcements').execute();
});

afterAll(async () => {
  expect(test.logText()).not.toContain(TEST_PASSWORD);
  await test.close();
  await database.drop();
});

describe('sessão e CSRF', () => {
  it('sem sessão, as quatro rotas respondem 401', async () => {
    const visitor = new Browser(test.app, scan);
    const id = await makeAnnouncement();
    for (const [method, url] of [
      ['GET', '/api/v1/announcements'],
      ['GET', '/api/v1/announcements/unread-count'],
      ['POST', '/api/v1/announcements/seen'],
      ['GET', `/api/v1/announcements/${id}`],
    ] as const) {
      const reply = await visitor.request(method, url);
      expect(reply.statusCode, `${method} ${url}`).toBe(401);
      expect(reply.json().code).toBe('unauthenticated');
    }
  });

  it('abrir o mural sem o X-CSRF-Token: 403, e nada é marcado', async () => {
    const { user, browser } = await student();
    await makeAnnouncement();
    const reply = await browser.request('POST', '/api/v1/announcements/seen', { csrf: false });
    expect(reply.statusCode, reply.body).toBe(403);
    expect(reply.json().code).toBe('csrf_token_invalid');
    expect(await unread(browser)).toBe(1);
    const profile = await test.db
      .selectFrom('profiles')
      .select('announcementsSeenAt')
      .where('userId', '=', user.id)
      .executeTakeFirst();
    expect(profile?.announcementsSeenAt ?? null).toBeNull();
  });

  it('conta com suspensão full perde a sessão: 401; com suspensão posting, continua lendo', async () => {
    const full = await student();
    const posting = await student();
    const id = await makeAnnouncement();
    await test.db
      .updateTable('users')
      .set({ suspendedKind: 'full', suspendedAt: new Date(), suspendedReason: 'teste 617' })
      .where('id', '=', full.user.id)
      .execute();
    await test.db
      .updateTable('users')
      .set({ suspendedKind: 'posting', suspendedAt: new Date(), suspendedReason: 'teste 617' })
      .where('id', '=', posting.user.id)
      .execute();

    for (const [method, url] of [
      ['GET', '/api/v1/announcements'],
      ['GET', '/api/v1/announcements/unread-count'],
      ['POST', '/api/v1/announcements/seen'],
      ['GET', `/api/v1/announcements/${id}`],
    ] as const) {
      const reply = await full.browser.request(method, url);
      expect(reply.statusCode, `${method} ${url}`).toBe(401);
    }
    expect(await ids(posting.browser)).toEqual([id]);
    expect(await unread(posting.browser)).toBe(1);
  });
});

describe('GET /announcements', () => {
  it('devolve a novidade no formato do contrato, sem Markdown, público, autor nem estado', async () => {
    const { browser } = await student();
    const id = await makeAnnouncement({
      title: 'Imersão de dezembro',
      linkUrl: '/eventos',
      linkLabel: 'Ver a agenda',
    });
    const reply = await browser.request('GET', '/api/v1/announcements');
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.headers['cache-control']).toBe('private, no-cache');
    const page = reply.json();
    expect(page.nextCursor).toBeNull();
    expect(page.items).toHaveLength(1);
    expect(Object.keys(page.items[0]).sort()).toEqual(KEYS);
    expect(page.items[0]).toMatchObject({
      id,
      title: 'Imersão de dezembro',
      bodyHtml: '<p>Inscrições <strong>abertas</strong>.</p>',
      coverImageId: null,
      linkUrl: '/eventos',
      linkLabel: 'Ver a agenda',
      pinned: false,
      unread: true,
    });
    expect(page.items[0].publishedAt).toMatch(ISO);
  });

  it('rascunho, agendada e arquivada não aparecem', async () => {
    const { browser } = await student();
    const published = await makeAnnouncement();
    await makeAnnouncement({ status: 'draft' });
    await makeAnnouncement({ status: 'scheduled' });
    await makeAnnouncement({ status: 'archived' });
    expect(await ids(browser)).toEqual([published]);
    expect(await unread(browser)).toBe(1);
  });

  it('respeita o público: all, active e product; a equipe vê todas', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const otherCourse = await makeCourse();
    const forAll = await makeAnnouncement({ publishedAgo: 10 * MINUTE });
    const forActive = await makeAnnouncement({ audience: 'active', publishedAgo: 20 * MINUTE });
    const forProduct = await makeAnnouncement({
      productCourseId: course,
      publishedAgo: 30 * MINUTE,
    });
    const forOther = await makeAnnouncement({
      productCourseId: otherCourse,
      publishedAgo: 40 * MINUTE,
    });

    // Usuário sem direito algum: só a de todos.
    expect(await ids(browser)).toEqual([forAll]);
    expect(await unread(browser)).toBe(1);

    // Com o direito ao curso: entra no público `active` e no `product` daquele curso.
    await grant(user, course);
    expect(await ids(browser)).toEqual([forAll, forActive, forProduct]);
    expect(await unread(browser)).toBe(3);

    const staff = await student(30 * DAY, 'instructor');
    expect(await ids(staff.browser)).toEqual([forAll, forActive, forProduct, forOther]);
    expect(await unread(staff.browser)).toBe(4);
  });

  it('quem perde o acesso ao produto deixa de ver e de contar a novidade restrita', async () => {
    const { user, browser } = await student();
    const course = await makeCourse();
    const forAll = await makeAnnouncement({ publishedAgo: 10 * MINUTE });
    const restricted = await makeAnnouncement({
      productCourseId: course,
      publishedAgo: 20 * MINUTE,
    });
    const entitlementId = await grant(user, course);
    expect(await ids(browser)).toEqual([forAll, restricted]);
    expect(await unread(browser)).toBe(2);
    expect((await browser.request('GET', `/api/v1/announcements/${restricted}`)).statusCode).toBe(
      200,
    );

    await revokeManualEntitlement(test.db, asAdmin(), entitlementId, {
      reason: 'Teste da perda de acesso às novidades',
    });
    expect(await ids(browser)).toEqual([forAll]);
    expect(await unread(browser)).toBe(1);
    expect((await browser.request('GET', `/api/v1/announcements/${restricted}`)).statusCode).toBe(
      404,
    );
  });

  it('fixadas no topo; depois, da mais recente para a mais antiga', async () => {
    const { browser } = await student();
    const old = await makeAnnouncement({ publishedAgo: 5 * DAY });
    const pinnedOld = await makeAnnouncement({ publishedAgo: 9 * DAY, pinned: true });
    const recent = await makeAnnouncement({ publishedAgo: MINUTE });
    const pinnedRecent = await makeAnnouncement({ publishedAgo: 2 * DAY, pinned: true });
    const middle = await makeAnnouncement({ publishedAgo: DAY });

    const page = await list(browser);
    expect(page.items.map((item) => item.id)).toEqual([
      pinnedRecent,
      pinnedOld,
      recent,
      middle,
      old,
    ]);
    expect(page.items.map((item) => item.pinned)).toEqual([true, true, false, false, false]);
  });

  it('sem limit, a página tem 20; o cursor continua sem repetir nem perder item', async () => {
    const { browser } = await student();
    const created: string[] = [];
    for (let index = 0; index < 23; index += 1) {
      created.push(
        await makeAnnouncement({ publishedAgo: (index + 1) * MINUTE, pinned: index === 22 }),
      );
    }
    // A fixada (a mais antiga) abre a lista; as demais, da mais recente para a mais antiga.
    const expected = [created[22], ...created.slice(0, 22)];

    const first = await list(browser);
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await list(browser, `?cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((item) => item.id)).toEqual(expected);

    // Com limit explícito, o cursor atravessa a fronteira entre fixadas e não fixadas.
    const seen: string[] = [];
    let query = '?limit=1';
    for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
      const page = await list(browser, query);
      expect(page.items).toHaveLength(1);
      seen.push(...page.items.map((item) => item.id));
      query = `?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`;
    }
    expect(seen).toEqual(expected.slice(0, 3));
    expect((await list(browser, '?limit=100')).items).toHaveLength(23);
  });

  it('limit fora da faixa e cursor fora do formato: 400 validation_failed', async () => {
    const { browser } = await student();
    for (const query of ['?limit=0', '?limit=101', '?limit=dez', '?cursor=nao-e-cursor']) {
      const reply = await browser.request('GET', `/api/v1/announcements${query}`);
      expect(reply.statusCode, query).toBe(400);
      expect(reply.json().code).toBe('validation_failed');
    }
  });
});

describe('não lidas', () => {
  it('listar e ler não marcam; POST /seen zera o contador e grava a hora do servidor', async () => {
    const { user, browser } = await student();
    const first = await makeAnnouncement({ publishedAgo: 2 * MINUTE });
    await makeAnnouncement({ publishedAgo: MINUTE });

    expect(await unread(browser)).toBe(2);
    expect((await list(browser)).items.map((item) => item.unread)).toEqual([true, true]);
    expect((await browser.request('GET', `/api/v1/announcements/${first}`)).statusCode).toBe(200);
    expect(await unread(browser)).toBe(2);

    const reply = await browser.request('POST', '/api/v1/announcements/seen');
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.headers['cache-control']).toBe('no-store');
    const seen = reply.json();
    expect(Object.keys(seen).sort()).toEqual(['seenAt', 'unreadCount']);
    expect(seen.unreadCount).toBe(0);
    expect(seen.seenAt).toMatch(ISO);
    expect(Math.abs(new Date(seen.seenAt).getTime() - Date.now())).toBeLessThan(MINUTE);
    const profile = await test.db
      .selectFrom('profiles')
      .select('announcementsSeenAt')
      .where('userId', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(profile.announcementsSeenAt?.toISOString()).toBe(seen.seenAt);

    expect(await unread(browser)).toBe(0);
    expect((await list(browser)).items.map((item) => item.unread)).toEqual([false, false]);

    // Repetir é seguro; a novidade seguinte volta a contar, e só ela.
    const again = await browser.request('POST', '/api/v1/announcements/seen');
    expect(again.statusCode, again.body).toBe(200);
    const draft = await makeAnnouncement({ status: 'draft', title: 'Publicada depois' });
    await publishAnnouncement(test.db, manager.id, draft);
    expect(await unread(browser)).toBe(1);
    const page = await list(browser);
    expect(page.items.map((item) => [item.id, item.unread])).toEqual([
      [draft, true],
      [expect.any(String), false],
      [expect.any(String), false],
    ]);
  });

  it('o contador é de cada usuário: abrir o mural de um não mexe no do outro', async () => {
    const one = await student();
    const other = await student();
    await makeAnnouncement();
    expect((await one.browser.request('POST', '/api/v1/announcements/seen')).statusCode).toBe(200);
    expect(await unread(one.browser)).toBe(0);
    expect(await unread(other.browser)).toBe(1);
  });

  it('usuário novo vê as novidades anteriores ao cadastro, mas elas não contam como não lidas', async () => {
    const before = await makeAnnouncement({ publishedAgo: 2 * DAY });
    const { browser } = await student(DAY);
    const after = await makeAnnouncement({ publishedAgo: MINUTE });

    expect(await unread(browser)).toBe(1);
    const page = await list(browser);
    expect(page.items.map((item) => [item.id, item.unread])).toEqual([
      [after, true],
      [before, false],
    ]);
    const old = await browser.request('GET', `/api/v1/announcements/${before}`);
    expect(old.json()).toMatchObject({ id: before, unread: false });
  });
});

describe('GET /announcements/{id}', () => {
  it('devolve a novidade publicada do público do usuário', async () => {
    const { browser } = await student();
    const id = await makeAnnouncement({ pinned: true, linkUrl: 'https://example.com/turma' });
    const reply = await browser.request('GET', `/api/v1/announcements/${id}`);
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.headers['cache-control']).toBe('private, no-cache');
    expect(Object.keys(reply.json()).sort()).toEqual(KEYS);
    expect(reply.json()).toMatchObject({
      id,
      pinned: true,
      linkUrl: 'https://example.com/turma',
      linkLabel: null,
      unread: true,
    });
  });

  it('rascunho, agendada, arquivada, fora do público e inexistente: 404', async () => {
    const { browser } = await student();
    const course = await makeCourse();
    const hidden = [
      await makeAnnouncement({ status: 'draft' }),
      await makeAnnouncement({ status: 'scheduled' }),
      await makeAnnouncement({ status: 'archived' }),
      await makeAnnouncement({ productCourseId: course }),
      await makeAnnouncement({ audience: 'active' }),
      randomUUID(),
    ];
    for (const id of hidden) {
      const reply = await browser.request('GET', `/api/v1/announcements/${id}`);
      expect(reply.statusCode, reply.body).toBe(404);
      expect(reply.json().code).toBe('not_found');
    }
    // A equipe lê a restrita, mas não o que não está publicado.
    const staff = await loggedIn(manager);
    expect((await staff.request('GET', `/api/v1/announcements/${hidden[3]}`)).statusCode).toBe(200);
    expect((await staff.request('GET', `/api/v1/announcements/${hidden[0]}`)).statusCode).toBe(404);
  });

  it('id fora do formato: 400 do contrato', async () => {
    const { browser } = await student();
    const reply = await browser.request('GET', '/api/v1/announcements/nao-e-uuid');
    expect(reply.statusCode, reply.body).toBe(400);
  });
});

describe('contador em tempo real (SSE)', () => {
  const connections: SseConnection[] = [];
  afterAll(() => {
    for (const connection of connections.splice(0)) {
      connection.close();
    }
  });

  async function stream(browser: Browser): Promise<SseConnection> {
    const connection = await openSse(`${baseUrl}/api/v1/stream`, {
      cookie: `${COOKIE}=${browser.cookie}`,
    });
    connections.push(connection);
    expect(connection.status).toBe(200);
    return connection;
  }

  it('publicar avisa announcement.published, com o contador, só a quem vê a novidade', async () => {
    const inside = await student();
    const outside = await student();
    const course = await makeCourse();
    await grant(inside.user, course);
    await makeAnnouncement({ publishedAgo: MINUTE });
    const mine = await stream(inside.browser);
    const theirs = await stream(outside.browser);

    // Restrita ao curso: só quem tem o direito recebe; o contador soma a que já estava lá.
    const restricted = await makeAnnouncement({ status: 'draft', productCourseId: course });
    await publishAnnouncement(test.db, manager.id, restricted);
    const frame = await mine.next();
    expect(frame.event).toBe('announcement.published');
    expect(frame.id).toMatch(/^\d+$/);
    expect(JSON.parse(frame.data ?? '{}')).toEqual({ announcementId: restricted, unreadCount: 2 });
    await expect(theirs.next(300)).rejects.toThrow();

    // O número do evento é o mesmo da rota do contador.
    expect(await unread(inside.browser)).toBe(2);
    expect(await unread(outside.browser)).toBe(1);

    // Para todos: os dois recebem, cada um com o próprio contador.
    const open = await makeAnnouncement({ status: 'draft' });
    await publishAnnouncement(test.db, manager.id, open);
    expect(JSON.parse((await mine.next()).data ?? '{}')).toEqual({
      announcementId: open,
      unreadCount: 3,
    });
    expect(JSON.parse((await theirs.next()).data ?? '{}')).toEqual({
      announcementId: open,
      unreadCount: 2,
    });
  }, 20_000);
});
