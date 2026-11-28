import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type AuditContext, recordAudit } from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Actor, type CallOptions, callAs, createActor, deniedBy } from '../actors.ts';
import { createTestApp, createUser, TEST_PASSWORD, type TestApp } from '../helpers.ts';

// Exportação da auditoria em CSV (`GET /api/v1/audit/export.csv`, spec 028; specs 008 e 033):
// - exclusiva do `admin` (`audit.view`); os demais papéis recebem `403 permission_denied` com a
//   negação gravada na auditoria;
// - os filtros da lista, sem `limit` nem `cursor`; filtro inválido: `400 validation_failed`;
// - UTF-8 com BOM, separador `;`, CRLF e as 16 colunas do núcleo, na ordem da lista;
// - `audit.export` gravado ao fim do fluxo (também quando o cliente desconecta), sem
//   `audit.search`;
// - senha e segredos nunca aparecem no arquivo.

const EXPECTED_HEADER =
  'id;created_at;actor_id;actor_name;actor_role;origin;mcp_key_id;action;target_type;target_id;target_name;outcome;ip;user_agent;request_id;details';
const COLUMNS = EXPECTED_HEADER.split(';');
const REVEALED_PASSWORD = 'Senha-Exibida-Do-Aluno-7Qw#x';
const SEEDED_SECRET = 'segredo-que-nao-pode-sair-4Hn$';

const test: TestApp = createTestApp();
afterAll(() => test.close());

let admin: Actor;
let manager: Actor;
let instructor: Actor;

beforeAll(async () => {
  [admin, manager, instructor] = await Promise.all([
    createActor(test, 'admin'),
    createActor(test, 'manager'),
    createActor(test, 'instructor'),
  ]);
});

const call = (options: CallOptions) => callAs(test, options);

function contextOf(actorUserId: string, requestId: string): AuditContext {
  return {
    origin: 'admin_panel',
    actorUserId,
    actorRole: 'student',
    requestId,
    ip: '203.0.113.5',
    userAgent: 'Navegador; de "Teste"',
  };
}

