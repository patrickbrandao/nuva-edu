import { randomUUID } from 'node:crypto';
import { loadContract } from '@nuva-edu/api-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_FILE } from '../../src/contract.ts';
import { buildMcpCatalog } from '../../src/mcp/catalog.ts';
import { MCP_PERMISSION_DENIED_TEXT } from '../../src/mcp/execute.ts';
import { OPERATIONS_TOOLS } from '../../src/mcp/tools/operations.ts';
import { type Actor, callAs, createActor } from '../actors.ts';
import { createTestApp, type TestApp } from '../helpers.ts';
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

// Ferramentas de eventos, novidades, operação e configuração do MCP (spec 027; specs 018, 025,
// 028 e 033): cada uma espelha a operação da admin-api; as de operação fixam o estado de falha;
// `settings_get` e `settings_update` reúnem as operações de configuração por grupo.

let test: TestApp;
let admin: Actor;
let manager: Actor;
let adminKey: string;
let managerKey: string;
let adminKeyId: string;
let managerKeyId: string;

beforeAll(async () => {
  test = createTestApp();
  [admin, manager] = await Promise.all([createActor(test, 'admin'), createActor(test, 'manager')]);
  await test.app.ready();
  adminKey = await issueKey(test, admin);
  managerKey = await issueKey(test, manager);
  [adminKeyId, managerKeyId] = await Promise.all([
    keyIdOf(test, adminKey),
    keyIdOf(test, managerKey),
  ]);
}, 30_000);
afterAll(async () => test?.close());

const called = new Set<string>();
type Body = Record<string, unknown> & { id: string };

async function ok(name: string, args: Record<string, unknown>, key = managerKey): Promise<Body> {
  const result = await callTool(test, key, name, args);
  expect(result.isError, `${name}: ${result.text}`).toBe(false);
  expect(result.protocolError, name).toBeUndefined();
  called.add(name);
  return result.structuredContent as Body;
}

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

async function deniedToManager(name: string, args: Record<string, unknown>, permission: string) {
  expect(await listToolNames(test, managerKey), name).not.toContain(name);
  const result = await callTool(test, managerKey, name, args);
  expect(result.isError, name).toBe(true);
  expect(result.text, name).toBe(MCP_PERMISSION_DENIED_TEXT);
  const record = (await toolCallsOf(test, managerKeyId)).at(-1);
  expect(record, name).toMatchObject({ outcome: 'denied', origin: 'mcp' });
  expect(record?.details, name).toMatchObject({ tool: name, permission });
}

const lastCall = async (keyId: string) => (await toolCallsOf(test, keyId)).at(-1);

/**
 * O item da lista da ferramenta é o mesmo da lista da rota. O banco é dividido com as outras
 * suítes, então a comparação é pelo item, não pela página inteira.
 */
async function sameItemAsRoute(list: Body, as: Actor, url: string, id: string | undefined) {
  const route = (await viaApi(as, url)) as { items: Body[] };
  const item = (list.items as Body[]).find((entry) => entry.id === id);
  expect(item, url).toBeDefined();
  expect(item, url).toEqual(route.items.find((entry) => entry.id === id));
}

