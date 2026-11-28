import { loadContract } from '@nuva-edu/api-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_FILE } from '../../src/contract.ts';
import {
  buildMcpCatalog,
  FORBIDDEN_OPERATIONS,
  FORBIDDEN_PATH_PATTERN,
  TOOL_DESCRIPTORS,
} from '../../src/mcp/catalog.ts';
import { createToolExecutor, MCP_PERMISSION_DENIED_TEXT } from '../../src/mcp/execute.ts';
import { type Actor, callAs, createActor } from '../actors.ts';
import { createTestApp, createUser, TEST_PASSWORD, type TestApp } from '../helpers.ts';
import {
  ADMIN_ONLY_TOOLS,
  callTool,
  issuedKeys,
  issueKey,
  keyIdOf,
  listToolNames,
  MCP_URL,
  PROTOCOL_VERSION,
  rpc,
  toolCallsOf,
} from './client.ts';

// Servidor MCP (spec 027; ADR 0031): a rota `/mcp`, a autenticação pela chave, os dois limites,
// a lista por papel, a execução pelo caminho da rota, a auditoria com `origin = mcp` e a regra
// de que nenhuma ferramenta toca senha nem repete o valor da chave.

let test: TestApp;
let limited: TestApp;
let admin: Actor;
let manager: Actor;
let adminKey: string;
let managerKey: string;
let adminKeyId: string;
let managerKeyId: string;

const ALL_TOOL_NAMES = TOOL_DESCRIPTORS.map((descriptor) => descriptor.name).sort();
const MANAGER_TOOL_NAMES = ALL_TOOL_NAMES.filter((name) => !ADMIN_ONLY_TOOLS.includes(name));

let ipSeq = 0;
/** Um IP por caso: o limite de falhas conta por IP. */
const freshIp = () => {
  ipSeq += 1;
  return `198.18.${(process.pid + ipSeq) % 250}.${(ipSeq % 250) + 1}`;
};

beforeAll(async () => {
  test = createTestApp();
  limited = createTestApp({ NUVA_MCP_RATE_PER_MIN: '3' });
  [admin, manager] = await Promise.all([createActor(test, 'admin'), createActor(test, 'manager')]);
  await Promise.all([test.app.ready(), limited.app.ready()]);
  adminKey = await issueKey(test, admin);
  managerKey = await issueKey(test, manager);
  [adminKeyId, managerKeyId] = await Promise.all([
    keyIdOf(test, adminKey),
    keyIdOf(test, managerKey),
  ]);
}, 30_000);
afterAll(async () => {
  await limited?.close();
  await test?.close();
});

const student = () => createUser(test.db, { role: 'student' });

/** Toda chave de nome `password`, em qualquer profundidade. */
function hasPasswordField(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasPasswordField);
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return Object.entries(value).some(
    ([key, item]) => key.toLowerCase() === 'password' || hasPasswordField(item),
  );
}

