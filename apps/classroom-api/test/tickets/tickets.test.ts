import { randomUUID } from 'node:crypto';
import { replyToTicket } from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, createUser, type Reply, TEST_PASSWORD, type TestUser } from '../accounts.ts';
import { createTestApp, type TestApp } from '../helpers.ts';

// Chamados de suporte do aluno e "Reportar problema" (spec 023; tarefa 603). Toda rota é chamada
// pelo HTTP: a validação de resposta do contrato roda em cada uma. O catálogo é gravado direto
// nas tabelas e o atendimento da equipe vem do núcleo (as escritas são da admin-api). Cada teste
// usa contas próprias: o limite é de 5 chamados por conta em 24 horas.

const VIDEO_URL = 'https://youtu.be/segredo-video-603';
const FILE_URL = 'https://arquivos.exemplo.test/segredo-ebook-603.pdf';
const INTERNAL_NOTE = 'Nota interna sigilosa 603';

let test: TestApp;
let manager: TestUser;

/** Nenhuma resposta do classroom traz o campo `internal`, o texto da nota interna nem a senha. */
function scan(reply: Reply): void {
  const text = JSON.stringify(reply.headers) + reply.body;
  expect(text).not.toContain(TEST_PASSWORD);
  expect(text).not.toContain(INTERNAL_NOTE);
  expect(reply.body).not.toContain('"internal"');
}

async function student(): Promise<{ user: TestUser; browser: Browser }> {
  const user = await createUser(test.db);
  const browser = new Browser(test.app, scan);
  expect((await browser.login(user.email)).statusCode).toBe(200);
  return { user, browser };
}

function open(browser: Browser, payload: Record<string, unknown> = {}): Promise<Reply> {
  return browser.request('POST', '/api/v1/tickets', {
    payload: {
      kind: 'question',
      subject: 'Dúvida sobre a plataforma',
      bodyMd: 'Como faço para **baixar** o material?',
      ...payload,
    },
  });
}

type Mode = 'open' | 'paid';

function productValues(prefix: string, mode: Mode, title: string) {
  return {
    slug: `${prefix}-${randomUUID().slice(0, 13)}`,
    title,
    summary: `Resumo de ${title}`,
    accessMode: mode,
    priceCents: mode === 'open' ? null : 9900,
    status: 'published',
    publishedAt: new Date(),
  };
}

async function makeLesson(mode: Mode): Promise<{ courseId: string; lessonId: string }> {
  const course = await test.db
    .insertInto('courses')
    .values({ ...productValues('curso', mode, 'Curso dos chamados'), level: 'beginner' })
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
      title: 'Aula com link',
      videoUrl: VIDEO_URL,
      videoProvider: 'youtube',
      durationSeconds: 60,
      isSample: false,
      status: 'published',
      position: 0,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { courseId: course.id, lessonId: lesson.id };
}