async function viaApi(as: Actor, url: string): Promise<unknown> {
  const response = await callAs(test, { method: 'GET', url, as });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

/** Os registros da ação em si sobre os alvos saem com `origin = mcp` e a chave. */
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
const DAY = 86_400_000;

describe('eventos', () => {
  it('cria, lista e edita, com auditoria da chave', async () => {
    const startsAt = new Date(Date.now() + 3 * DAY);
    const title = unique('Live MCP');
    const created = await ok('events_create', {
      title,
      descriptionMd: 'Encontro **ao vivo** da turma.',
      kind: 'live',
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
    });
    const [event] = created.items as Body[];
    expect(created.items).toHaveLength(1);
    expect(event).toMatchObject({ title, kind: 'live' });
    const eventId = event?.id as string;
    await expectMcpAudit([eventId], manager, managerKeyId, 'events_create');

    const from = new Date(startsAt.getTime() - 3_600_000).toISOString();
    const to = new Date(startsAt.getTime() + 2 * 3_600_000).toISOString();
    const list = await ok('events_list', { from, to, limit: 100 });
    await sameItemAsRoute(list, manager, `/api/v1/events?from=${from}&to=${to}&limit=100`, eventId);
    expect(list).toHaveProperty('serverTime');

    const updated = await ok('events_update', { id: eventId, title: `${title} (editado)` });
    expect(updated).toMatchObject({ id: eventId, title: `${title} (editado)` });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'event',
      targetId: eventId,
    });
    await fails('events_update', { id: MISSING_ID, title: 'Não existe' }, 'not_found');
    await fails('events_create', { title }, 'validation_failed');
    // Capa só pelo id de imagem já enviada: não há argumento de arquivo.
    const tools = (await rpc(test, 'tools/list', {}, { key: managerKey })).message?.result
      ?.tools as { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    for (const name of ['events_create', 'events_update', 'announcements_create']) {
      const properties = Object.keys(
        tools.find((tool) => tool.name === name)?.inputSchema.properties ?? {},
      );
      expect(
        properties.filter((key) => /file|upload|image/i.test(key)),
        name,
      ).toEqual(['coverImageId']);
    }
  });
});

describe('novidades', () => {
  it('cria em rascunho, lista, edita e publica, com auditoria da chave', async () => {
    const title = unique('Novidade MCP');
    const created = await ok('announcements_create', { title, bodyMd: 'Texto da **novidade**.' });
    expect(created).toMatchObject({ title, status: 'draft' });
    const drafts = await ok('announcements_list', { status: 'draft', limit: 100 });
    await sameItemAsRoute(
      drafts,
      manager,
      '/api/v1/announcements?status=draft&limit=100',
      created.id,
    );

    const updated = await ok('announcements_update', {
      id: created.id,
      title: `${title} (editada)`,
    });
    expect(updated).toMatchObject({ id: created.id, title: `${title} (editada)` });
    const published = await ok('announcements_publish', { id: created.id });
    expect(published).toMatchObject({ id: created.id, status: 'published' });
    expect(await lastCall(managerKeyId)).toMatchObject({
      outcome: 'ok',
      targetType: 'announcement',
      targetId: created.id,
    });
    await expectMcpAudit([created.id], manager, managerKeyId, 'novidades');

    // Agendar é a mesma ferramenta, com a data no futuro.
    const later = await ok('announcements_create', {
      title: unique('Novidade agendada'),
      bodyMd: 'Para depois.',
    });
    const scheduled = await ok('announcements_publish', {
      id: later.id,
      publishAt: new Date(Date.now() + DAY).toISOString(),
    });
    expect(scheduled).toMatchObject({ id: later.id, status: 'scheduled' });
    await fails('announcements_publish', { id: MISSING_ID }, 'not_found');
    await fails('announcements_create', { title: 'abc', bodyMd: 'x' }, 'validation_failed');
  });
});

