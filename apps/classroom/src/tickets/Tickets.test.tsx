import type { ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ptBR from '../locales/pt-BR.json';
import { expectNoAxeViolations } from '../test/axe';
import { fakeLearning, LESSON_1, lessonUrl } from '../test/learning';
import {
  apiRoutes,
  findAlert,
  inMain,
  jsonResponse,
  makeSession,
  problemResponse,
  type RecordedRequest,
  renderApp,
} from '../test/renderApp';
import { ORDERS_URL, orderPage, orderSummary } from '../test/sales';
import { MY_EBOOKS } from '../test/shelf';

type Ticket = ClassroomSchemas['MyTicket'];
type Detail = ClassroomSchemas['MyTicketDetail'];
type Message = ClassroomSchemas['TicketMessage'];
type Handlers = Parameters<typeof apiRoutes>[0];

const t = ptBR.tickets;
const uuid = (n: number) => `0193a5b2-7c1e-7d3a-9f4b-${String(n).padStart(12, '0')}`;
const session = makeSession();
const date = '2026-11-27T22:00:00.000Z';
const ticketId = uuid(1);
const LIST = 'GET /api/v1/tickets';
const OPEN = 'POST /api/v1/tickets';
const detailUrl = (id = ticketId) => `/api/v1/tickets/${id}`;

const ticket = (overrides: Partial<Ticket> = {}): Ticket => ({
  id: ticketId,
  number: 42,
  kind: 'access',
  subject: 'Não consigo abrir a aula 3',
  status: 'open',
  orderId: null,
  courseId: null,
  lessonId: null,
  ebookId: null,
  reportsCount: 1,
  lastUserMessageAt: date,
  resolvedAt: null,
  closedAt: null,
  createdAt: date,
  updatedAt: date,
  relation: 'owner',
  ...overrides,
});

const message = (overrides: Partial<Message> = {}): Message => ({
  id: uuid(100),
  author: { id: session.user.id, displayName: 'Ana Souza' },
  fromStaff: false,
  bodyMd: 'A aula 3 não carrega.',
  bodyHtml: '<p>A aula 3 não carrega.</p>',
  createdAt: date,
  ...overrides,
});

const staffReply = message({
  id: uuid(101),
  author: { id: uuid(90), displayName: 'Bruno Lima' },
  fromStaff: true,
  bodyMd: 'Pode tentar de novo?',
  bodyHtml: '<p>Pode <strong>tentar</strong> de novo?</p>',
});

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  ...ticket(),
  messages: [message(), staffReply],
  ...overrides,
});

const page = (items: Ticket[], nextCursor: string | null = null) => ({ items, nextCursor });
const sent = (calls: RecordedRequest[], method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path);
const ticketRoutes = (shown: () => Detail, handlers: Handlers = {}) =>
  apiRoutes({ [`GET ${detailUrl()}`]: () => jsonResponse(shown()), ...handlers });

