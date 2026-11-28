import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Actor, auditOf, callAs, createActor, deniedBy } from '../actors.ts';
import { createTestApp, type TestApp } from '../helpers.ts';

// Chaves MCP na admin-api (spec 027, "Chaves"): as quatro rotas, os quatro papéis, os erros da
// tabela da spec, a auditoria de emissão e revogação e a regra do valor: só a resposta da
// emissão o traz, nenhuma resposta traz o hash e nenhuma linha de log o repete.

let test: TestApp;
let limited: TestApp;
let admin: Actor;
let manager: Actor;
let otherManager: Actor;
let instructor: Actor;
let student: Actor;

const BASE = '/api/v1/mcp-keys';
const KEY_PATTERN = /^nuva_mcp_[0-9A-Za-z]{40}$/;
const KEY_FIELDS = [
  'createdAt',
  'expiresAt',
  'id',
  'keyPrefix',
  'lastUsedAt',
  'lastUsedIp',
  'name',
  'revokedAt',
  'revokedBy',
  'status',
  'userId',
];
/** Todo valor emitido nos testes: a varredura final o procura no log. */
const issuedValues: string[] = [];

beforeAll(async () => {
  test = createTestApp();
  limited = createTestApp({ NUVA_MCP_MAX_KEYS: '2' });
  [admin, manager, otherManager, instructor, student] = await Promise.all([
    createActor(test, 'admin'),
    createActor(test, 'manager'),
    createActor(test, 'manager'),
    createActor(test, 'instructor'),
    createActor(test, 'student'),
  ]);
  await Promise.all([test.app.ready(), limited.app.ready()]);
}, 30_000);
afterAll(async () => {
  await limited?.close();
  await test?.close();
});

const future = (days = 30) => new Date(Date.now() + days * 86_400_000).toISOString();

function create(as: Actor, payload: object, app: TestApp = test) {
  return callAs(app, { method: 'POST', url: BASE, as, payload });
}

async function issue(as: Actor, payload: Record<string, unknown> = {}, app: TestApp = test) {
  const response = await create(as, { name: `Chave ${randomUUID().slice(0, 8)}`, ...payload }, app);
  expect(response.statusCode, response.body).toBe(201);
  const body = response.json();
  issuedValues.push(body.key);
  return body as Record<string, unknown> & { id: string; key: string; keyPrefix: string };
}

const list = (as: Actor) => callAs(test, { method: 'GET', url: BASE, as });
const listOf = (as: Actor, userId: string) =>
  callAs(test, { method: 'GET', url: `/api/v1/users/${userId}/mcp-keys`, as });
const revoke = (as: Actor, id: string, csrf?: string | null) =>
  callAs(test, { method: 'DELETE', url: `${BASE}/${id}`, as, ...(csrf === null ? { csrf } : {}) });

/**
 * Vence a chave direto no banco. A criação recua junto (a tabela exige validade depois da
 * criação), então a chave vencida passa a ser a mais antiga do emissor.
 */
async function expire(id: string, app: TestApp = test) {
  await app.db
    .updateTable('mcpKeys')
    .set({ createdAt: new Date(Date.now() - 3_600_000), expiresAt: new Date(Date.now() - 60_000) })
    .where('id', '=', id)
    .execute();
}