async function makeEbook(mode: Mode): Promise<string> {
  const ebook = await test.db
    .insertInto('ebooks')
    .values({
      ...productValues('ebook', mode, 'Ebook dos chamados'),
      fileUrl: FILE_URL,
      pages: 12,
      authorName: 'Ana',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return ebook.id;
}

beforeAll(async () => {
  test = createTestApp();
  manager = await createUser(test.db, { role: 'manager', name: 'Gerente de Suporte' });
}, 30_000);

afterAll(async () => {
  await test?.close();
});

describe('chamados do aluno', () => {
  it('abre, lista, lê, responde e resolve o próprio chamado', async () => {
    const { user, browser } = await student();
    const course = await makeLesson('open');

    const created = await open(browser, { lessonId: course.lessonId });
    expect(created.statusCode, created.body).toBe(201);
    const ticket = created.json();
    expect(ticket).toMatchObject({
      kind: 'question',
      subject: 'Dúvida sobre a plataforma',
      status: 'open',
      relation: 'owner',
      reportsCount: 1,
      lessonId: course.lessonId,
      courseId: course.courseId,
      orderId: null,
      ebookId: null,
    });
    expect(ticket.messages).toHaveLength(1);
    expect(ticket.messages[0]).toMatchObject({
      author: { id: user.id },
      fromStaff: false,
      bodyMd: 'Como faço para **baixar** o material?',
    });
    expect(ticket.messages[0].bodyHtml).toContain('<strong>baixar</strong>');

    // O contexto da requisição vai para a auditoria.
    const audit = await test.db
      .selectFrom('auditLog')
      .select(['actorUserId', 'origin', 'requestId'])
      .where('action', '=', 'ticket.open')
      .where('targetId', '=', ticket.id)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actorUserId: user.id, origin: 'classroom' });
    expect(audit.requestId).toBe(created.headers['x-request-id']);

    const list = await browser.request('GET', '/api/v1/tickets');
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.json().items[0]).toMatchObject({ id: ticket.id, relation: 'owner' });
    expect(list.json().items[0]).not.toHaveProperty('messages');
    const filtered = await browser.request('GET', '/api/v1/tickets?status=resolved');
    expect(filtered.statusCode, filtered.body).toBe(200);
    expect(filtered.json().items).toEqual([]);
    const badStatus = await browser.request('GET', '/api/v1/tickets?status=nenhum');
    expect(badStatus.statusCode).toBe(400);

    const reply = await browser.request('POST', `/api/v1/tickets/${ticket.id}/messages`, {
      payload: { bodyMd: 'Mais um detalhe.' },
    });
    expect(reply.statusCode, reply.body).toBe(201);
    expect(reply.json()).toMatchObject({
      author: { id: user.id },
      fromStaff: false,
      bodyMd: 'Mais um detalhe.',
    });
    expect(Object.keys(reply.json()).sort()).toEqual(
      ['author', 'bodyHtml', 'bodyMd', 'createdAt', 'fromStaff', 'id'].sort(),
    );

    const resolved = await browser.request('POST', `/api/v1/tickets/${ticket.id}/resolve`);
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({ id: ticket.id, status: 'resolved' });
    expect(resolved.json().resolvedAt).not.toBeNull();
    expect(resolved.json().messages).toHaveLength(2);
    const again = await browser.request('POST', `/api/v1/tickets/${ticket.id}/resolve`);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().resolvedAt).toBe(resolved.json().resolvedAt);

    // Responder dentro do prazo reabre.
    const reopen = await browser.request('POST', `/api/v1/tickets/${ticket.id}/messages`, {
      payload: { bodyMd: 'Ainda não resolveu.' },
    });
    expect(reopen.statusCode, reopen.body).toBe(201);
    const read = await browser.request('GET', `/api/v1/tickets/${ticket.id}`);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({ status: 'open', resolvedAt: null });
    expect(read.json().messages).toHaveLength(3);
  });

  it('nota interna da equipe nunca chega ao aluno; a resposta pública chega', async () => {
    const { browser } = await student();
    const created = await open(browser);
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();

    await replyToTicket(test.db, manager.id, id, { bodyMd: INTERNAL_NOTE, internal: true });
    await replyToTicket(test.db, manager.id, id, { bodyMd: 'Resposta da equipe.' });
    const stored = await test.db
      .selectFrom('ticketMessages')
      .select(['internal'])
      .where('ticketId', '=', id)
      .execute();
    expect(stored.filter((message) => message.internal)).toHaveLength(1);

    const read = await browser.request('GET', `/api/v1/tickets/${id}`);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().status).toBe('pending');
    expect(read.json().messages).toHaveLength(2);
    expect(read.json().messages[1]).toMatchObject({
      fromStaff: true,
      bodyMd: 'Resposta da equipe.',
      author: { id: manager.id, displayName: 'Gerente de Suporte' },
    });
    // `scan` confere em cada resposta abaixo que nem a nota nem o campo `internal` saem.
    expect((await browser.request('GET', '/api/v1/tickets')).statusCode).toBe(200);
    const reply = await browser.request('POST', `/api/v1/tickets/${id}/messages`, {
      payload: { bodyMd: 'Obrigada.' },
    });
    expect(reply.statusCode, reply.body).toBe(201);
    const resolved = await browser.request('POST', `/api/v1/tickets/${id}/resolve`);
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json().messages).toHaveLength(3);
  });

  it('chamado de outra pessoa é 404 em toda rota e não aparece na lista', async () => {
    const owner = await student();
    const other = await student();
    const created = await open(owner.browser);
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();

    const read = await other.browser.request('GET', `/api/v1/tickets/${id}`);
    expect(read.statusCode, read.body).toBe(404);
    const reply = await other.browser.request('POST', `/api/v1/tickets/${id}/messages`, {
      payload: { bodyMd: 'Intromissão.' },
    });
    expect(reply.statusCode, reply.body).toBe(404);
    const resolve = await other.browser.request('POST', `/api/v1/tickets/${id}/resolve`);
    expect(resolve.statusCode, resolve.body).toBe(404);
    const list = await other.browser.request('GET', '/api/v1/tickets');
    expect(list.json().items).toEqual([]);
    const missing = await owner.browser.request('GET', `/api/v1/tickets/${randomUUID()}`);
    expect(missing.statusCode).toBe(404);
    const malformed = await owner.browser.request('GET', '/api/v1/tickets/nao-e-uuid');
    expect(malformed.statusCode).toBe(400);
  });

  it('sem sessão é 401 e escrita sem o token CSRF é 403', async () => {
    const visitor = new Browser(test.app, scan);
    expect((await visitor.request('GET', '/api/v1/tickets')).statusCode).toBe(401);
    expect((await open(visitor)).statusCode).toBe(401);

    const { browser } = await student();
    const noCsrf = await browser.request('POST', '/api/v1/tickets', {
      csrf: false,
      payload: { kind: 'bug', subject: 'Sem o token', bodyMd: 'Texto.' },
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(noCsrf.json()).toMatchObject({ code: 'csrf_token_invalid' });
    expect((await browser.request('GET', '/api/v1/tickets')).json().items).toEqual([]);
  });

  it('recusa corpo fora do contrato e as regras do núcleo', async () => {
    const { browser } = await student();

    // Contrato: tipo desconhecido, assunto curto, campo a mais.
    expect((await open(browser, { kind: 'outro' })).statusCode).toBe(400);
    expect((await open(browser, { subject: 'Oi' })).statusCode).toBe(400);
    expect((await open(browser, { internal: true })).statusCode).toBe(400);

    // Núcleo: assunto só de espaços, vínculo inexistente, curso diferente do da aula.
    const blank = await open(browser, { subject: '       ' });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json()).toMatchObject({ code: 'ticket_subject_invalid' });
    const noLesson = await open(browser, { lessonId: randomUUID() });
    expect(noLesson.statusCode, noLesson.body).toBe(422);
    expect(noLesson.json()).toMatchObject({ code: 'ticket_link_invalid' });
    const first = await makeLesson('open');
    const second = await makeLesson('open');
    const mismatch = await open(browser, { lessonId: first.lessonId, courseId: second.courseId });
    expect(mismatch.statusCode, mismatch.body).toBe(422);
    expect(mismatch.json()).toMatchObject({ code: 'ticket_link_invalid' });
    const noOrder = await open(browser, { orderId: randomUUID() });
    expect(noOrder.statusCode, noOrder.body).toBe(422);
    expect(noOrder.json()).toMatchObject({ code: 'ticket_link_invalid' });

    // Nenhuma das recusas gravou chamado.
    expect((await browser.request('GET', '/api/v1/tickets')).json().items).toEqual([]);
  });

  it('chamado fechado não aceita resposta nem resolução: 409 ticket_closed', async () => {
    const { browser } = await student();
    const created = await open(browser);
    const { id } = created.json();
    await test.db
      .updateTable('tickets')
      .set({ status: 'closed', closedAt: new Date() })
      .where('id', '=', id)
      .execute();

    const reply = await browser.request('POST', `/api/v1/tickets/${id}/messages`, {
      payload: { bodyMd: 'Ainda dá?' },
    });
    expect(reply.statusCode, reply.body).toBe(409);
    expect(reply.json()).toMatchObject({ code: 'ticket_closed' });
    const resolve = await browser.request('POST', `/api/v1/tickets/${id}/resolve`);
    expect(resolve.statusCode, resolve.body).toBe(409);
    expect(resolve.json()).toMatchObject({ code: 'ticket_closed' });
    const read = await browser.request('GET', `/api/v1/tickets/${id}`);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().status).toBe('closed');
  });

  it('o sexto chamado em 24 horas é 429 com Retry-After', async () => {
    const { browser } = await student();
    for (let index = 0; index < 5; index += 1) {
      const created = await open(browser, { subject: `Chamado número ${index + 1}` });
      expect(created.statusCode, created.body).toBe(201);
    }
    const sixth = await open(browser, { subject: 'Chamado número 6' });
    expect(sixth.statusCode, sixth.body).toBe(429);
    expect(sixth.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
    const list = await browser.request('GET', '/api/v1/tickets?limit=2');
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toHaveLength(2);
    const next = await browser.request(
      'GET',
      `/api/v1/tickets?limit=10&cursor=${encodeURIComponent(list.json().nextCursor)}`,
    );
    expect(next.statusCode, next.body).toBe(200);
    expect(next.json().items).toHaveLength(3);
  });
});

