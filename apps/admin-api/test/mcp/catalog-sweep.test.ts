import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadContract } from '@nuva-edu/api-kit';
import {
  createForumPost,
  createForumReport,
  createForumTopic,
  FakePaymentProvider,
  openTicket,
} from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_FILE } from '../../src/contract.ts';
import { buildMcpCatalog, TOOL_DESCRIPTORS } from '../../src/mcp/catalog.ts';
import { describeCatalog, renderCatalogMarkdown } from '../../src/mcp/describe.ts';
import { type Actor, callAs, createActor } from '../actors.ts';
import { createIsolatedDatabase, createTestApp, TEST_PASSWORD, type TestApp } from '../helpers.ts';
import { CURRENCY, checkoutOrder, createPaidCourseAs, makeBuyer } from '../sales/fixtures.ts';
import { ADMIN_ONLY_TOOLS, callTool, issuedKeys, issueKey, rpc } from './client.ts';

// Varreduras sobre o catálogo inteiro (spec 027, "Regras do catálogo"; ADR 0002): o catálogo do
// código é o da tabela da spec, as dicas são as da spec, e nenhuma ferramenta, chamada com
// dados de teste, devolve senha, valor ou hash de chave MCP.

const contract = loadContract(CONTRACT_FILE);
const catalog = buildMcpCatalog(contract);
const names = catalog.tools.map((tool) => tool.name);

/** As ferramentas da tabela "Catálogo de ferramentas" da spec 027, na ordem em que aparecem. */
function specToolNames(): string[] {
  const spec = readFileSync(new URL('../../../../specs/027-mcp.md', import.meta.url), 'utf8');
  const start = spec.indexOf('### Catálogo de ferramentas');
  const end = spec.indexOf('Regras do catálogo:', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const found: string[] = [];
  for (const line of spec.slice(start, end).split('\n')) {
    const cells = line.split('|');
    // `| Domínio | Ferramenta | Operação | Papel |`: a segunda coluna.
    if (cells.length < 5 || cells[2] === undefined) {
      continue;
    }
    for (const match of cells[2].matchAll(/`([a-z0-9_]+)`/g)) {
      found.push(match[1] as string);
    }
  }
  return found;
}

describe('catálogo do código e tabela da spec 027', () => {
  it('toda ferramenta da tabela existe e não há nenhuma a mais', () => {
    const spec = specToolNames();
    expect(spec.length).toBeGreaterThan(60);
    expect(new Set(spec).size).toBe(spec.length);
    expect([...names].sort()).toEqual([...spec].sort());
    expect(names).toEqual(TOOL_DESCRIPTORS.map((descriptor) => descriptor.name));
  });

  it('as de leitura têm readOnlyHint e as destrutivas da spec têm destructiveHint', () => {
    // Spec 027: "`*_list`, `*_get`, `audit_search`, `settings_get`".
    const readOnly = names.filter((name) => /_(list|get)$/.test(name) || name === 'audit_search');
    const destructive = [
      'products_delete',
      'orders_refund',
      'entitlements_revoke',
      'users_suspend',
      'users_set_role',
    ];
    expect(readOnly).toContain('settings_get');
    expect(readOnly).toContain('jobs_failed_list');
    for (const tool of catalog.tools) {
      expect(tool.annotations, tool.name).toEqual({
        readOnlyHint: readOnly.includes(tool.name),
        destructiveHint: destructive.includes(tool.name),
      });
    }
    for (const name of destructive) {
      expect(names, name).toContain(name);
    }
  });

  it('as ferramentas só de admin são as da coluna "Papel" da spec', () => {
    const adminOnly = describeCatalog(contract, catalog)
      .filter((entry) => !entry.roles.includes('manager'))
      .map((entry) => entry.name);
    expect(adminOnly.sort()).toEqual([...ADMIN_ONLY_TOOLS].sort());
    for (const entry of describeCatalog(contract, catalog)) {
      expect(entry.roles, entry.name).toContain('admin');
    }
  });

  it('a descrição do catálogo é estável e não cita senha nem rota de chave', () => {
    const first = describeCatalog(contract, catalog);
    const second = describeCatalog(loadContract(CONTRACT_FILE), buildMcpCatalog(contract));
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    const markdown = renderCatalogMarkdown(first);
    expect(markdown).toBe(renderCatalogMarkdown(second));
    for (const entry of first) {
      expect(markdown).toContain(`## ${entry.name}\n`);
      expect(entry.operations.length, entry.name).toBeGreaterThan(0);
      expect(entry.permissions.length, entry.name).toBeGreaterThan(0);
      for (const operation of entry.operations) {
        expect(operation.path, entry.name).not.toMatch(/password|mcp-keys/);
      }
    }
    expect(JSON.stringify(first)).not.toMatch(/"password"/i);
  });
});

describe('comando mcp:catalog', () => {
  // Sem `DATABASE_URL` nem outra variável da instalação: o comando só lê o código e o contrato.
  const print = (...args: string[]) =>
    execFileSync(process.execPath, ['src/mcp/print-catalog.ts', ...args], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { PATH: process.env.PATH ?? '' },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });

  it('imprime o catálogo em Markdown e em JSON, sem banco e com a mesma saída a cada vez', () => {
    const markdown = print();
    expect(print()).toBe(markdown);
    expect(markdown).toBe(renderCatalogMarkdown(describeCatalog(contract, catalog)));
    expect(markdown.startsWith('# Catálogo de ferramentas do MCP\n')).toBe(true);

    const json = print('--json');
    expect(print('--json')).toBe(json);
    const parsed = JSON.parse(json) as { tools: Record<string, unknown>[] };
    expect(parsed.tools.map((tool) => tool.name)).toEqual(names);
    for (const tool of parsed.tools) {
      expect(Object.keys(tool), String(tool.name)).toEqual([
        'name',
        'title',
        'description',
        'operations',
        'permissions',
        'roles',
        'annotations',
        'inputSchema',
        'outputSchema',
      ]);
    }
  }, 60_000);
});