describe('POST /api/v1/mcp-keys', () => {
  it('gerente e admin emitem; a resposta é a única com o valor, sem cache e sem hash', async () => {
    for (const actor of [manager, admin]) {
      const expiresAt = future();
      const response = await create(actor, { name: '  Agente de suporte  ', expiresAt });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      const body = response.json();
      issuedValues.push(body.key);
      expect(Object.keys(body).sort()).toEqual([...KEY_FIELDS, 'key'].sort());
      expect(body.key).toMatch(KEY_PATTERN);
      expect(body.keyPrefix).toBe(body.key.slice('nuva_mcp_'.length, 'nuva_mcp_'.length + 8));
      expect(body).toMatchObject({
        userId: actor.id,
        name: 'Agente de suporte',
        status: 'active',
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        lastUsedAt: null,
        lastUsedIp: null,
      });
      expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);

      const audit = await auditOf(test, body.id, 'mcp_key.create');
      expect(audit).toHaveLength(1);
      expect(audit[0]?.actorUserId).toBe(actor.id);
      expect(audit[0]?.details).toMatchObject({
        name: 'Agente de suporte',
        prefix: body.keyPrefix,
        userId: actor.id,
      });
      expect(JSON.stringify(audit[0])).not.toContain(body.key);

      // O banco guarda só o hash, e ele não sai em resposta nenhuma.
      const row = await test.db
        .selectFrom('mcpKeys')
        .select('keyHash')
        .where('id', '=', body.id)
        .executeTakeFirstOrThrow();
      expect(row.keyHash).not.toContain(body.key);
      expect(response.body).not.toContain(row.keyHash);
    }
  });

  it('sem validade e com `expiresAt: null` nascem sem expiração', async () => {
    expect((await issue(manager)).expiresAt).toBeNull();
    expect((await issue(manager, { expiresAt: null })).expiresAt).toBeNull();
  });

  it('instrutor e aluno recebem 403, com a negação na auditoria', async () => {
    for (const actor of [instructor, student]) {
      const response = await create(actor, { name: 'Não pode' });
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json().code).toBe('permission_denied');
      expect(response.body).not.toContain('nuva_mcp_');
      expect((await deniedBy(test, actor.id)).length).toBeGreaterThan(0);
    }
  });

  it('sem sessão, 401; sem o token de CSRF, 403 e nada emitido', async () => {
    const anonymous = await test.app.inject({ method: 'POST', url: BASE, payload: { name: 'x' } });
    expect(anonymous.statusCode).toBe(401);

    const fresh = await createActor(test, 'manager');
    const noCsrf = await callAs(test, {
      method: 'POST',
      url: BASE,
      as: fresh,
      payload: { name: 'Sem CSRF' },
      csrf: null,
    });
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(noCsrf.body).not.toContain('nuva_mcp_');
    expect((await list(fresh)).json().items).toEqual([]);
  });

  it('nome vazio, só de espaços ou com mais de 60 caracteres: 422 mcp_key_name_invalid', async () => {
    for (const name of ['', '   ', 'x'.repeat(61)]) {
      const response = await create(manager, { name });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().code).toBe('mcp_key_name_invalid');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect((await create(manager, { name: 'x'.repeat(60) })).statusCode).toBe(201);
  });

  it('validade no passado: 422; malformada, sem nome ou com campo a mais: 400', async () => {
    const past = await create(manager, {
      name: 'Vencida',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(past.statusCode, past.body).toBe(422);
    expect(past.json().code).toBe('mcp_key_expires_at_invalid');

    for (const payload of [
      { name: 'Ruim', expiresAt: 'amanhã' },
      { name: 'Ruim', expiresAt: 12345 },
      { expiresAt: future() },
      { name: 'Ruim', userId: admin.id },
    ]) {
      const response = await create(manager, payload);
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().code).toBe('validation_failed');
    }
  });

  it('limite de chaves ativas (NUVA_MCP_MAX_KEYS): 409; revogar ou expirar libera', async () => {
    const owner = await createActor(limited, 'manager');
    const first = await issue(owner, {}, limited);
    const second = await issue(owner, {}, limited);
    const blocked = await create(owner, { name: 'Terceira' }, limited);
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().code).toBe('mcp_key_limit_reached');

    // O limite conta só as ativas: uma revogada e uma expirada abrem duas vagas.
    const revoked = await callAs(limited, {
      method: 'DELETE',
      url: `${BASE}/${first.id}`,
      as: owner,
    });
    expect(revoked.statusCode, revoked.body).toBe(204);
    await expire(second.id, limited);
    await issue(owner, {}, limited);
    await issue(owner, {}, limited);
    expect((await create(owner, { name: 'Quinta' }, limited)).statusCode).toBe(409);
  });
});