describe('suporte sem sessão (inclusive suspensão full)', () => {
  it.each(['/suporte', '/suporte/novo', `/suporte/${ticketId}`])(
    '%s leva ao login e não consulta chamados',
    async (path) => {
      const { router, requests } = renderApp(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
      expect(router.state.location.search).toBe(`?destino=${encodeURIComponent(path)}`);
      expect(requests.some((request) => request.startsWith('/api/v1/tickets'))).toBe(false);
    },
  );

  it('sessão que cai no meio da resposta (401) leva ao login, sem link especial', async () => {
    const user = userEvent.setup();
    const { router } = renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() => detail(), {
        [`POST ${detailUrl()}/messages`]: () => problemResponse(401, 'unauthenticated'),
      }),
      { session },
    );
    await user.type(await screen.findByLabelText(t.detail.message), 'Ainda não funciona.');
    await user.click(screen.getByRole('button', { name: t.detail.send }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
  });
});

describe('/suporte', () => {
  it('lista os chamados, marca os acompanhados e filtra por estado', async () => {
    const user = userEvent.setup();
    const followed = ticket({
      id: uuid(2),
      number: 37,
      kind: 'broken_link',
      subject: 'Link quebrado: Boas-vindas',
      status: 'pending',
      reportsCount: 3,
      relation: 'follower',
    });
    const { calls } = renderApp(
      '/suporte',
      apiRoutes({
        [LIST]: (request) =>
          jsonResponse(
            new URL(request.url).searchParams.get('status') === 'pending'
              ? page([followed])
              : page([ticket(), followed]),
          ),
      }),
      { session },
    );

    expect(await screen.findByRole('heading', { level: 1, name: t.title })).toBeTruthy();
    const list = within(await screen.findByRole('region', { name: t.list }));
    const link = await list.findByRole('link', { name: 'Não consigo abrir a aula 3' });
    expect(link.getAttribute('href')).toBe(`/suporte/${ticketId}`);
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    expect(list.getByText('nº 42')).toBeTruthy();
    expect(list.getByText(t.statuses.open)).toBeTruthy();
    expect(list.getByText(`${t.kinds.broken_link} · ${t.following}`)).toBeTruthy();
    expect(list.getByText('3 alunos relataram')).toBeTruthy();
    expect(inMain().getByRole('link', { name: t.open }).getAttribute('href')).toBe('/suporte/novo');
    await expectNoAxeViolations();

    await user.selectOptions(screen.getByRole('combobox', { name: t.filter }), 'pending');
    await waitFor(() =>
      expect(
        sent(calls, 'GET', '/api/v1/tickets').some(({ search }) =>
          search.includes('status=pending'),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Não consigo abrir a aula 3' })).toBeNull(),
    );
    expect(screen.getByRole('link', { name: 'Link quebrado: Boas-vindas' })).toBeTruthy();
  });

  it('sem chamados mostra o vazio; falha mostra o erro com nova tentativa', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderApp(
      '/suporte',
      apiRoutes({
        [LIST]: () =>
          fail ? problemResponse(503, 'database_unavailable') : jsonResponse(page([])),
      }),
      { session },
    );
    expect(await screen.findByText(t.errorTitle)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: ptBR.common.retry }));
    expect(await screen.findByText(t.emptyTitle)).toBeTruthy();
  });

  it('carrega a página seguinte pelo cursor', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      '/suporte',
      apiRoutes({
        [LIST]: (request) =>
          new URL(request.url).searchParams.get('cursor') === 'c2'
            ? jsonResponse(page([ticket({ id: uuid(3), number: 7, subject: 'Chamado antigo' })]))
            : jsonResponse(page([ticket()], 'c2')),
      }),
      { session },
    );
    await user.click(await screen.findByRole('button', { name: t.more }));
    expect(await screen.findByRole('link', { name: 'Chamado antigo' })).toBeTruthy();
    expect(sent(calls, 'GET', '/api/v1/tickets').at(-1)?.search).toContain('cursor=c2');
  });
});

