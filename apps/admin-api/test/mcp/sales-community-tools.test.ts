import { randomUUID } from 'node:crypto';
import {
  createForumPost,
  createForumReport,
  createForumTopic,
  FakePaymentProvider,
  openTicket,
} from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_PERMISSION_DENIED_TEXT } from '../../src/mcp/execute.ts';
import { COMMUNITY_TOOLS } from '../../src/mcp/tools/community.ts';
import { SALES_TOOLS } from '../../src/mcp/tools/sales.ts';
import { type Actor, callAs, createActor } from '../actors.ts';
import { createIsolatedDatabase, createTestApp, type TestApp } from '../helpers.ts';
import { CURRENCY, checkoutOrder, createPaidCourseAs, makeBuyer } from '../sales/fixtures.ts';
import { makeSubscriber, subscribeAndActivate } from '../subscriptions/fixtures.ts';
import {
  ADMIN_ONLY_TOOLS,
  callTool,
  issueKey,
  keyIdOf,
  listToolNames,
  rpc,
  type ToolResult,
  toolCallsOf,
} from './client.ts';

// Ferramentas de vendas, fórum, moderação e chamados do MCP (spec 027; specs 011, 012, 017,
// 023 e 026): cada uma espelha a operação da admin-api, com a mesma resposta da rota, a
// permissão do papel atual do emissor e a auditoria da ação com `origin = mcp` e a chave.

const provider = new FakePaymentProvider({ currency: CURRENCY });
let database: Awaited<ReturnType<typeof createIsolatedDatabase>>;
let test: TestApp;
let admin: Actor;
let manager: Actor;
let adminKey: string;
let managerKey: string;
let adminKeyId: string;
let managerKeyId: string;

beforeAll(async () => {
  // Banco próprio: o provedor simulado repete os identificadores de cobrança a cada suíte.
  database = await createIsolatedDatabase();
  test = createTestApp(
    { DATABASE_URL: database.url, NUVA_PAYMENT_PROVIDER: 'fake' },
    { paymentProvider: provider },
  );
  [admin, manager] = await Promise.all([createActor(test, 'admin'), createActor(test, 'manager')]);
  await test.app.ready();
  adminKey = await issueKey(test, admin);
  managerKey = await issueKey(test, manager);
  [adminKeyId, managerKeyId] = await Promise.all([
    keyIdOf(test, adminKey),
    keyIdOf(test, managerKey),
  ]);
}, 60_000);
afterAll(async () => {
  await test?.close();
  await database?.drop();
});

/** Ferramentas chamadas com sucesso: o último teste confere que nenhuma ficou de fora. */
const called = new Set<string>();

type Body = Record<string, unknown> & { id: string };

/** Chama (como gerente, por padrão) e exige sucesso; devolve o `structuredContent`. */
async function ok(name: string, args: Record<string, unknown>, key = managerKey): Promise<Body> {
  const result = await callTool(test, key, name, args);
  expect(result.isError, `${name}: ${result.text}`).toBe(false);
  expect(result.protocolError, name).toBeUndefined();
  called.add(name);
  return result.structuredContent as Body;
}

/** Chama e exige erro de ferramenta com o `code` da API. */
async function fails(
  name: string,
  args: Record<string, unknown>,
  code: string,
  key = managerKey,
): Promise<ToolResult> {
  const result = await callTool(test, key, name, args);
  expect(result.isError, `${name}: ${result.text}`).toBe(true);
  expect(result.json?.code, `${name}: ${result.text}`).toBe(code);
  return result;
}

/** O gerente não vê a ferramenta e, chamando-a, é recusado com `denied` na auditoria. */
async function deniedToManager(name: string, args: Record<string, unknown>, permission: string) {
  const result = await callTool(test, managerKey, name, args);
  expect(result.isError, name).toBe(true);
  expect(result.text, name).toBe(MCP_PERMISSION_DENIED_TEXT);
  const record = (await toolCallsOf(test, managerKeyId)).at(-1);
  expect(record, name).toMatchObject({ outcome: 'denied', origin: 'mcp' });
  expect(record?.details, name).toMatchObject({ tool: name, permission });
}