describe('GET /api/v1/mcp-keys', () => {
  it('lista só as próprias, mais novas primeiro, com o estado e sem valor nem hash', async () => {
    const owner = await createActor(test, 'manager');
    const expired = await issue(owner, { name: 'Expirada', expiresAt: future() });
    const older = await issue(owner, { name: 'Antiga' });
    const newer = await issue(owner, { name: 'Nova' });
    await issue(otherManager, { name: 'De outro' });
    await expire(expired.id);
    expect((await revoke(owner, older.id)).statusCode).toBe(204);

    const response = await list(owner);
    expect(response.statusCode, response.body).toBe(200);
    const { items } = response.json();
    expect(items.map((item: { id: string }) => item.id)).toEqual([newer.id, older.id, expired.id]);
    expect(items.map((item: { status: string }) => item.status)).toEqual([
      'active',
      'revoked',
      'expired',
    ]);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(KEY_FIELDS);
      expect(item.userId).toBe(owner.id);
    }
    expect(items[1].revokedBy).toEqual({ id: owner.id, name: 'Pessoa de Teste' });
    expect(new Date(items[1].revokedAt).toISOString()).toBe(items[1].revokedAt);

    const hashes = await test.db
      .selectFrom('mcpKeys')
      .select('keyHash')
      .where('userId', '=', owner.id)
      .execute();
    expect(hashes).toHaveLength(3);
    for (const { keyHash } of hashes) {
      expect(response.body).not.toContain(keyHash);
    }
    expect(response.body).not.toContain('nuva_mcp_');
  });

  it('instrutor e aluno recebem 403; sem sessão, 401', async () => {
    for (const actor of [instructor, student]) {
      const response = await list(actor);
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json().code).toBe('permission_denied');
    }
    expect((await test.app.inject({ method: 'GET', url: BASE })).statusCode).toBe(401);
  });
});

describe('DELETE /api/v1/mcp-keys/{id}', () => {
  it('o emissor revoga a própria chave: 204 sem corpo, com auditoria; de novo, 409', async () => {
    const key = await issue(manager);
    const response = await revoke(manager, key.id);
    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe('');

    const audit = await auditOf(test, key.id, 'mcp_key.revoke');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(manager.id);
    expect(audit[0]?.details).toMatchObject({
      name: key.name,
      prefix: key.keyPrefix,
      userId: manager.id,
    });

    const again = await revoke(manager, key.id);
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe('mcp_key_already_revoked');
    expect(await auditOf(test, key.id, 'mcp_key.revoke')).toHaveLength(1);
  });

  it('chave expirada também é revogada', async () => {
    const key = await issue(manager, { expiresAt: future() });
    await expire(key.id);
    expect((await revoke(manager, key.id)).statusCode).toBe(204);
  });

  it('gerente não alcança a chave de outro: 404, e a chave segue ativa', async () => {
    const key = await issue(otherManager);
    const response = await revoke(manager, key.id);
    expect(response.statusCode, response.body).toBe(404);
    expect(await auditOf(test, key.id, 'mcp_key.revoke')).toHaveLength(0);
    const mine = (await list(otherManager)).json().items;
    expect(mine.find((item: { id: string }) => item.id === key.id).status).toBe('active');
  });

  it('o admin revoga a chave de outro usuário, e fica como quem revogou', async () => {
    const key = await issue(otherManager);
    const response = await revoke(admin, key.id);
    expect(response.statusCode, response.body).toBe(204);
    const audit = await auditOf(test, key.id, 'mcp_key.revoke');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(admin.id);
    expect(audit[0]?.details).toMatchObject({ userId: otherManager.id });
    const item = (await list(otherManager))
      .json()
      .items.find((entry: { id: string }) => entry.id === key.id);
    expect(item.status).toBe('revoked');
    expect(item.revokedBy).toEqual({ id: admin.id, name: 'Pessoa de Teste' });
  });

  it('inexistente: 404; identificador fora do formato: 400; instrutor e aluno: 403', async () => {
    expect((await revoke(manager, randomUUID())).statusCode).toBe(404);
    const malformed = await revoke(manager, 'nao-e-uuid');
    expect(malformed.statusCode, malformed.body).toBe(400);
    expect(malformed.json().code).toBe('validation_failed');

    const key = await issue(manager);
    for (const actor of [instructor, student]) {
      const response = await revoke(actor, key.id);
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json().code).toBe('permission_denied');
    }
    expect(await auditOf(test, key.id, 'mcp_key.revoke')).toHaveLength(0);
  });

  it('sem sessão, 401; sem o token de CSRF, 403 e a chave segue ativa', async () => {
    const key = await issue(manager);
    const anonymous = await test.app.inject({ method: 'DELETE', url: `${BASE}/${key.id}` });
    expect(anonymous.statusCode).toBe(401);
    const noCsrf = await revoke(manager, key.id, null);
    expect(noCsrf.statusCode, noCsrf.body).toBe(403);
    expect(await auditOf(test, key.id, 'mcp_key.revoke')).toHaveLength(0);
    expect((await revoke(manager, key.id)).statusCode).toBe(204);
  });
});

