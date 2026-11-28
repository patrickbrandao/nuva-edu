import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authenticateMcpKey,
  closeDatabase,
  createAccount,
  createDatabase,
  createLogger,
  type Database,
  generateMcpKeyToken,
  hashMcpKeyToken,
  isDomainError,
  isMcpKeyFormat,
  issueMcpKey,
  listMcpKeys,
  listUserMcpKeys,
  type ManagementRequest,
  MCP_KEY_NAME_MAX_LENGTH,
  mcpKeyPrefixOf,
  purgeMcpKeys,
  REDACTED,
  type Role,
  reactivateUser,
  recordAudit,
  redact,
  redactString,
  revokeMcpKey,
  setUserRole,
  suspendUser,
} from '../src/index.ts';

// Chaves MCP (tarefa 802; spec 027, "Chaves" e "Autenticação de uma chamada"). Banco próprio
// deste arquivo: o expurgo e a regra do último admin olham o banco inteiro.

let testDb: TestDatabase;
let db: Database;
const logLines: string[] = [];
/** Todo valor de chave emitido ou usado nos testes: nenhum pode aparecer fora da emissão. */
const issuedTokens: string[] = [];

beforeAll(async () => {
  loadEnvFiles();
  testDb = await createTestDatabase();
  const logger = createLogger({
    service: 'admin-api',
    level: 'trace',
    write: (line) => logLines.push(line),
  });
  db = createDatabase({ connectionString: testDb.url, maxConnections: 8, logger });
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

interface TestUser {
  id: string;
  email: string;
  role: Role;
}

async function makeUser(role: Role): Promise<TestUser> {
  const email = `${role}-${crypto.randomUUID()}@example.com`;
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email,
      name: `Pessoa ${role}`,
      password: 'Senha-Chaves-Mcp-7Qp',
      role,
      emailVerified: true,
    }),
  );
  return { id, email, role };
}

function as(user: TestUser, overrides: Partial<ManagementRequest> = {}): ManagementRequest {
  return {
    actor: { id: user.id, role: user.role },
    context: { ip: '10.20.0.7', userAgent: 'vitest', requestId: 'req-mcp' },
    ...overrides,
  };
}

async function rejects(promise: Promise<unknown>, code: string, status: number) {
  try {
    await promise;
  } catch (error) {
    if (!isDomainError(error)) {
      throw error;
    }
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    return error;
  }
  throw new Error(`esperava o erro ${code}`);
}

async function issue(user: TestUser, name = 'Agente', expiresAt?: unknown, maxKeys?: number) {
  const issued = await issueMcpKey(
    db,
    as(user),
    { name, expiresAt },
    maxKeys === undefined ? {} : { maxKeys },
  );
  issuedTokens.push(issued.key);
  return issued;
}

async function auditOf(action: string, targetId: string) {
  return db
    .selectFrom('auditLog')
    .selectAll()
    .where('action', '=', action)
    .where('targetId', '=', targetId)
    .orderBy('createdAt', 'asc')
    .execute();
}

/** Chave gravada direto, com datas no passado (as funções só criam chave a partir de agora). */
async function insertKey(
  userId: string,
  options: { createdDaysAgo: number; expiredDaysAgo?: number; revokedDaysAgo?: number },
): Promise<string> {
  const token = generateMcpKeyToken();
  const ago = (days: number | undefined) =>
    days === undefined ? null : sql<Date>`now() - make_interval(days => ${days}::integer)`;
  const row = await db
    .insertInto('mcpKeys')
    .values({
      userId,
      name: 'Antiga',
      keyPrefix: mcpKeyPrefixOf(token),
      keyHash: hashMcpKeyToken(token),
      createdAt: ago(options.createdDaysAgo) as never,
      expiresAt: ago(options.expiredDaysAgo),
      revokedAt: ago(options.revokedDaysAgo),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

let admin: TestUser;
let manager: TestUser;
let instructor: TestUser;
let student: TestUser;

beforeAll(async () => {
  admin = await makeUser('admin');
  manager = await makeUser('manager');
  instructor = await makeUser('instructor');
  student = await makeUser('student');
});

describe('formato', () => {
  it('gera nuva_mcp_ + 40 caracteres base62, sem repetição, e reconhece só esse formato', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateMcpKeyToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(/^nuva_mcp_[0-9A-Za-z]{40}$/);
      expect(isMcpKeyFormat(token)).toBe(true);
    }
    const [token] = tokens as unknown as [string];
    expect(mcpKeyPrefixOf(token)).toBe(token.slice(9, 17));
    expect(hashMcpKeyToken(token)).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of [
      undefined,
      null,
      42,
      '',
      token.slice(0, -1),
      `${token}a`,
      ` ${token}`,
      token.replace('nuva_mcp_', 'nuva_key_'),
      `nuva_mcp_${'-'.repeat(40)}`,
    ]) {
      expect(isMcpKeyFormat(bad)).toBe(false);
    }
  });
});

