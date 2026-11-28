import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUDIT_DETAILS_MAX_BYTES,
  AUDIT_REDACTED,
  type AuditContext,
  closeDatabase,
  createAccount,
  createAnnouncement,
  createCoupon,
  createCourse,
  createDatabase,
  createEvent,
  createForumCategory,
  createPlan,
  type Database,
  generateMcpKeyToken,
  getAuditEntry,
  grantManualEntitlement,
  issueMcpKey,
  type ManagementRequest,
  managementAuditContext,
  maskMcpToolArguments,
  openTicket,
  type Role,
  recordMcpToolCall,
  replyToTicket,
  searchAuditLog,
  suspendUser,
  updateCertificateSettings,
} from '../src/index.ts';

// Auditoria das chamadas MCP (tarefa 803; spec 028, "Regras"; spec 027, RF-09) e as ações
// administrativas chamadas com o contexto de uma chave.

let testDb: TestDatabase;
let db: Database;

interface TestUser {
  id: string;
  role: Role;
}

async function makeUser(role: Role): Promise<TestUser> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `${role}-${crypto.randomUUID()}@example.com`,
      name: `Pessoa ${role}`,
      password: 'Senha-Auditoria-Mcp-3Xk',
      role,
      emailVerified: true,
    }),
  );
  return { id, role };
}

let admin: TestUser;
let manager: TestUser;
let student: TestUser;
let adminKeyId: string;
let managerKeyId: string;
let managerToken: string;

function request(user: TestUser, mcpKeyId?: string): ManagementRequest {
  return {
    actor: { id: user.id, role: user.role },
    context: { ip: '203.0.113.20', userAgent: 'cliente-mcp/1.0', requestId: 'req-mcp-audit' },
    ...(mcpKeyId === undefined ? {} : { mcpKeyId }),
  };
}

function mcpContext(user: TestUser, keyId: string): AuditContext {
  return managementAuditContext(request(user, keyId));
}