describe('GET /api/v1/users/{id}/mcp-keys', () => {
  it('só o admin vê as chaves de outro usuário, sem valor nem hash', async () => {
    const owner = await createActor(test, 'manager');
    const first = await issue(owner, { name: 'Primeira' });
    const second = await issue(owner, { name: 'Segunda' });

    const response = await listOf(admin, owner.id);
    expect(response.statusCode, response.body).toBe(200);
    const { items } = response.json();
    expect(items.map((item: { id: string }) => item.id)).toEqual([second.id, first.id]);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(KEY_FIELDS);
      expect(item.userId).toBe(owner.id);
    }
    expect(response.body).not.toContain('nuva_mcp_');

    // `manage_all` é só do admin: o gerente não vê nem as próprias por esta rota.
    for (const [actor, target] of [
      [manager, owner.id],
      [owner, owner.id],
      [instructor, owner.id],
      [student, owner.id],
    ] as const) {
      const denied = await listOf(actor, target);
      expect(denied.statusCode, denied.body).toBe(403);
      expect(denied.json().code).toBe('permission_denied');
    }
    expect((await deniedBy(test, manager.id)).length).toBeGreaterThan(0);
  });

  it('usuário sem chaves: lista vazia; inexistente: 404; fora do formato: 400; sem sessão: 401', async () => {
    const empty = await listOf(admin, student.id);
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toEqual({ items: [] });
    expect((await listOf(admin, randomUUID())).statusCode).toBe(404);
    const malformed = await listOf(admin, 'nao-e-uuid');
    expect(malformed.statusCode, malformed.body).toBe(400);
    const anonymous = await test.app.inject({
      method: 'GET',
      url: `/api/v1/users/${student.id}/mcp-keys`,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  // O `UserRef` do contrato diz `usuário removido` para conta excluída; o núcleo (802) devolve o
  // nome guardado. A exclusão de conta é da Fase 7: este teste fixa o comportamento de hoje.
  it('quem revogou continua citado depois de excluído, com o nome guardado', async () => {
    const owner = await createActor(test, 'manager');
    const revoker = await createActor(test, 'admin');
    const key = await issue(owner);
    expect((await revoke(revoker, key.id)).statusCode).toBe(204);
    await test.db
      .updateTable('users')
      .set({ deletedAt: new Date() })
      .where('id', '=', revoker.id)
      .execute();
    const response = await listOf(admin, owner.id);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items[0].revokedBy).toEqual({
      id: revoker.id,
      name: 'Pessoa de Teste',
    });
  });
});

describe('o valor da chave fora da resposta da emissão', () => {
  it('nenhuma linha de log, de nenhuma das duas instâncias, repete um valor emitido', () => {
    expect(issuedValues.length).toBeGreaterThan(10);
    const log = test.logText() + limited.logText();
    // O log foi de fato capturado: as requisições das rotas estão lá.
    expect(log).toContain('/api/v1/mcp-keys');
    for (const value of issuedValues) {
      expect(value).toMatch(KEY_PATTERN);
      expect(log).not.toContain(value);
      // Nem o trecho aleatório solto, sem o prefixo `nuva_mcp_`.
      expect(log).not.toContain(value.slice('nuva_mcp_'.length));
    }
  });

  it('a auditoria das chaves não guarda valor nem hash', async () => {
    const rows = await test.db
      .selectFrom('auditLog')
      .select(['details'])
      .where('action', 'in', ['mcp_key.create', 'mcp_key.revoke'])
      .where('actorUserId', 'in', [admin.id, manager.id, otherManager.id])
      .execute();
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows);
    for (const value of issuedValues) {
      expect(text).not.toContain(value.slice('nuva_mcp_'.length));
    }
    expect(text).not.toContain('keyHash');
  });
});
