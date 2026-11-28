import type { ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { formatCivilDate } from '@nuva-edu/ui';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ptBR from '../locales/pt-BR.json';
import { expectNoAxeViolations } from '../test/axe';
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
import { CLOCK_TICK_MS, useServerNow } from './queries';

const zone = vi.hoisted(() => ({ value: 'America/Sao_Paulo' }));
vi.mock('./timeZone', () => ({ browserTimeZone: () => zone.value }));

type Summary = ClassroomSchemas['EventSummary'];
type View = ClassroomSchemas['EventView'];
type Recording = ClassroomSchemas['EventRecording'];
type Handlers = Parameters<typeof apiRoutes>[0];

const t = ptBR.events;
const uuid = (n: number) => `0193a5b2-7c1e-7d3a-9f4b-${String(n).padStart(12, '0')}`;
const session = makeSession();
const MINUTE = 60_000;
/** Sábado, 28 de novembro de 2026, 12:00 em São Paulo. */
const NOW = Date.parse('2026-11-28T15:00:00.000Z');
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const STREAM_URL = 'https://meet.exemplo.test/sala-secreta-613';

const AGENDA = 'GET /api/v1/events';
const LIVE = 'GET /api/v1/events/live';
const RECORDINGS = 'GET /api/v1/events/recordings';
const eventId = uuid(1);
const detailUrl = (id = eventId) => `/api/v1/events/${id}`;
const joinUrl = (id = eventId) => `/api/v1/events/${id}/join`;

const summary = (overrides: Partial<Summary> = {}): Summary => ({
  id: eventId,
  title: 'Live de React',
  descriptionHtml: '<p>Tire dúvidas <strong>ao vivo</strong>.</p>',
  kind: 'live',
  startsAt: at(20),
  endsAt: at(80),
  status: 'upcoming',
  audience: 'all',
  canJoin: true,
  courseId: null,
  seriesId: null,
  coverImageId: null,
  hasRecording: false,
  ...overrides,
});

const view = (overrides: Partial<View> = {}): View => {
  const base = summary(overrides);
  return {
    ...base,
    serverTime: at(0),
    joinOpensAt: new Date(Date.parse(base.startsAt) - 15 * MINUTE).toISOString(),
    products: [],
    recording: null,
    ...overrides,
  };
};

const agenda = (items: Summary[], serverTime = at(0)) => ({ serverTime, items });
const sent = (calls: RecordedRequest[], method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path);
const joinName = (title: string) => t.join.buttonOf.replace('{{title}}', title);
const card = (title: string) =>
  within(screen.getByRole('article', { name: `${t.card.region}: ${title}` }));
const findCard = async (title: string) =>
  within(await screen.findByRole('article', { name: `${t.card.region}: ${title}` }));
const dayName = (day: string, count: number) =>
  (count === 1 ? t.agenda.day_one : count === 0 ? t.agenda.day_zero : t.agenda.day_other)
    .replace('{{date}}', formatCivilDate(day, 'pt-BR'))
    .replace('{{count}}', String(count));
const shortTime = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', {
    timeZone: zone.value,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

/** Adianta o relógio do navegador e avisa a tela como na volta à aba (sem recarregar). */
function advance(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
  act(() => {
    fireEvent(document, new Event('visibilitychange'));
  });
}

beforeEach(() => {
  zone.value = 'America/Sao_Paulo';
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('calendário sem sessão', () => {
  it.each(['/calendario', `/calendario/${eventId}`])(
    '%s leva ao login e não consulta eventos',
    async (path) => {
      const { router, requests } = renderApp(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
      expect(requests.some((request) => request.startsWith('/api/v1/events'))).toBe(false);
    },
  );
});

describe('/calendario: agenda', () => {
  const exclusive = summary({
    id: uuid(2),
    title: 'Oficina de SQL',
    kind: 'workshop',
    startsAt: '2026-11-30T22:00:00.000Z',
    endsAt: '2026-11-30T23:30:00.000Z',
    audience: 'product',
    canJoin: false,
  });
  const canceled = summary({
    id: uuid(3),
    title: 'Encontro cancelado',
    kind: 'meeting',
    startsAt: '2026-11-29T22:00:00.000Z',
    endsAt: '2026-11-29T23:00:00.000Z',
    status: 'canceled',
  });

  it('mostra o mês, os eventos com status e bloqueio, filtra por dia e é acessível', async () => {
    const user = userEvent.setup();
    const live = summary({ startsAt: at(10), endsAt: at(70) });
    const { calls } = renderApp(
      '/calendario',
      apiRoutes({ [AGENDA]: () => jsonResponse(agenda([live, canceled, exclusive])) }),
      { session },
    );

    expect(await screen.findByRole('heading', { level: 1, name: t.title })).toBeTruthy();
    const open = await findCard('Live de React');
    // dentro da janela de 15 minutos: ainda "em breve", mas já com o botão de entrar
    expect(open.getByText(t.statuses.upcoming)).toBeTruthy();
    expect(open.getByRole('button', { name: joinName('Live de React') })).toBeTruthy();
    expect(open.getByRole('link', { name: 'Live de React' }).getAttribute('href')).toBe(
      `/calendario/${eventId}`,
    );

    const blocked = card('Oficina de SQL');
    expect(blocked.getByText(t.blocked.title)).toBeTruthy();
    expect(blocked.queryByRole('button', { name: joinName('Oficina de SQL') })).toBeNull();
    expect(blocked.getByRole('link', { name: t.blocked.how }).getAttribute('href')).toBe(
      `/calendario/${uuid(2)}`,
    );

    const off = card('Encontro cancelado');
    expect(off.getByText(t.statuses.canceled)).toBeTruthy();
    expect(off.queryByRole('button')).toBeNull();
    expect(off.queryByText(t.blocked.title)).toBeNull();

    // o pedido cobre o mês com um dia de folga de cada lado
    const query = new URLSearchParams(sent(calls, 'GET', '/api/v1/events')[0]?.search);
    expect(query.get('from')).toBe('2026-10-31T00:00:00.000Z');
    expect(query.get('to')).toBe('2026-12-02T00:00:00.000Z');

    const today = screen.getByRole('button', { name: dayName('2026-11-28', 1) });
    expect(today.getAttribute('aria-current')).toBe('date');
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: dayName('2026-11-30', 1) }));
    const list = within(screen.getByRole('list', { name: t.agenda.list }));
    expect(list.getAllByRole('article')).toHaveLength(1);
    expect(list.getByRole('article', { name: `${t.card.region}: Oficina de SQL` })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: dayName('2026-11-27', 0) }));
    expect(screen.getByText(t.agenda.emptyDayTitle)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t.agenda.showMonth }));
    expect(
      within(screen.getByRole('list', { name: t.agenda.list })).getAllByRole('article'),
    ).toHaveLength(3);
    expect(sent(calls, 'GET', '/api/v1/events')).toHaveLength(1);
  });

  it('o status muda de "em breve" para "ao vivo" e "encerrado" sem recarregar', async () => {
    const { calls } = renderApp(
      '/calendario',
      apiRoutes({ [AGENDA]: () => jsonResponse(agenda([summary()])) }),
      { session },
    );
    const event = await findCard('Live de React');
    const button = () => event.queryByRole('button', { name: joinName('Live de React') });
    expect(event.getByText(t.statuses.upcoming)).toBeTruthy();
    expect(button()).toBeNull(); // faltam 20 minutos: a janela ainda não abriu

    advance(6); // faltam 14 minutos
    expect(event.getByText(t.statuses.upcoming)).toBeTruthy();
    expect(button()).toBeTruthy();

    advance(15);
    expect(event.getByText(t.statuses.live)).toBeTruthy();
    expect(button()).toBeTruthy();

    advance(60);
    expect(event.getByText(t.statuses.past)).toBeTruthy();
    expect(button()).toBeNull();
    expect(sent(calls, 'GET', '/api/v1/events')).toHaveLength(1);
  });

  it('a janela segue a hora do servidor, não a do navegador', async () => {
    // relógio do navegador duas horas atrasado; o servidor diz que faltam 10 minutos
    vi.setSystemTime(NOW - 120 * MINUTE);
    renderApp(
      '/calendario?mes=2026-11',
      apiRoutes({
        [AGENDA]: () => jsonResponse(agenda([summary({ startsAt: at(10), endsAt: at(70) })])),
      }),
      { session },
    );
    const event = await findCard('Live de React');
    expect(event.getByRole('button', { name: joinName('Live de React') })).toBeTruthy();
    expect(screen.getByRole('button', { name: dayName('2026-11-28', 1) })).toBeTruthy();
  });

  it('o dia do evento é o do fuso de quem vê', async () => {
    // 30 de novembro, 23:30 em São Paulo; 1º de dezembro, 11:30 em Tóquio
    const late = summary({
      title: 'Encontro noturno',
      startsAt: '2026-12-01T02:30:00.000Z',
      endsAt: '2026-12-01T03:30:00.000Z',
    });
    const routes = () => apiRoutes({ [AGENDA]: () => jsonResponse(agenda([late])) });
    const first = renderApp('/calendario?mes=2026-11', routes(), { session });
    expect(await screen.findByRole('button', { name: dayName('2026-11-30', 1) })).toBeTruthy();
    expect((await findCard('Encontro noturno')).getByText(/23:30/)).toBeTruthy();
    first.unmount();

    zone.value = 'Asia/Tokyo';
    renderApp('/calendario?mes=2026-11', routes(), { session });
    expect(await screen.findByText(t.agenda.emptyMonthTitle)).toBeTruthy();
    expect(screen.getByRole('button', { name: dayName('2026-11-30', 0) })).toBeTruthy();
    expect(screen.getByText(t.timeZone.replace('{{zone}}', 'Asia/Tokyo'))).toBeTruthy();
  });

  it('trocar de mês consulta o período novo', async () => {
    const user = userEvent.setup();
    const { calls, router } = renderApp(
      '/calendario',
      apiRoutes({ [AGENDA]: () => jsonResponse(agenda([])) }),
      { session },
    );
    await screen.findByText(t.agenda.emptyMonthTitle);
    await user.click(screen.getByRole('button', { name: t.agenda.nextMonth }));
    await waitFor(() => expect(sent(calls, 'GET', '/api/v1/events')).toHaveLength(2));
    const query = new URLSearchParams(sent(calls, 'GET', '/api/v1/events')[1]?.search);
    expect(query.get('from')).toBe('2026-11-30T00:00:00.000Z');
    expect(query.get('to')).toBe('2027-01-02T00:00:00.000Z');
    expect(router.state.location.search).toBe('?mes=2026-12');
  });

  it('falha ao carregar mostra o erro com "tentar de novo"', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderApp(
      '/calendario',
      apiRoutes({
        [AGENDA]: () =>
          fail ? problemResponse(503, 'database_unavailable') : jsonResponse(agenda([summary()])),
      }),
      { session },
    );
    expect(await screen.findByText(t.agenda.errorTitle)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: ptBR.common.retry }));
    expect(await findCard('Live de React')).toBeTruthy();
  });
});