const lastCall = async (keyId: string) => (await toolCallsOf(test, keyId)).at(-1);

/** A resposta da rota para o mesmo pedido, como o painel a recebe. */
async function viaApi(as: Actor, url: string): Promise<unknown> {
  const response = await callAs(test, { method: 'GET', url, as });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

/**
 * Os registros da ação em si (não o `mcp.tool_call`) sobre os alvos: existem e saem todos com
 * `origin = mcp` e a chave, nunca como `admin_panel`.
 */
async function expectMcpAudit(targetIds: string[], actor: Actor, keyId: string, label: string) {
  const rows = await test.db
    .selectFrom('auditLog')
    .select(['action', 'origin', 'mcpKeyId'])
    .where('targetId', 'in', targetIds)
    .where('actorUserId', '=', actor.id)
    .where('action', '!=', 'mcp.tool_call')
    .execute();
  expect(rows.length, label).toBeGreaterThan(0);
  expect(
    rows.filter((row) => row.origin !== 'mcp' || row.mcpKeyId !== keyId),
    label,
  ).toEqual([]);
}

const unique = (prefix: string) => `${prefix} ${randomUUID().slice(0, 8)}`;
const MISSING_ID = '018f0000-0000-7000-8000-000000000000';

describe('vendas', () => {
  it('orders_list e orders_get devolvem o que a rota devolve; orders_refund só para admin', async () => {
    const course = await createPaidCourseAs(test, admin, { priceCents: 20_000 });
    const buyer = await makeBuyer(test);
    const order = await checkoutOrder(test.db, provider, {
      buyer,
      items: [{ productType: 'course', productId: course.id }],
      approve: true,
    });

    const list = await ok('orders_list', { status: 'paid', limit: 10 });
    expect(list).toEqual(await viaApi(manager, '/api/v1/orders?status=paid&limit=10'));
    expect((list.items as Body[]).map((item) => item.id)).toContain(order.orderId);
    // A lista não traz o documento fiscal (spec 011); a ferramenta não acrescenta nada.
    expect(JSON.stringify(list)).not.toContain(buyer.taxId);
    expect(JSON.stringify(list)).not.toMatch(/"taxId"/);

    const detail = await ok('orders_get', { id: order.orderId });
    expect(detail).toEqual(await viaApi(manager, `/api/v1/orders/${order.orderId}`));
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'order',
      targetId: order.orderId,
    });
    await fails('orders_get', { id: MISSING_ID }, 'not_found');

    // Reembolso: recusado ao gerente, sem efeito.
    expect(await listToolNames(test, managerKey)).not.toContain('orders_refund');
    await deniedToManager(
      'orders_refund',
      { id: order.orderId, reason: 'Pedido do aluno' },
      'order.refund',
    );
    expect(
      await test.db
        .selectFrom('refunds')
        .select('id')
        .where('orderId', '=', order.orderId)
        .execute(),
    ).toEqual([]);

    const idempotencyKey = `mcp-${randomUUID()}`;
    const args = { id: order.orderId, reason: 'Pedido do aluno', idempotencyKey };
    const refund = await ok('orders_refund', args, adminKey);
    expect(refund).toMatchObject({ status: 'requested', reason: 'Pedido do aluno' });
    expect(await lastCall(adminKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'order',
      targetId: order.orderId,
    });
    // A mesma chave de idempotência devolve o mesmo reembolso; outro corpo é recusado.
    const again = await ok('orders_refund', args, adminKey);
    expect(again.id).toBe(refund.id);
    await fails(
      'orders_refund',
      { ...args, reason: 'Outro motivo' },
      'idempotency_key_reuse',
      adminKey,
    );
    expect(
      await test.db
        .selectFrom('refunds')
        .select('id')
        .where('orderId', '=', order.orderId)
        .execute(),
    ).toHaveLength(1);
    await expectMcpAudit([order.orderId, refund.id], admin, adminKeyId, 'orders_refund');
    // Sem motivo, a validação é a do contrato.
    await fails('orders_refund', { id: order.orderId }, 'validation_failed', adminKey);
  });

  it('planos: admin lista, cria e edita; gerente é recusado nas três', async () => {
    const title = unique('Plano MCP');
    const groupKey = `grupo-${randomUUID().slice(0, 8)}`;
    const input = { groupKey, title, interval: 'month', priceCents: 9_900 };
    for (const [name, args] of [
      ['plans_list', {}],
      ['plans_create', input],
      ['plans_update', { id: MISSING_ID, title: 'x' }],
    ] as const) {
      await deniedToManager(name, args, 'plan.manage');
    }
    const created = await ok('plans_create', input, adminKey);
    expect(created).toMatchObject({ title, groupKey, priceCents: 9_900, active: true });
    const list = await ok('plans_list', { groupKey }, adminKey);
    expect(list).toEqual(await viaApi(admin, `/api/v1/plans?groupKey=${groupKey}`));
    expect((list.items as Body[]).map((item) => item.id)).toEqual([created.id]);
    const updated = await ok('plans_update', { id: created.id, priceCents: 12_900 }, adminKey);
    expect(updated).toMatchObject({ id: created.id, priceCents: 12_900 });
    expect(await lastCall(adminKeyId)).toMatchObject({ targetType: 'plan', targetId: created.id });
    await expectMcpAudit([created.id], admin, adminKeyId, 'planos');
    await fails('plans_update', { id: MISSING_ID, title: 'x' }, 'not_found', adminKey);
    await fails('plans_create', { title }, 'validation_failed', adminKey);

    // Com uma assinatura do plano, `subscriptions_list` devolve o que a rota devolve.
    const subscriber = await makeSubscriber(test);
    const state = await subscribeAndActivate(test, provider, created.id, subscriber);
    const subscriptions = await ok('subscriptions_list', { planId: created.id });
    expect(subscriptions).toEqual(
      await viaApi(manager, `/api/v1/subscriptions?planId=${created.id}`),
    );
    expect((subscriptions.items as Body[]).map((item) => item.id)).toEqual([state.subscriptionId]);
  });

  it('cupons: admin lista, cria e edita; gerente é recusado nas três', async () => {
    const code = `MCP-${randomUUID().slice(0, 6).toUpperCase()}`;
    const input = { code, kind: 'percent', percentOff: 15 };
    for (const [name, args] of [
      ['coupons_list', {}],
      ['coupons_create', input],
      ['coupons_update', { id: MISSING_ID, active: false }],
    ] as const) {
      await deniedToManager(name, args, 'coupon.manage');
    }
    const created = await ok('coupons_create', input, adminKey);
    expect(created).toMatchObject({ code, kind: 'percent', percentOff: 15, active: true });
    const list = await ok('coupons_list', { q: code }, adminKey);
    expect(list).toEqual(await viaApi(admin, `/api/v1/coupons?q=${code}`));
    const updated = await ok('coupons_update', { id: created.id, active: false }, adminKey);
    expect(updated).toMatchObject({ id: created.id, active: false });
    expect(await lastCall(adminKeyId)).toMatchObject({
      targetType: 'coupon',
      targetId: created.id,
    });
    await expectMcpAudit([created.id], admin, adminKeyId, 'cupons');
    await fails('coupons_create', input, 'coupon_code_taken', adminKey);
  });
});