describe('/suporte/novo', () => {
  const order = orderSummary({ status: 'paid' });

  it('valida, abre o chamado com tipo e pedido e leva à conversa', async () => {
    const user = userEvent.setup();
    const created = detail({ kind: 'refund', subject: 'Quero o reembolso', orderId: order.id });
    const { calls, router } = renderApp(
      '/suporte/novo',
      ticketRoutes(() => created, {
        [ORDERS_URL]: () => jsonResponse(orderPage([order])),
        [OPEN]: () => jsonResponse(created, 201),
      }),
      { session },
    );

    const form = within(await screen.findByRole('form', { name: t.new.form }));
    await expectNoAxeViolations();
    await user.click(form.getByRole('button', { name: t.new.submit }));
    expect((await findAlert()).textContent).toContain('O assunto precisa ter de 5 a 150');
    expect(sent(calls, 'POST', '/api/v1/tickets')).toHaveLength(0);

    await user.selectOptions(form.getByRole('combobox', { name: t.new.kind }), 'refund');
    await user.type(form.getByLabelText(t.new.subject), 'Quero o reembolso');
    await user.type(form.getByLabelText(new RegExp(t.new.body)), 'Comprei por **engano**.');
    await user.selectOptions(form.getByRole('combobox', { name: t.new.context }), 'order');
    await user.click(form.getByRole('button', { name: t.new.submit }));
    expect((await findAlert()).textContent).toBe(t.new.invalidContext);

    await user.selectOptions(await form.findByRole('combobox', { name: t.new.order }), order.id);
    await user.click(form.getByRole('button', { name: t.new.submit }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/suporte/${ticketId}`));
    const [post] = sent(calls, 'POST', '/api/v1/tickets');
    expect(post?.body).toEqual({
      kind: 'refund',
      subject: 'Quero o reembolso',
      bodyMd: 'Comprei por **engano**.',
      orderId: order.id,
    });
    expect(post?.csrf).toBe(session.csrfToken);
    expect(
      await screen.findByRole('heading', { level: 1, name: /Quero o reembolso/ }),
    ).toBeTruthy();
  });

  it('vínculo por endereço: aula, curso e ebook', async () => {
    const user = userEvent.setup();
    const { calls, unmount } = renderApp(
      `/suporte/novo?aula=${LESSON_1}&tipo=access`,
      apiRoutes({ ...fakeLearning().handlers, [OPEN]: () => jsonResponse(detail(), 201) }),
      { session },
    );
    const form = within(await screen.findByRole('form', { name: t.new.form }));
    expect(await form.findByText(/Boas-vindas ao curso · React do zero/)).toBeTruthy();
    await user.type(form.getByLabelText(t.new.subject), 'Aula sem vídeo');
    await user.type(form.getByLabelText(new RegExp(t.new.body)), 'Não carrega.');
    await user.click(form.getByRole('button', { name: t.new.submit }));
    await waitFor(() => expect(sent(calls, 'POST', '/api/v1/tickets')).toHaveLength(1));
    expect(sent(calls, 'POST', '/api/v1/tickets')[0]?.body).toEqual({
      kind: 'access',
      subject: 'Aula sem vídeo',
      bodyMd: 'Não carrega.',
      lessonId: LESSON_1,
    });
    unmount();

    const ebook = MY_EBOOKS.items[0] as (typeof MY_EBOOKS.items)[number];
    const second = renderApp(
      `/suporte/novo?ebook=${ebook.id}`,
      apiRoutes({
        'GET /api/v1/me/ebooks': () => jsonResponse(MY_EBOOKS),
        [OPEN]: () => jsonResponse(detail(), 201),
      }),
      { session },
    );
    const again = within(await screen.findByRole('form', { name: t.new.form }));
    const select = (await again.findByRole('combobox', { name: t.new.ebook })) as HTMLSelectElement;
    expect(select.value).toBe(ebook.id);
    await user.type(again.getByLabelText(t.new.subject), 'Arquivo errado');
    await user.type(again.getByLabelText(new RegExp(t.new.body)), 'O PDF é de outro livro.');
    await user.click(again.getByRole('button', { name: t.new.submit }));
    await waitFor(() => expect(sent(second.calls, 'POST', '/api/v1/tickets')).toHaveLength(1));
    expect(sent(second.calls, 'POST', '/api/v1/tickets')[0]?.body).toMatchObject({
      kind: 'question',
      ebookId: ebook.id,
    });
  });

  it('sexto chamado do dia (429) diz quanto esperar; vínculo recusado (422) explica', async () => {
    const user = userEvent.setup();
    let response = () =>
      problemResponse(429, 'rate_limited', { headers: { 'Retry-After': '1800' } });
    renderApp('/suporte/novo', apiRoutes({ [OPEN]: () => response() }), { session });
    const form = within(await screen.findByRole('form', { name: t.new.form }));
    await user.type(form.getByLabelText(t.new.subject), 'Mais uma dúvida');
    await user.type(form.getByLabelText(new RegExp(t.new.body)), 'Texto.');
    await user.click(form.getByRole('button', { name: t.new.submit }));
    expect((await findAlert()).textContent).toBe(
      t.errors.rateLimitedFor.replace('{{time}}', '30 minutos'),
    );

    response = () => problemResponse(422, 'ticket_link_invalid');
    await user.click(form.getByRole('button', { name: t.new.submit }));
    await waitFor(async () => expect((await findAlert()).textContent).toBe(t.errors.link));
  });
});

describe('/suporte/:id', () => {
  it('mostra a conversa saneada, responde e marca como resolvido', async () => {
    const user = userEvent.setup();
    let shown = detail({
      status: 'pending',
      messages: [
        message({ bodyHtml: '<p>A aula 3 não carrega.</p><script>alert(1)</script>' }),
        staffReply,
      ],
    });
    const { calls } = renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() => shown, {
        [`POST ${detailUrl()}/messages`]: async (request) => {
          const { bodyMd } = (await request.json()) as { bodyMd: string };
          const created = message({ id: uuid(102), bodyMd, bodyHtml: `<p>${bodyMd}</p>` });
          shown = { ...shown, status: 'open', messages: [...shown.messages, created] };
          return jsonResponse(created, 201);
        },
        [`POST ${detailUrl()}/resolve`]: () => {
          shown = { ...shown, status: 'resolved', resolvedAt: date };
          return jsonResponse(shown);
        },
      }),
      { session },
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: /Não consigo abrir a aula 3/ }),
    ).toBeTruthy();
    expect(inMain().getByText('Chamado nº 42')).toBeTruthy();
    expect(inMain().getByText(t.statuses.pending)).toBeTruthy();
    expect(inMain().getByText(t.detail.pendingNote)).toBeTruthy();
    const talk = within(screen.getByRole('region', { name: t.detail.conversation }));
    expect(talk.getAllByRole('listitem')).toHaveLength(2);
    expect(talk.getByText('Equipe · Bruno Lima')).toBeTruthy();
    expect(talk.getByText('tentar').tagName).toBe('STRONG');
    expect(document.querySelector('main script')).toBeNull();
    expect(screen.queryByText(/alert\(1\)/)).toBeNull();
    await expectNoAxeViolations();

    // resposta vazia não sai
    await user.click(screen.getByRole('button', { name: t.detail.send }));
    expect((await findAlert()).textContent).toBe(t.detail.emptyMessage);

    await user.type(screen.getByLabelText(t.detail.message), 'Tentei e continua igual.');
    await user.click(screen.getByRole('button', { name: t.detail.send }));
    expect(await talk.findByText('Tentei e continua igual.')).toBeTruthy();
    const [reply] = sent(calls, 'POST', `${detailUrl()}/messages`);
    expect(reply?.body).toEqual({ bodyMd: 'Tentei e continua igual.' });
    expect(reply?.csrf).toBe(session.csrfToken);
    expect((screen.getByLabelText(t.detail.message) as HTMLTextAreaElement).value).toBe('');
    expect(await screen.findByText(t.statuses.open)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: t.detail.resolve }));
    expect(await screen.findByText(t.detail.resolvedNote)).toBeTruthy();
    expect(sent(calls, 'POST', `${detailUrl()}/resolve`)).toHaveLength(1);
    expect(sent(calls, 'POST', `${detailUrl()}/resolve`)[0]?.body).toBeUndefined();
    // resolvido ainda aceita resposta (reabre), mas não oferece "resolver" de novo
    expect(screen.queryByRole('button', { name: t.detail.resolve })).toBeNull();
    expect(screen.getByRole('button', { name: t.detail.send })).toBeTruthy();
  });

  it('409 ticket_closed avisa e a tela passa a mostrar o chamado encerrado', async () => {
    const user = userEvent.setup();
    let shown = detail();
    renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() => shown, {
        [`POST ${detailUrl()}/messages`]: () => {
          shown = { ...shown, status: 'closed', closedAt: date };
          return problemResponse(409, 'ticket_closed');
        },
      }),
      { session },
    );
    await user.type(await screen.findByLabelText(t.detail.message), 'Alguém aí?');
    await user.click(screen.getByRole('button', { name: t.detail.send }));

    expect(await screen.findByText(t.detail.closedNote.replace('{{number}}', '42'))).toBeTruthy();
    expect(screen.queryByRole('form', { name: t.detail.reply })).toBeNull();
    expect(screen.queryByRole('button', { name: t.detail.resolve })).toBeNull();
    expect(inMain().getByRole('link', { name: t.open }).getAttribute('href')).toBe('/suporte/novo');
  });

  it('409 ao resolver e 429 ao responder mostram a mensagem certa', async () => {
    const user = userEvent.setup();
    renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() => detail(), {
        [`POST ${detailUrl()}/messages`]: () =>
          problemResponse(429, 'rate_limited', { headers: { 'Retry-After': '40' } }),
        [`POST ${detailUrl()}/resolve`]: () => problemResponse(409, 'ticket_closed'),
      }),
      { session },
    );
    await user.type(await screen.findByLabelText(t.detail.message), 'Mais uma.');
    await user.click(screen.getByRole('button', { name: t.detail.send }));
    expect((await findAlert()).textContent).toBe(
      t.errors.rateLimitedFor.replace('{{time}}', '40 segundos'),
    );
    // o texto não se perde no erro
    expect((screen.getByLabelText(t.detail.message) as HTMLTextAreaElement).value).toBe(
      'Mais uma.',
    );

    await user.click(screen.getByRole('button', { name: t.detail.resolve }));
    expect((await findAlert()).textContent).toBe(t.errors.closed);
  });

  it('quem só acompanha um link quebrado lê o estado e não responde nem resolve', async () => {
    renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() =>
        detail({
          kind: 'broken_link',
          relation: 'follower',
          reportsCount: 2,
          orderId: uuid(31),
          messages: [],
        }),
      ),
      { session },
    );
    expect(await screen.findByText(t.detail.followerNote)).toBeTruthy();
    expect(inMain().getByText('2 alunos relataram')).toBeTruthy();
    expect(inMain().getByText(t.detail.noMessages)).toBeTruthy();
    expect(screen.queryByRole('form', { name: t.detail.reply })).toBeNull();
    expect(screen.queryByRole('button', { name: t.detail.resolve })).toBeNull();
    expect(screen.queryByRole('link', { name: t.detail.order })).toBeNull();
    await expectNoAxeViolations();
  });

  it('403 de quem só acompanha (estado velho na tela) explica o motivo', async () => {
    const user = userEvent.setup();
    renderApp(
      `/suporte/${ticketId}`,
      ticketRoutes(() => detail(), {
        [`POST ${detailUrl()}/messages`]: () => problemResponse(403, 'permission_denied'),
      }),
      { session },
    );
    await user.type(await screen.findByLabelText(t.detail.message), 'Oi.');
    await user.click(screen.getByRole('button', { name: t.detail.send }));
    expect((await findAlert()).textContent).toBe(t.errors.follower);
  });

  it('chamado de terceiros ou inexistente (404) mostra "não encontrado"', async () => {
    renderApp(
      `/suporte/${ticketId}`,
      apiRoutes({ [`GET ${detailUrl()}`]: () => problemResponse(404, 'not_found') }),
      { session },
    );
    expect(await screen.findByText(t.detail.notFoundTitle)).toBeTruthy();
    expect(screen.queryByRole('form', { name: t.detail.reply })).toBeNull();
  });
});

describe('Reportar problema', () => {
  const lessonReport = `POST /api/v1/lessons/${LESSON_1}/report-link`;
  const broken = (overrides: Partial<Ticket> = {}) =>
    ticket({ kind: 'broken_link', subject: 'Link quebrado', lessonId: LESSON_1, ...overrides });
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: t.report.button }));
    return within(await screen.findByRole('dialog', { name: t.report.title }));
  };

  it('na aula: 201 abre o chamado já preenchido e oferece vê-lo', async () => {
    const user = userEvent.setup();
    const { calls, router } = renderApp(
      lessonUrl(LESSON_1),
      apiRoutes({
        ...fakeLearning().handlers,
        [lessonReport]: () => jsonResponse({ ticket: broken(), merged: false }, 201),
        [`GET ${detailUrl()}`]: () => jsonResponse(detail({ kind: 'broken_link' })),
      }),
      { session },
    );
    const dialog = await openDialog(user);
    expect(dialog.getByText('React do zero')).toBeTruthy();
    expect(dialog.getByText('Boas-vindas ao curso')).toBeTruthy();
    expect(dialog.getByText('https://cdn.exemplo.test/aulas/boas-vindas.mp4')).toBeTruthy();
    await expectNoAxeViolations();

    await user.type(dialog.getByLabelText(t.report.note), 'O vídeo não carrega.');
    await user.click(dialog.getByRole('button', { name: t.report.submit }));

    expect(await screen.findByText(t.report.created.replace('{{number}}', '42'))).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: t.report.title })).toBeNull();
    const [report] = sent(calls, 'POST', `/api/v1/lessons/${LESSON_1}/report-link`);
    expect(report?.body).toEqual({ note: 'O vídeo não carrega.' });
    expect(report?.csrf).toBe(session.csrfToken);

    await user.click(screen.getByRole('button', { name: t.report.view }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/suporte/${ticketId}`));
  });

  it('na aula: 200 merged soma o relato e mostra o contador', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      lessonUrl(LESSON_1),
      apiRoutes({
        ...fakeLearning().handlers,
        [lessonReport]: () =>
          jsonResponse({ ticket: broken({ reportsCount: 2, relation: 'follower' }), merged: true }),
      }),
      { session },
    );
    const dialog = await openDialog(user);
    await user.click(dialog.getByRole('button', { name: t.report.submit }));
    expect(
      await screen.findByText(
        'Seu relato foi somado ao chamado nº 42: 2 alunos relataram este problema.',
      ),
    ).toBeTruthy();
    // sem observação, o corpo vai vazio
    expect(sent(calls, 'POST', `/api/v1/lessons/${LESSON_1}/report-link`)[0]?.body).toEqual({});
  });

  it('na aula: 429 diz quanto esperar e 403 explica a falta de acesso, sem fechar o diálogo', async () => {
    const user = userEvent.setup();
    let response = () =>
      problemResponse(429, 'rate_limited', { headers: { 'Retry-After': '3600' } });
    renderApp(
      lessonUrl(LESSON_1),
      apiRoutes({ ...fakeLearning().handlers, [lessonReport]: () => response() }),
      { session },
    );
    const dialog = await openDialog(user);
    await user.click(dialog.getByRole('button', { name: t.report.submit }));
    expect((await dialog.findByRole('alert')).textContent).toBe(
      t.errors.rateLimitedFor.replace('{{time}}', '60 minutos'),
    );

    response = () => problemResponse(403, 'access_denied', { reason: 'expired' });
    await user.click(dialog.getByRole('button', { name: t.report.submit }));
    await waitFor(() => expect(dialog.getByRole('alert').textContent).toBe(t.errors.accessDenied));
    expect(screen.getByRole('dialog', { name: t.report.title })).toBeTruthy();
  });

  it('na aula: há um link para abrir um chamado sobre ela', async () => {
    renderApp(lessonUrl(LESSON_1), apiRoutes(fakeLearning().handlers), { session });
    const link = await screen.findByRole('link', { name: t.report.openTicket });
    expect(link.getAttribute('href')).toBe(`/suporte/novo?aula=${LESSON_1}`);
  });

  it('no ebook: cada ebook tem o seu botão e o relato vai para o ebook certo', async () => {
    const user = userEvent.setup();
    const ebook = MY_EBOOKS.items[0] as (typeof MY_EBOOKS.items)[number];
    const { calls } = renderApp(
      '/meus-ebooks',
      apiRoutes({
        'GET /api/v1/me/ebooks': () => jsonResponse(MY_EBOOKS),
        [`POST /api/v1/ebooks/${ebook.id}/report-link`]: () =>
          jsonResponse(
            { ticket: ticket({ kind: 'broken_link', ebookId: ebook.id }), merged: false },
            201,
          ),
      }),
      { session },
    );
    await user.click(
      await screen.findByRole('button', {
        name: t.report.buttonOf.replace('{{title}}', ebook.title),
      }),
    );
    const dialog = within(await screen.findByRole('dialog', { name: t.report.title }));
    expect(dialog.getByText(ebook.title)).toBeTruthy();
    // o ebook não tem aula nem link para mostrar: nada de texto fictício no lugar
    expect(dialog.queryByText(t.report.content)).toBeNull();
    expect(dialog.queryByText(t.report.link)).toBeNull();
    await user.click(dialog.getByRole('button', { name: t.report.submit }));
    expect(await screen.findByText(t.report.created.replace('{{number}}', '42'))).toBeTruthy();
    expect(sent(calls, 'POST', `/api/v1/ebooks/${ebook.id}/report-link`)).toHaveLength(1);
  });
});