describe('emissão', () => {
  it('devolve o valor uma vez, guarda só o hash e o prefixo e grava mcp_key.create', async () => {
    const expiresAt = new Date(Date.now() + 3_600_000);
    const issued = await issue(manager, '  Agente de suporte  ', expiresAt.toISOString());
    expect(issued).toMatchObject({
      userId: manager.id,
      name: 'Agente de suporte',
      keyPrefix: issued.key.slice(9, 17),
      status: 'active',
      revokedAt: null,
      revokedBy: null,
      lastUsedAt: null,
      lastUsedIp: null,
    });
    expect(issued.expiresAt?.getTime()).toBe(expiresAt.getTime());
    expect(isMcpKeyFormat(issued.key)).toBe(true);

    const row = await db
      .selectFrom('mcpKeys')
      .selectAll()
      .where('id', '=', issued.id)
      .executeTakeFirstOrThrow();
    expect(row.keyHash).toBe(hashMcpKeyToken(issued.key));
    expect(JSON.stringify(row)).not.toContain(issued.key);

    const [audit] = await auditOf('mcp_key.create', issued.id);
    expect(audit).toMatchObject({
      actorUserId: manager.id,
      actorRole: 'manager',
      origin: 'admin_panel',
      targetType: 'mcp_key',
      outcome: 'ok',
      details: { name: 'Agente de suporte', prefix: issued.keyPrefix, userId: manager.id },
    });
    expect(JSON.stringify(audit)).not.toContain(row.keyHash);
  });

  it('recusa nome e validade inválidos', async () => {
    for (const name of ['', '   ', 'x'.repeat(MCP_KEY_NAME_MAX_LENGTH + 1), undefined, 42]) {
      await rejects(issueMcpKey(db, as(admin), { name }), 'mcp_key_name_invalid', 422);
    }
    await expect(issue(admin, `  ${'x'.repeat(MCP_KEY_NAME_MAX_LENGTH)}  `)).resolves.toMatchObject(
      { name: 'x'.repeat(MCP_KEY_NAME_MAX_LENGTH) },
    );
    for (const expiresAt of [new Date(Date.now() - 1000), '2020-01-01T00:00:00Z', 'amanhã', 7]) {
      await rejects(
        issueMcpKey(db, as(admin), { name: 'Validade', expiresAt }),
        'mcp_key_expires_at_invalid',
        422,
      );
    }
  });

  it('instructor e student não emitem, e a negação vai para a auditoria', async () => {
    for (const user of [instructor, student]) {
      await rejects(issueMcpKey(db, as(user), { name: 'Chave' }), 'permission_denied', 403);
      const denied = await db
        .selectFrom('auditLog')
        .selectAll()
        .where('action', '=', 'mcp_key.create')
        .where('actorUserId', '=', user.id)
        .execute();
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        outcome: 'denied',
        details: { permission: 'mcp_key.own' },
      });
    }
    // Papel antigo no pedido (sessão lida antes do rebaixamento): vale o papel do banco.
    await rejects(
      issueMcpKey(db, as({ ...instructor, role: 'manager' }), { name: 'Chave' }),
      'permission_denied',
      403,
    );
    expect(
      await db.selectFrom('mcpKeys').select('id').where('userId', '=', instructor.id).execute(),
    ).toEqual([]);
  });

  it('o limite conta só as chaves ativas', async () => {
    const owner = await makeUser('manager');
    const first = await issue(owner, 'Uma', undefined, 2);
    await issue(owner, 'Duas', undefined, 2);
    await rejects(
      issueMcpKey(db, as(owner), { name: 'Três' }, { maxKeys: 2 }),
      'mcp_key_limit_reached',
      409,
    );
    // Revogada e expirada não ocupam vaga.
    await revokeMcpKey(db, as(owner), first.id);
    const third = await issue(owner, 'Três', undefined, 2);
    await rejects(
      issueMcpKey(db, as(owner), { name: 'Quatro' }, { maxKeys: 2 }),
      'mcp_key_limit_reached',
      409,
    );
    await db
      .updateTable('mcpKeys')
      .set({
        createdAt: sql<Date>`now() - interval '2 days'`,
        expiresAt: sql<Date>`now() - interval '1 day'`,
      })
      .where('id', '=', third.id)
      .execute();
    await expect(issue(owner, 'Quatro', undefined, 2)).resolves.toMatchObject({ status: 'active' });
    // Sem a opção, o limite é o padrão de 20.
    await expect(issue(owner, 'Cinco')).resolves.toMatchObject({ status: 'active' });
  });
});