describe('fórum e moderação', () => {
  async function discussion() {
    const [author, reporter] = await Promise.all([
      createActor(test, 'student'),
      createActor(test, 'student'),
    ]);
    const category = await ok('forum_categories_create', {
      name: unique('Categoria MCP'),
      audience: 'all',
    });
    const { topic } = await createForumTopic(test.db, author.id, category.id, {
      title: unique('Tópico para moderação'),
      bodyMd: 'Corpo do tópico',
    });
    await createForumPost(test.db, author.id, topic.id, { bodyMd: 'Resposta para moderação' });
    const post = await test.db
      .selectFrom('forumPosts')
      .select('id')
      .where('topicId', '=', topic.id)
      .executeTakeFirstOrThrow();
    return { author, reporter, category, topicId: topic.id as string, postId: post.id };
  }

  it('categoria, listas, fechar e fixar tópico, com auditoria da chave', async () => {
    const { category, topicId, postId } = await discussion();
    expect(category).toMatchObject({ audience: 'all' });
    await expectMcpAudit([category.id], manager, managerKeyId, 'forum_categories_create');

    const topics = await ok('forum_topics_list', { categoryId: category.id });
    expect(topics).toEqual(await viaApi(manager, `/api/v1/forum/topics?categoryId=${category.id}`));
    expect((topics.items as Body[]).map((item) => item.id)).toEqual([topicId]);
    const posts = await ok('forum_posts_list', { id: topicId });
    expect(posts).toEqual(await viaApi(manager, `/api/v1/forum/topics/${topicId}/posts`));
    expect((posts.items as Body[]).map((item) => item.id)).toEqual([postId]);

    const pinned = await ok('forum_topic_pin', { id: topicId, pinned: true });
    expect(pinned.topic).toMatchObject({ id: topicId, pinned: true, status: 'open' });
    const closed = await ok('forum_topic_close', {
      id: topicId,
      closed: true,
      reason: 'Assunto encerrado',
    });
    expect(closed.topic).toMatchObject({ id: topicId, pinned: true, status: 'closed' });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'forum_topic',
      targetId: topicId,
    });
    await expectMcpAudit([topicId], manager, managerKeyId, 'forum_topic_close');
    const reopened = await ok('forum_topic_close', { id: topicId, closed: false });
    expect(reopened.topic).toMatchObject({ status: 'open' });

    // A especialização é um campo só: os outros campos da operação não passam por aqui.
    const extra = await fails(
      'forum_topic_close',
      { id: topicId, closed: true, hidden: true },
      'validation_failed',
    );
    expect(extra.json?.errors).toEqual([{ path: 'arguments.hidden', message: expect.any(String) }]);
    await fails('forum_topic_pin', { id: topicId, closed: true }, 'validation_failed');
    await fails('forum_topic_pin', { id: topicId }, 'validation_failed');
    await fails('forum_topic_close', { id: MISSING_ID, closed: true }, 'not_found');
  });

  it('forum_post_hide oculta a resposta, só com o alvo e o motivo', async () => {
    const { reporter, topicId, postId } = await discussion();
    await createForumReport(test.db, reporter.id, {
      targetType: 'forum_post',
      targetId: postId,
      reason: 'spam',
    });
    const queue = await ok('reports_list', { targetType: 'forum_post', status: 'open' });
    expect(queue).toEqual(
      await viaApi(manager, '/api/v1/moderation/queue?targetType=forum_post&status=open'),
    );
    expect(queue.items).toContainEqual(
      expect.objectContaining({ targetId: postId, reporterCount: 1 }),
    );

    // A ação e o tipo do alvo são fixos: não podem vir na chamada.
    for (const forbidden of [
      { action: 'unhide' },
      { targetType: 'forum_topic' },
      { bodyMd: 'x' },
    ]) {
      await fails(
        'forum_post_hide',
        { targetId: postId, reason: 'Spam', ...forbidden },
        'validation_failed',
      );
    }
    await fails('forum_post_hide', { targetId: postId }, 'validation_failed');
    // O id de um tópico não é uma resposta: o tipo fixo não alcança outro alvo.
    await fails('forum_post_hide', { targetId: topicId, reason: 'Spam' }, 'not_found');

    const hidden = await ok('forum_post_hide', { targetId: postId, reason: 'Spam' });
    expect(hidden).toMatchObject({ targetType: 'forum_post', targetId: postId, action: 'hide' });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'forum_post',
      targetId: postId,
    });
    const row = await test.db
      .selectFrom('forumPosts')
      .select('hiddenAt')
      .where('id', '=', postId)
      .executeTakeFirstOrThrow();
    expect(row.hiddenAt).not.toBeNull();
    await expectMcpAudit([postId], manager, managerKeyId, 'forum_post_hide');
  });

  it('reports_resolve aplica a ação pedida e tira as denúncias da fila', async () => {
    const { reporter, topicId } = await discussion();
    await createForumReport(test.db, reporter.id, {
      targetType: 'forum_topic',
      targetId: topicId,
      reason: 'other',
      details: 'Não é sobre o curso',
    });
    const result = await ok('reports_resolve', {
      action: 'dismiss',
      targetType: 'forum_topic',
      targetId: topicId,
      reason: 'Denúncia sem fundamento',
    });
    expect(result).toMatchObject({ targetId: topicId, action: 'dismiss' });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'forum_topic',
      targetId: topicId,
    });
    const open = await ok('reports_list', { targetType: 'forum_topic', status: 'open' });
    expect((open.items as { targetId: string }[]).map((item) => item.targetId)).not.toContain(
      topicId,
    );
    await expectMcpAudit([topicId], manager, managerKeyId, 'reports_resolve');
    await fails(
      'reports_resolve',
      { action: 'apagar', targetType: 'forum_topic', targetId: topicId, reason: 'x' },
      'validation_failed',
    );
    await fails(
      'reports_resolve',
      { action: 'hide', targetType: 'forum_topic', targetId: MISSING_ID, reason: 'x' },
      'not_found',
    );
  });
});