describe('entrar na transmissão', () => {
  const inWindow = () => view({ startsAt: at(10), endsAt: at(70) });
  const detailRoutes = (shown: () => View, handlers: Handlers = {}) =>
    apiRoutes({ [`GET ${detailUrl()}`]: () => jsonResponse(shown()), ...handlers });

  it('na janela, pede o link ao servidor, abre a transmissão e não guarda o link', async () => {
    const user = userEvent.setup();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { calls, queryClient } = renderApp(
      `/calendario/${eventId}`,
      detailRoutes(inWindow, {
        [`GET ${joinUrl()}`]: () => jsonResponse({ streamUrl: STREAM_URL, endsAt: at(70) }),
      }),
      { session },
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Live de React' })).toBeTruthy();
    expect(screen.getByText('ao vivo').tagName).toBe('STRONG');
    expect(document.body.innerHTML).not.toContain(STREAM_URL);
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: joinName('Live de React') }));
    await waitFor(() =>
      expect(opened).toHaveBeenCalledWith(STREAM_URL, '_blank', 'noopener,noreferrer'),
    );
    const link = await screen.findByRole('link', { name: new RegExp(`^${t.join.open}`) });
    expect(link.getAttribute('href')).toBe(STREAM_URL);
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(sent(calls, 'GET', joinUrl())).toHaveLength(1);

    // o link não entra no cache de consultas nem no armazenamento do navegador
    const cached = JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
      queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.data),
      { ...localStorage },
      { ...sessionStorage },
    ]);
    expect(cached).not.toContain(STREAM_URL);
    await expectNoAxeViolations();

    // quando o evento termina, o botão e o link somem
    advance(71);
    expect(screen.queryByRole('link', { name: new RegExp(`^${t.join.open}`) })).toBeNull();
    expect(screen.queryByRole('button', { name: joinName('Live de React') })).toBeNull();
    expect(screen.getByText(t.join.ended)).toBeTruthy();
  });

  it('antes da janela não há botão: a tela diz quando a entrada abre', async () => {
    const { calls } = renderApp(
      `/calendario/${eventId}`,
      detailRoutes(() => view()),
      {
        session,
      },
    );
    expect(
      await screen.findByText(t.join.opensAt.replace('{{time}}', shortTime(at(5)))),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: joinName('Live de React') })).toBeNull();

    advance(5);
    expect(screen.getByRole('button', { name: joinName('Live de React') })).toBeTruthy();
    expect(sent(calls, 'GET', joinUrl())).toHaveLength(0);
  });

  it.each([
    [
      '409 event_not_open, com o horário de abertura',
      () => problemResponse(409, 'event_not_open', { opensAt: at(3) }),
      () => t.errors.notOpenAt.replace('{{time}}', shortTime(at(3))),
    ],
    ['409 event_ended', () => problemResponse(409, 'event_ended'), () => t.errors.ended],
    [
      '409 event_link_unavailable',
      () => problemResponse(409, 'event_link_unavailable'),
      () => t.errors.linkUnavailable,
    ],
    [
      '403 event_forbidden',
      () => problemResponse(403, 'event_forbidden'),
      () => t.errors.forbidden,
    ],
    ['404 (cancelado)', () => problemResponse(404, 'not_found'), () => t.errors.missing],
  ])('%s vira aviso, não abre nada e consulta o evento de novo', async (_name, response, text) => {
    const user = userEvent.setup();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { calls } = renderApp(
      `/calendario/${eventId}`,
      detailRoutes(inWindow, { [`GET ${joinUrl()}`]: response }),
      { session },
    );
    await user.click(await screen.findByRole('button', { name: joinName('Live de React') }));
    expect((await findAlert()).textContent).toBe(text());
    expect(opened).not.toHaveBeenCalled();
    await waitFor(() => expect(sent(calls, 'GET', detailUrl())).toHaveLength(2));
  });

  it('link que não é https não é aberto', async () => {
    const user = userEvent.setup();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    renderApp(
      `/calendario/${eventId}`,
      detailRoutes(inWindow, {
        [`GET ${joinUrl()}`]: () =>
          jsonResponse({ streamUrl: 'javascript:alert(1)', endsAt: at(70) }),
      }),
      { session },
    );
    await user.click(await screen.findByRole('button', { name: joinName('Live de React') }));
    expect((await findAlert()).textContent).toBe(t.errors.invalidLink);
    expect(opened).not.toHaveBeenCalled();
  });

  it('sessão que caiu (401) leva ao login', async () => {
    const user = userEvent.setup();
    const { router } = renderApp(
      `/calendario/${eventId}`,
      detailRoutes(inWindow, {
        [`GET ${joinUrl()}`]: () => problemResponse(401, 'unauthenticated'),
      }),
      { session },
    );
    await user.click(await screen.findByRole('button', { name: joinName('Live de React') }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
  });
});