/** Lê o CSV (sem o BOM) em linhas de células, desfazendo aspas dobradas. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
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
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else {
      cell += char;
    }
  }
  return rows;
}

const exportsBy = (actorId: string) =>
  test.db
    .selectFrom('auditLog')
    .selectAll()
    .where('actorUserId', '=', actorId)
    .where('action', '=', 'audit.export')
    .where('outcome', '=', 'ok')
    .execute();

describe('GET /api/v1/audit/export.csv', () => {
  it('admin exporta com filtros: cabeçalhos de download, BOM, ponto e vírgula, CRLF, colunas, a ordem da lista e audit.export ao fim', async () => {
    const exporter = await createActor(test, 'admin');
    const subject = await createUser(test.db, { role: 'student' });
    await recordAudit(test.db, {
      context: contextOf(subject.id, 'req-csv-1'),
      action: 'user.update',
      targetType: 'user',
      targetId: subject.id,
      details: { name: { before: 'Ana; "A"', after: '=SOMA(1;2)' } },
    });
    await recordAudit(test.db, {
      context: contextOf(subject.id, 'req-csv-2'),
      action: 'course.publish',
      targetType: 'course',
      targetId: crypto.randomUUID(),
      details: { title: 'Curso' },
    });
    // Fora do filtro de ação: fica de fora do arquivo.
    await recordAudit(test.db, {
      context: contextOf(subject.id, 'req-csv-3'),
      action: 'auth.login',
      details: {},
    });

    const filter = `actorId=${subject.id}&action=${encodeURIComponent('user.*')}&outcome=ok`;
    const response = await call({
      method: 'GET',
      url: `/api/v1/audit/export.csv?${filter}`,
      as: exporter,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="auditoria-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-request-id']).toBeTruthy();

    const body = response.body;
    expect(body.startsWith('﻿')).toBe(true);
    expect(body.endsWith('\r\n')).toBe(true);
    expect(body.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(body.slice(1).split('\r\n')[0]).toBe(EXPECTED_HEADER);

    const [header, ...rows] = parseCsv(body.slice(1));
    expect(header).toEqual(COLUMNS);
    expect(rows).toHaveLength(1);
    const record = Object.fromEntries(COLUMNS.map((name, index) => [name, rows[0]?.[index]]));
    expect(rows[0]).toHaveLength(COLUMNS.length);
    expect(record).toMatchObject({
      actor_id: subject.id,
      actor_name: 'Pessoa de Teste',
      actor_role: 'student',
      origin: 'admin_panel',
      mcp_key_id: '',
      action: 'user.update',
      target_type: 'user',
      target_id: subject.id,
      target_name: 'Pessoa de Teste',
      outcome: 'ok',
      ip: '203.0.113.5',
      user_agent: 'Navegador; de "Teste"',
      request_id: 'req-csv-1',
    });
    expect(record.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(JSON.parse(record.details as string)).toEqual({
      name: { before: 'Ana; "A"', after: '=SOMA(1;2)' },
    });

    // O CSV confere com a lista para o mesmo filtro, na mesma ordem.
    const wide = `actorId=${subject.id}`;
    const [csv, list] = await Promise.all([
      call({ method: 'GET', url: `/api/v1/audit/export.csv?${wide}`, as: exporter }),
      call({ method: 'GET', url: `/api/v1/audit?${wide}`, as: exporter }),
    ]);
    const listed = (list.json().items as { id: string; action: string }[]).map((item) => item.id);
    expect(listed).toHaveLength(3);
    expect(
      parseCsv(csv.body.slice(1))
        .slice(1)
        .map((row) => row[0]),
    ).toEqual(listed);

    // `audit.export` com os filtros e o número de linhas; a exportação não grava `audit.search`.
    const exported = await exportsBy(exporter.id);
    expect(exported).toHaveLength(2);
    expect(exported.map((row) => row.details)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filters: expect.objectContaining({
            actorId: subject.id,
            action: 'user.*',
            outcome: 'ok',
          }),
          rows: 1,
          truncated: false,
          completed: true,
        }),
        expect.objectContaining({ rows: 3, truncated: false, completed: true }),
      ]),
    );
    const searches = await test.db
      .selectFrom('auditLog')
      .select('id')
      .where('actorUserId', '=', exporter.id)
      .where('action', '=', 'audit.search')
      .execute();
    expect(searches).toHaveLength(1);
  });

  it('gerente e instrutor: 403 permission_denied com a negação gravada e nenhum audit.export', async () => {
    for (const actor of [manager, instructor]) {
      const response = await call({ method: 'GET', url: '/api/v1/audit/export.csv', as: actor });
      expect(response.statusCode).toBe(403);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toMatchObject({ code: 'permission_denied' });

      const denials = await deniedBy(test, actor.id);
      expect(denials).toHaveLength(1);
      expect(denials[0]?.actorRole).toBe(actor.role);
      expect(denials[0]?.details).toMatchObject({
        permission: 'audit.view',
        operation: 'exportAuditCsv',
      });
      expect(await exportsBy(actor.id)).toEqual([]);
    }
  });

  it('filtro inválido: 400 validation_failed em problem+json, sem audit.export', async () => {
    const strict = await createActor(test, 'admin');
    const urls = [
      // Conferido pelo contrato: valor fora do enum e identificador que não é UUID.
      '/api/v1/audit/export.csv?outcome=talvez',
      '/api/v1/audit/export.csv?actorId=nao-e-uuid',
      // Conferido pelo núcleo: período acima do máximo e início depois do fim.
      '/api/v1/audit/export.csv?from=2024-01-01T00:00:00Z&to=2025-06-01T00:00:00Z',
      '/api/v1/audit/export.csv?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z',
    ];
    for (const url of urls) {
      const response = await call({ method: 'GET', url, as: strict });
      expect(response.statusCode, url).toBe(400);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.json()).toMatchObject({ code: 'validation_failed' });
    }
    expect(await exportsBy(strict.id)).toEqual([]);
  });

  it('senha e segredos não aparecem no CSV nem nos logs', async () => {
    const student = await createUser(test.db, { role: 'student', password: REVEALED_PASSWORD });
    const reveal = await call({
      method: 'POST',
      url: `/api/v1/users/${student.id}/password/reveal`,
      as: admin,
      payload: { adminPassword: TEST_PASSWORD },
    });
    expect(reveal.statusCode).toBe(200);
    await recordAudit(test.db, {
      context: contextOf(student.id, 'req-csv-segredo'),
      action: 'user.update',
      targetType: 'user',
      targetId: student.id,
      details: {
        password: SEEDED_SECRET,
        nested: { apiToken: SEEDED_SECRET, clientSecret: SEEDED_SECRET },
        note: 'visível',
      },
    });
    await recordAudit(test.db, {
      context: contextOf(student.id, 'req-csv-senha'),
      action: 'user.password_set',
      targetType: 'user',
      targetId: student.id,
      details: { value: SEEDED_SECRET, sessionsRevoked: 2 },
    });

    const response = await call({
      method: 'GET',
      url: `/api/v1/audit/export.csv?targetType=user&targetId=${student.id}`,
      as: admin,
    });
    expect(response.statusCode).toBe(200);
    const rows = parseCsv(response.body.slice(1)).slice(1);
    const actions = rows.map((row) => row[COLUMNS.indexOf('action')]);
    expect(actions).toEqual(
      expect.arrayContaining(['user.password_view', 'user.update', 'user.password_set']),
    );
    expect(response.body).not.toContain(REVEALED_PASSWORD);
    expect(response.body).not.toContain(TEST_PASSWORD);
    expect(response.body).not.toContain(SEEDED_SECRET);
    expect(response.body).toContain('[alterado]');
    expect(response.body).toContain('visível');

    const logs = test.logText();
    expect(logs).not.toContain(REVEALED_PASSWORD);
    expect(logs).not.toContain(SEEDED_SECRET);
  });

  it('cliente que desconecta no meio do fluxo: audit.export gravado como interrompido', async () => {
    const exporter = await createActor(test, 'admin');
    const subject = await createUser(test.db, { role: 'student' });
    // 20.000 registros com `user_agent` longo: o arquivo não cabe nos buffers do soquete.
    const userAgent = 'x'.repeat(480);
    for (let batch = 0; batch < 20; batch += 1) {
      await test.db
        .insertInto('auditLog')
        .values(
          Array.from({ length: 1000 }, (_, index) => ({
            actorUserId: subject.id,
            actorRole: 'student' as const,
            origin: 'admin_panel' as const,
            action: 'auth.login',
            outcome: 'ok' as const,
            userAgent,
            requestId: `req-lote-${batch}-${index}`,
            details: '{}',
          })),
        )
        .execute();
    }

    await test.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = test.app.server.address() as AddressInfo;
    const statusCode = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: `/api/v1/audit/export.csv?actorId=${subject.id}`,
          method: 'GET',
          headers: { cookie: `nuva_admin_session=${exporter.cookie}` },
        },
        (res) => {
          res.once('data', () => {
            res.destroy();
            resolve(res.statusCode ?? 0);
          });
          res.on('error', () => undefined);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(statusCode).toBe(200);

    let exported = await exportsBy(exporter.id);
    for (let attempt = 0; exported.length === 0 && attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      exported = await exportsBy(exporter.id);
    }
    expect(exported).toHaveLength(1);
    const details = exported[0]?.details as { rows: number; completed: boolean };
    expect(details.completed).toBe(false);
    expect(details.rows).toBeLessThan(20_000);
  }, 30_000);
});