describe('chamados', () => {
  it('lista, lê, responde com nota interna e muda só a situação', async () => {
    const student = await createActor(test, 'student');
    const ticket = await openTicket(test.db, student.id, {
      kind: 'question',
      subject: unique('Dúvida MCP'),
      bodyMd: 'Não entendi o exemplo.',
    });
    const list = await ok('tickets_list', { kind: 'question', status: 'open' });
    expect(list).toEqual(await viaApi(manager, '/api/v1/tickets?kind=question&status=open'));
    expect((list.items as Body[]).map((item) => item.id)).toContain(ticket.id);

    const reply = await ok('tickets_reply', { id: ticket.id, bodyMd: 'Veja a aula 2.' });
    expect(reply).toMatchObject({ internal: false });
    const note = await ok('tickets_reply', {
      id: ticket.id,
      bodyMd: 'Nota só da equipe',
      internal: true,
    });
    expect(note).toMatchObject({ internal: true });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'ticket',
      targetId: ticket.id,
    });

    // A nota interna sai como a rota da equipe a devolve; nada além disso.
    const detail = await ok('tickets_get', { id: ticket.id });
    expect(detail).toEqual(await viaApi(manager, `/api/v1/tickets/${ticket.id}`));
    expect(JSON.stringify(detail)).toContain('Nota só da equipe');

    const resolved = await ok('tickets_set_status', { id: ticket.id, status: 'resolved' });
    expect(resolved).toMatchObject({ id: ticket.id, status: 'resolved' });
    await expectMcpAudit([ticket.id], manager, managerKeyId, 'chamados');

    // Só `status`: atribuição e tipo não passam por esta ferramenta.
    const extra = await fails(
      'tickets_set_status',
      { id: ticket.id, status: 'open', assigneeId: manager.id },
      'validation_failed',
    );
    expect(extra.json?.errors).toEqual([
      { path: 'arguments.assigneeId', message: expect.any(String) },
    ]);
    await fails('tickets_set_status', { id: ticket.id, kind: 'bug' }, 'validation_failed');
    await fails('tickets_set_status', { id: ticket.id }, 'validation_failed');
    await fails('tickets_set_status', { id: ticket.id, status: 'arquivado' }, 'validation_failed');
    await fails('tickets_get', { id: MISSING_ID }, 'not_found');
    const after = await ok('tickets_get', { id: ticket.id });
    expect(after).toMatchObject({ status: 'resolved', kind: 'question' });
  });

  it('mudar a situação de chamado de reembolso é só do admin: o gerente recebe o erro de permissão', async () => {
    const student = await createActor(test, 'student');
    const ticket = await openTicket(test.db, student.id, {
      kind: 'refund',
      subject: unique('Reembolso MCP'),
      bodyMd: 'Quero o reembolso.',
    });
    // A regra é do núcleo (spec 023): a ferramenta devolve o mesmo erro de permissão.
    const result = await callTool(test, managerKey, 'tickets_set_status', {
      id: ticket.id,
      status: 'closed',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'denied',
      targetType: 'ticket',
      targetId: ticket.id,
    });
    const closed = await ok('tickets_set_status', { id: ticket.id, status: 'closed' }, adminKey);
    expect(closed).toMatchObject({ id: ticket.id, kind: 'refund', status: 'closed' });
    await expectMcpAudit([ticket.id], admin, adminKeyId, 'tickets_set_status');
  });
});

