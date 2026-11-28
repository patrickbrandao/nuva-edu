import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AdminOperations,
  type AdminPaths,
  type AdminSchemas,
  type ClassroomPaths,
  createAdminClient,
  isApiError,
} from '../src/index';

const BASE_URL = 'http://api.test';
const ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70';
const USER_ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f71';
// Valor de teste no formato do contrato (`nuva_mcp_` + 40 alfanuméricos); não é chave real.
const KEY = `nuva_mcp_${'a1B2c3D4'.repeat(5)}`;

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
}

function problemResponse(status: number, code: string) {
  return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

describe('chaves MCP na janela 810', () => {
  it('expõe as quatro operações no verbo do contrato, só no admin', () => {
    expectTypeOf<AdminPaths['/api/v1/mcp-keys']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/mcp-keys']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/mcp-keys/{id}']['delete']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/users/{id}/mcp-keys']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/mcp-keys']['delete']>().toEqualTypeOf<undefined>();
    expectTypeOf<AdminPaths['/api/v1/mcp-keys/{id}']['get']>().toEqualTypeOf<undefined>();
    expectTypeOf<AdminPaths['/api/v1/mcp-keys/{id}']['patch']>().toEqualTypeOf<undefined>();
    expectTypeOf<AdminPaths['/api/v1/users/{id}/mcp-keys']['post']>().toEqualTypeOf<undefined>();
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/mcp-keys');
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/mcp-keys/{id}');
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/users/{id}/mcp-keys');
  });

  it('a chave listada traz todos os campos obrigatórios, com `null` onde o contrato aceita, e nunca o valor', () => {
    type Item = AdminSchemas['McpKey'];
    expectTypeOf<Item>().toEqualTypeOf<{
      id: string;
      userId: string;
      name: string;
      keyPrefix: string;
      status: AdminSchemas['McpKeyStatus'];
      createdAt: string;
      expiresAt: string | null;
      revokedAt: string | null;
      revokedBy: AdminSchemas['UserRef'] | null;
      lastUsedAt: string | null;
      lastUsedIp: string | null;
    }>();
    expectTypeOf<Item>().not.toHaveProperty('key');
    expectTypeOf<Item>().not.toHaveProperty('keyHash');
    expectTypeOf<AdminSchemas['McpKeyStatus']>().toEqualTypeOf<'active' | 'expired' | 'revoked'>();
    expectTypeOf<AdminSchemas['McpKeyList']>().toEqualTypeOf<{ items: Item[] }>();
    expectTypeOf<AdminSchemas['McpKeyList']>().not.toHaveProperty('nextCursor');
  });

  it('as duas listas devolvem `McpKeyList`, sem parâmetros de paginação', () => {
    expectTypeOf<
      AdminOperations['listMcpKeys']['responses'][200]['content']['application/json']
    >().toEqualTypeOf<AdminSchemas['McpKeyList']>();
    expectTypeOf<
      AdminOperations['listUserMcpKeys']['responses'][200]['content']['application/json']
    >().toEqualTypeOf<AdminSchemas['McpKeyList']>();
    expectTypeOf<
      AdminOperations['listMcpKeys']['parameters']['query']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      AdminOperations['listUserMcpKeys']['parameters']['query']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<AdminOperations['listUserMcpKeys']['parameters']['path']>().toEqualTypeOf<{
      id: string;
    }>();
  });

  it('emitir exige `name`; `expiresAt` é opcional e aceita `null`', () => {
    type Body = AdminOperations['createMcpKey']['requestBody']['content']['application/json'];
    expectTypeOf<Body>().toEqualTypeOf<{ name: string; expiresAt?: string | null }>();
    expectTypeOf<{ name: string }>().toExtend<Body>();
    expectTypeOf<{ expiresAt: string }>().not.toExtend<Body>();
  });

  it('a resposta 201 é `McpKeyCreated`: os campos de `McpKey` mais `key`', () => {
    type Created = AdminSchemas['McpKeyCreated'];
    expectTypeOf<
      AdminOperations['createMcpKey']['responses'][201]['content']['application/json']
    >().toEqualTypeOf<Created>();
    expectTypeOf<Created['key']>().toEqualTypeOf<string>();
    expectTypeOf<Omit<Created, 'key'>>().toEqualTypeOf<AdminSchemas['McpKey']>();
    expectTypeOf<AdminOperations['createMcpKey']['responses']>().not.toHaveProperty(200);
  });

  it('revogar não tem corpo no pedido nem na resposta 204', () => {
    expectTypeOf<AdminOperations['revokeMcpKey']['requestBody']>().toEqualTypeOf<undefined>();
    expectTypeOf<
      AdminOperations['revokeMcpKey']['responses'][204]['content']
    >().toEqualTypeOf<undefined>();
    expectTypeOf<AdminOperations['revokeMcpKey']['responses']>().not.toHaveProperty(200);
    expectTypeOf<AdminOperations['revokeMcpKey']['parameters']['path']>().toEqualTypeOf<{
      id: string;
    }>();
  });

  it('lista as próprias chaves e as de um usuário por GET, sem CSRF e sem query', async () => {
    const item = {
      id: ID,
      userId: USER_ID,
      name: 'Agente de suporte',
      keyPrefix: 'a1B2c3D4',
      status: 'revoked',
      createdAt: '2026-11-01T12:00:00Z',
      expiresAt: null,
      revokedAt: '2026-11-20T09:30:00Z',
      revokedBy: { id: USER_ID, name: 'Ana' },
      lastUsedAt: null,
      lastUsedIp: null,
    } satisfies AdminSchemas['McpKey'];
    const { fetch, requests } = fakeFetch(() => Response.json({ items: [item] }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    const mine = await api.GET('/api/v1/mcp-keys');
    const theirs = await api.GET('/api/v1/users/{id}/mcp-keys', {
      params: { path: { id: USER_ID } },
    });

    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/mcp-keys`);
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/users/${USER_ID}/mcp-keys`);
    for (const request of requests) {
      expect(request.method).toBe('GET');
      expect(request.headers.get('X-CSRF-Token')).toBeNull();
      expect(await request.text()).toBe('');
    }
    expect(mine.data?.items).toEqual([item]);
    expect(theirs.data?.items[0]?.revokedBy).toEqual({ id: USER_ID, name: 'Ana' });
  });

  it('emite por POST com CSRF e JSON; o 201 devolve `key`', async () => {
    const created = {
      id: ID,
      userId: USER_ID,
      name: 'Agente de suporte',
      keyPrefix: 'a1B2c3D4',
      status: 'active',
      createdAt: '2026-11-28T12:00:00Z',
      expiresAt: '2027-01-01T00:00:00Z',
      revokedAt: null,
      revokedBy: null,
      lastUsedAt: null,
      lastUsedIp: null,
      key: KEY,
    } satisfies AdminSchemas['McpKeyCreated'];
    const { fetch, requests } = fakeFetch(() => Response.json(created, { status: 201 }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    const result = await api.POST('/api/v1/mcp-keys', {
      body: { name: 'Agente de suporte', expiresAt: '2027-01-01T00:00:00Z' },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/mcp-keys`);
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(requests[0]?.headers.get('Content-Type')).toBe('application/json');
    expect(await requests[0]?.json()).toEqual({
      name: 'Agente de suporte',
      expiresAt: '2027-01-01T00:00:00Z',
    });
    expect(result.response.status).toBe(201);
    expect(result.data?.key).toBe(KEY);
    expect(result.data?.keyPrefix).toBe('a1B2c3D4');
  });

  it('emite sem validade: `expiresAt` ausente não vai no corpo e `null` vai como `null`', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}, { status: 201 }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.POST('/api/v1/mcp-keys', { body: { name: 'Sem validade' } });
    await api.POST('/api/v1/mcp-keys', { body: { name: 'Sem validade', expiresAt: null } });

    expect(await requests[0]?.json()).toEqual({ name: 'Sem validade' });
    expect(await requests[1]?.json()).toEqual({ name: 'Sem validade', expiresAt: null });
  });

  it('revoga por DELETE com CSRF, sem corpo; o 204 vem sem dados e sem erro', async () => {
    const { fetch, requests } = fakeFetch(() => new Response(null, { status: 204 }));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    const result = await api.DELETE('/api/v1/mcp-keys/{id}', { params: { path: { id: ID } } });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('DELETE');
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/mcp-keys/${ID}`);
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(requests[0]?.headers.get('Content-Type')).toBeNull();
    expect(await requests[0]?.text()).toBe('');
    expect(result.response.status).toBe(204);
    expect(result.error).toBeUndefined();
  });

  it('os erros de domínio chegam como ApiError com o `code` do núcleo', async () => {
    const answers = [
      problemResponse(422, 'mcp_key_name_invalid'),
      problemResponse(409, 'mcp_key_limit_reached'),
      problemResponse(409, 'mcp_key_already_revoked'),
      problemResponse(404, 'not_found'),
    ];
    const { fetch } = fakeFetch(() => answers.shift() ?? problemResponse(500, 'internal_error'));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });
    const caught = (promise: Promise<unknown>) => promise.catch((thrown: unknown) => thrown);

    const errors = [
      await caught(api.POST('/api/v1/mcp-keys', { body: { name: '' } })),
      await caught(api.POST('/api/v1/mcp-keys', { body: { name: 'Mais uma' } })),
      await caught(api.DELETE('/api/v1/mcp-keys/{id}', { params: { path: { id: ID } } })),
      await caught(api.GET('/api/v1/users/{id}/mcp-keys', { params: { path: { id: USER_ID } } })),
    ];

    const seen = errors.map((error) => {
      if (!isApiError(error)) throw new Error('esperado ApiError');
      return [error.status, error.code];
    });
    expect(seen).toEqual([
      [422, 'mcp_key_name_invalid'],
      [409, 'mcp_key_limit_reached'],
      [409, 'mcp_key_already_revoked'],
      [404, 'not_found'],
    ]);
  });
});
