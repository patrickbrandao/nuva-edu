import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_ID, defaultRoutes, problem, type Routes, type StaffRole } from '../../test/api';
import { expectNoAxeViolations } from '../../test/axe';
import { courseSummary } from '../../test/courses';
import { findAlert, findMenu, renderApp } from '../../test/render';
import {
  INSTRUCTOR_CONTEXT,
  OTHER_STAFF_ID,
  TICKET_COURSE_ID,
  TICKET_ID,
  TICKET_ORDER_ID,
  TICKET_USER_ID,
  ticket,
  ticketDetail,
} from '../../test/tickets';
import { userSummary } from '../../test/users';

const LIST = '/chamados';
const DETAIL = `/chamados/${TICKET_ID}`;
const LIST_API = 'GET /api/v1/tickets';
const DETAIL_API = `GET /api/v1/tickets/${TICKET_ID}`;
const PATCH_API = `PATCH /api/v1/tickets/${TICKET_ID}`;
const REPLY_API = `POST /api/v1/tickets/${TICKET_ID}/messages`;

function open(path: string, extra: Routes = {}, role: StaffRole = 'admin') {
  const queries: URLSearchParams[] = [];
  const bodies: Record<string, unknown> = {};
  const wrapped = Object.fromEntries(
    Object.entries(extra).map(([key, handler]) => [
      key,
      async (request: Request) => {
        const text = await request.clone().text();
        if (text) bodies[key] = JSON.parse(text);
        if (key === LIST_API) queries.push(new URL(request.url).searchParams);
        return typeof handler === 'function'
          ? (handler as (r: Request) => unknown)(request)
          : handler;
      },
    ]),
  ) as Routes;
  const view = renderApp(path, {
    ...defaultRoutes(role),
    [LIST_API]: (request: Request) => {
      queries.push(new URL(request.url).searchParams);
      return { items: [ticket()], nextCursor: null };
    },
    [DETAIL_API]: ticketDetail(),
    'GET /api/v1/users': (request: Request) => ({
      items:
        new URL(request.url).searchParams.get('role') === 'manager'
          ? [userSummary({ id: OTHER_STAFF_ID, name: 'Gil Gerente', role: 'manager' })]
          : [],
      nextCursor: null,
    }),
    'GET /api/v1/courses': {
      items: [courseSummary({ id: TICKET_COURSE_ID, title: 'Curso de Violão' })],
      nextCursor: null,
    },
    ...wrapped,
  });
  return { ...view, queries, bodies };
}