describe('listagem', () => {
  it('lista as próprias, mais novas primeiro, com o estado calculado e sem hash nem valor', async () => {
    const owner = await makeUser('manager');
    const active = await issue(owner, 'Ativa');
    const expired = await issue(owner, 'Expirada', new Date(Date.now() + 60_000));
    const revoked = await issue(owner, 'Revogada');
    await db
      .updateTable('mcpKeys')
      .set({
        createdAt: sql<Date>`now() - interval '2 days'`,
        expiresAt: sql<Date>`now() - interval '1 day'`,
      })
      .where('id', '=', expired.id)
      .execute();
    await revokeMcpKey(db, as(admin), revoked.id);

    const { items } = await listMcpKeys(db, as(owner));
    expect(items.map((item) => [item.name, item.status])).toEqual([
      ['Revogada', 'revoked'],
      ['Ativa', 'active'],
      ['Expirada', 'expired'],
    ]);
    expect(items[0]).toMatchObject({ revokedBy: { id: admin.id, name: 'Pessoa admin' } });
    expect(items[0]?.revokedAt).toBeInstanceOf(Date);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        [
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
        ].sort(),
      );
    }
    const text = JSON.stringify(items);
    for (const key of [active, expired, revoked]) {
      expect(text).not.toContain(key.key);
      expect(text).not.toContain(hashMcpKeyToken(key.key));
    }
    // Cada um vê só as suas.
    expect((await listMcpKeys(db, as(await makeUser('manager')))).items).toEqual([]);
    await rejects(listMcpKeys(db, as(student)), 'permission_denied', 403);
  });

  it('quem revogou e depois foi excluído aparece como "usuário removido", com o id', async () => {
    const owner = await makeUser('manager');
    const revoker = await makeUser('admin');
    const key = await issue(owner, 'Revogada por quem saiu');
    await revokeMcpKey(db, as(revoker), key.id);
    const before = (await listMcpKeys(db, as(owner))).items[0];
    expect(before?.revokedBy?.id).toBe(revoker.id);
    expect(before?.revokedBy?.name).not.toBe('usuário removido');

    await db
      .updateTable('users')
      .set({ deletedAt: sql<Date>`now()` })
      .where('id', '=', revoker.id)
      .execute();
    const after = (await listMcpKeys(db, as(owner))).items[0];
    expect(after?.revokedBy).toEqual({ id: revoker.id, name: 'usuário removido' });
  });

  it('as chaves de outro usuário são só do admin; usuário inexistente é 404', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner, 'Do gerente');
    const { items } = await listUserMcpKeys(db, as(admin), owner.id);
    expect(items.map((item) => item.id)).toEqual([key.id]);
    expect(JSON.stringify(items)).not.toContain(key.key);

    await rejects(listUserMcpKeys(db, as(manager), owner.id), 'permission_denied', 403);
    await rejects(listUserMcpKeys(db, as(owner), owner.id), 'permission_denied', 403);
    const denied = await db
      .selectFrom('auditLog')
      .selectAll()
      .where('action', '=', 'mcp_key.manage_all')
      .where('actorUserId', '=', manager.id)
      .execute();
    expect(denied[0]).toMatchObject({ outcome: 'denied', targetType: 'user', targetId: owner.id });
    await rejects(listUserMcpKeys(db, as(admin), crypto.randomUUID()), 'not_found', 404);
    await rejects(listUserMcpKeys(db, as(admin), 'nao-e-uuid'), 'not_found', 404);
  });
});