describe('esquemas e cobertura', () => {
  it('as especializações anunciam só os argumentos que aceitam', async () => {
    const response = await rpc(test, 'tools/list', {}, { key: adminKey });
    const tools = response.message?.result?.tools as {
      name: string;
      inputSchema: { properties: Record<string, unknown>; required?: string[] };
      annotations: { readOnlyHint: boolean; destructiveHint: boolean };
    }[];
    const schema = (name: string) => {
      const tool = tools.find((item) => item.name === name);
      return {
        properties: Object.keys(tool?.inputSchema.properties ?? {}).sort(),
        required: [...(tool?.inputSchema.required ?? [])].sort(),
      };
    };
    expect(schema('forum_topic_close')).toEqual({
      properties: ['closed', 'id', 'reason'],
      required: ['closed', 'id'],
    });
    expect(schema('forum_topic_pin')).toEqual({
      properties: ['id', 'pinned', 'reason'],
      required: ['id', 'pinned'],
    });
    expect(schema('forum_post_hide')).toEqual({
      properties: ['reason', 'targetId'],
      required: ['reason', 'targetId'],
    });
    expect(schema('tickets_set_status')).toEqual({
      properties: ['id', 'status'],
      required: ['id', 'status'],
    });
    expect(schema('orders_refund').properties).toEqual(['id', 'idempotencyKey', 'items', 'reason']);
    const hints = (name: string) => tools.find((item) => item.name === name)?.annotations;
    expect(hints('orders_refund')).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const name of [...SALES_TOOLS, ...COMMUNITY_TOOLS].map((tool) => tool.name)) {
      const readOnly = /_(list|get)$/.test(name);
      expect(hints(name)?.readOnlyHint, name).toBe(readOnly);
    }
  });

  it('toda ferramenta destes domínios foi chamada com sucesso nesta suíte', () => {
    const names = [...SALES_TOOLS, ...COMMUNITY_TOOLS].map((descriptor) => descriptor.name).sort();
    expect([...called].filter((name) => names.includes(name)).sort()).toEqual(names);
  });

  it('as ferramentas só de admin destes domínios são as da spec', () => {
    const names = [...SALES_TOOLS, ...COMMUNITY_TOOLS].map((descriptor) => descriptor.name);
    expect(names.filter((name) => ADMIN_ONLY_TOOLS.includes(name))).toEqual([
      'orders_refund',
      'plans_list',
      'plans_create',
      'plans_update',
      'coupons_list',
      'coupons_create',
      'coupons_update',
    ]);
  });
});
