import { notFound, permissionDenied, unauthenticated } from '@nuva-edu/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ApiAppOptions,
  type ClientAddress,
  type InternalAuthorizer,
  type InvokeOperationInput,
  internalDispatchBlocker,
  loadContract,
  parseContract,
  rateLimitByIp,
} from '../src/index.ts';
import { buildApp, fixtureContract } from './helpers.ts';
import { PHASE1_FIXTURE } from './phase1-helpers.ts';

// O principal das chamadas internas, declarado pela API (aqui, pelo teste).
declare module '../src/dispatch.ts' {
  interface InternalPrincipal {
    role: string;
    keyId: string;
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const CLIENT: ClientAddress = { ip: '203.0.113.9', source: 'x-forwarded-for', peerIp: '10.0.0.2' };
const REQUEST_ID = '0b8f7c7e-3f65-4f0e-9d3c-5a1b2c3d4e5f';
const MANAGER = { role: 'manager', keyId: 'key-1' };
const STUDENT = { role: 'student', keyId: 'key-2' };

function call(extra: Partial<InvokeOperationInput> = {}): InvokeOperationInput {
  return { principal: MANAGER, requestId: REQUEST_ID, client: CLIENT, ...extra };
}

/** Contrato de teste com `x-permission` nas operações de item e um fluxo SSE. */
function dispatchContract() {
  const document = structuredClone(fixtureContract().document) as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  const items = document.paths['/api/v1/items'];
  const item = document.paths['/api/v1/items/{id}'];
  if (items?.post && item?.get && item.delete) {
    items.post['x-permission'] = 'items.create';
    item.get['x-permission'] = 'items.view';
    item.delete['x-permission'] = 'items.delete';
  }
  document.paths['/api/v1/stream'] = {
    get: {
      operationId: 'openStream',
      responses: {
        '200': { description: 'Fluxo.', content: { 'text/event-stream': {} } },
        '401': { $ref: '#/components/responses/Problem' },
        '500': { $ref: '#/components/responses/Problem' },
        '503': { $ref: '#/components/responses/Problem' },
      },
    },
  };
  return parseContract(document, 'despacho.yaml');
}

/** Sessão de teste: o cabeçalho `x-user` faz as vezes do cookie. */
const sessionSecurity: NonNullable<ApiAppOptions['security']> = {
  sessionCookie: (request) => {
    if (request.headers['x-user'] === undefined) {
      throw unauthenticated();
    }
  },
  csrfToken: () => {},
  apiKey: () => {
    throw unauthenticated();
  },
};

/** Só o gerente tem as ações de item. */
const authorizer: InternalAuthorizer = (_request, { permissions, principal }) => {
  if (permissions.length > 0 && principal.role !== 'manager') {
    throw permissionDenied();
  }
};

interface Seen {
  internal: unknown;
  client: ClientAddress;
  id: string;
  headers: FastifyRequest['headers'];
}

function dispatchApp(overrides: Partial<ApiAppOptions> = {}) {
  const seen: Seen[] = [];
  const built = buildApp({
    contract: dispatchContract(),
    security: sessionSecurity,
    internalAuthorizer: authorizer,
    ...overrides,
  });
  const { app } = built;
  apps.push(app);
  const record = (request: FastifyRequest) => {
    seen.push({
      internal: request.internalCall,
      client: request.client,
      id: request.id,
      headers: request.headers,
    });
  };
  app.operation('createItem', (request, reply) => {
    record(request);
    const body = request.body as { name: string };
    if (body.name === 'quebrado') {
      // Fora do contrato: falta `createdAt`.
      return reply.status(201).send({ id: 1, name: body.name });
    }
    return reply.status(201).send({ id: 1, name: body.name, createdAt: '2026-11-28T10:00:00Z' });
  });
  app.operation('listItems', (request) => {
    record(request);
    const query = request.query as { limit: number; tag?: string[] };
    return {
      items: (query.tag ?? []).map((name, index) => ({
        id: index + 1,
        name,
        createdAt: '2026-11-28T10:00:00Z',
      })),
      nextCursor: String(query.limit),
    };
  });
  app.operation('getItem', (request) => {
    record(request);
    const { id } = request.params as { id: number };
    if (id === 404) {
      throw notFound();
    }
    return { id, name: 'item', createdAt: '2026-11-28T10:00:00Z' };
  });
  app.operation('deleteItem', (request, reply) => {
    record(request);
    return reply.status(204).send();
  });
  app.operation('login', (_request, reply) => reply.status(204).send());
  app.operation('openStream', (_request, reply) => reply.status(200).send(''));
  return { ...built, seen };
}

const SESSION = { 'x-user': 'u1' };

describe('app.invokeOperation: mesmo caminho da rota', () => {
  it('devolve o mesmo status e o mesmo corpo da rota HTTP', async () => {
    const { app } = dispatchApp();
    const http = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: SESSION,
      payload: { name: 'caderno' },
    });
    const internal = await app.invokeOperation('createItem', call({ body: { name: 'caderno' } }));
    expect(internal).toEqual({ status: 201, body: http.json(), problem: false });

    const one = await app.invokeOperation('getItem', call({ params: { id: 7 } }));
    expect(one).toEqual({
      status: 200,
      body: (await app.inject({ url: '/api/v1/items/7', headers: SESSION })).json(),
      problem: false,
    });
  });