describe('revogação', () => {
  it('o emissor revoga a própria (ativa ou expirada) e a auditoria registra', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner, 'Própria');
    const revoked = await revokeMcpKey(db, as(owner), key.id.toUpperCase());
    expect(revoked).toMatchObject({
      id: key.id,
      status: 'revoked',
      revokedBy: { id: owner.id },
    });
    const [audit] = await auditOf('mcp_key.revoke', key.id);
    expect(audit).toMatchObject({
      actorUserId: owner.id,
      targetType: 'mcp_key',
      details: { name: 'Própria', prefix: key.keyPrefix, userId: owner.id },
    });
    expect(audit?.details).not.toHaveProperty('reason');
    await rejects(revokeMcpKey(db, as(owner), key.id), 'mcp_key_already_revoked', 409);
    expect(await auditOf('mcp_key.revoke', key.id)).toHaveLength(1);

    const expired = await insertKey(owner.id, { createdDaysAgo: 3, expiredDaysAgo: 1 });
    await expect(revokeMcpKey(db, as(owner), expired)).resolves.toMatchObject({
      status: 'revoked',
    });
  });

  it('o admin revoga a de qualquer um; outro gerente recebe 404, como chave inexistente', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner, 'Alheia');
    await rejects(revokeMcpKey(db, as(manager), key.id), 'not_found', 404);
    await rejects(revokeMcpKey(db, as(manager), crypto.randomUUID()), 'not_found', 404);
    await rejects(revokeMcpKey(db, as(admin), 'nao-e-uuid'), 'not_found', 404);
    await rejects(revokeMcpKey(db, as(student), key.id), 'permission_denied', 403);
    expect(await auditOf('mcp_key.revoke', key.id)).toEqual([]);

    await expect(revokeMcpKey(db, as(admin), key.id)).resolves.toMatchObject({
      status: 'revoked',
      userId: owner.id,
      revokedBy: { id: admin.id },
    });
    const [audit] = await auditOf('mcp_key.revoke', key.id);
    expect(audit).toMatchObject({ actorUserId: admin.id, details: { userId: owner.id } });
  });
});