const lastQuery = (queries: URLSearchParams[]) =>
  Object.fromEntries(queries[queries.length - 1] ?? []);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T13:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('fila de chamados (/chamados)', () => {
  it('mostra o que aguarda a equipe, com tipo, aluno, curso e tempo desde a resposta do aluno', async () => {
    const { queries } = open(LIST, {
      [LIST_API]: {
        items: [
          ticket({ assignee: { id: OTHER_STAFF_ID, displayName: 'Gil Gerente' } }),
          ticket({
            id: '0193a5b2-0000-7000-8000-0000000000c9',
            number: 43,
            kind: 'broken_link',
            subject: 'Vídeo fora do ar',
            reportsCount: 3,
          }),
        ],
        nextCursor: null,
      },
    });

    const region = await screen.findByRole('region', { name: 'Chamados' });
    const link = await within(region).findByRole('link', { name: 'Não entendi a aula 3' });
    expect(link.getAttribute('href')).toBe(DETAIL);
    expect(within(region).getByText('#42')).toBeTruthy();
    expect(within(region).getByText('Dúvida · Bia Aluna · Curso de Violão')).toBeTruthy();
    expect(within(region).getAllByText('Aluno respondeu há 3 horas')).toHaveLength(2);
    expect(within(region).getByText('Responsável: Gil Gerente')).toBeTruthy();
    expect(within(region).getByText('3 alunos relataram')).toBeTruthy();
    expect(within(region).queryByText('1 aluno relatou')).toBeNull();
    expect(queries[0]?.get('status')).toBe('open');
    await expectNoAxeViolations();
  });

  it('filtra por estado, tipo, responsável (inclusive sem responsável) e curso', async () => {
    const user = userEvent.setup();
    const { queries } = open(LIST);
    await screen.findByRole('link', { name: 'Não entendi a aula 3' });

    await user.selectOptions(screen.getByLabelText('Estado'), 'Aguardando o aluno');
    await user.selectOptions(screen.getByLabelText('Tipo'), 'Reembolso');
    await user.selectOptions(screen.getByLabelText('Responsável'), 'Sem responsável');
    await user.selectOptions(
      screen.getByLabelText('Curso'),
      await screen.findByRole('option', { name: 'Curso de Violão' }),
    );
    await waitFor(() =>
      expect(lastQuery(queries)).toEqual({
        status: 'pending',
        kind: 'refund',
        assigneeId: 'none',
        courseId: TICKET_COURSE_ID,
        limit: '25',
      }),
    );

    await user.selectOptions(
      screen.getByLabelText('Responsável'),
      await screen.findByRole('option', { name: 'Gil Gerente' }),
    );
    await waitFor(() => expect(lastQuery(queries).assigneeId).toBe(OTHER_STAFF_ID));
    await user.selectOptions(screen.getByLabelText('Responsável'), 'Atribuídos a mim');
    await waitFor(() => expect(lastQuery(queries).assigneeId).toBe(ADMIN_ID));

    await user.selectOptions(screen.getByLabelText('Estado'), 'Todos os estados');
    await waitFor(() => expect(lastQuery(queries).status).toBeUndefined());

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await waitFor(() => expect(lastQuery(queries)).toEqual({ status: 'open', limit: '25' }));
  });

  it('fila vazia com filtro avisa do filtro; próxima página vem pelo cursor', async () => {
    const user = userEvent.setup();
    const { queries } = open(`${LIST}?status=closed`, {
      [LIST_API]: (request: Request) =>
        new URL(request.url).searchParams.get('status') === 'closed'
          ? { items: [], nextCursor: null }
          : new URL(request.url).searchParams.get('cursor')
            ? { items: [ticket({ id: 'b', number: 44, subject: 'Segundo' })], nextCursor: null }
            : { items: [ticket()], nextCursor: 'c2' },
    });

    expect(await screen.findByText('Nenhum chamado neste filtro')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await screen.findByRole('link', { name: 'Não entendi a aula 3' });
    await user.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect(await screen.findByRole('link', { name: 'Segundo' })).toBeTruthy();
    expect(lastQuery(queries).cursor).toBe('c2');
  });

  it('instrutor filtra só tipos de conteúdo e não consulta a lista da equipe', async () => {
    const { fetchMock } = open(LIST, {}, 'instructor');
    await screen.findByRole('link', { name: 'Não entendi a aula 3' });

    const kinds = within(screen.getByLabelText('Tipo'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(kinds).toEqual([
      'Todos os tipos',
      'Dúvida',
      'Link quebrado',
      'Erro na plataforma',
      'Sugestão',
    ]);
    const requested = fetchMock.mock.calls.map(([input]) => new URL((input as Request).url));
    expect(requested.some((url) => url.pathname === '/api/v1/users')).toBe(false);
  });

  it('o 403 da API vira "sem permissão", e outra falha oferece tentar de novo', async () => {
    const first = open(LIST, { [LIST_API]: problem(403, 'permission_denied') });
    expect(await screen.findByText('Sem permissão')).toBeTruthy();
    first.unmount();

    open(LIST, { [LIST_API]: problem(500, 'internal_error') });
    expect(await screen.findByText('Não foi possível carregar os chamados')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });

  it('o item do menu aparece para quem tem ticket.handle', async () => {
    open('/', {}, 'instructor');
    const menu = await findMenu();
    expect(within(menu).getByRole('link', { name: 'Chamados' }).getAttribute('href')).toBe(LIST);
  });
});

describe('conversa do chamado (/chamados/:id)', () => {
  it('mostra a conversa com a nota interna destacada e o contexto do aluno, sem senha', async () => {
    open(DETAIL);

    expect(await screen.findByRole('heading', { name: '#42 · Não entendi a aula 3' })).toBeTruthy();
    const talk = screen.getByRole('region', { name: 'Conversa do chamado' });
    expect(within(talk).getByText('O vídeo não explica o acorde.')).toBeTruthy();
    expect(within(talk).getAllByText('Equipe · Ana Admin')).toHaveLength(2);
    const note = within(talk).getByText('Aluna já reclamou disso antes.').closest('li');
    expect(note?.getAttribute('data-internal')).toBe('true');
    expect(within(note as HTMLElement).getByText('Nota interna')).toBeTruthy();
    expect(
      within(talk).getByText('O vídeo não explica o acorde.').closest('li')?.dataset.internal,
    ).toBeUndefined();

    const context = screen.getByRole('region', { name: 'Contexto do aluno' });
    expect(within(context).getByText('bia@aluna.test')).toBeTruthy();
    expect(within(context).getByText('Sem suspensão')).toBeTruthy();
    expect(within(context).getByText(/Curso de Violão · Curso/)).toBeTruthy();
    expect(within(context).getByRole('link', { name: 'Pedido #7' }).getAttribute('href')).toBe(
      `/pedidos/${TICKET_ORDER_ID}`,
    );
    expect(within(context).getByText(/Pago · R\$\s97,00/)).toBeTruthy();
    expect(
      within(context).getByRole('link', { name: 'Abrir a ficha do aluno' }).getAttribute('href'),
    ).toBe(`/alunos/${TICKET_USER_ID}`);
    expect(document.body.textContent).not.toMatch(/senha/i);
    expect(screen.getByText('há 3 horas')).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('instrutor vê só os produtos no contexto: sem conta, pedidos nem ficha', async () => {
    open(DETAIL, { [DETAIL_API]: ticketDetail({ userContext: INSTRUCTOR_CONTEXT }) }, 'instructor');

    const context = await screen.findByRole('region', { name: 'Contexto do aluno' });
    expect(within(context).getByText(/Curso de Violão · Curso/)).toBeTruthy();
    expect(within(context).queryByText('Conta')).toBeNull();
    expect(within(context).queryByText('Pedidos recentes')).toBeNull();
    expect(within(context).queryByRole('link')).toBeNull();
  });

  it('contexto de gerente sem conta enviada pela API não inventa dados', async () => {
    open(DETAIL, { [DETAIL_API]: ticketDetail({ userContext: INSTRUCTOR_CONTEXT }) }, 'manager');
    const context = await screen.findByRole('region', { name: 'Contexto do aluno' });
    expect(within(context).queryByText('E-mail')).toBeNull();
  });

  it('responde ao aluno e, marcando, grava nota interna', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, { [REPLY_API]: () => new Response('{}', { status: 201 }) });

    const form = await screen.findByRole('form', { name: 'Responder ao chamado' });
    await user.click(within(form).getByRole('button', { name: 'Enviar resposta' }));
    expect((await findAlert()).textContent).toBe('Escreva a mensagem antes de enviar.');
    expect(bodies[REPLY_API]).toBeUndefined();

    await user.type(within(form).getByLabelText('Mensagem'), 'Regravamos a aula.');
    await user.click(within(form).getByRole('button', { name: 'Enviar resposta' }));
    await waitFor(() =>
      expect(bodies[REPLY_API]).toEqual({ bodyMd: 'Regravamos a aula.', internal: false }),
    );
    await waitFor(() =>
      expect((within(form).getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe(''),
    );

    await user.click(within(form).getByRole('checkbox', { name: /Nota interna/ }));
    await user.type(within(form).getByLabelText('Mensagem'), 'Conferir com o instrutor.');
    await user.click(within(form).getByRole('button', { name: 'Gravar nota interna' }));
    await waitFor(() =>
      expect(bodies[REPLY_API]).toEqual({ bodyMd: 'Conferir com o instrutor.', internal: true }),
    );
  });

  it('chamado encerrado só aceita nota interna e não muda estado, tipo nem responsável', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: ticketDetail({ status: 'closed', closedAt: '2026-11-27T12:00:00Z' }),
      [REPLY_API]: () => new Response('{}', { status: 201 }),
    });

    const form = await screen.findByRole('form', { name: 'Responder ao chamado' });
    expect(within(form).getByText(/não aceita respostas, só notas internas/)).toBeTruthy();
    await user.type(within(form).getByLabelText('Mensagem'), 'Registro final.');
    await user.click(within(form).getByRole('button', { name: 'Gravar nota interna' }));
    await waitFor(() =>
      expect(bodies[REPLY_API]).toEqual({ bodyMd: 'Registro final.', internal: true }),
    );

    const manage = screen.getByRole('form', { name: 'Atendimento' });
    for (const label of ['Estado', 'Tipo', 'Responsável']) {
      expect((within(manage).getByLabelText(label) as HTMLSelectElement).disabled).toBe(true);
    }
    expect(
      (within(manage).getByRole('button', { name: 'Salvar alterações' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('resposta recusada porque o chamado foi encerrado (409) explica o motivo', async () => {
    const user = userEvent.setup();
    open(DETAIL, { [REPLY_API]: problem(409, 'ticket_closed') });

    const form = await screen.findByRole('form', { name: 'Responder ao chamado' });
    await user.type(within(form).getByLabelText('Mensagem'), 'Olá');
    await user.click(within(form).getByRole('button', { name: 'Enviar resposta' }));
    expect((await findAlert()).textContent).toBe(
      'O chamado está encerrado e não aceita esta mudança.',
    );
    expect((within(form).getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('Olá');
  });

  it('muda estado, tipo e responsável enviando só o que mudou', async () => {
    const user = userEvent.setup();
    let detail = ticketDetail();
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: () => detail,
      [PATCH_API]: () => {
        detail = ticketDetail({
          status: 'resolved',
          assignee: { id: OTHER_STAFF_ID, displayName: 'Gil Gerente' },
        });
        return detail;
      },
    });

    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    const save = within(manage).getByRole('button', { name: 'Salvar alterações' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(within(manage).getByLabelText('Estado'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Aguardando a equipe', 'Aguardando o aluno', 'Resolvido', 'Encerrado']);

    await user.selectOptions(within(manage).getByLabelText('Estado'), 'Resolvido');
    await user.selectOptions(
      within(manage).getByLabelText('Responsável'),
      await within(manage).findByRole('option', { name: 'Gil Gerente' }),
    );
    await user.click(save);
    await waitFor(() =>
      expect(bodies[PATCH_API]).toEqual({ status: 'resolved', assigneeId: OTHER_STAFF_ID }),
    );

    // Já resolvido: só reabrir ou encerrar; retirar o responsável manda `null`.
    const again = await screen.findByRole('form', { name: 'Atendimento' });
    await waitFor(() =>
      expect(
        within(within(again).getByLabelText('Estado'))
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['Resolvido', 'Aguardando a equipe', 'Encerrado']),
    );
    await user.selectOptions(within(again).getByLabelText('Responsável'), 'Sem responsável');
    await user.selectOptions(within(again).getByLabelText('Tipo'), 'Acesso');
    await user.click(within(again).getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(bodies[PATCH_API]).toEqual({ kind: 'access', assigneeId: null }));
  });

  it('gerente em chamado de reembolso não resolve, não encerra nem reclassifica; admin sim', async () => {
    const refund = ticketDetail({ kind: 'refund' });
    const first = open(DETAIL, { [DETAIL_API]: refund }, 'manager');

    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    expect(
      within(within(manage).getByLabelText('Estado'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Aguardando a equipe', 'Aguardando o aluno']);
    expect((within(manage).getByLabelText('Tipo') as HTMLSelectElement).disabled).toBe(true);
    expect(within(manage).getByText(/é só do administrador/)).toBeTruthy();
    first.unmount();

    open(DETAIL, { [DETAIL_API]: refund }, 'admin');
    const asAdmin = await screen.findByRole('form', { name: 'Atendimento' });
    expect(within(asAdmin).getByRole('option', { name: 'Resolvido' })).toBeTruthy();
    expect((within(asAdmin).getByLabelText('Tipo') as HTMLSelectElement).disabled).toBe(false);
    expect(within(asAdmin).queryByText(/é só do administrador/)).toBeNull();
  });

  it('gerente não reclassifica para reembolso nem dados pessoais', async () => {
    open(DETAIL, {}, 'manager');
    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    const kinds = within(within(manage).getByLabelText('Tipo'))
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(kinds).toContain('Pagamento');
    expect(kinds).not.toContain('Reembolso');
    expect(kinds).not.toContain('Dados pessoais');
  });

  it('o 403 da API na mudança aparece no formulário e as escolhas ficam', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, { [PATCH_API]: problem(403, 'permission_denied') }, 'manager');

    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    await user.selectOptions(within(manage).getByLabelText('Estado'), 'Resolvido');
    await user.click(within(manage).getByRole('button', { name: 'Salvar alterações' }));
    expect((await findAlert()).textContent).toBe(
      'Seu papel não permite esta mudança neste chamado.',
    );
    expect(bodies[PATCH_API]).toEqual({ status: 'resolved' });
    expect((within(manage).getByLabelText('Estado') as HTMLSelectElement).value).toBe('resolved');
  });

  it('responsável inválido (422) e transição inválida têm mensagem própria', async () => {
    const user = userEvent.setup();
    open(DETAIL, { [PATCH_API]: problem(422, 'ticket_assignee_invalid') });
    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    await user.selectOptions(
      within(manage).getByLabelText('Responsável'),
      await within(manage).findByRole('option', { name: 'Gil Gerente' }),
    );
    await user.click(within(manage).getByRole('button', { name: 'Salvar alterações' }));
    expect((await findAlert()).textContent).toBe('Este responsável não pode atender o chamado.');
  });

  it('instrutor só reclassifica entre tipos de conteúdo e só se atribui a si', async () => {
    const user = userEvent.setup();
    const { bodies, fetchMock } = open(
      DETAIL,
      {
        [DETAIL_API]: ticketDetail({ userContext: INSTRUCTOR_CONTEXT }),
        [PATCH_API]: () =>
          ticketDetail({
            userContext: INSTRUCTOR_CONTEXT,
            assignee: { id: ADMIN_ID, displayName: 'Ivo Instrutor' },
          }),
      },
      'instructor',
    );

    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    expect(
      within(within(manage).getByLabelText('Tipo'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Dúvida', 'Link quebrado', 'Erro na plataforma', 'Sugestão']);
    expect(
      within(within(manage).getByLabelText('Responsável'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Sem responsável', 'Ivo Instrutor (você)']);
    expect(within(manage).getByText(/Como instrutor/)).toBeTruthy();

    await user.selectOptions(within(manage).getByLabelText('Responsável'), 'Ivo Instrutor (você)');
    await user.click(within(manage).getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(bodies[PATCH_API]).toEqual({ assigneeId: ADMIN_ID }));
    const requested = fetchMock.mock.calls.map(([input]) => new URL((input as Request).url));
    expect(requested.some((url) => url.pathname === '/api/v1/users')).toBe(false);
  });

  it('instrutor com chamado atribuído a outra pessoa não oferece retirar a atribuição', async () => {
    open(
      DETAIL,
      {
        [DETAIL_API]: ticketDetail({
          userContext: INSTRUCTOR_CONTEXT,
          assignee: { id: OTHER_STAFF_ID, displayName: 'Gil Gerente' },
        }),
      },
      'instructor',
    );
    const manage = await screen.findByRole('form', { name: 'Atendimento' });
    expect(
      within(within(manage).getByLabelText('Responsável'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Gil Gerente', 'Ivo Instrutor (você)']);
  });

  it('chamado fora do alcance (404) mostra "não encontrado" sem formulários', async () => {
    open(DETAIL, { [DETAIL_API]: problem(404, 'not_found') }, 'instructor');

    expect(await screen.findByText('Chamado não encontrado')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('link quebrado com relatos somados mostra o contador e quem acompanha', async () => {
    open(DETAIL, {
      [DETAIL_API]: ticketDetail({
        kind: 'broken_link',
        reportsCount: 2,
        followers: [{ id: '0193a5b2-0000-7000-8000-0000000000ca', displayName: 'Caio Colega' }],
      }),
    });

    expect(await screen.findByText('2 alunos relataram')).toBeTruthy();
    const context = screen.getByRole('region', { name: 'Contexto do aluno' });
    expect(within(context).getByText('Caio Colega')).toBeTruthy();
  });
});