describe('reportar problema (report-link)', () => {
  it('aula: 201 ao abrir, 200 ao somar; quem acompanha não vê nem responde', async () => {
    const first = await student();
    const second = await student();
    const { courseId, lessonId } = await makeLesson('open');
    const url = `/api/v1/lessons/${lessonId}/report-link`;

    // Sem corpo.
    const created = await first.browser.request('POST', url);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({
      merged: false,
      ticket: {
        kind: 'broken_link',
        status: 'open',
        relation: 'owner',
        reportsCount: 1,
        lessonId,
        courseId,
        subject: 'Link quebrado: Aula com link',
      },
    });
    expect(created.json().ticket).not.toHaveProperty('messages');
    const ticketId = created.json().ticket.id;
    const audit = await test.db
      .selectFrom('auditLog')
      .select('requestId')
      .where('action', '=', 'ticket.open')
      .where('targetId', '=', ticketId)
      .executeTakeFirstOrThrow();
    expect(audit.requestId).toBe(created.headers['x-request-id']);

    // O próprio relato repetido não conta de novo.
    const repeated = await first.browser.request('POST', url, { payload: {} });
    expect(repeated.statusCode, repeated.body).toBe(200);
    expect(repeated.json()).toMatchObject({ merged: true, ticket: { id: ticketId } });
    expect(repeated.json().ticket.reportsCount).toBe(1);

    const merged = await second.browser.request('POST', url, {
      payload: { note: 'Comigo também não abre.' },
    });
    expect(merged.statusCode, merged.body).toBe(200);
    expect(merged.json()).toMatchObject({
      merged: true,
      ticket: { id: ticketId, relation: 'follower', reportsCount: 2 },
    });
    const mergedAgain = await second.browser.request('POST', url);
    expect(mergedAgain.statusCode, mergedAgain.body).toBe(200);
    expect(mergedAgain.json().ticket.reportsCount).toBe(2);

    // Quem acompanha lê o chamado só com o que ele mesmo escreveu, e não responde nem resolve.
    const followed = await second.browser.request('GET', `/api/v1/tickets/${ticketId}`);
    expect(followed.statusCode, followed.body).toBe(200);
    expect(followed.json().relation).toBe('follower');
    expect(followed.json().messages.map((message: { bodyMd: string }) => message.bodyMd)).toEqual([
      'Comigo também não abre.',
    ]);
    const list = await second.browser.request('GET', '/api/v1/tickets');
    expect(list.json().items).toEqual([
      expect.objectContaining({ id: ticketId, relation: 'follower' }),
    ]);
    const reply = await second.browser.request('POST', `/api/v1/tickets/${ticketId}/messages`, {
      payload: { bodyMd: 'Posso responder?' },
    });
    expect(reply.statusCode, reply.body).toBe(403);
    expect(reply.json()).toMatchObject({ code: 'permission_denied' });
    const resolve = await second.browser.request('POST', `/api/v1/tickets/${ticketId}/resolve`);
    expect(resolve.statusCode, resolve.body).toBe(403);
    expect(resolve.json()).toMatchObject({ code: 'permission_denied' });

    // Quem abriu vê a própria conversa, com o link preenchido pelo servidor, sem o relato alheio.
    const owned = await first.browser.request('GET', `/api/v1/tickets/${ticketId}`);
    expect(owned.statusCode, owned.body).toBe(200);
    expect(owned.json().messages).toHaveLength(1);
    expect(owned.json().messages[0].bodyMd).toContain(VIDEO_URL);
    expect(owned.json().reportsCount).toBe(2);
  });

  it('aula: sem acesso é 403 access_denied com reason; inexistente é 404; nota longa é 400', async () => {
    const { browser } = await student();
    const paid = await makeLesson('paid');
    const denied = await browser.request('POST', `/api/v1/lessons/${paid.lessonId}/report-link`, {
      payload: { note: 'Não abre.' },
    });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json()).toMatchObject({ code: 'access_denied' });
    expect(typeof denied.json().reason).toBe('string');
    expect(denied.body).not.toContain(VIDEO_URL);

    const missing = await browser.request('POST', `/api/v1/lessons/${randomUUID()}/report-link`);
    expect(missing.statusCode, missing.body).toBe(404);

    const open = await makeLesson('open');
    const long = await browser.request('POST', `/api/v1/lessons/${open.lessonId}/report-link`, {
      payload: { note: 'x'.repeat(2001) },
    });
    expect(long.statusCode, long.body).toBe(400);
    const noCsrf = await browser.request('POST', `/api/v1/lessons/${open.lessonId}/report-link`, {
      csrf: false,
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(noCsrf.json()).toMatchObject({ code: 'csrf_token_invalid' });
    expect((await browser.request('GET', '/api/v1/tickets')).json().items).toEqual([]);
  });

  it('ebook: 201 ao abrir, 200 ao somar, 403 sem acesso, 404 inexistente', async () => {
    const first = await student();
    const second = await student();
    const ebookId = await makeEbook('open');
    const url = `/api/v1/ebooks/${ebookId}/report-link`;

    const created = await first.browser.request('POST', url, {
      payload: { note: 'O arquivo vem corrompido.' },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({
      merged: false,
      ticket: {
        kind: 'broken_link',
        relation: 'owner',
        ebookId,
        lessonId: null,
        courseId: null,
        subject: 'Link quebrado: Ebook dos chamados',
      },
    });
    const merged = await second.browser.request('POST', url);
    expect(merged.statusCode, merged.body).toBe(200);
    expect(merged.json()).toMatchObject({
      merged: true,
      ticket: { id: created.json().ticket.id, relation: 'follower', reportsCount: 2 },
    });

    const paid = await makeEbook('paid');
    const denied = await first.browser.request('POST', `/api/v1/ebooks/${paid}/report-link`);
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json()).toMatchObject({ code: 'access_denied' });
    expect(typeof denied.json().reason).toBe('string');
    expect(denied.body).not.toContain(FILE_URL);
    const missing = await first.browser.request(
      'POST',
      `/api/v1/ebooks/${randomUUID()}/report-link`,
    );
    expect(missing.statusCode, missing.body).toBe(404);
  });

  it('o relato conta no limite diário: o sexto é 429 com Retry-After', async () => {
    const { browser } = await student();
    for (let index = 0; index < 5; index += 1) {
      expect((await open(browser, { subject: `Chamado número ${index + 1}` })).statusCode).toBe(
        201,
      );
    }
    const { lessonId } = await makeLesson('open');
    const limited = await browser.request('POST', `/api/v1/lessons/${lessonId}/report-link`);
    expect(limited.statusCode, limited.body).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('suspensão', () => {
  async function suspend(user: TestUser, kind: 'posting' | 'full'): Promise<void> {
    await test.db
      .updateTable('users')
      .set({ suspendedKind: kind, suspendedAt: new Date(), suspendedReason: 'teste 603' })
      .where('id', '=', user.id)
      .execute();
  }

  it('full: a sessão antiga recebe 401 em todas as rotas, sem exceção de suporte', async () => {
    const { user, browser } = await student();
    const created = await open(browser);
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();
    const { lessonId } = await makeLesson('open');
    const ebookId = await makeEbook('open');

    // Direto no banco: a sessão antiga continua gravada, como um link antigo aberto.
    await suspend(user, 'full');
    const cookie = browser.cookie;
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/v1/tickets'],
      ['POST', '/api/v1/tickets', { kind: 'access', subject: 'Fui suspensa', bodyMd: 'Por quê?' }],
      ['GET', `/api/v1/tickets/${id}`],
      ['POST', `/api/v1/tickets/${id}/messages`, { bodyMd: 'Alguém?' }],
      ['POST', `/api/v1/tickets/${id}/resolve`],
      ['POST', `/api/v1/lessons/${lessonId}/report-link`],
      ['POST', `/api/v1/ebooks/${ebookId}/report-link`],
    ];
    for (const [method, url, payload] of calls) {
      browser.cookie = cookie;
      const reply = await browser.request(method, url, payload === undefined ? {} : { payload });
      expect(reply.statusCode, `${method} ${url}: ${reply.body}`).toBe(401);
      expect(reply.json()).toMatchObject({ code: 'unauthenticated' });
    }
    const count = await test.db
      .selectFrom('tickets')
      .select((eb) => eb.fn.countAll<string>().as('total'))
      .where('userId', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(Number(count.total)).toBe(1);
    const messages = await test.db
      .selectFrom('ticketMessages')
      .select('id')
      .where('ticketId', '=', id)
      .execute();
    expect(messages).toHaveLength(1);
  });

  it('posting: o suporte continua aberto', async () => {
    const { user, browser } = await student();
    await suspend(user, 'posting');
    const created = await open(browser, { kind: 'access', subject: 'Sobre a minha suspensão' });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json();
    const reply = await browser.request('POST', `/api/v1/tickets/${id}/messages`, {
      payload: { bodyMd: 'Podem rever?' },
    });
    expect(reply.statusCode, reply.body).toBe(201);
    expect((await browser.request('GET', `/api/v1/tickets/${id}`)).statusCode).toBe(200);
    const { lessonId } = await makeLesson('open');
    const report = await browser.request('POST', `/api/v1/lessons/${lessonId}/report-link`);
    expect(report.statusCode, report.body).toBe(201);
  });
});