describe('protocolo', () => {
  it('initialize anuncia o servidor, só com ferramentas e sem sessão', async () => {
    const response = await rpc(
      test,
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'teste', version: '1.0.0' },
      },
      { key: managerKey },
    );
    expect(response.statusCode, response.body).toBe(200);
    const result = response.message?.result as {
      serverInfo: { name: string };
      capabilities: Record<string, unknown>;
    };
    expect(result.serverInfo.name).toBe('nuva-edu-admin');
    expect(Object.keys(result.capabilities)).toEqual(['tools']);
    expect(response.headers['mcp-session-id']).toBeUndefined();
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('tools/list traz esquema de entrada e de saída do contrato e as dicas', async () => {
    const response = await rpc(test, 'tools/list', {}, { key: adminKey });
    expect(response.statusCode, response.body).toBe(200);
    const tools = response.message?.result?.tools as {
      name: string;
      description: string;
      inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] };
      outputSchema: { type: string; properties?: Record<string, unknown> };
      annotations: { readOnlyHint: boolean; destructiveHint: boolean };
    }[];
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const suspend = byName.get('users_suspend');
    expect(suspend?.inputSchema.type).toBe('object');
    expect(Object.keys(suspend?.inputSchema.properties ?? {}).sort()).toEqual([
      'durationDays',
      'id',
      'kind',
      'reason',
    ]);
    expect(suspend?.inputSchema.required?.sort()).toEqual(['durationDays', 'id', 'kind', 'reason']);
    expect(suspend?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get('users_list')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
    });
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
      // Raiz `object`: o SDK não embrulha o resultado em `{ result }`.
      expect(tool.outputSchema.type, tool.name).toBe('object');
      expect(tool.outputSchema.properties?.result, tool.name).toBeUndefined();
    }
  });

  it('GET e DELETE respondem método não permitido; sem chave, 401', async () => {
    for (const method of ['GET', 'DELETE'] as const) {
      const withKey = await test.app.inject({
        method,
        url: MCP_URL,
        headers: { authorization: `Bearer ${managerKey}`, accept: 'text/event-stream' },
      });
      expect(withKey.statusCode, method).toBe(405);
      const without = await test.app.inject({ method, url: MCP_URL, remoteAddress: freshIp() });
      expect(without.statusCode, method).toBe(401);
    }
  });

  it('responde por HTTP de verdade (soquete), não só por injeção', async () => {
    const address = await test.app.listen({ port: 0, host: '127.0.0.1' });
    const response = await fetch(`${address}${MCP_URL}`, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': PROTOCOL_VERSION,
        authorization: `Bearer ${managerKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'users_list', arguments: { limit: 1 } },
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toEqual(expect.any(String));
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    const text = await response.text();
    expect(text).toContain('"structuredContent"');
    const refused = await fetch(`${address}${MCP_URL}`, { method: 'POST', body: '{}' });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('ferramenta desconhecida é erro do protocolo, sem registro na auditoria', async () => {
    const key = await issueKey(test, manager);
    const result = await callTool(test, key, 'nada_disso', {});
    expect(result.protocolError?.code).toBe(-32602);
    expect(await toolCallsOf(test, await keyIdOf(test, key))).toHaveLength(0);
  });
});

describe('autenticação', () => {
  const unauthorized = async (options: Parameters<typeof rpc>[3]) => {
    const response = await rpc(test, 'tools/list', {}, { ip: freshIp(), ...options });
    expect(response.statusCode, response.body).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(response.headers['content-type']).toContain('application/problem+json');
    return JSON.parse(response.body) as Record<string, unknown>;
  };

  it('401 igual para chave ausente, fora do formato, inexistente, revogada e expirada', async () => {
    const revoked = await issueKey(test, manager);
    const revoke = await callAs(test, {
      method: 'DELETE',
      url: `/api/v1/mcp-keys/${await keyIdOf(test, revoked)}`,
      as: manager,
    });
    expect(revoke.statusCode).toBe(204);
    const expired = await issueKey(test, manager, {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await test.db
      .updateTable('mcpKeys')
      .set({ createdAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() - 1000) })
      .where('id', '=', await keyIdOf(test, expired))
      .execute();

    const bodies = [
      await unauthorized({}),
      await unauthorized({ headers: { authorization: 'Basic abc' } }),
      await unauthorized({ key: 'nuva_mcp_curta' }),
      await unauthorized({ key: `nuva_mcp_${'a'.repeat(40)}` }),
      await unauthorized({ key: revoked }),
      await unauthorized({ key: expired }),
    ];
    // O corpo não diz qual dos casos.
    for (const body of bodies) {
      expect(body).toEqual({ ...bodies[0] });
      expect(body.code).toBe('unauthenticated');
      expect(body.detail).toBeUndefined();
    }
  });

  it('emissor suspenso: 403 na chamada seguinte; reativado, a chave volta a valer', async () => {
    const issuer = await createActor(test, 'manager');
    const key = await issueKey(test, issuer);
    expect((await listToolNames(test, key)).length).toBeGreaterThan(0);

    const suspend = await callTool(test, adminKey, 'users_suspend', {
      id: issuer.id,
      kind: 'posting',
      reason: 'Teste de suspensão do emissor',
      durationDays: 1,
    });
    expect(suspend.isError, suspend.text).toBe(false);
    const refused = await rpc(test, 'tools/list', {}, { key, ip: freshIp() });
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body).code).toBe('permission_denied');
    expect(refused.headers['www-authenticate']).toBeUndefined();

    const back = await callTool(test, adminKey, 'users_unsuspend', { id: issuer.id });
    expect(back.isError, back.text).toBe(false);
    expect((await listToolNames(test, key)).length).toBeGreaterThan(0);
  });

  it('rebaixar o emissor para instructor revoga as chaves: 401', async () => {
    const issuer = await createActor(test, 'manager');
    const key = await issueKey(test, issuer);
    const demote = await callTool(test, adminKey, 'users_set_role', {
      id: issuer.id,
      role: 'instructor',
    });
    expect(demote.isError, demote.text).toBe(false);
    expect((await rpc(test, 'tools/list', {}, { key, ip: freshIp() })).statusCode).toBe(401);
  });

  it('chave MCP não autentica em /api/v1: a API REST continua exigindo sessão', async () => {
    const response = await test.app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminKey}` },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('limites', () => {
  it('21ª requisição do mesmo IP com chave ausente ou recusada: 429 com espera', async () => {
    const ip = freshIp();
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const response = await rpc(
        test,
        'tools/list',
        {},
        attempt % 2 === 0 ? { ip } : { ip, key: `nuva_mcp_${'b'.repeat(40)}` },
      );
      expect(response.statusCode, `tentativa ${attempt}`).toBe(401);
    }
    const blocked = await rpc(test, 'tools/list', {}, { ip });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    const body = JSON.parse(blocked.body);
    expect(body.code).toBe('rate_limited');
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    // Outro IP não é afetado, e chave válida não conta como falha.
    expect((await rpc(test, 'tools/list', {}, { ip: freshIp() })).statusCode).toBe(401);
    expect((await rpc(test, 'tools/list', {}, { ip, key: managerKey })).statusCode).toBe(200);
  });

  it('acima de NUVA_MCP_RATE_PER_MIN por chave: 429, contando initialize e tools/list', async () => {
    const issuer = await createActor(limited, 'manager');
    const key = await issueKey(limited, issuer);
    const other = await issueKey(limited, issuer);
    const first = await rpc(
      limited,
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'teste', version: '1.0.0' },
      },
      { key },
    );
    expect(first.statusCode).toBe(200);
    expect((await rpc(limited, 'tools/list', {}, { key })).statusCode).toBe(200);
    expect((await callTool(limited, key, 'users_list', { limit: 1 })).isError).toBe(false);
    const blocked = await rpc(limited, 'tools/list', {}, { key });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(JSON.parse(blocked.body).retryAfterSeconds).toBeGreaterThan(0);
    // A conta é por chave: a outra chave do mesmo emissor segue.
    expect((await rpc(limited, 'tools/list', {}, { key: other })).statusCode).toBe(200);
  });
});

