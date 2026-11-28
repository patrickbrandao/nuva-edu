import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUDIT_CSV_COLUMNS,
  type AuditLogEntry,
  auditCsvCell,
  closeDatabase,
  createAccount,
  createDatabase,
  type Database,
  exportAuditCsv,
  isDomainError,
  type ManagementRequest,
  managementAuditContext,
  type Role,
  recordAudit,
  searchAuditLog,
} from '../src/index.ts';

// Exportação da auditoria em CSV (tarefa 803; spec 028, `GET /audit/export.csv`). Banco próprio
// deste arquivo: a conferência com a lista conta os registros do banco inteiro.

let testDb: TestDatabase;
let db: Database;

interface TestUser {
  id: string;
  role: Role;
}

async function makeUser(role: Role, name: string): Promise<TestUser> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `${role}-${crypto.randomUUID()}@example.com`,
      name,
      password: 'Senha-Exportacao-8Wd',
      role,
      emailVerified: true,
    }),
  );
  return { id, role };
}

function request(user: TestUser): ManagementRequest {
  return {
    actor: { id: user.id, role: user.role },
    context: { ip: '198.51.100.4', userAgent: 'vitest', requestId: 'req-export' },
  };
}

let admin: TestUser;
let manager: TestUser;
let student: TestUser;
const TOTAL = 23;