describe('nenhuma ferramenta devolve senha nem chave', () => {
  const provider = new FakePaymentProvider({ currency: CURRENCY });
  let database: Awaited<ReturnType<typeof createIsolatedDatabase>>;
  let test: TestApp;
  let admin: Actor;
  let key: string;

  beforeAll(async () => {
    database = await createIsolatedDatabase();
    test = createTestApp(
      // A varredura passa de cem chamadas com a mesma chave.
      { DATABASE_URL: database.url, NUVA_PAYMENT_PROVIDER: 'fake', NUVA_MCP_RATE_PER_MIN: '1000' },
      { paymentProvider: provider },
    );
    admin = await createActor(test, 'admin');
    await test.app.ready();
    key = await issueKey(test, admin);
    // Uma segunda chave, de outro emissor, para a auditoria ter mais de uma emissão.
    await issueKey(test, await createActor(test, 'manager'));
  }, 60_000);
  afterAll(async () => {
    await test?.close();
    await database?.drop();
  });

  /** Toda chave de nome `password`, em qualquer profundidade. */
  function hasPasswordField(value: unknown): boolean {
    if (Array.isArray(value)) {
      return value.some(hasPasswordField);
    }
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    return Object.entries(value).some(
      ([name, item]) => name.toLowerCase() === 'password' || hasPasswordField(item),
    );
  }

  it('todas as ferramentas, chamadas com dados de teste, respondem sem senha e sem chave', async () => {
    const responses: { name: string; body: string; message: unknown }[] = [];
    const succeeded = new Set<string>();
    type Body = Record<string, unknown> & { id: string; version: number };

    /** Chama como admin, exige sucesso e guarda a resposta inteira para a varredura. */
    async function run(name: string, args: Record<string, unknown> = {}): Promise<Body> {
      const result = await callTool(test, key, name, args);
      responses.push({ name, body: result.raw.body, message: result.raw.message });
      expect(result.isError, `${name}: ${result.text}`).toBe(false);
      expect(result.protocolError, name).toBeUndefined();
      succeeded.add(name);
      return result.structuredContent as Body;
    }
    const unique = (prefix: string) => `${prefix} ${randomUUID().slice(0, 8)}`;

    // Usuários e acessos: todas as contas de teste têm a senha `TEST_PASSWORD`.
    const [student, other, author, reporter] = await Promise.all([
      createActor(test, 'student'),
      createActor(test, 'student'),
      createActor(test, 'student'),
      createActor(test, 'student'),
    ]);
    // A exibição da senha pelo painel deixa um registro de auditoria: a busca não o devolve
    // com a senha.
    const reveal = await callAs(test, {
      method: 'POST',
      url: `/api/v1/users/${student.id}/password/reveal`,
      as: admin,
      payload: { adminPassword: TEST_PASSWORD },
    });
    expect(reveal.body).toContain(TEST_PASSWORD);
    await run('users_list', { limit: 100 });
    await run('users_list', { role: 'student' });
    await run('users_get', { id: student.id });
    await run('users_get', { id: admin.id });
    await run('users_suspend', {
      id: student.id,
      kind: 'posting',
      reason: 'Varredura',
      durationDays: 1,
    });
    await run('users_unsuspend', { id: student.id });
    await run('users_set_role', { id: other.id, role: 'instructor' });

    // Catálogo.
    const course = await run('courses_create', { title: unique('Curso da varredura') });
    await run('courses_list', { q: 'varredura' });
    const module = await run('modules_create', { id: course.id, title: 'Módulo 1' });
    await run('modules_update', { id: module.id, title: 'Módulo um', version: module.version });
    const lesson = await run('lessons_create', { id: module.id, title: 'Aula A' });
    const second = await run('lessons_create', { id: module.id, title: 'Aula B' });
    const lessonRead = await run('lessons_get', { id: lesson.id });
    await run('lessons_update', {
      id: lesson.id,
      status: 'published',
      version: lessonRead.version,
    });
    await run('lessons_reorder', { id: module.id, lessonIds: [second.id, lesson.id] });
    let courseRead = await run('courses_get', { id: course.id });
    courseRead = await run('courses_update', {
      id: course.id,
      summary: 'Resumo',
      version: courseRead.version,
    });
    const published = await run('courses_publish', { id: course.id });
    const draft = await run('courses_unpublish', { id: course.id });
    expect(published.status).toBe('published');
    await run('products_set_price', {
      type: 'course',
      id: course.id,
      priceCents: 9_900,
      version: draft.version,
    });
    const ebook = await run('ebooks_create', { title: unique('Ebook da varredura') });
    await run('ebooks_list', {});
    const ebookRead = await run('ebooks_get', { id: ebook.id });
    await run('ebooks_update', { id: ebook.id, authorName: 'Autora', version: ebookRead.version });
    const bundle = await run('bundles_create', { title: unique('Pacote da varredura') });
    await run('bundles_list', {});
    const bundleRead = await run('bundles_get', { id: bundle.id });
    await run('bundles_update', { id: bundle.id, summary: 'Resumo', version: bundleRead.version });
    await run('products_delete', { type: 'bundle', id: bundle.id });

    const granted = await run('entitlements_grant', {
      id: student.id,
      productType: 'course',
      productId: course.id,
      reason: 'Varredura',
    });
    await run('entitlements_list', { id: student.id });
    await run('entitlements_revoke', { id: granted.id, reason: 'Varredura' });

    // Vendas: um pedido pago de verdade, com comprador e documento fiscal.
    const paid = await createPaidCourseAs(test, admin, { priceCents: 20_000 });
    const buyer = await makeBuyer(test);
    const order = await checkoutOrder(test.db, provider, {
      buyer,
      items: [{ productType: 'course', productId: paid.id }],
      approve: true,
    });
    await run('orders_list', {});
    await run('orders_get', { id: order.orderId });
    await run('orders_refund', {
      id: order.orderId,
      reason: 'Varredura',
      idempotencyKey: `varredura-${randomUUID()}`,
    });
    const plan = await run('plans_create', {
      groupKey: `grupo-${randomUUID().slice(0, 8)}`,
      title: unique('Plano'),
      interval: 'month',
      priceCents: 9_900,
    });
    await run('plans_list', {});
    await run('plans_update', { id: plan.id, priceCents: 10_900 });
    await run('subscriptions_list', {});
    const coupon = await run('coupons_create', {
      code: `VAR-${randomUUID().slice(0, 6).toUpperCase()}`,
      kind: 'percent',
      percentOff: 10,
    });
    await run('coupons_list', {});
    await run('coupons_update', { id: coupon.id, active: false });

    // Fórum, moderação e chamados.
    const category = await run('forum_categories_create', {
      name: unique('Categoria'),
      audience: 'all',
    });
    const { topic } = await createForumTopic(test.db, author.id, category.id, {
      title: unique('Tópico da varredura'),
      bodyMd: 'Corpo',
    });
    await createForumPost(test.db, author.id, topic.id, { bodyMd: 'Resposta' });
    const post = await test.db
      .selectFrom('forumPosts')
      .select('id')
      .where('topicId', '=', topic.id)
      .executeTakeFirstOrThrow();
    for (const target of [
      { targetType: 'forum_topic', targetId: topic.id as string },
      { targetType: 'forum_post', targetId: post.id },
    ] as const) {
      await createForumReport(test.db, reporter.id, { ...target, reason: 'spam' });
    }
    await run('forum_topics_list', { categoryId: category.id });
    await run('forum_posts_list', { id: topic.id });
    await run('reports_list', {});
    await run('forum_topic_pin', { id: topic.id, pinned: true });
    await run('forum_post_hide', { targetId: post.id, reason: 'Varredura' });
    await run('reports_resolve', {
      action: 'dismiss',
      targetType: 'forum_topic',
      targetId: topic.id,
      reason: 'Varredura',
    });
    await run('forum_topic_close', { id: topic.id, closed: true });
    const ticket = await openTicket(test.db, student.id, {
      kind: 'question',
      subject: unique('Dúvida'),
      bodyMd: 'Texto do chamado.',
    });
    await run('tickets_list', {});
    await run('tickets_reply', { id: ticket.id, bodyMd: 'Nota', internal: true });
    await run('tickets_get', { id: ticket.id });
    await run('tickets_set_status', { id: ticket.id, status: 'closed' });

    // Eventos, novidades, operação e configuração.
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    const events = await run('events_create', {
      title: unique('Live'),
      descriptionMd: 'Encontro.',
      kind: 'live',
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
    });
    await run('events_list', {});
    await run('events_update', { id: (events.items as Body[])[0]?.id, title: unique('Live') });
    const announcement = await run('announcements_create', {
      title: unique('Novidade'),
      bodyMd: 'Texto.',
    });
    await run('announcements_update', { id: announcement.id, pinned: true });
    await run('announcements_publish', { id: announcement.id });
    await run('announcements_list', {});
    const now = new Date();
    await test.db
      .insertInto('jobs')
      .values({
        type: 'test.mcp_sweep',
        payload: JSON.stringify({ message: 'fila' }),
        status: 'failed',
        runAt: now,
        createdAt: now,
        attempts: 1,
        finishedAt: now,
        lastError: 'falhou',
      })
      .execute();
    await test.db
      .insertInto('webhookEvents')
      .values({ provider: 'fake', status: 'failed', error: 'sem processar' })
      .execute();
    await run('jobs_failed_list', {});
    await run('webhooks_failed_list', {});
    await run('settings_get', {});
    await run('settings_update', { certificates: { signerName: 'Diretora', signerRole: null } });
    // A auditoria inteira desta instalação: emissão das chaves, exibição de senha e as chamadas.
    for (const filter of [
      { action: 'mcp_key.*' },
      { action: 'user.*' },
      { action: 'mcp.tool_call' },
      { targetType: 'user', targetId: student.id },
      {},
    ]) {
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const found = await run('audit_search', { ...filter, limit: 100, cursor });
        cursor = (found.nextCursor as string | null) ?? undefined;
        if (cursor === undefined) {
          break;
        }
      }
    }
    // Lista e erro de permissão também contam como resposta.
    const list = await rpc(test, 'tools/list', {}, { key });
    responses.push({ name: 'tools/list', body: list.body, message: list.message });

    // Nenhuma ficou de fora, e todas responderam com sucesso ao menos uma vez.
    expect([...succeeded].sort()).toEqual([...names].sort());

    const keys = await test.db.selectFrom('mcpKeys').select(['keyHash']).execute();
    expect(keys.length).toBeGreaterThanOrEqual(2);
    const secrets = [
      TEST_PASSWORD,
      ...keys.map((row) => row.keyHash),
      ...issuedKeys,
      ...issuedKeys.map((value) => value.slice('nuva_mcp_'.length)),
    ];
    // A busca na auditoria de fato trouxe a exibição da senha e a emissão das chaves.
    const auditText = responses
      .filter((response) => response.name === 'audit_search')
      .map((response) => response.body)
      .join('');
    expect(auditText).toContain('user.password_view');
    expect(auditText).toContain('mcp_key.create');
    for (const response of responses) {
      expect(hasPasswordField(response.message), response.name).toBe(false);
      expect(response.body.toLowerCase(), response.name).not.toContain('"password"');
      expect(response.body.toLowerCase(), response.name).not.toContain('keyhash');
      for (const secret of secrets) {
        expect(response.body.includes(secret), response.name).toBe(false);
      }
    }
  }, 120_000);
});