beforeAll(async () => {
  loadEnvFiles();
  testDb = await createTestDatabase();
  db = createDatabase({ connectionString: testDb.url, maxConnections: 6 });
  admin = await makeUser('admin');
  manager = await makeUser('manager');
  student = await makeUser('student');
  adminKeyId = (await issueMcpKey(db, request(admin), { name: 'Admin' })).id;
  const issued = await issueMcpKey(db, request(manager), { name: 'Gerente' });
  managerKeyId = issued.id;
  managerToken = issued.key;
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

describe('recordMcpToolCall', () => {
  it('grava leitura e escrita com origin mcp, a chave, o alvo e sem corpo de resposta', async () => {
    const read = await recordMcpToolCall(db, {
      context: mcpContext(manager, managerKeyId),
      tool: 'users_list',
      arguments: { q: 'ana', limit: 20 },
      outcome: 'ok',
    });
    expect(await getAuditEntry(db, read.id)).toMatchObject({
      action: 'mcp.tool_call',
      origin: 'mcp',
      mcpKeyId: managerKeyId,
      actor: { id: manager.id },
      actorRole: 'manager',
      outcome: 'ok',
      targetType: null,
      targetId: null,
      ip: '203.0.113.20',
      requestId: 'req-mcp-audit',
      details: { tool: 'users_list', result: 'ok', arguments: { q: 'ana', limit: 20 } },
    });

    const write = await recordMcpToolCall(db, {
      context: mcpContext(manager, managerKeyId),
      tool: 'users_suspend',
      arguments: { id: student.id, kind: 'posting', reason: 'spam', durationDays: 7 },
      outcome: 'ok',
      target: { type: 'user', id: student.id },
    });
    const entry = await getAuditEntry(db, write.id);
    expect(entry).toMatchObject({
      targetType: 'user',
      targetId: student.id,
      targetName: 'Pessoa student',
      details: { tool: 'users_suspend', result: 'ok' },
    });
    expect(Object.keys(entry.details).sort()).toEqual(['arguments', 'result', 'tool']);

    // Sem argumentos: objeto vazio.
    const bare = await recordMcpToolCall(db, {
      context: mcpContext(manager, managerKeyId),
      tool: 'settings_get',
      outcome: 'ok',
    });
    expect((await getAuditEntry(db, bare.id)).details).toEqual({
      tool: 'settings_get',
      result: 'ok',
      arguments: {},
    });
  });

  it('grava a negação com outcome denied e a permissão que faltou', async () => {
    const denied = await recordMcpToolCall(db, {
      context: mcpContext(manager, managerKeyId),
      tool: 'orders_refund',
      arguments: { id: crypto.randomUUID(), reason: 'pedido do aluno' },
      outcome: 'denied',
      permission: 'order.refund',
    });
    expect(await getAuditEntry(db, denied.id)).toMatchObject({
      action: 'mcp.tool_call',
      origin: 'mcp',
      mcpKeyId: managerKeyId,
      outcome: 'denied',
      details: {
        tool: 'orders_refund',
        result: 'permission_denied',
        permission: 'order.refund',
        arguments: { reason: 'pedido do aluno' },
      },
    });
  });

  it('grava o erro com o código, nunca a mensagem', async () => {
    const error = await recordMcpToolCall(db, {
      context: mcpContext(admin, adminKeyId),
      tool: 'users_get',
      arguments: { id: 'nao-existe' },
      outcome: 'error',
      result: 'not_found',
    });
    expect(await getAuditEntry(db, error.id)).toMatchObject({
      outcome: 'error',
      mcpKeyId: adminKeyId,
      details: { tool: 'users_get', result: 'not_found' },
    });
    const free = await recordMcpToolCall(db, {
      context: mcpContext(admin, adminKeyId),
      tool: 'users_get',
      outcome: 'error',
      result: 'Falha ao ler o usuário ana@example.com',
    });
    expect((await getAuditEntry(db, free.id)).details).toMatchObject({ result: 'error' });
  });

  it('mascara password, token e chave e troca texto longo pelo tamanho', async () => {
    const long = 'x'.repeat(501);
    const limit = 'y'.repeat(500);
    const recorded = await recordMcpToolCall(db, {
      context: mcpContext(admin, adminKeyId),
      tool: 'announcements_create',
      arguments: {
        title: 'Aviso',
        bodyMd: long,
        summary: limit,
        password: 'Senha-Que-Nao-Pode-Vazar-1',
        token: 'tok_segredo_123',
        idempotencyKey: 'idem-123',
        nested: { newPassword: 'Outra-Senha-2', apiToken: 'tok_456', notes: [long, 'curto'] },
        authorization: `Bearer ${managerToken}`,
        note: `use Bearer ${managerToken} na chamada`,
      },
      outcome: 'ok',
    });
    const { details } = await getAuditEntry(db, recorded.id);
    expect(details.arguments).toEqual({
      title: 'Aviso',
      bodyMd: '[501 caracteres]',
      summary: limit,
      password: AUDIT_REDACTED,
      token: AUDIT_REDACTED,
      idempotencyKey: AUDIT_REDACTED,
      nested: {
        newPassword: AUDIT_REDACTED,
        apiToken: AUDIT_REDACTED,
        notes: ['[501 caracteres]', 'curto'],
      },
      authorization: AUDIT_REDACTED,
      note: 'use Bearer [REDACTED] na chamada',
    });
    const text = JSON.stringify(details);
    for (const secret of [
      'Senha-Que-Nao-Pode-Vazar-1',
      'tok_segredo_123',
      'Outra-Senha-2',
      'tok_456',
      managerToken,
      long,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('maskMcpToolArguments não altera a entrada e aguenta ciclo', () => {
    const input: Record<string, unknown> = { text: 'a'.repeat(600), when: new Date(0), n: 1 };
    input.self = input;
    const masked = maskMcpToolArguments(input) as Record<string, unknown>;
    expect(masked.text).toBe('[600 caracteres]');
    expect(masked.n).toBe(1);
    expect(masked.when).toBeInstanceOf(Date);
    expect(input.text).toHaveLength(600);
    expect(maskMcpToolArguments('curto')).toBe('curto');
    expect(maskMcpToolArguments(null)).toBeNull();
  });

  it('o limite de 8 KB continua valendo: tool e result ficam, os argumentos saem', async () => {
    const big = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`campo${index}`, 'z'.repeat(400)]),
    );
    const recorded = await recordMcpToolCall(db, {
      context: mcpContext(admin, adminKeyId),
      tool: 'courses_update',
      arguments: big,
      outcome: 'ok',
    });
    const { details } = await getAuditEntry(db, recorded.id);
    expect(details).toMatchObject({ truncated: true, tool: 'courses_update', result: 'ok' });
    expect(Buffer.byteLength(JSON.stringify(details))).toBeLessThanOrEqual(AUDIT_DETAILS_MAX_BYTES);
  });

  it('exige contexto mcp com a chave e nome de ferramenta no formato', async () => {
    const admin_panel = managementAuditContext(request(admin));
    await expect(
      recordMcpToolCall(db, { context: admin_panel, tool: 'users_list', outcome: 'ok' }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordMcpToolCall(db, {
        context: { origin: 'mcp', actorUserId: admin.id },
        tool: 'users_list',
        outcome: 'ok',
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordMcpToolCall(db, {
        context: mcpContext(admin, adminKeyId),
        tool: 'Users List',
        outcome: 'ok',
      }),
    ).rejects.toThrow(TypeError);
    // Chave inexistente: a chave estrangeira recusa.
    await expect(
      recordMcpToolCall(db, {
        context: mcpContext(admin, crypto.randomUUID()),
        tool: 'users_list',
        outcome: 'ok',
      }),
    ).rejects.toThrow();
  });

  it('a consulta filtra as chamadas por chave', async () => {
    const page = await searchAuditLog(db, managementAuditContext(request(admin)), {
      mcpKeyId: managerKeyId,
      action: 'mcp.tool_call',
      limit: 100,
    });
    expect(page.items.length).toBeGreaterThanOrEqual(3);
    expect(page.items.every((item) => item.mcpKeyId === managerKeyId)).toBe(true);
    expect(page.items.every((item) => item.origin === 'mcp')).toBe(true);
  });
});

describe('ações administrativas com contexto MCP', () => {
  async function lastAudit(action: string) {
    return db
      .selectFrom('auditLog')
      .select(['origin', 'mcpKeyId', 'actorUserId', 'outcome'])
      .where('action', '=', action)
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow();
  }

  const expected = () => ({ origin: 'mcp', mcpKeyId: adminKeyId, actorUserId: admin.id });

  it('funções com ManagementRequest: usuários, catálogo, direitos, vendas, planos, certificados', async () => {
    const req = request(admin, adminKeyId);
    const target = await makeUser('student');
    await suspendUser(db, req, target.id, { kind: 'posting', reason: 'teste', durationDays: 1 });
    expect(await lastAudit('user.suspend')).toMatchObject(expected());

    const course = await createCourse(db, req, { title: `Curso MCP ${crypto.randomUUID()}` });
    expect(await lastAudit('course.create')).toMatchObject(expected());

    await grantManualEntitlement(db, req, target.id, {
      productType: 'course',
      productId: course.id,
      reason: 'cortesia',
    });
    expect(await lastAudit('entitlement.grant')).toMatchObject(expected());

    await createCoupon(db, req, {
      code: `MCP${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      kind: 'percent',
      percentOff: 10,
      appliesTo: 'orders',
    });
    expect(await lastAudit('coupon.create')).toMatchObject(expected());

    const group = `mcp-${crypto.randomUUID().slice(0, 8)}`;
    await createPlan(db, req, {
      groupKey: group,
      slug: group,
      title: 'Plano MCP',
      interval: 'month',
      priceCents: 9_900,
    });
    expect(await lastAudit('plan.create')).toMatchObject(expected());

    await updateCertificateSettings(db, req, { signerName: 'Dra. Joana', signerRole: null });
    expect(await lastAudit('settings.update')).toMatchObject(expected());

    // Negação por permissão também sai com a chave.
    await expect(
      createCoupon(db, request(manager, managerKeyId), {
        code: 'NEGADO',
        kind: 'percent',
        percentOff: 10,
        appliesTo: 'orders',
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
    expect(await lastAudit('coupon.create')).toMatchObject({
      origin: 'mcp',
      mcpKeyId: managerKeyId,
      actorUserId: manager.id,
      outcome: 'denied',
    });
  });

  it('funções com AuditContext: fórum, novidades, eventos e chamados', async () => {
    const context = mcpContext(admin, adminKeyId);

    await createForumCategory(db, admin.id, { name: 'Categoria MCP', audience: 'all' }, context);
    expect(await lastAudit('forum.category.create')).toMatchObject(expected());

    await createAnnouncement(
      db,
      admin.id,
      { title: 'Novidade pelo MCP', bodyMd: 'Texto da **novidade**.' },
      context,
    );
    expect(await lastAudit('announcement.create')).toMatchObject(expected());

    const startsAt = new Date(Date.now() + 3_600_000);
    await createEvent(
      db,
      admin.id,
      {
        title: 'Live pelo MCP',
        descriptionMd: 'Encontro **ao vivo**.',
        kind: 'live',
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3_600_000),
        streamUrl: 'https://meet.example.test/sala',
      } as Parameters<typeof createEvent>[2],
      context,
    );
    expect(await lastAudit('event.create')).toMatchObject(expected());

    const ticket = await openTicket(db, student.id, {
      kind: 'question',
      subject: 'Dúvida sobre o curso',
      bodyMd: 'Como **faço** para começar?',
    } as Parameters<typeof openTicket>[2]);
    await replyToTicket(db, admin.id, ticket.id, { bodyMd: 'Resposta pelo MCP.' }, context);
    expect(await lastAudit('ticket.reply')).toMatchObject(expected());
  });

  it('nenhum registro deste arquivo guarda o valor de uma chave', async () => {
    const token = generateMcpKeyToken();
    await recordMcpToolCall(db, {
      context: mcpContext(admin, adminKeyId),
      tool: 'users_list',
      arguments: { key: token, q: `Bearer ${token}` },
      outcome: 'ok',
    });
    const all = JSON.stringify(await db.selectFrom('auditLog').selectAll().execute());
    expect(all).not.toContain(token);
    expect(all).not.toContain(managerToken);
  });
});