describe('/calendario/:id: acesso', () => {
  const show = (shown: View) =>
    renderApp(
      `/calendario/${eventId}`,
      apiRoutes({ [`GET ${detailUrl()}`]: () => jsonResponse(shown) }),
      { session },
    );

  it('fora do público: bloqueio com os produtos que dão acesso, sem botão nem pedido de link', async () => {
    const { calls } = show(
      view({
        startsAt: at(5),
        endsAt: at(65),
        audience: 'product',
        canJoin: false,
        products: [
          { productType: 'course', productId: uuid(50), title: 'React do zero', slug: 'react' },
          { productType: 'bundle', productId: uuid(51), title: 'Trilha web', slug: 'trilha-web' },
        ],
      }),
    );
    expect(await screen.findByText(t.blocked.title)).toBeTruthy();
    const products = within(screen.getByRole('list', { name: t.blocked.products }));
    expect(products.getByRole('link', { name: 'React do zero' }).getAttribute('href')).toBe(
      '/cursos/react',
    );
    expect(products.getByRole('link', { name: 'Trilha web' }).getAttribute('href')).toBe(
      '/pacotes/trilha-web',
    );
    expect(screen.getByText(t.audiences.product)).toBeTruthy();
    expect(screen.queryByRole('button', { name: joinName('Live de React') })).toBeNull();
    expect(sent(calls, 'GET', joinUrl())).toHaveLength(0);
    await expectNoAxeViolations();
  });

  it('fora do público "alunos ativos": o caminho é a vitrine', async () => {
    show(view({ startsAt: at(5), endsAt: at(65), audience: 'active', canJoin: false }));
    expect(await screen.findByText(t.blocked.title)).toBeTruthy();
    expect(screen.getByRole('link', { name: t.blocked.showcase }).getAttribute('href')).toBe('/');
  });

  it('evento cancelado avisa e não oferece entrada', async () => {
    show(view({ startsAt: at(5), endsAt: at(65), status: 'canceled' }));
    expect(await screen.findByText(t.join.canceled)).toBeTruthy();
    expect(inMain().getByText(t.statuses.canceled)).toBeTruthy();
    expect(screen.queryByRole('button', { name: joinName('Live de React') })).toBeNull();
  });

  it('evento passado com gravação leva à aula', async () => {
    show(
      view({
        startsAt: at(-120),
        endsAt: at(-60),
        status: 'past',
        hasRecording: true,
        recording: {
          lessonId: uuid(70),
          lessonTitle: 'Gravação da live',
          courseId: uuid(71),
          courseTitle: 'React do zero',
          url: `/meus-cursos/react-do-zero/aulas/${uuid(70)}`,
        },
      }),
    );
    const link = await screen.findByRole('link', {
      name: t.detail.recording
        .replace('{{lesson}}', 'Gravação da live')
        .replace('{{course}}', 'React do zero'),
    });
    expect(link.getAttribute('href')).toBe(`/meus-cursos/react-do-zero/aulas/${uuid(70)}`);
    expect(screen.getByText(t.join.ended)).toBeTruthy();
  });

  it('evento inexistente (404) mostra "não encontrado"', async () => {
    renderApp(
      `/calendario/${eventId}`,
      apiRoutes({ [`GET ${detailUrl()}`]: () => problemResponse(404, 'not_found') }),
      { session },
    );
    expect(await screen.findByText(t.detail.missingTitle)).toBeTruthy();
    expect(screen.getByRole('link', { name: t.back }).getAttribute('href')).toBe('/calendario');
  });
});