beforeAll(async () => {
  loadEnvFiles();
  testDb = await createTestDatabase();
  db = createDatabase({ connectionString: testDb.url, maxConnections: 4 });
  admin = await makeUser('admin', 'Ana Admin');
  manager = await makeUser('manager', 'Gil Gerente');
  student = await makeUser('student', 'Alu; "No"');
  for (let index = 0; index < TOTAL; index += 1) {
    await recordAudit(db, {
      context: {
        origin: 'admin_panel',
        actorUserId: index % 2 === 0 ? admin.id : manager.id,
        actorRole: index % 2 === 0 ? 'admin' : 'manager',
        ip: '203.0.113.1',
        userAgent: index === 0 ? '=cmd|calc' : 'Mozilla/5.0; teste',
        requestId: `req-${index}`,
      },
      action: index % 3 === 0 ? 'user.suspend' : 'user.update',
      targetType: 'user',
      targetId: student.id,
      details: { index, note: 'linha 1\nlinha 2; "aspas"', password: 'nao-pode-sair' },
    });
  }
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

async function rejects(promise: Promise<unknown>, code: string, status: number) {
  try {
    await promise;
  } catch (error) {
    if (!isDomainError(error)) throw error;
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    return;
  }
  throw new Error(`esperava o erro ${code}`);
}

async function collect(content: AsyncGenerator<string>): Promise<{ text: string; chunks: number }> {
  let text = '';
  let chunks = 0;
  for await (const chunk of content) {
    text += chunk;
    chunks += 1;
  }
  return { text, chunks };
}

/** Leitor de CSV com `;`, aspas dobradas e quebras de linha dentro de aspas. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ';') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else {
      cell += char;
    }
  }
  return rows;
}

async function exportAudits() {
  return db
    .selectFrom('auditLog')
    .selectAll()
    .where('action', '=', 'audit.export')
    .orderBy('createdAt', 'asc')
    .orderBy('id', 'asc')
    .execute();
}

describe('auditCsvCell', () => {
  it('escapa separador, aspas e quebras e neutraliza fórmulas', () => {
    expect(auditCsvCell(null)).toBe('');
    expect(auditCsvCell(undefined)).toBe('');
    expect(auditCsvCell('simples')).toBe('simples');
    expect(auditCsvCell('a;b')).toBe('"a;b"');
    expect(auditCsvCell('diz "oi"')).toBe('"diz ""oi"""');
    expect(auditCsvCell('l1\r\nl2')).toBe('"l1\r\nl2"');
    expect(auditCsvCell('=SOMA(A1)')).toBe("'=SOMA(A1)");
    expect(auditCsvCell('+55')).toBe("'+55");
    expect(auditCsvCell('-1;2')).toBe('"\'-1;2"');
    expect(auditCsvCell('@cmd')).toBe("'@cmd");
    expect(auditCsvCell('\tx')).toBe("'\tx");
    expect(auditCsvCell('{"a":1}')).toBe('"{""a"":1}"');
  });
});

describe('exportAuditCsv', () => {
  it('só o admin exporta; a negação vai para a auditoria e filtro inválido é 400', async () => {
    await rejects(exportAuditCsv(db, request(manager)), 'permission_denied', 403);
    const [denied] = await exportAudits();
    expect(denied).toMatchObject({
      outcome: 'denied',
      actorUserId: manager.id,
      details: { permission: 'audit.view' },
    });
    await rejects(
      exportAuditCsv(db, request(admin), { action: 'Inválida!' }),
      'validation_failed',
      400,
    );
    await rejects(
      exportAuditCsv(db, request(admin), { from: new Date('2020-01-01'), to: new Date() }),
      'validation_failed',
      400,
    );
    // Nada foi gravado pelos pedidos recusados na validação.
    expect(await exportAudits()).toHaveLength(1);
    await expect(exportAuditCsv(db, request(admin), {}, { batchSize: 0 })).rejects.toThrow(
      RangeError,
    );
  });

  it('confere com a lista para o mesmo filtro, na mesma ordem, lendo em lotes', async () => {
    const filters = { action: 'user.*', targetType: 'user', targetId: student.id };
    const listed: AuditLogEntry[] = [];
    let cursor: string | undefined;
    do {
      const page = await searchAuditLog(db, managementAuditContext(request(admin)), {
        ...filters,
        limit: 10,
        cursor,
      });
      listed.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(listed).toHaveLength(TOTAL);

    const exported = await exportAuditCsv(db, request(admin), filters, { batchSize: 5 });
    expect(exported.filename).toMatch(/^auditoria-\d{4}-\d{2}-\d{2}\.csv$/);
    const chunks: string[] = [];
    for await (const chunk of exported.content) {
      chunks.push(chunk);
    }
    // Cabeçalho + um bloco por lote de 5: o conjunto não sai de uma vez.
    expect(chunks.length).toBe(1 + Math.ceil(TOTAL / 5));
    const text = chunks.join('');
    expect(text.startsWith(`﻿${AUDIT_CSV_COLUMNS.join(';')}\r\n`)).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);

    const [header, ...rows] = parseCsv(text.slice(1));
    expect(header).toEqual([...AUDIT_CSV_COLUMNS]);
    expect(rows).toHaveLength(TOTAL);
    const column = (name: (typeof AUDIT_CSV_COLUMNS)[number]) => AUDIT_CSV_COLUMNS.indexOf(name);
    expect(rows.map((row) => row[column('id')])).toEqual(listed.map((item) => item.id));
    rows.forEach((row, index) => {
      const item = listed[index];
      expect(row).toHaveLength(AUDIT_CSV_COLUMNS.length);
      expect(row[column('created_at')]).toBe(item?.createdAt.toISOString());
      expect(row[column('actor_id')]).toBe(item?.actor?.id);
      expect(row[column('actor_name')]).toBe(item?.actor?.name);
      expect(row[column('actor_role')]).toBe(item?.actorRole);
      expect(row[column('origin')]).toBe('admin_panel');
      expect(row[column('mcp_key_id')]).toBe('');
      expect(row[column('action')]).toBe(item?.action);
      expect(row[column('target_id')]).toBe(student.id);
      expect(row[column('target_name')]).toBe('Alu; "No"');
      expect(row[column('outcome')]).toBe('ok');
      expect(row[column('request_id')]).toBe(item?.requestId);
      const details = JSON.parse(row[column('details')] as string);
      expect(details).toMatchObject({ note: 'linha 1\nlinha 2; "aspas"', password: '[alterado]' });
    });
    // O registro mais antigo tem o user agent com cara de fórmula.
    expect(rows.at(-1)?.[column('user_agent')]).toBe("'=cmd|calc");
    expect(text).not.toContain('nao-pode-sair');

    const audit = (await exportAudits()).at(-1);
    expect(audit).toMatchObject({
      outcome: 'ok',
      actorUserId: admin.id,
      origin: 'admin_panel',
      details: {
        rows: TOTAL,
        truncated: false,
        completed: true,
        filters: { action: 'user.*', targetType: 'user', targetId: student.id },
      },
    });
    const recorded = (audit?.details ?? {}) as { filters?: object };
    expect(recorded.filters).not.toHaveProperty('limit');
  });

  it('respeita o limite de linhas e marca a exportação como truncada', async () => {
    const exported = await exportAuditCsv(
      db,
      request(admin),
      { action: 'user.*' },
      { maxRows: 7, batchSize: 3 },
    );
    const { text } = await collect(exported.content);
    const rows = parseCsv(text.slice(1)).slice(1);
    expect(rows).toHaveLength(7);
    expect((await exportAudits()).at(-1)?.details).toMatchObject({ rows: 7, truncated: true });

    // No limite exato, sem sobra, não é truncada.
    const exact = await exportAuditCsv(
      db,
      request(admin),
      { action: 'user.*' },
      { maxRows: TOTAL, batchSize: 10 },
    );
    expect(parseCsv((await collect(exact.content)).text.slice(1))).toHaveLength(TOTAL + 1);
    expect((await exportAudits()).at(-1)?.details).toMatchObject({
      rows: TOTAL,
      truncated: false,
    });
  });

  it('conjunto vazio sai só com o cabeçalho; consumo interrompido ainda é registrado', async () => {
    const empty = await exportAuditCsv(db, request(admin), { action: 'nada.aqui' });
    const { text, chunks } = await collect(empty.content);
    expect(chunks).toBe(1);
    expect(text).toBe(`﻿${AUDIT_CSV_COLUMNS.join(';')}\r\n`);
    expect((await exportAudits()).at(-1)?.details).toMatchObject({ rows: 0, completed: true });

    const partial = await exportAuditCsv(
      db,
      request(admin),
      { action: 'user.*' },
      { batchSize: 4 },
    );
    await partial.content.next();
    await partial.content.next();
    await partial.content.return();
    expect((await exportAudits()).at(-1)?.details).toMatchObject({
      rows: 4,
      completed: false,
      truncated: false,
    });
  });

  it('usuário excluído aparece como "usuário removido"', async () => {
    const gone = await makeUser('manager', 'Vai Sair');
    await recordAudit(db, {
      context: { origin: 'admin_panel', actorUserId: gone.id, actorRole: 'manager' },
      action: 'course.update',
      targetType: 'course',
      targetId: crypto.randomUUID(),
    });
    await db
      .updateTable('users')
      .set({ deletedAt: sql<Date>`now()` })
      .where('id', '=', gone.id)
      .execute();
    const exported = await exportAuditCsv(db, request(admin), { actorId: gone.id });
    const [, row] = parseCsv((await collect(exported.content)).text.slice(1));
    expect(row?.[AUDIT_CSV_COLUMNS.indexOf('actor_name')]).toBe('usuário removido');
    expect(row?.[AUDIT_CSV_COLUMNS.indexOf('target_name')]).toBe('');
  });
});