describe('lista por papel', () => {
  it('manager não vê as ferramentas só de admin da spec 027; admin vê todas', async () => {
    expect(MANAGER_TOOL_NAMES).toContain('users_suspend');
    expect(MANAGER_TOOL_NAMES).not.toContain('users_set_role');
    expect(await listToolNames(test, managerKey)).toEqual(MANAGER_TOOL_NAMES);
    expect(await listToolNames(test, adminKey)).toEqual(ALL_TOOL_NAMES);
  });

  it('ferramenta fora da lista, chamada mesmo assim: erro de permissão e auditoria denied', async () => {
    const target = await student();
    const result = await callTool(test, managerKey, 'users_set_role', {
      id: target.id,
      role: 'instructor',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    const role = await test.db
      .selectFrom('users')
      .select('role')
      .where('id', '=', target.id)
      .executeTakeFirstOrThrow();
    expect(role.role).toBe('student');
    const record = (await toolCallsOf(test, managerKeyId)).at(-1);
    expect(record).toMatchObject({
      outcome: 'denied',
      origin: 'mcp',
      actorUserId: manager.id,
      actorRole: 'manager',
      targetType: 'user',
      targetId: target.id,
    });
    expect(record?.details).toMatchObject({
      tool: 'users_set_role',
      permission: 'staff.manage',
      result: 'permission_denied',
    });
  });

  it('rebaixar o emissor de admin para manager muda a lista e o resultado, sem reemitir', async () => {
    const issuer = await createActor(test, 'admin');
    const key = await issueKey(test, issuer);
    const target = await student();
    expect(await listToolNames(test, key)).toContain('users_set_role');
    const before = await callTool(test, key, 'users_set_role', {
      id: target.id,
      role: 'instructor',
    });
    expect(before.isError, before.text).toBe(false);

    const demote = await callAs(test, {
      method: 'PATCH',
      url: `/api/v1/users/${issuer.id}/role`,
      as: admin,
      payload: { role: 'manager' },
    });
    expect(demote.statusCode, demote.body).toBe(200);

    expect(await listToolNames(test, key)).toEqual(MANAGER_TOOL_NAMES);
    const after = await callTool(test, key, 'users_set_role', { id: target.id, role: 'student' });
    expect(after.isError).toBe(true);
    expect(after.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    const record = (await toolCallsOf(test, await keyIdOf(test, key))).at(-1);
    expect(record).toMatchObject({ outcome: 'denied', actorRole: 'manager' });
  });

  it('users_set_role com role = admin é recusada antes da operação, mesmo para admin', async () => {
    const target = await createUser(test.db, { role: 'manager' });
    const result = await callTool(test, adminKey, 'users_set_role', {
      id: target.id,
      role: 'admin',
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    const row = await test.db
      .selectFrom('users')
      .select('role')
      .where('id', '=', target.id)
      .executeTakeFirstOrThrow();
    expect(row.role).toBe('manager');
    const record = (await toolCallsOf(test, adminKeyId)).at(-1);
    expect(record).toMatchObject({ outcome: 'denied', targetId: target.id });
    // Nenhum `user.role_change` foi gravado: a operação não rodou.
    const changes = await test.db
      .selectFrom('auditLog')
      .select('id')
      .where('targetId', '=', target.id)
      .where('action', 'like', 'user.role%')
      .execute();
    expect(changes).toHaveLength(0);
  });

  it('negação que depende do alvo (manager suspende conta da equipe): mesmo erro, denied', async () => {
    const staff = await createUser(test.db, { role: 'instructor' });
    const result = await callTool(test, managerKey, 'users_suspend', {
      id: staff.id,
      kind: 'full',
      reason: 'Não deveria passar',
      durationDays: null,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    const record = (await toolCallsOf(test, managerKeyId)).at(-1);
    expect(record).toMatchObject({ outcome: 'denied', targetId: staff.id });
    expect(record?.details).toMatchObject({ tool: 'users_suspend' });
  });
});

describe('ferramentas de usuários', () => {
  it('users_list e users_get devolvem os campos da API, sem senha', async () => {
    const target = await student();
    const list = await callTool(test, managerKey, 'users_list', { q: target.email, limit: 5 });
    expect(list.isError, list.text).toBe(false);
    const items = list.structuredContent?.items as { id: string; email: string }[];
    expect(items.map((item) => item.id)).toEqual([target.id]);
    expect(list.structuredContent).toHaveProperty('nextCursor');
    // O texto é o mesmo conteúdo, em JSON.
    expect(list.json).toEqual(list.structuredContent);

    const detail = await callTool(test, managerKey, 'users_get', { id: target.id });
    expect(detail.isError, detail.text).toBe(false);
    const viaApi = await callAs(test, {
      method: 'GET',
      url: `/api/v1/users/${target.id}`,
      as: manager,
    });
    expect(detail.structuredContent).toEqual(viaApi.json());

    for (const result of [list, detail]) {
      expect(hasPasswordField(result.raw.message)).toBe(false);
      expect(result.raw.body).not.toContain(TEST_PASSWORD);
    }
  });

  it('listagem aceita limit de 1 a 100 e devolve o cursor da operação', async () => {
    await Promise.all([student(), student(), student()]);
    const first = await callTool(test, managerKey, 'users_list', { role: 'student', limit: 2 });
    expect(first.isError, first.text).toBe(false);
    expect(first.structuredContent?.items).toHaveLength(2);
    const cursor = first.structuredContent?.nextCursor;
    expect(cursor).toEqual(expect.any(String));
    const second = await callTool(test, managerKey, 'users_list', {
      role: 'student',
      limit: 2,
      cursor,
    });
    expect(second.isError, second.text).toBe(false);
    const over = await callTool(test, managerKey, 'users_list', { limit: 101 });
    expect(over.isError).toBe(true);
    expect(over.json?.code).toBe('validation_failed');
  });

  it('users_suspend e users_unsuspend: auditoria da ação com origin mcp e a chave', async () => {
    const target = await student();
    const suspended = await callTool(test, managerKey, 'users_suspend', {
      id: target.id,
      kind: 'full',
      reason: 'Spam no fórum',
      durationDays: 7,
    });
    expect(suspended.isError, suspended.text).toBe(false);
    expect(suspended.structuredContent).toMatchObject({ id: target.id, status: 'suspended' });
    expect(hasPasswordField(suspended.raw.message)).toBe(false);

    const actions = await test.db
      .selectFrom('auditLog')
      .selectAll()
      .where('targetId', '=', target.id)
      .where('mcpKeyId', '=', managerKeyId)
      .orderBy('id')
      .execute();
    const own = actions.find((row) => row.action === 'user.suspend');
    expect(own).toMatchObject({
      origin: 'mcp',
      actorUserId: manager.id,
      actorRole: 'manager',
      outcome: 'ok',
      userAgent: 'cliente-mcp-de-teste/1.0',
    });
    const toolCall = actions.find((row) => row.action === 'mcp.tool_call');
    expect(toolCall).toMatchObject({ origin: 'mcp', outcome: 'ok', targetType: 'user' });
    expect(toolCall?.details).toMatchObject({
      tool: 'users_suspend',
      result: 'ok',
      arguments: { id: target.id, kind: 'full', durationDays: 7 },
    });
    // O `mcp.tool_call` e a ação têm o mesmo id de requisição: o da chamada a `/mcp`.
    expect(toolCall?.requestId).toBe(own?.requestId);
    expect(toolCall?.ip).toBe('203.0.113.40');

    const again = await callTool(test, managerKey, 'users_suspend', {
      id: target.id,
      kind: 'full',
      reason: 'De novo',
      durationDays: 7,
    });
    expect(again.isError).toBe(true);
    expect(again.json?.code).toBe('already_suspended');

    const back = await callTool(test, managerKey, 'users_unsuspend', { id: target.id });
    expect(back.isError, back.text).toBe(false);
    expect(back.structuredContent).toMatchObject({ id: target.id, status: 'active' });
  });

  it('erro de validação e alvo inexistente viram erro de ferramenta com o code da API', async () => {
    const secret = 'texto-que-nao-pode-voltar';
    const invalid = await callTool(test, managerKey, 'users_suspend', {
      id: 'nao-e-uuid',
      kind: secret,
      reason: '',
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.json?.code).toBe('validation_failed');
    expect(((invalid.json?.errors ?? []) as { path: string }[]).map((error) => error.path)).toEqual(
      expect.arrayContaining(['path.id', 'body.kind']),
    );
    // Nenhum erro repete o que foi recebido.
    expect(invalid.raw.body).not.toContain(secret);
    expect(invalid.raw.body).not.toContain('nao-e-uuid');
    const record = (await toolCallsOf(test, managerKeyId)).at(-1);
    expect(record).toMatchObject({ outcome: 'error', targetId: null });
    expect(record?.details).toMatchObject({ tool: 'users_suspend', result: 'validation_failed' });

    const missing = await callTool(test, managerKey, 'users_get', {
      id: '018f0000-0000-7000-8000-000000000000',
    });
    expect(missing.isError).toBe(true);
    expect(missing.json?.code).toBe('not_found');

    // Campo que o corpo da operação não conhece é recusado pelo contrato, como na rota.
    const target = await student();
    const extra = await callTool(test, managerKey, 'users_suspend', {
      id: target.id,
      kind: 'posting',
      reason: 'Campo a mais',
      durationDays: 1,
      password: 'x',
    });
    expect(extra.isError).toBe(true);
    expect(extra.json?.code).toBe('validation_failed');
  });

  it('users_set_role muda o papel pelo admin, com auditoria da chave', async () => {
    const target = await student();
    const result = await callTool(test, adminKey, 'users_set_role', {
      id: target.id,
      role: 'instructor',
    });
    expect(result.isError, result.text).toBe(false);
    expect(result.structuredContent).toMatchObject({ id: target.id, role: 'instructor' });
    const rows = await test.db
      .selectFrom('auditLog')
      .select(['action', 'origin', 'outcome'])
      .where('targetId', '=', target.id)
      .where('mcpKeyId', '=', adminKeyId)
      .execute();
    expect(rows.map((row) => row.action).sort()).toEqual(expect.arrayContaining(['mcp.tool_call']));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((row) => row.origin === 'mcp' && row.outcome === 'ok')).toBe(true);
  });
});

describe('ferramentas de acessos', () => {
  it('entitlements_grant, _list e _revoke espelham as rotas, com auditoria da chave', async () => {
    const target = await student();
    const course = await callAs(test, {
      method: 'POST',
      url: '/api/v1/courses',
      as: manager,
      payload: { title: `Curso MCP ${crypto.randomUUID()}` },
    });
    expect(course.statusCode, course.body).toBe(201);
    const courseId = (course.json() as { id: string }).id;

    const granted = await callTool(test, managerKey, 'entitlements_grant', {
      id: target.id,
      productType: 'course',
      productId: courseId,
      reason: 'Cortesia pelo MCP',
    });
    expect(granted.isError, granted.text).toBe(false);
    expect(granted.structuredContent).toMatchObject({
      source: 'grant',
      state: 'active',
      product: { type: 'course', id: courseId },
      grantedBy: { id: manager.id },
    });
    const entitlementId = granted.structuredContent?.id as string;

    const tree = await callTool(test, managerKey, 'entitlements_list', { id: target.id });
    expect(tree.isError, tree.text).toBe(false);
    expect(
      ((tree.structuredContent?.items ?? []) as { id: string }[]).map((item) => item.id),
    ).toEqual([entitlementId]);

    const past = await callTool(test, managerKey, 'entitlements_grant', {
      id: target.id,
      productType: 'course',
      productId: courseId,
      reason: 'No passado',
      expiresAt: '2020-01-01T00:00:00Z',
    });
    expect(past.isError).toBe(true);
    expect(past.json?.code).toBe('expires_at_in_past');

    const revoked = await callTool(test, managerKey, 'entitlements_revoke', {
      id: entitlementId,
      reason: 'Engano',
    });
    expect(revoked.isError, revoked.text).toBe(false);
    expect(revoked.structuredContent).toMatchObject({ id: entitlementId, state: 'revoked' });

    const audit = await test.db
      .selectFrom('auditLog')
      .select(['action', 'origin', 'mcpKeyId', 'targetType', 'targetId'])
      .where('mcpKeyId', '=', managerKeyId)
      .where('action', 'in', ['entitlement.grant', 'entitlement.revoke'])
      .where('actorUserId', '=', manager.id)
      .execute();
    const mine = audit.filter(
      (row) => row.targetId === target.id || row.targetId === entitlementId,
    );
    expect(mine.map((row) => row.action).sort()).toEqual([
      'entitlement.grant',
      'entitlement.revoke',
    ]);
    expect(mine.every((row) => row.origin === 'mcp')).toBe(true);
    const calls = (await toolCallsOf(test, managerKeyId)).filter(
      (row) => (row.details as { tool: string }).tool === 'entitlements_revoke',
    );
    expect(calls.at(-1)).toMatchObject({ targetType: 'entitlement', targetId: entitlementId });
  });
});

describe('métrica', () => {
  it('mcp_tool_calls_total conta por ferramenta e resultado', async () => {
    const metrics = test.app.metrics.render();
    expect(metrics).toMatch(/mcp_tool_calls_total\{[^}]*tool="users_list"[^}]*\} \d+/);
    for (const outcome of ['ok', 'denied', 'error']) {
      expect(metrics).toContain(`outcome="${outcome}"`);
    }
  });
});

describe('guarda do catálogo', () => {
  const contract = loadContract(CONTRACT_FILE);
  const catalog = buildMcpCatalog(contract);

  it('nenhuma ferramenta aponta para senha, chaves MCP, sessão, login, imagem ou fluxo', () => {
    expect(catalog.tools.length).toBe(TOOL_DESCRIPTORS.length);
    for (const tool of catalog.tools) {
      expect(tool.variants.length, tool.name).toBeGreaterThan(0);
      for (const variant of tool.variants) {
        const operation = contract.operation(variant.operationId);
        expect(FORBIDDEN_OPERATIONS, tool.name).not.toContain(operation.operationId);
        expect(operation.path, tool.name).not.toMatch(FORBIDDEN_PATH_PATTERN);
        expect(operation.operationId.toLowerCase(), tool.name).not.toContain('password');
        expect(catalog.operationIds.has(operation.operationId), tool.name).toBe(true);
      }
      // Nenhum argumento de ferramenta se chama senha.
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      for (const argument of Object.keys(properties)) {
        expect(argument.toLowerCase(), tool.name).not.toContain('password');
      }
    }
  });

  it('a lista de proibidas existe no contrato e cobre o que o padrão de caminho cobre', () => {
    const forbiddenByPath = contract.operations
      .filter((operation) => FORBIDDEN_PATH_PATTERN.test(operation.path))
      .map((operation) => operation.operationId);
    for (const operationId of FORBIDDEN_OPERATIONS) {
      // Entrada velha na lista seria uma guarda que não guarda nada.
      expect(forbiddenByPath, operationId).toContain(operationId);
    }
    for (const expected of [
      'revealUserPassword',
      'setUserPassword',
      'login',
      'logout',
      'getSession',
      'listUserSessions',
      'revokeUserSessions',
      'uploadImage',
      'getImageVariant',
      'openStream',
      'createMcpKey',
    ]) {
      expect(forbiddenByPath, expected).toContain(expected);
    }
  });

  it('descritor que aponta para operação proibida impede a montagem do catálogo', () => {
    for (const operation of ['revealUserPassword', 'setUserPassword', 'createMcpKey', 'login']) {
      expect(() =>
        buildMcpCatalog(contract, [
          { name: 'users_proibida', title: 'x', description: 'x', operation },
        ]),
      ).toThrow(/nunca vira ferramenta/);
    }
    expect(() =>
      buildMcpCatalog(contract, [
        { name: 'Nome Ruim', title: 'x', description: 'x', operation: 'listUsers' },
      ]),
    ).toThrow(/fora do formato/);
  });

  it('especialização: argumento fixo sai do esquema, entra no despacho e não pode vir na chamada', () => {
    const tool = buildMcpCatalog(contract, [
      {
        name: 'users_list_students',
        title: 'x',
        description: 'x',
        operation: 'listUsers',
        fixed: { role: 'student' },
      },
    ]).tools[0];
    const properties = (tool?.inputSchema.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(properties)).toContain('limit');
    expect(Object.keys(properties)).not.toContain('role');
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.resolve({ limit: 2 })).toMatchObject({
      input: { query: { limit: 2, role: 'student' } },
    });
    expect(tool?.resolve({ role: 'admin' })).toEqual({
      errors: [{ path: 'arguments.role', message: expect.any(String) }],
    });
  });

  it('especialização que não confere com a operação impede a montagem do catálogo', () => {
    const base = { name: 'users_teste', title: 'x', description: 'x' };
    const cases: [object, RegExp][] = [
      [{ operation: 'listUsers', fixed: { nada: 1 } }, /argumento fixo "nada"/],
      [{ operation: 'suspendUser', body: ['id'] }, /não é do corpo/],
      [{ operation: 'suspendUser', required: ['nada'] }, /argumento obrigatório "nada"/],
      [
        {
          operation: {
            argument: 'id',
            description: 'x',
            options: { a: 'getUser', b: 'listUserEntitlements' },
          },
        },
        /argumento de escolha "id"/,
      ],
      [{ operation: { argument: 'type', description: 'x', options: {} } }, /não tem opções/],
    ];
    for (const [extra, message] of cases) {
      expect(() =>
        buildMcpCatalog(contract, [{ ...base, ...extra } as (typeof TOOL_DESCRIPTORS)[number]]),
      ).toThrow(message);
    }
  });

  it('toda ferramenta nega e audita um papel sem permissão, antes de qualquer despacho', async () => {
    // Chave de `student` não existe (a autenticação a recusa); aqui a execução é chamada
    // direto, para provar a conferência de cada ferramenta com um papel que não tem nenhuma.
    const counted: string[] = [];
    const execute = createToolExecutor({
      app: test.app,
      db: test.db,
      count: (tool, outcome) => counted.push(`${tool}:${outcome}`),
    });
    const requestId = `negacao-${crypto.randomUUID()}`;
    for (const tool of catalog.tools) {
      const result = await execute(
        tool,
        {
          principal: { userId: admin.id, role: 'student', mcpKeyId: adminKeyId, userAgent: null },
          requestId,
          client: { ip: '203.0.113.40', source: 'tcp', peerIp: '203.0.113.40' },
        },
        { id: admin.id, type: 'course' },
      );
      expect(result.isError, tool.name).toBe(true);
      expect(result.content, tool.name).toEqual([
        { type: 'text', text: MCP_PERMISSION_DENIED_TEXT },
      ]);
    }
    expect(counted).toEqual(catalog.tools.map((tool) => `${tool.name}:denied`));
    const rows = await test.db
      .selectFrom('auditLog')
      .select(['outcome', 'actorRole', 'details'])
      .where('requestId', '=', requestId)
      .execute();
    expect(rows).toHaveLength(catalog.tools.length);
    expect(rows.every((row) => row.outcome === 'denied' && row.actorRole === 'student')).toBe(true);
    expect(rows.map((row) => (row.details as { tool: string }).tool).sort()).toEqual(
      catalog.tools.map((tool) => tool.name).sort(),
    );
  });

  it('o despacho interno recusa operação fora do catálogo, com qualquer principal', async () => {
    const target = await student();
    const response = await test.app.invokeOperation('listUserSessions', {
      params: { id: target.id },
      principal: { userId: admin.id, role: 'admin', mcpKeyId: adminKeyId, userAgent: null },
      requestId: 'teste-de-guarda',
      client: { ip: '203.0.113.40', source: 'tcp', peerIp: '203.0.113.40' },
    });
    expect(response.status).toBe(403);
    await expect(
      test.app.invokeOperation('revealUserPassword', {
        params: { id: target.id },
        principal: { userId: admin.id, role: 'admin', mcpKeyId: adminKeyId, userAgent: null },
        requestId: 'teste-de-guarda',
        client: { ip: '203.0.113.40', source: 'tcp', peerIp: '203.0.113.40' },
      }),
    ).resolves.toMatchObject({ status: 403 });
    // Nenhuma exibição de senha foi registrada: a operação não rodou.
    const views = await test.db
      .selectFrom('auditLog')
      .select('id')
      .where('targetId', '=', target.id)
      .where('action', '=', 'user.password_view')
      .execute();
    expect(views).toHaveLength(0);
  });
});

describe('o valor da chave fora de log, auditoria e erro', () => {
  it('chamada aceita e chamada recusada não deixam o valor em lugar nenhum', async () => {
    const issuer = await createActor(test, 'manager');
    const key = await issueKey(test, issuer);
    const keyId = await keyIdOf(test, key);
    const accepted = await callTool(test, key, 'users_list', { limit: 1 });
    expect(accepted.isError, accepted.text).toBe(false);
    const denied = await callTool(test, key, 'users_set_role', { id: issuer.id, role: 'student' });
    expect(denied.isError).toBe(true);
    await callAs(test, { method: 'DELETE', url: `/api/v1/mcp-keys/${keyId}`, as: issuer });
    const refused = await rpc(test, 'tools/list', {}, { key, ip: freshIp() });
    expect(refused.statusCode).toBe(401);
    for (const response of [accepted.raw, denied.raw, refused]) {
      expect(response.body).not.toContain(key);
      expect(JSON.stringify(response.headers)).not.toContain(key);
    }

    expect(issuedKeys.length).toBeGreaterThan(5);
    const log = test.logText() + limited.logText();
    // O log foi de fato capturado: as requisições a `/mcp` e as chamadas estão lá.
    expect(log).toContain('"route":"/mcp"');
    expect(log).toContain('Ferramenta MCP chamada');
    expect(log).not.toContain('Bearer ');
    const audit = await test.db
      .selectFrom('auditLog')
      .select(['details', 'userAgent'])
      .where('mcpKeyId', 'is not', null)
      .execute();
    const auditText = JSON.stringify(audit);
    expect(audit.length).toBeGreaterThan(10);
    for (const value of issuedKeys) {
      const random = value.slice('nuva_mcp_'.length);
      expect(log).not.toContain(value);
      expect(log).not.toContain(random);
      expect(auditText).not.toContain(value);
      expect(auditText).not.toContain(random);
    }
  });
});