describe('banner de evento ao vivo', () => {
  const live = summary({ startsAt: at(-10), endsAt: at(50), status: 'live' });

  it.each(['/', '/inicio'])(
    '%s mostra o evento ao vivo, com entrada, e some no fim',
    async (path) => {
      const user = userEvent.setup();
      const opened = vi.spyOn(window, 'open').mockReturnValue(null);
      renderApp(
        path,
        apiRoutes({
          [LIVE]: () => jsonResponse(agenda([live])),
          [`GET ${joinUrl()}`]: () => jsonResponse({ streamUrl: STREAM_URL, endsAt: at(50) }),
        }),
        { session },
      );
      const banner = within(await screen.findByRole('status', { name: t.banner.region }));
      expect(banner.getByText(t.banner.liveTitle)).toBeTruthy();
      expect(banner.getByText('Live de React')).toBeTruthy();
      expect(banner.getByRole('link', { name: t.banner.view }).getAttribute('href')).toBe(
        `/calendario/${eventId}`,
      );
      await user.click(banner.getByRole('button', { name: joinName('Live de React') }));
      await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));

      advance(51);
      expect(screen.queryByRole('status', { name: t.banner.region })).toBeNull();
    },
  );

  it('sem evento ao vivo não há faixa; visitante nem consulta', async () => {
    const empty = renderApp('/', apiRoutes({ [LIVE]: () => jsonResponse(agenda([])) }), {
      session,
    });
    await waitFor(() => expect(empty.requests).toContain('/api/v1/events/live'));
    expect(screen.queryByRole('status', { name: t.banner.region })).toBeNull();
    empty.unmount();

    const visitor = renderApp('/');
    await screen.findByRole('heading', { level: 2, name: ptBR.home.catalog.title });
    expect(visitor.requests).not.toContain('/api/v1/events/live');
  });
});