describe('autenticação de uma chamada', () => {
  async function auth(token: unknown, ip: string | null = '203.0.113.9') {
    return authenticateMcpKey(db, { token, ip });
  }

  it('aceita a chave ativa, devolve o emissor e marca o último uso uma vez por minuto', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner);
    await expect(auth(key.key)).resolves.toEqual({
      keyId: key.id,
      keyPrefix: key.keyPrefix,
      actor: { id: owner.id, role: 'manager' },
    });
    const first = await db
      .selectFrom('mcpKeys')
      .select(['lastUsedAt', 'lastUsedIp'])
      .where('id', '=', key.id)
      .executeTakeFirstOrThrow();
    expect(first.lastUsedAt).toBeInstanceOf(Date);
    expect(first.lastUsedIp).toBe('203.0.113.9');

    // Dentro do mesmo minuto não escreve de novo.
    await auth(key.key, '198.51.100.1');
    const second = await db
      .selectFrom('mcpKeys')
      .select(['lastUsedAt', 'lastUsedIp'])
      .where('id', '=', key.id)
      .executeTakeFirstOrThrow();
    expect(second).toEqual(first);

    // Passado o minuto, escreve; IP que não é IP não é gravado.
    await db
      .updateTable('mcpKeys')
      .set({ lastUsedAt: sql<Date>`now() - interval '61 seconds'` })
      .where('id', '=', key.id)
      .execute();
    await auth(key.key, 'desconhecido');
    const third = await db
      .selectFrom('mcpKeys')
      .select(['lastUsedAt', 'lastUsedIp'])
      .where('id', '=', key.id)
      .executeTakeFirstOrThrow();
    expect(third.lastUsedAt?.getTime()).toBeGreaterThanOrEqual(first.lastUsedAt?.getTime() ?? 0);
    expect(third.lastUsedIp).toBeNull();
    expect((await listMcpKeys(db, as(owner))).items[0]).toMatchObject({
      lastUsedAt: third.lastUsedAt,
      lastUsedIp: null,
    });
  });

  it('401 igual para formato inválido, inexistente, revogada e expirada', async () => {
    const owner = await makeUser('manager');
    const revoked = await issue(owner, 'Revogada');
    await revokeMcpKey(db, as(owner), revoked.id);
    const expired = await issue(owner, 'Expirada', new Date(Date.now() + 60_000));
    await db
      .updateTable('mcpKeys')
      .set({
        createdAt: sql<Date>`now() - interval '2 days'`,
        expiresAt: sql<Date>`now() - interval '1 second'`,
      })
      .where('id', '=', expired.id)
      .execute();
    const unknown = generateMcpKeyToken();
    issuedTokens.push(unknown);

    const errors = [];
    for (const token of [
      undefined,
      '',
      'Bearer abc',
      revoked.key.slice(0, -1),
      `${revoked.key}x`,
      unknown,
      revoked.key,
      expired.key,
    ]) {
      const error = await rejects(auth(token), 'unauthenticated', 401);
      errors.push({ message: error.message, detail: error.detail, extras: error.extras });
    }
    // O erro não diz qual foi o caso nem repete o valor.
    expect(new Set(errors.map((error) => JSON.stringify(error))).size).toBe(1);
    // Chave recusada não marca uso.
    const rows = await db
      .selectFrom('mcpKeys')
      .select('lastUsedAt')
      .where('id', 'in', [revoked.id, expired.id])
      .execute();
    expect(rows.every((row) => row.lastUsedAt === null)).toBe(true);
  });

  it('403 para emissor suspenso (qualquer tipo) e excluído; ao fim da suspensão volta a valer', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner);
    for (const kind of ['posting', 'full'] as const) {
      await suspendUser(db, as(admin), owner.id, {
        kind,
        reason: 'Teste das chaves MCP',
        durationDays: 7,
      });
      await rejects(auth(key.key), 'permission_denied', 403);
      await reactivateUser(db, as(admin), owner.id);
      await expect(auth(key.key)).resolves.toMatchObject({ keyId: key.id });
    }
    // Suspender não revoga.
    expect((await listMcpKeys(db, as(owner))).items[0]?.status).toBe('active');

    await db
      .updateTable('users')
      .set({ deletedAt: sql<Date>`now()` })
      .where('id', '=', owner.id)
      .execute();
    await rejects(auth(key.key), 'permission_denied', 403);
  });

  it('o papel é relido a cada chamada: admin para manager mantém a chave com o papel novo', async () => {
    const owner = await makeUser('admin');
    const key = await issue(owner);
    await expect(auth(key.key)).resolves.toMatchObject({ actor: { role: 'admin' } });
    await setUserRole(db, as(admin), owner.id, 'manager');
    await expect(auth(key.key)).resolves.toMatchObject({
      actor: { id: owner.id, role: 'manager' },
    });
    expect((await listUserMcpKeys(db, as(admin), owner.id)).items[0]?.status).toBe('active');
    expect(await auditOf('mcp_key.revoke', key.id)).toEqual([]);
    const [roleAudit] = await auditOf('user.set_role', owner.id);
    expect(roleAudit?.details).toMatchObject({ mcpRevoked: 0 });
  });

  it('papel fora de admin e manager é recusado mesmo com a chave ainda não revogada', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner);
    // Papel mudado por fora de `setUserRole` (não deveria ocorrer): a autenticação recusa.
    await db.updateTable('users').set({ role: 'instructor' }).where('id', '=', owner.id).execute();
    await rejects(auth(key.key), 'permission_denied', 403);
  });

  // Medida de tempo real, como a do login: ruído de carga passa numa das tentativas.
  it('acrescenta no máximo 10 ms no p95 (RNF-04)', { retry: 2 }, async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner);
    await auth(key.key);
    const samples: number[] = [];
    for (let index = 0; index < 60; index += 1) {
      const start = performance.now();
      await auth(key.key);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    expect(samples[Math.ceil(samples.length * 0.95) - 1]).toBeLessThan(10);
  });
});