  it('resposta sem corpo volta com body indefinido', async () => {
    const { app } = dispatchApp();
    expect(await app.invokeOperation('deleteItem', call({ params: { id: 3 } }))).toEqual({
      status: 204,
      body: undefined,
      problem: false,
    });
  });

  it('entrada fora do contrato: o mesmo 400 da rota, sem chamar o tratador', async () => {
    const { app, seen } = dispatchApp();
    const http = await app.inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: SESSION,
      payload: { name: 'x', extra: true },
    });
    const internal = await app.invokeOperation(
      'createItem',
      call({ body: { name: 'x', extra: true } }),
    );
    expect(http.statusCode).toBe(400);
    expect(internal).toEqual({ status: 400, body: http.json(), problem: true });
    expect(internal.body).toMatchObject({ code: 'validation_failed' });

    const badPath = await app.invokeOperation('getItem', call({ params: { id: 'abc' } }));
    expect(badPath.body).toEqual(
      (await app.inject({ url: '/api/v1/items/abc', headers: SESSION })).json(),
    );
    expect(seen).toHaveLength(0);
  });

  it('corpo obrigatório ausente: o mesmo 400 da rota', async () => {
    const { app } = dispatchApp();
    const http = await app.inject({ method: 'POST', url: '/api/v1/items', headers: SESSION });
    const internal = await app.invokeOperation('createItem', call());
    expect(internal).toEqual({ status: 400, body: http.json(), problem: true });
  });

  it('parâmetros de consulta e de cabeçalho passam pela conversão do contrato', async () => {
    const { app, seen } = dispatchApp();
    const result = await app.invokeOperation(
      'listItems',
      call({
        query: { limit: 5, tag: ['a', 'b'], ausente: undefined },
        headers: { 'X-Trace-Level': '2' },
      }),
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ nextCursor: '5', items: [{ name: 'a' }, { name: 'b' }] });
    expect(seen[0]?.headers['x-trace-level']).toBe(2);

    const invalid = await app.invokeOperation('listItems', call({ query: { limit: 1000 } }));
    expect(invalid.body).toEqual((await app.inject({ url: '/api/v1/items?limit=1000' })).json());
    expect(invalid.status).toBe(400);
  });

  it('erro do tratador: o mesmo problem+json da rota', async () => {
    const { app } = dispatchApp();
    const http = await app.inject({ url: '/api/v1/items/404', headers: SESSION });
    const internal = await app.invokeOperation('getItem', call({ params: { id: 404 } }));
    expect(internal).toEqual({ status: 404, body: http.json(), problem: true });
    expect(internal.body).toMatchObject({ code: 'not_found', instance: '/api/v1/items/404' });
  });

  it('resposta fora do contrato: 500 internal_error, como na rota', async () => {
    const { app, logs } = dispatchApp();
    const internal = await app.invokeOperation('createItem', call({ body: { name: 'quebrado' } }));
    expect(internal.status).toBe(500);
    expect(internal.problem).toBe(true);
    expect(internal.body).toMatchObject({ code: 'internal_error' });
    expect(internal.body).not.toHaveProperty('name');
    expect(logs.lines.some((line) => line.level === 'error')).toBe(true);
  });

  it('parâmetro de caminho ausente ou vazio: 400 sem chegar à rota', async () => {
    const { app, seen } = dispatchApp();
    for (const params of [undefined, { id: '' }, { id: null }, { id: { a: 1 } }]) {
      const result = await app.invokeOperation(
        'getItem',
        call(params === undefined ? {} : { params }),
      );
      expect(result).toMatchObject({
        status: 400,
        problem: true,
        body: {
          code: 'validation_failed',
          errors: [{ path: 'path.id', message: 'Campo obrigatório.' }],
        },
      });
    }
    const query = await app.invokeOperation('listItems', call({ query: { tag: { a: 1 } } }));
    expect(query.body).toMatchObject({ errors: [{ path: 'query.tag' }] });
    expect(seen).toHaveLength(0);
  });

  it('valor de caminho com barra não muda a rota atingida', async () => {
    const { app, seen } = dispatchApp();
    const result = await app.invokeOperation('getItem', call({ params: { id: '7/../../items' } }));
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ errors: [{ path: 'path.id' }] });
    expect(seen).toHaveLength(0);
  });
});

