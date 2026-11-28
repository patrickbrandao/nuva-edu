import { type OpenTicketInput, openTicket } from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Actor, auditOf, type CallOptions, callAs, createActor, deniedBy } from '../actors.ts';
import { createTestApp, TEST_PASSWORD, type TestApp } from '../helpers.ts';
import { makeCourse, type TestCourse } from '../learning-fixtures.ts';

// Chamados na admin-api (spec 023): as quatro rotas, o alcance por papel e as regras do núcleo
// vistas pelo HTTP. Cada chamado nasce de um aluno novo, por causa do limite de 5 por dia.

let test: TestApp;
let admin: Actor;
let manager: Actor;
let instructor: Actor;
let outsider: Actor;
let course: TestCourse;

beforeAll(async () => {
  test = createTestApp();
  [admin, manager, instructor, outsider] = await Promise.all([
    createActor(test, 'admin'),
    createActor(test, 'manager'),
    createActor(test, 'instructor'),
    createActor(test, 'instructor'),
  ]);
  course = await makeCourse(test, { ownerId: instructor.id, lessons: 1 });
  await test.app.ready();
}, 30_000);
afterAll(async () => {
  await test?.close();
});

const call = (options: CallOptions) => callAs(test, options);

async function open(input: Partial<OpenTicketInput> = {}) {
  const student = await createActor(test, 'student');
  const ticket = await openTicket(test.db, student.id, {
    kind: 'question',
    subject: 'Dúvida sobre a aula',
    bodyMd: 'Não entendi o **exemplo** da aula.',
    ...input,
  });
  return { student, id: ticket.id };
}

const url = (id: string) => `/api/v1/tickets/${id}`;
const patch = (as: Actor, id: string, payload: object) =>
  call({ method: 'PATCH', url: url(id), as, payload });
const reply = (as: Actor, id: string, payload: object) =>
  call({ method: 'POST', url: `${url(id)}/messages`, as, payload });

describe('acesso às rotas', () => {
  it('recusa quem não tem ticket.handle, a falta de sessão e a escrita sem CSRF', async () => {
    const { student, id } = await open();
    const asStudent = await call({ method: 'GET', url: '/api/v1/tickets', as: student });
    expect(asStudent.statusCode, asStudent.body).toBe(403);
    expect((await call({ method: 'GET', url: url(id), as: student })).statusCode).toBe(403);
    expect((await patch(student, id, { status: 'closed' })).statusCode).toBe(403);
    expect((await reply(student, id, { bodyMd: 'Resposta' })).statusCode).toBe(403);
    const anonymous = await test.app.inject({ method: 'GET', url: '/api/v1/tickets' });
    expect(anonymous.statusCode).toBe(401);
    const noCsrf = await call({
      method: 'PATCH',
      url: url(id),
      as: manager,
      payload: { status: 'pending' },
      csrf: null,
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(await auditOf(test, id, 'ticket.set_status')).toHaveLength(0);
  });
});

describe('listTickets', () => {
  it('filtra por curso, tipo, estado e responsável e limita o instrutor ao próprio conteúdo', async () => {
    const content = await open({ courseId: course.id });
    const payment = await open({ kind: 'payment', courseId: course.id });
    const list = (as: Actor, query: string) =>
      call({ method: 'GET', url: `/api/v1/tickets?courseId=${course.id}${query}`, as });

    const all = await list(manager, '');
    expect(all.statusCode, all.body).toBe(200);
    expect(
      all
        .json()
        .items.map((item: { id: string }) => item.id)
        .sort(),
    ).toEqual([content.id, payment.id].sort());
    expect(all.json().items[0]).toMatchObject({
      status: 'open',
      reportsCount: 1,
      assignee: null,
      course: { id: course.id, title: course.title },
    });

    const byKind = await list(manager, '&kind=payment&status=open&assigneeId=none');
    expect(byKind.statusCode, byKind.body).toBe(200);
    expect(byKind.json().items).toHaveLength(1);
    expect(byKind.json().items[0]).toMatchObject({
      id: payment.id,
      kind: 'payment',
      user: { id: payment.student.id },
    });
    expect((await list(manager, `&assigneeId=${manager.id}`)).json().items).toHaveLength(0);
    expect((await list(manager, '&status=closed')).json().items).toHaveLength(0);

    const own = await list(instructor, '');
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json().items.map((item: { id: string }) => item.id)).toEqual([content.id]);
    expect((await list(outsider, '')).json().items).toHaveLength(0);

    const paged = await list(manager, '&limit=1');
    expect(paged.json().items).toHaveLength(1);
    expect(paged.json().nextCursor).toEqual(expect.any(String));
  });

  it('recusa filtro fora do contrato', async () => {
    for (const query of ['status=aberto', 'kind=outro', 'assigneeId=ninguem', 'courseId=1']) {
      const response = await call({ method: 'GET', url: `/api/v1/tickets?${query}`, as: admin });
      expect(response.statusCode, query).toBe(400);
    }
  });
});

describe('getTicket', () => {
  it('entrega a conversa e o contexto do aluno sem a senha', async () => {
    const { student, id } = await open({ courseId: course.id });
    const response = await call({ method: 'GET', url: url(id), as: manager });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      id,
      kind: 'question',
      status: 'open',
      user: { id: student.id },
      followers: [],
      userContext: {
        account: { role: 'student', emailVerified: true, suspendedKind: null },
        products: [],
        recentOrders: [],
      },
    });
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toMatchObject({ fromStaff: false, internal: false });
    expect(body.userContext.account.email).toEqual(expect.any(String));
    expect(Object.keys(body.userContext.account).sort()).toEqual(
      ['createdAt', 'email', 'emailVerified', 'lastLoginAt', 'role', 'suspendedKind'].sort(),
    );
    expect(response.body.toLowerCase()).not.toContain('password');
    expect(response.body).not.toContain(TEST_PASSWORD);
  });

  it('dá ao instrutor só os produtos e esconde o que está fora do alcance', async () => {
    const content = await open({ courseId: course.id });
    const payment = await open({ kind: 'payment', courseId: course.id });
    const loose = await open();

    const own = await call({ method: 'GET', url: url(content.id), as: instructor });
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json().userContext).toEqual({ account: null, products: [], recentOrders: [] });

    for (const [actor, id] of [
      [outsider, content.id],
      [instructor, payment.id],
      [instructor, loose.id],
      [admin, crypto.randomUUID()],
    ] as const) {
      const response = await call({ method: 'GET', url: url(id), as: actor });
      expect(response.statusCode, response.body).toBe(404);
    }
    expect((await call({ method: 'GET', url: url('abc'), as: admin })).statusCode).toBe(400);
  });
});