describe('rebaixamento do emissor', () => {
  it.each([
    ['manager', 'instructor'],
    ['manager', 'student'],
    ['admin', 'student'],
  ] as const)(
    '%s para %s revoga as chaves não revogadas, uma auditoria por chave',
    async (from, to) => {
      const owner = await makeUser(from);
      const first = await issue(owner, 'Primeira');
      const second = await issue(owner, 'Segunda');
      const already = await issue(owner, 'Já revogada');
      await revokeMcpKey(db, as(owner), already.id);
      const expired = await insertKey(owner.id, { createdDaysAgo: 3, expiredDaysAgo: 1 });

      await setUserRole(db, as(admin), owner.id, to);

      const rows = await db
        .selectFrom('mcpKeys')
        .select(['id', 'revokedAt', 'revokedBy'])
        .where('userId', '=', owner.id)
        .execute();
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(row.revokedAt).toBeInstanceOf(Date);
        expect(row.revokedBy).toBe(row.id === already.id ? owner.id : admin.id);
      }
      for (const id of [first.id, second.id, expired]) {
        const audits = await auditOf('mcp_key.revoke', id);
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
          actorUserId: admin.id,
          origin: 'admin_panel',
          targetType: 'mcp_key',
          details: { reason: 'role_changed', userId: owner.id },
        });
      }
      expect(await auditOf('mcp_key.revoke', already.id)).toHaveLength(1);
      const [roleAudit] = await auditOf('user.set_role', owner.id);
      expect(roleAudit?.details).toMatchObject({ mcpRevoked: 3 });

      await rejects(
        authenticateMcpKey(db, { token: first.key, ip: '203.0.113.9' }),
        'unauthenticated',
        401,
      );
      // Promovido de volta, as chaves revogadas não voltam.
      await setUserRole(db, as(admin), owner.id, 'manager');
      await rejects(
        authenticateMcpKey(db, { token: second.key, ip: '203.0.113.9' }),
        'unauthenticated',
        401,
      );
    },
  );

  it('a revogação está na transação da mudança de papel: se ela falha, nada muda', async () => {
    const owner = await makeUser('manager');
    const key = await issue(owner);
    // Contexto de auditoria inválido (chave MCP inexistente) faz a gravação falhar no banco.
    await expect(
      setUserRole(db, as(admin, { mcpKeyId: crypto.randomUUID() }), owner.id, 'student'),
    ).rejects.toThrow();
    const user = await db
      .selectFrom('users')
      .select('role')
      .where('id', '=', owner.id)
      .executeTakeFirstOrThrow();
    expect(user.role).toBe('manager');
    await expect(
      authenticateMcpKey(db, { token: key.key, ip: '203.0.113.9' }),
    ).resolves.toMatchObject({ keyId: key.id });
  });
});

