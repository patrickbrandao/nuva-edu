import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type AdminPaths,
  type AdminSchemas,
  type ClassroomPaths,
  type ClassroomSchemas,
  createAdminClient,
  createClassroomClient,
} from '../src/index';

const BASE_URL = 'http://api.test';
const ID = '0193a5b2-7c1e-7d3a-9f4b-2a6c8e1d5f70';

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
}

describe('chamados do aluno na janela 597', () => {
  it('expõe as sete operações do classroom no verbo do contrato', () => {
    expectTypeOf<ClassroomPaths['/api/v1/tickets']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/tickets']['post']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/tickets/{id}']['get']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/tickets/{id}/messages']['post']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/tickets/{id}/resolve']['post']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/lessons/{id}/report-link']['post']>().not.toBeNever();
    expectTypeOf<ClassroomPaths['/api/v1/ebooks/{id}/report-link']['post']>().not.toBeNever();
  });

  it('o aluno não recebe nota interna, responsável nem contexto da equipe', () => {
    expectTypeOf<ClassroomSchemas['TicketMessage']>().not.toHaveProperty('internal');
    expectTypeOf<ClassroomSchemas['CreateTicketMessage']>().toEqualTypeOf<{ bodyMd: string }>();
    expectTypeOf<ClassroomSchemas['MyTicketDetail']>().not.toHaveProperty('assignee');
    expectTypeOf<ClassroomSchemas['MyTicketDetail']>().not.toHaveProperty('userContext');
    expectTypeOf<ClassroomSchemas['MyTicketDetail']>().not.toHaveProperty('followers');
    expectTypeOf<ClassroomSchemas['MyTicket']['relation']>().toEqualTypeOf<'owner' | 'follower'>();
    expectTypeOf<ClassroomSchemas['MyTicketDetail']['messages']>().toEqualTypeOf<
      ClassroomSchemas['TicketMessage'][]
    >();
  });

  it('tipo, status e autor são os mesmos nos dois contratos', () => {
    expectTypeOf<ClassroomSchemas['TicketKind']>().toEqualTypeOf<AdminSchemas['TicketKind']>();
    expectTypeOf<ClassroomSchemas['TicketStatus']>().toEqualTypeOf<AdminSchemas['TicketStatus']>();
    expectTypeOf<ClassroomSchemas['TicketAuthor']>().toEqualTypeOf<AdminSchemas['TicketAuthor']>();
    expectTypeOf<ClassroomSchemas['TicketStatus']>().toEqualTypeOf<
      'open' | 'pending' | 'resolved' | 'closed'
    >();
  });

  it('o aviso de link quebrado devolve o chamado e se foi juntado a um existente', () => {
    expectTypeOf<ClassroomSchemas['BrokenLinkReport']>().toEqualTypeOf<{
      ticket: ClassroomSchemas['MyTicket'];
      merged: boolean;
    }>();
    expectTypeOf<ClassroomSchemas['ReportBrokenLink']>().toEqualTypeOf<{ note?: string }>();
  });

  it('abre, responde, resolve e avisa link quebrado com corpo, caminho e CSRF', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}, { status: 201 }));
    const api = createClassroomClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.GET('/api/v1/tickets', { params: { query: { status: 'open', limit: 10 } } });
    await api.POST('/api/v1/tickets', {
      body: { kind: 'access', subject: 'Não consigo entrar', bodyMd: 'Detalhes', courseId: ID },
    });
    await api.POST('/api/v1/tickets/{id}/messages', {
      params: { path: { id: ID } },
      body: { bodyMd: 'Resposta' },
    });
    await api.POST('/api/v1/tickets/{id}/resolve', { params: { path: { id: ID } } });
    await api.POST('/api/v1/lessons/{id}/report-link', {
      params: { path: { id: ID } },
      body: { note: 'Vídeo fora do ar' },
    });

    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.url).toBe(`${BASE_URL}/api/v1/tickets?status=open&limit=10`);
    expect(requests[0]?.headers.get('X-CSRF-Token')).toBeNull();
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/tickets`);
    expect(requests[1]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[1]?.json()).toEqual({
      kind: 'access',
      subject: 'Não consigo entrar',
      bodyMd: 'Detalhes',
      courseId: ID,
    });
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/tickets/${ID}/messages`);
    expect(await requests[2]?.json()).toEqual({ bodyMd: 'Resposta' });
    expect(requests[3]?.url).toBe(`${BASE_URL}/api/v1/tickets/${ID}/resolve`);
    expect(requests[3]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(requests[4]?.url).toBe(`${BASE_URL}/api/v1/lessons/${ID}/report-link`);
    expect(await requests[4]?.json()).toEqual({ note: 'Vídeo fora do ar' });
  });
});