describe('replyToTicket', () => {
  it('responde, passa o chamado a pending e audita com o contexto da requisição', async () => {
    const { id } = await open();
    const response = await reply(manager, id, { bodyMd: 'Veja o **módulo 2**.' });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({
      author: { id: manager.id },
      fromStaff: true,
      internal: false,
      bodyMd: 'Veja o **módulo 2**.',
    });
    expect(response.json().bodyHtml).toContain('<strong>');
    const detail = await call({ method: 'GET', url: url(id), as: manager });
    expect(detail.json().status).toBe('pending');
    expect(detail.json().messages).toHaveLength(2);
    const [audit] = await auditOf(test, id, 'ticket.reply');
    expect(audit).toMatchObject({
      actorUserId: manager.id,
      actorRole: 'manager',
      origin: 'admin_panel',
      ip: '203.0.113.21',
    });
    expect(audit?.details).toMatchObject({ messageId: response.json().id, internal: false });
  });

  it('grava nota interna sem mudar o estado, inclusive em chamado fechado', async () => {
    const { id } = await open();
    const note = await reply(manager, id, { bodyMd: 'Aluno já ligou ontem.', internal: true });
    expect(note.statusCode, note.body).toBe(201);
    expect(note.json().internal).toBe(true);
    expect((await call({ method: 'GET', url: url(id), as: manager })).json().status).toBe('open');

    expect((await patch(manager, id, { status: 'closed' })).statusCode).toBe(200);
    const closed = await reply(manager, id, { bodyMd: 'Ainda dá tempo?' });
    expect(closed.statusCode, closed.body).toBe(409);
    expect(closed.json().code).toBe('ticket_closed');
    const late = await reply(manager, id, { bodyMd: 'Encerrado por telefone.', internal: true });
    expect(late.statusCode, late.body).toBe(201);
    expect(await auditOf(test, id, 'ticket.reply')).toHaveLength(2);
  });

  it('recusa corpo inválido e chamado fora do alcance', async () => {
    const { id } = await open({ courseId: course.id });
    expect((await reply(manager, id, {})).statusCode).toBe(400);
    expect((await reply(manager, id, { bodyMd: '' })).statusCode).toBe(400);
    expect((await reply(manager, id, { bodyMd: 'x'.repeat(10_001) })).statusCode).toBe(400);
    expect((await reply(manager, id, { bodyMd: 'Oi', publico: true })).statusCode).toBe(400);
    const blank = await reply(manager, id, { bodyMd: '   ' });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json().code).toBe('markdown_invalid');
    expect((await reply(outsider, id, { bodyMd: 'Olá' })).statusCode).toBe(404);
    expect((await reply(instructor, id, { bodyMd: 'Olá' })).statusCode).toBe(201);
  });
});