describe('app.invokeOperation: principal, permissão e estado da requisição', () => {
  it('o tratador enxerga o principal, o IP e o id da requisição de origem', async () => {
    const { app, seen } = dispatchApp();
    await app.invokeOperation('getItem', call({ params: { id: 1 } }));
    expect(seen[0]).toMatchObject({
      internal: { principal: MANAGER },
      client: CLIENT,
      id: REQUEST_ID,
    });
    expect(Object.isFrozen(seen[0]?.internal)).toBe(true);

    // Pela rede (ou por `inject` comum) não há chamada interna.
    await app.inject({ url: '/api/v1/items/1', headers: SESSION });
    expect(seen[1]?.internal).toBeNull();
  });

  it('request.internalCall é só leitura', async () => {
    const { app } = dispatchApp();
    let failure: unknown;
    app.addHook('preHandler', async (request) => {
      try {
        (request as { internalCall: unknown }).internalCall = { principal: MANAGER };
      } catch (error) {
        failure = error;
      }
    });
    const response = await app.inject({ url: '/api/v1/items/1', headers: SESSION });
    expect(response.statusCode).toBe(200);
    expect(failure).toBeInstanceOf(TypeError);
  });

  it('sessão e CSRF não rodam; o autorizador recebe a operação e as ações', async () => {
    const schemes: string[] = [];
    const authorized: unknown[] = [];
    const { app } = dispatchApp({
      security: {
        sessionCookie: () => {
          schemes.push('sessionCookie');
        },
        csrfToken: () => {
          schemes.push('csrfToken');
        },
        apiKey: () => {
          schemes.push('apiKey');
        },
      },
      internalAuthorizer: (request, context) => {
        authorized.push({
          operationId: context.operation.operationId,
          permissions: context.permissions,
          principal: context.principal,
          sameAsRequest: request.internalCall?.principal === context.principal,
        });
      },
    });
    const result = await app.invokeOperation('createItem', call({ body: { name: 'caderno' } }));
    expect(result.status).toBe(201);
    expect(schemes).toEqual([]);
    expect(authorized).toEqual([
      {
        operationId: 'createItem',
        permissions: ['items.create'],
        principal: MANAGER,
        sameAsRequest: true,
      },
    ]);
  });

  it('permissão insuficiente: 403 permission_denied e o gancho de negação', async () => {
    const denied: unknown[] = [];
    const { app, seen } = dispatchApp({
      onPermissionDenied: (request, context) => {
        denied.push({
          operationId: context.operation.operationId,
          permissions: context.permissions,
          principal: request.internalCall?.principal,
          ip: request.client.ip,
        });
      },
    });
    const result = await app.invokeOperation(
      'deleteItem',
      call({ principal: STUDENT, params: { id: 3 } }),
    );
    expect(result).toMatchObject({
      status: 403,
      problem: true,
      body: { code: 'permission_denied', instance: '/api/v1/items/3' },
    });
    expect(denied).toEqual([
      {
        operationId: 'deleteItem',
        permissions: ['items.delete'],
        principal: STUDENT,
        ip: CLIENT.ip,
      },
    ]);
    // A permissão vem antes da validação e do tratador.
    const invalid = await app.invokeOperation(
      'createItem',
      call({ principal: STUDENT, body: { nada: true } }),
    );
    expect(invalid.status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it('o limite de taxa das rotas não conta a chamada interna', async () => {
    const { app } = dispatchApp({
      rateLimits: [{ name: 'ip', limit: 1, windowSeconds: 60, key: rateLimitByIp }],
    });
    for (let i = 0; i < 3; i++) {
      expect((await app.invokeOperation('getItem', call({ params: { id: 1 } }))).status).toBe(200);
    }
    const http = () =>
      app.inject({ url: '/api/v1/items/1', headers: SESSION, remoteAddress: CLIENT.ip });
    expect((await http()).statusCode).toBe(200);
    expect((await http()).statusCode).toBe(429);
  });

  it('não gera linha de requisição nem métrica HTTP; o log leva o request_id de origem', async () => {
    const { app, logs } = dispatchApp();
    await app.invokeOperation('getItem', call({ params: { id: 1 } }));
    expect(logs.lines.filter((line) => line.msg === 'Requisição atendida')).toEqual([]);
    expect(logs.lines).toContainEqual(
      expect.objectContaining({
        msg: 'Operação despachada por dentro do processo',
        level: 'debug',
        request_id: REQUEST_ID,
        operation: 'getItem',
        status: 200,
      }),
    );
    expect(app.metrics.render()).not.toContain('route="/api/v1/items/:id"');
  });
});

describe('app.invokeOperation: sem caminho pela rede', () => {
  /** Tudo o que uma requisição de fora poderia tentar para se passar por chamada interna. */
  const FORGED_HEADERS = {
    'x-request-id': REQUEST_ID,
    'x-nuva-internal': '1',
    'x-nuva-internal-call': 'true',
    'x-internal-call': JSON.stringify({ principal: MANAGER }),
    'x-internal-principal': JSON.stringify(MANAGER),
    'x-principal': 'manager',
    'x-forwarded-for': CLIENT.ip,
    authorization: 'Bearer chave-de-teste-forjada',
    cookie: 'internalCall=1; principal=manager',
    'content-type': 'application/json',
  };
  const FORGED_BODY = JSON.stringify({
    name: 'caderno',
    internalCall: { principal: MANAGER },
    principal: MANAGER,
  });

  async function listening(app: FastifyInstance): Promise<string> {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('sem endereço');
    }
    return `http://127.0.0.1:${address.port}`;
  }

  it('requisição externa forjando a chamada interna é tratada como externa (401)', async () => {
    const authorized: string[] = [];
    const { app, seen } = dispatchApp({
      internalAuthorizer: (_request, context) => {
        authorized.push(context.operation.operationId);
      },
    });
    const base = await listening(app);

    const viaNetwork = await fetch(`${base}/api/v1/items`, {
      method: 'POST',
      headers: FORGED_HEADERS,
      body: FORGED_BODY,
    });
    expect(viaNetwork.status).toBe(401);
    expect(await viaNetwork.json()).toMatchObject({ code: 'unauthenticated' });

    const viaInject = await app.inject({
      method: 'POST',
      url: '/api/v1/items?internalCall=1&principal=manager',
      headers: FORGED_HEADERS,
      payload: FORGED_BODY,
    });
    expect(viaInject.statusCode).toBe(401);
    expect(authorized).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it('com uma chamada interna em andamento, a requisição externa continua externa', async () => {
    const { app, seen } = dispatchApp();
    let base = '';
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const fromInside: number[] = [];
    app.addHook('preHandler', async (request) => {
      if (request.internalCall) {
        entered();
        // De dentro do contexto da chamada interna: pela rede e por `inject`.
        const network = await fetch(`${base}/api/v1/items/2`, { headers: FORGED_HEADERS });
        const injected = await app.inject({ url: '/api/v1/items/2', headers: FORGED_HEADERS });
        fromInside.push(network.status, injected.statusCode);
        await gate;
      }
    });

    base = await listening(app);

    const internal = app.invokeOperation('getItem', call({ params: { id: 1 } }));
    await inside;
    const concurrent = await fetch(`${base}/api/v1/items/1`, { headers: FORGED_HEADERS });
    expect(concurrent.status).toBe(401);
    release();
    expect((await internal).status).toBe(200);
    expect(fromInside).toEqual([401, 401]);
    // Só a chamada interna chegou ao tratador.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.internal).toEqual({ principal: MANAGER });
  });

  it('com sessão válida, a requisição externa segue o caminho de sessão, sem principal', async () => {
    const { app, seen } = dispatchApp();
    const base = await listening(app);
    const response = await fetch(`${base}/api/v1/items/1`, {
      headers: { ...FORGED_HEADERS, ...SESSION },
    });
    expect(response.status).toBe(200);
    expect(seen[0]?.internal).toBeNull();
    expect(seen[0]?.client.peerIp).toBe('127.0.0.1');
  });
});

describe('app.invokeOperation: erros de programação', () => {
  it('sem internalAuthorizer o serviço não tem despacho interno', async () => {
    const { app } = buildApp({ contract: dispatchContract(), security: sessionSecurity });
    apps.push(app);
    await expect(app.invokeOperation('getHealth', call())).rejects.toThrow(
      /exige "internalAuthorizer"/,
    );
  });

  it('operação inexistente, sem rota, de fluxo ou multipart', async () => {
    const { app } = dispatchApp();
    await expect(app.invokeOperation('naoExiste', call())).rejects.toThrow(/não existe operação/);
    await expect(app.invokeOperation('openStream', call())).rejects.toThrow(
      /não é despachável, porque a resposta 200 é text\/event-stream/,
    );

    const phase1 = buildApp({
      contract: loadContract(PHASE1_FIXTURE),
      security: sessionSecurity,
      internalAuthorizer: authorizer,
    });
    apps.push(phase1.app);
    await expect(phase1.app.invokeOperation('uploadImage', call())).rejects.toThrow(
      /o corpo é multipart\/form-data, não JSON/,
    );
    await expect(
      phase1.app.invokeOperation('updateUser', call({ params: { id: 'u1' } })),
    ).rejects.toThrow(/não tem rota registrada/);
    await expect(phase1.app.invokeOperation('uploadImage', call())).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('cabeçalho que a operação não declara é recusado', async () => {
    const { app } = dispatchApp();
    for (const name of ['cookie', 'authorization', 'x-forwarded-for', 'x-csrf-token']) {
      await expect(
        app.invokeOperation('listItems', call({ headers: { [name]: 'x' } })),
      ).rejects.toThrow(/não é parâmetro da operação/);
    }
  });

  it('internalDispatchBlocker diz o que fica de fora', () => {
    const contract = dispatchContract();
    expect(internalDispatchBlocker(contract.operation('createItem'))).toBeNull();
    expect(internalDispatchBlocker(contract.operation('deleteItem'))).toBeNull();
    expect(internalDispatchBlocker(contract.operation('openStream'))).toMatch(/event-stream/);
    const phase1 = loadContract(PHASE1_FIXTURE);
    expect(internalDispatchBlocker(phase1.operation('uploadImage'))).toMatch(/multipart/);
    expect(internalDispatchBlocker(phase1.operation('oauthCallbackForm'))).toMatch(/form/);
    expect(internalDispatchBlocker(phase1.operation('updateUser'))).toBeNull();
  });
});