describe('chamados da equipe na janela 597', () => {
  it('expõe as quatro operações do admin no verbo do contrato', () => {
    expectTypeOf<AdminPaths['/api/v1/tickets']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/tickets/{id}']['get']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/tickets/{id}']['patch']>().not.toBeNever();
    expectTypeOf<AdminPaths['/api/v1/tickets/{id}/messages']['post']>().not.toBeNever();
    expectTypeOf<AdminPaths>().not.toHaveProperty('/api/v1/tickets/{id}/resolve');
  });

  it('a equipe vê nota interna, responsável, seguidores e o contexto do aluno', () => {
    expectTypeOf<AdminSchemas['TicketMessage']['internal']>().toEqualTypeOf<boolean>();
    expectTypeOf<AdminSchemas['CreateTicketMessage']>().toEqualTypeOf<{
      bodyMd: string;
      internal: boolean;
    }>();
    expectTypeOf<AdminSchemas['Ticket']['assignee']>().toEqualTypeOf<
      AdminSchemas['TicketStaffRef'] | null
    >();
    expectTypeOf<AdminSchemas['TicketDetail']['followers']>().toEqualTypeOf<
      AdminSchemas['TicketStaffRef'][]
    >();
    expectTypeOf<AdminSchemas['TicketDetail']['userContext']['account']>().toEqualTypeOf<
      AdminSchemas['TicketUserAccount'] | null
    >();
    expectTypeOf<AdminSchemas['TicketUserAccount']>().not.toHaveProperty('password');
    expectTypeOf<AdminSchemas['TicketPage']['items']>().toEqualTypeOf<AdminSchemas['Ticket'][]>();
  });

  it('a atualização aceita status, responsável (ou nenhum) e tipo, todos opcionais', () => {
    expectTypeOf<AdminSchemas['UpdateTicket']>().toEqualTypeOf<{
      status?: AdminSchemas['TicketStatus'];
      assigneeId?: string | null;
      kind?: AdminSchemas['TicketKind'];
    }>();
  });

  it('filtra a fila, atualiza por PATCH e responde com nota interna e CSRF', async () => {
    const { fetch, requests } = fakeFetch(() => Response.json({}));
    const api = createAdminClient({ baseUrl: BASE_URL, csrfToken: () => 'tok', fetch });

    await api.GET('/api/v1/tickets', {
      params: { query: { status: 'pending', kind: 'refund', assigneeId: 'none' } },
    });
    await api.PATCH('/api/v1/tickets/{id}', {
      params: { path: { id: ID } },
      body: { status: 'resolved', assigneeId: null },
    });
    await api.POST('/api/v1/tickets/{id}/messages', {
      params: { path: { id: ID } },
      body: { bodyMd: 'Só para a equipe', internal: true },
    });

    expect(requests[0]?.url).toBe(
      `${BASE_URL}/api/v1/tickets?status=pending&kind=refund&assigneeId=none`,
    );
    expect(requests[1]?.method).toBe('PATCH');
    expect(requests[1]?.url).toBe(`${BASE_URL}/api/v1/tickets/${ID}`);
    expect(requests[1]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[1]?.json()).toEqual({ status: 'resolved', assigneeId: null });
    expect(requests[2]?.url).toBe(`${BASE_URL}/api/v1/tickets/${ID}/messages`);
    expect(requests[2]?.headers.get('X-CSRF-Token')).toBe('tok');
    expect(await requests[2]?.json()).toEqual({ bodyMd: 'Só para a equipe', internal: true });
  });
});