describe('updateTicket', () => {
  it('muda estado, responsável e tipo, cada um com o seu registro de auditoria', async () => {
    const { id } = await open();
    const response = await patch(manager, id, {
      status: 'pending',
      assigneeId: manager.id,
      kind: 'access',
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      id,
      status: 'pending',
      kind: 'access',
      assignee: { id: manager.id },
      userContext: { recentOrders: [] },
    });
    for (const action of ['ticket.set_status', 'ticket.assign', 'ticket.set_kind']) {
      const rows = await auditOf(test, id, action);
      expect(rows, action).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorUserId: manager.id, ip: '203.0.113.21' });
    }
    // Valor igual ao atual não muda nada nem gera registro.
    expect((await patch(manager, id, { status: 'pending' })).statusCode).toBe(200);
    expect(await auditOf(test, id, 'ticket.set_status')).toHaveLength(1);

    const unassigned = await patch(manager, id, { assigneeId: null });
    expect(unassigned.statusCode, unassigned.body).toBe(200);
    expect(unassigned.json().assignee).toBeNull();
  });

  it('devolve os erros de regra do núcleo', async () => {
    const { student, id } = await open();
    expect((await patch(manager, id, {})).statusCode).toBe(400);
    expect((await patch(manager, id, { status: 'aberto' })).statusCode).toBe(400);
    expect((await patch(manager, id, { subject: 'Outro' })).statusCode).toBe(400);

    const assignee = await patch(manager, id, { assigneeId: student.id });
    expect(assignee.statusCode, assignee.body).toBe(422);
    expect(assignee.json().code).toBe('ticket_assignee_invalid');
    // Instrutor sem alcance sobre o chamado também não pode ser o responsável.
    const unreachable = await patch(manager, id, { assigneeId: instructor.id });
    expect(unreachable.statusCode, unreachable.body).toBe(422);
    expect(unreachable.json().code).toBe('ticket_assignee_invalid');

    expect((await patch(manager, id, { status: 'resolved' })).statusCode).toBe(200);
    const transition = await patch(manager, id, { status: 'pending' });
    expect(transition.statusCode, transition.body).toBe(422);
    expect(transition.json().code).toBe('ticket_transition_invalid');

    expect((await patch(manager, id, { status: 'closed' })).statusCode).toBe(200);
    const closed = await patch(manager, id, { status: 'open' });
    expect(closed.statusCode, closed.body).toBe(409);
    expect(closed.json().code).toBe('ticket_closed');
    expect((await patch(manager, crypto.randomUUID(), { status: 'open' })).statusCode).toBe(404);
  });

  it('deixa refund e privacy só com o admin, com a recusa auditada', async () => {
    const refund = await open({ kind: 'refund' });
    const before = (await deniedBy(test, manager.id)).length;
    const denied = await patch(manager, refund.id, { status: 'resolved' });
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json().code).toBe('permission_denied');
    expect((await patch(manager, refund.id, { kind: 'payment' })).statusCode).toBe(403);
    const rows = await deniedBy(test, manager.id);
    expect(rows).toHaveLength(before + 2);
    expect(rows.at(-1)).toMatchObject({ targetId: refund.id, actorRole: 'manager' });
    expect(rows.at(-1)?.details).toMatchObject({ permission: 'ticket.handle' });

    // O gerente ainda atende: responde, atribui e muda para um estado que não encerra.
    expect((await patch(manager, refund.id, { assigneeId: manager.id })).statusCode).toBe(200);
    expect((await reply(manager, refund.id, { bodyMd: 'Encaminhado.' })).statusCode).toBe(201);

    const question = await open();
    expect((await patch(manager, question.id, { kind: 'privacy' })).statusCode).toBe(403);

    const resolved = await patch(admin, refund.id, { status: 'resolved' });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect(resolved.json()).toMatchObject({ status: 'resolved', kind: 'refund' });
    expect(resolved.json().resolvedAt).toEqual(expect.any(String));
    expect((await patch(admin, question.id, { kind: 'privacy' })).statusCode).toBe(200);
  });

  it('limita o instrutor ao próprio conteúdo, à própria atribuição e aos tipos de conteúdo', async () => {
    const { id } = await open({ courseId: course.id });
    expect((await patch(outsider, id, { status: 'pending' })).statusCode).toBe(404);

    const other = await patch(instructor, id, { assigneeId: manager.id });
    expect(other.statusCode, other.body).toBe(403);
    const self = await patch(instructor, id, { assigneeId: instructor.id });
    expect(self.statusCode, self.body).toBe(200);
    expect(self.json().assignee).toMatchObject({ id: instructor.id });
    expect(self.json().userContext.account).toBeNull();

    expect((await patch(instructor, id, { kind: 'payment' })).statusCode).toBe(403);
    const bug = await patch(instructor, id, { kind: 'bug', status: 'resolved' });
    expect(bug.statusCode, bug.body).toBe(200);
    expect(bug.json()).toMatchObject({ kind: 'bug', status: 'resolved' });
    expect((await deniedBy(test, instructor.id)).length).toBeGreaterThanOrEqual(2);
  });
});