describe('/calendario: gravações', () => {
  const recording = (n: number, title: string): Recording => ({
    ...summary({
      id: uuid(n),
      title,
      startsAt: at(-3000),
      endsAt: at(-2940),
      status: 'past',
      hasRecording: true,
    }),
    recording: {
      lessonId: uuid(n + 100),
      lessonTitle: `Aula ${title}`,
      courseId: uuid(71),
      courseTitle: 'React do zero',
      url: `/meus-cursos/react-do-zero/aulas/${uuid(n + 100)}`,
    },
  });

  it('lista os eventos passados com a aula da gravação e pagina', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      '/calendario',
      apiRoutes({
        [AGENDA]: () => jsonResponse(agenda([])),
        [RECORDINGS]: (request) =>
          jsonResponse(
            new URL(request.url).searchParams.get('cursor') === 'c2'
              ? { items: [recording(11, 'Hooks')], nextCursor: null }
              : { items: [recording(10, 'Componentes')], nextCursor: 'c2' },
          ),
      }),
      { session },
    );
    await user.click(await screen.findByRole('tab', { name: t.tabs.recordings }));
    const first = await findCard('Componentes');
    expect(first.getByText(t.statuses.past)).toBeTruthy();
    expect(
      first
        .getByRole('link', { name: t.recordings.watch.replace('{{lesson}}', 'Aula Componentes') })
        .getAttribute('href'),
    ).toBe(`/meus-cursos/react-do-zero/aulas/${uuid(110)}`);
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: t.recordings.more }));
    expect(await findCard('Hooks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.recordings.more })).toBeNull();
    expect(sent(calls, 'GET', '/api/v1/events/recordings')).toHaveLength(2);
  });

  it('sem gravações mostra o vazio', async () => {
    renderApp(
      '/calendario?aba=gravacoes',
      apiRoutes({ [RECORDINGS]: () => jsonResponse({ items: [], nextCursor: null }) }),
      { session },
    );
    expect(await screen.findByText(t.recordings.emptyTitle)).toBeTruthy();
  });
});

describe('useServerNow', () => {
  it('anda sozinho, somando a diferença para a hora do servidor', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    const { result, unmount } = renderHook(() => useServerNow(5 * MINUTE));
    expect(result.current).toBe(NOW + 5 * MINUTE);
    act(() => {
      vi.advanceTimersByTime(CLOCK_TICK_MS * 3);
    });
    expect(result.current).toBe(NOW + 5 * MINUTE + CLOCK_TICK_MS * 3);
    expect(CLOCK_TICK_MS).toBeLessThan(MINUTE);
    unmount();
  });
});