describe('operação', () => {
  it('jobs_failed_list devolve só as tarefas com falha; o estado não é argumento', async () => {
    const type = `test.mcp_${randomUUID().slice(0, 8).replace(/-/g, '')}`;
    const now = new Date();
    const seed = (status: 'queued' | 'failed') =>
      test.db
        .insertInto('jobs')
        .values({
          type,
          payload: JSON.stringify({ message: 'fila' }),
          status,
          runAt: now,
          createdAt: now,
          attempts: status === 'failed' ? 1 : 0,
          finishedAt: status === 'failed' ? now : null,
          lastError: status === 'failed' ? 'falhou no teste' : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    const [failed, queued] = await Promise.all([seed('failed'), seed('queued')]);

    await deniedToManager('jobs_failed_list', {}, 'ops.manage');
    const list = await ok('jobs_failed_list', { type }, adminKey);
    expect(list).toEqual(await viaApi(admin, `/api/v1/ops/jobs?status=failed&type=${type}`));
    const ids = (list.items as Body[]).map((item) => item.id);
    expect(ids).toEqual([failed.id]);
    expect(ids).not.toContain(queued.id);
    const extra = await fails(
      'jobs_failed_list',
      { type, status: 'queued' },
      'validation_failed',
      adminKey,
    );
    expect(extra.json?.errors).toEqual([{ path: 'arguments.status', message: expect.any(String) }]);
  });

  it('webhooks_failed_list devolve só os avisos com falha, sem o corpo', async () => {
    const error = `falha ${randomUUID()}`;
    const [failed, rejected] = await test.db
      .insertInto('webhookEvents')
      .values([
        { provider: 'fake', status: 'failed', error },
        { provider: 'fake', status: 'rejected', error: 'invalid_signature' },
      ])
      .returning('id')
      .execute();
    await deniedToManager('webhooks_failed_list', {}, 'ops.manage');
    const list = await ok('webhooks_failed_list', { limit: 100 }, adminKey);
    await sameItemAsRoute(
      list,
      admin,
      '/api/v1/webhook-events?status=failed&limit=100',
      failed?.id,
    );
    const ids = (list.items as Body[]).map((item) => item.id);
    expect(ids).not.toContain(rejected?.id);
    expect(JSON.stringify(list)).toContain(error);
    await fails('webhooks_failed_list', { status: 'rejected' }, 'validation_failed', adminKey);
  });

  it('audit_search busca na auditoria, inclusive pela chave, só para admin', async () => {
    await deniedToManager('audit_search', {}, 'audit.view');
    await ok('announcements_create', { title: unique('Para a auditoria'), bodyMd: 'x' });
    const found = await ok(
      'audit_search',
      { mcpKeyId: managerKeyId, action: 'mcp.tool_call', outcome: 'denied', limit: 5 },
      adminKey,
    );
    const items = found.items as { action: string; origin: string; outcome: string }[];
    expect(items.length).toBeGreaterThan(0);
    expect(
      items.every(
        (item) =>
          item.action === 'mcp.tool_call' && item.origin === 'mcp' && item.outcome === 'denied',
      ),
    ).toBe(true);
    expect(found).toHaveProperty('nextCursor');
    await fails('audit_search', { origin: 'telefone' }, 'validation_failed', adminKey);
  });
});

describe('configuração', () => {
  it('settings_get junta identidade e certificados, sem segredo', async () => {
    await deniedToManager('settings_get', {}, 'settings.manage');
    const settings = await ok('settings_get', {}, adminKey);
    // As configurações são da instalação, dividida com as outras suítes: confere-se a forma
    // (os campos de `getBranding` e de `getCertificateSettings`), não os valores.
    expect(Object.keys(settings).sort()).toEqual(['branding', 'certificates']);
    expect(settings.branding).toMatchObject({ schoolName: expect.any(String) });
    expect(Object.keys(settings.branding as object).sort()).toEqual([
      'accentColor',
      'footer',
      'logoUrl',
      'schoolName',
    ]);
    expect(Object.keys(settings.certificates as object).sort()).toEqual([
      'schoolName',
      'signerName',
      'signerRole',
    ]);
    expect(JSON.stringify(settings)).not.toMatch(/secret|token|password|smtp|client_?id/i);
    await fails('settings_get', { branding: {} }, 'validation_failed', adminKey);
  });

  it('settings_update grava o grupo enviado, com auditoria da chave', async () => {
    const signerName = unique('Diretora');
    await deniedToManager(
      'settings_update',
      { certificates: { signerName, signerRole: 'Direção' } },
      'settings.manage',
    );
    const saved = await ok(
      'settings_update',
      { certificates: { signerName, signerRole: 'Direção acadêmica' } },
      adminKey,
    );
    expect(saved).toEqual({
      certificates: expect.objectContaining({ signerName, signerRole: 'Direção acadêmica' }),
    });
    expect((await ok('settings_get', {}, adminKey)).certificates).toMatchObject({ signerName });
    // Só as chaves do certificado foram gravadas: a identidade (e o logotipo) não muda por aqui.
    const audit = await test.db
      .selectFrom('auditLog')
      .select(['origin', 'mcpKeyId', 'targetId'])
      .where('action', '=', 'settings.update')
      .where('actorUserId', '=', admin.id)
      .execute();
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((row) => row.origin === 'mcp' && row.mcpKeyId === adminKeyId)).toBe(true);
    expect(audit.every((row) => row.targetId?.startsWith('certificate.'))).toBe(true);

    // Sem grupo, grupo desconhecido, grupo que não é objeto e campo fora do contrato.
    await fails('settings_update', {}, 'validation_failed', adminKey);
    const branding = await fails(
      'settings_update',
      { branding: { schoolName: 'Outra', logoImageId: null, accentColor: null, footer: null } },
      'validation_failed',
      adminKey,
    );
    expect(branding.json?.errors).toEqual([
      { path: 'arguments.branding', message: expect.any(String) },
    ]);
    await fails('settings_update', { certificates: 'x' }, 'validation_failed', adminKey);
    const invalid = await fails(
      'settings_update',
      { certificates: { signerName: 'Só o nome' } },
      'validation_failed',
      adminKey,
    );
    expect(invalid.json).toMatchObject({ group: 'certificates' });
    await fails(
      'settings_update',
      { certificates: { signerName, signerRole: 'x', smtpPassword: 'y' } },
      'validation_failed',
      adminKey,
    );
    expect(await lastCall(adminKeyId)).toMatchObject({ outcome: 'error' });
  });
});

describe('ferramenta de grupos no catálogo', () => {
  const contract = loadContract(CONTRACT_FILE);
  const build = (operation: object, extra: object = {}) =>
    buildMcpCatalog(contract, [
      { name: 'settings_teste', title: 'x', description: 'x', operation, ...extra } as never,
    ]);

  it('descritor de grupos que não confere com as operações impede a montagem', () => {
    expect(() => build({ mode: 'all', groups: {} })).toThrow(/não tem grupos/);
    expect(() => build({ mode: 'sent', groups: { users: 'listUsers' } })).toThrow(
      /só com corpo JSON/,
    );
    expect(() => build({ mode: 'all', groups: { user: 'getUser' } })).toThrow(/tem argumentos/);
    expect(() => build({ mode: 'sent', groups: { senha: 'setUserPassword' } })).toThrow(
      /nunca vira ferramenta/,
    );
    expect(() =>
      build({ mode: 'all', groups: { branding: 'getBranding' } }, { fixed: { a: 1 } }),
    ).toThrow(/não aceita/);
  });

  it('em modo all o papel precisa das permissões de todas as operações', () => {
    const [tool] = build({
      mode: 'all',
      groups: { branding: 'getBranding', certificates: 'getCertificateSettings' },
    }).tools;
    expect(tool?.needsAllVariants).toBe(true);
    expect(tool?.variants.map((variant) => variant.operationId)).toEqual([
      'getBranding',
      'getCertificateSettings',
    ]);
    expect(tool?.resolve({})).toMatchObject({
      groups: [{ group: 'branding' }, { group: 'certificates' }],
    });
    expect(tool?.resolve({ extra: 1 })).toEqual({
      errors: [{ path: 'arguments.extra', message: expect.any(String) }],
    });
  });
});

describe('cobertura', () => {
  it('toda ferramenta destes domínios foi chamada com sucesso nesta suíte', () => {
    const names = OPERATIONS_TOOLS.map((descriptor) => descriptor.name).sort();
    expect([...called].filter((name) => names.includes(name)).sort()).toEqual(names);
  });

  it('as ferramentas só de admin destes domínios são as da spec', () => {
    const names = OPERATIONS_TOOLS.map((descriptor) => descriptor.name);
    expect(names.filter((name) => ADMIN_ONLY_TOOLS.includes(name))).toEqual([
      'jobs_failed_list',
      'webhooks_failed_list',
      'audit_search',
      'settings_get',
      'settings_update',
    ]);
  });
});
