import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AdminComponents,
  type AdminOperations,
  type AdminPaths,
  type AdminSchemas,
  type ClassroomPaths,
  createAdminClient,
  isApiError,
} from '../src/index';

const BASE_URL = 'http://api.test';
const ACTOR_ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70';
const KEY_ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f71';
const TARGET_ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f72';
const CSV_HEADER =
  'id;created_at;actor_id;actor_name;actor_role;origin;mcp_key_id;action;target_type;target_id;target_name;outcome;ip;user_agent;request_id;details';

type ExportQuery = NonNullable<AdminOperations['exportAuditCsv']['parameters']['query']>;
type ListQuery = NonNullable<AdminOperations['listAuditEntries']['parameters']['query']>;

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
}

function csvResponse() {
  return new Response(`﻿${CSV_HEADER}\r\n`, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="auditoria-2026-11-28.csv"',
    },
  });
}

describe('exportação da auditoria em CSV na janela 814', () => {
  it('expõe a operação só como GET, só no admin, ao lado da lista e do detalhe', () => {
    expectTypeOf<AdminPaths['/api/v1/audit/export.csv']['get']>().toEqualTypeOf<
      AdminOperations['exportAuditCsv']
    >();
    expectTypeOf<AdminPaths['/api/v1/audit/export.csv']['post']>().toEqualTypeOf<undefined>();
    expectTypeOf<AdminPaths>().toHaveProperty('/api/v1/audit');
    expectTypeOf<AdminPaths>().toHaveProperty('/api/v1/audit/{id}');
    expectTypeOf<ClassroomPaths>().not.toHaveProperty('/api/v1/audit/export.csv');
  });

  it('aceita os nove filtros da lista, todos opcionais, sem paginação', () => {
    expectTypeOf<ExportQuery>().toEqualTypeOf<Omit<ListQuery, 'limit' | 'cursor'>>();
    expectTypeOf<keyof ExportQuery>().toEqualTypeOf<
      | 'from'
      | 'to'
      | 'actorId'
      | 'action'
      | 'targetType'
      | 'targetId'
      | 'origin'
      | 'mcpKeyId'
      | 'outcome'
    >();
    expectTypeOf<ExportQuery['origin']>().toEqualTypeOf<AdminSchemas['AuditOrigin'] | undefined>();
    expectTypeOf<ExportQuery['outcome']>().toEqualTypeOf<
      AdminSchemas['AuditOutcome'] | undefined
    >();
    expectTypeOf<AdminOperations['exportAuditCsv']['parameters']['query']>().toEqualTypeOf<
      ExportQuery | undefined
    >();
    expectTypeOf<AdminOperations['exportAuditCsv']['requestBody']>().toEqualTypeOf<undefined>();
  });

  it('responde `text/csv` como texto e declara só os erros do contrato', () => {
    type Responses = AdminOperations['exportAuditCsv']['responses'];
    expectTypeOf<Responses[200]>().toEqualTypeOf<AdminComponents['responses']['AuditCsv']>();
    expectTypeOf<Responses[200]['content']>().toEqualTypeOf<{ 'text/csv': string }>();
    expectTypeOf<keyof Responses>().toEqualTypeOf<200 | 400 | 401 | 403 | 429 | 500 | 503>();
  });

  it('monta a URL com os nove filtros e devolve o CSV como texto', async () => {
    const { fetch, requests } = fakeFetch(csvResponse);
    const api = createAdminClient({ baseUrl: BASE_URL, fetch });

    // A resposta vem em fluxo, sem `Content-Length`: sem `parseAs: 'text'` o cliente tentaria
    // JSON.parse no CSV.
    const { data, response } = await api.GET('/api/v1/audit/export.csv', {
      params: {
        query: {
          from: '2026-11-01T00:00:00.000Z',
          to: '2026-12-01T00:00:00.000Z',
          actorId: ACTOR_ID,
          action: 'user.*',
          targetType: 'user',
          targetId: TARGET_ID,
          origin: 'mcp',
          mcpKeyId: KEY_ID,
          outcome: 'denied',
        },
      },
      parseAs: 'text',
    });

    expectTypeOf(data).toEqualTypeOf<string | undefined>();
    expect(data).toContain(CSV_HEADER);
    expect(response.headers.get('Content-Disposition')).toContain('auditoria-2026-11-28.csv');

    const request = requests[0];
    if (!request) throw new Error('sem requisição');
    expect(request.method).toBe('GET');
    // Leitura: sem `X-CSRF-Token`.
    expect(request.headers.get('X-CSRF-Token')).toBeNull();
    const url = new URL(request.url);
    expect(`${url.origin}${url.pathname}`).toBe('http://api.test/api/v1/audit/export.csv');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
      actorId: ACTOR_ID,
      action: 'user.*',
      targetType: 'user',
      targetId: TARGET_ID,
      origin: 'mcp',
      mcpKeyId: KEY_ID,
      outcome: 'denied',
    });
  });

  it('sem filtros chama a URL sem query', async () => {
    const { fetch, requests } = fakeFetch(csvResponse);
    const api = createAdminClient({ baseUrl: BASE_URL, fetch });

    await api.GET('/api/v1/audit/export.csv', { parseAs: 'text' });

    expect(requests[0]?.url).toBe('http://api.test/api/v1/audit/export.csv');
  });

  it('recusa por permissão chega como ApiError, mesmo pedindo texto', async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'forbidden',
            status: 403,
            code: 'forbidden',
          }),
          { status: 403, headers: { 'Content-Type': 'application/problem+json' } },
        ),
    );
    const api = createAdminClient({ baseUrl: BASE_URL, fetch });

    const error = await api.GET('/api/v1/audit/export.csv', { parseAs: 'text' }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(isApiError(error)).toBe(true);
    if (!isApiError(error)) throw new Error('esperava ApiError');
    expect(error.status).toBe(403);
    expect(error.code).toBe('forbidden');
  });
});