describe('expurgo', () => {
  it('apaga revogadas e expiradas além do prazo, em lotes, e pula as citadas na auditoria', async () => {
    const owner = await makeUser('manager');
    const oldRevoked = await insertKey(owner.id, { createdDaysAgo: 800, revokedDaysAgo: 731 });
    const oldExpired = await insertKey(owner.id, { createdDaysAgo: 800, expiredDaysAgo: 731 });
    const oldExpiredToo = await insertKey(owner.id, { createdDaysAgo: 900, expiredDaysAgo: 800 });
    const cited = await insertKey(owner.id, { createdDaysAgo: 800, revokedDaysAgo: 740 });
    const recentRevoked = await insertKey(owner.id, { createdDaysAgo: 800, revokedDaysAgo: 729 });
    const recentExpired = await insertKey(owner.id, { createdDaysAgo: 800, expiredDaysAgo: 100 });
    const oldActive = await insertKey(owner.id, { createdDaysAgo: 800 });
    await recordAudit(db, {
      context: { origin: 'mcp', actorUserId: owner.id, actorRole: 'manager', mcpKeyId: cited },
      action: 'mcp.tool_call',
      details: { tool: 'users_list' },
    });

    await expect(purgeMcpKeys(db, { olderThanDays: 730, batchSize: 2 })).resolves.toBe(3);
    const left = await db
      .selectFrom('mcpKeys')
      .select('id')
      .where('userId', '=', owner.id)
      .execute();
    expect(left.map((row) => row.id).sort()).toEqual(
      [cited, recentRevoked, recentExpired, oldActive].sort(),
    );
    for (const id of [oldRevoked, oldExpired, oldExpiredToo]) {
      expect(left.map((row) => row.id)).not.toContain(id);
    }
    // Nada mais a apagar: a citada espera o expurgo da auditoria.
    await expect(purgeMcpKeys(db, { olderThanDays: 730 })).resolves.toBe(0);
  });

  it('recusa prazo e lote inválidos antes de ir ao banco', async () => {
    for (const olderThanDays of [0, 364, 730.5, Number.NaN]) {
      await expect(purgeMcpKeys(db, { olderThanDays })).rejects.toThrow(RangeError);
    }
    await expect(purgeMcpKeys(db, { olderThanDays: 730, batchSize: 0 })).rejects.toThrow(
      RangeError,
    );
  });
});

describe('o valor da chave não vaza', () => {
  it('a redação de logs cobre authorization, key e token com uma chave no formato real', () => {
    const token = generateMcpKeyToken();
    const lines: string[] = [];
    const logger = createLogger({
      service: 'admin-api',
      level: 'trace',
      write: (line) => lines.push(line),
    });
    logger.info(
      {
        req: { headers: { authorization: `Bearer ${token}`, Authorization: `Bearer ${token}` } },
        key: token,
        token,
        body: { mcpKey: token, apiKey: token, accessToken: token },
      },
      'chamada MCP',
    );
    logger.warn(`Cabeçalho recebido: Authorization: Bearer ${token}`);
    logger.warn(`recusada: token=${token} key=${token}`);
    logger.error(Object.assign(new Error('falha'), { token, headers: { authorization: token } }));
    expect(lines.join('')).not.toContain(token);
    expect(lines.join('')).not.toContain(token.slice(9));

    expect(redact({ authorization: `Bearer ${token}`, key: token, token })).toEqual({
      authorization: REDACTED,
      key: REDACTED,
      token: REDACTED,
    });
    expect(redactString(`Bearer ${token}`)).toBe(`Bearer ${REDACTED}`);
  });

  it('nenhum valor emitido está no banco, na auditoria ou na saída do logger', async () => {
    expect(issuedTokens.length).toBeGreaterThan(20);
    const keys = JSON.stringify(await db.selectFrom('mcpKeys').selectAll().execute());
    const audit = JSON.stringify(await db.selectFrom('auditLog').selectAll().execute());
    const logs = logLines.join('');
    const hashes = new Set(
      (await db.selectFrom('mcpKeys').select('keyHash').execute()).map((row) => row.keyHash),
    );
    for (const token of issuedTokens) {
      for (const [where, text] of [
        ['mcp_keys', keys],
        ['audit_log', audit],
        ['logger', logs],
      ] as const) {
        expect(text.includes(token), `valor de chave em ${where}`).toBe(false);
        expect(text.includes(token.slice(9)), `parte aleatória da chave em ${where}`).toBe(false);
      }
    }
    // O hash também não entra na auditoria.
    for (const hash of hashes) {
      expect(audit.includes(hash)).toBe(false);
    }
  });
});
