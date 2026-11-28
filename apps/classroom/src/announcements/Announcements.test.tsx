import type { ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ptBR from '../locales/pt-BR.json';
import { expectNoAxeViolations } from '../test/axe';
import { FakeEventSource } from '../test/notifications';
import {
  apiRoutes,
  jsonResponse,
  makeSession,
  problemResponse,
  type RecordedRequest,
  renderApp,
} from '../test/renderApp';
import { announcementLinkTarget } from './queries';

type Announcement = ClassroomSchemas['Announcement'];
type Handlers = Parameters<typeof apiRoutes>[0];

const t = ptBR.announcements;
const uuid = (n: number) => `0193a5b2-7c1e-7d3a-9f4b-${String(n).padStart(12, '0')}`;
const session = makeSession();

const LIST = 'GET /api/v1/announcements';
const UNREAD = 'GET /api/v1/announcements/unread-count';
const SEEN = 'POST /api/v1/announcements/seen';
const SEEN_PATH = '/api/v1/announcements/seen';
const detail = (id: string) => `GET /api/v1/announcements/${id}`;

const announcement = (overrides: Partial<Announcement> = {}): Announcement => ({
  id: uuid(1),
  title: 'Curso novo de SQL',
  bodyHtml: '<p>As aulas começam <strong>segunda</strong>.</p>',
  coverImageId: null,
  linkUrl: null,
  linkLabel: null,
  pinned: false,
  publishedAt: '2026-11-20T12:00:00.000Z',
  unread: false,
  ...overrides,
});

const page = (items: Announcement[], nextCursor: string | null = null) => ({ items, nextCursor });
const seen = () => jsonResponse({ seenAt: '2026-11-28T15:00:00.000Z', unreadCount: 0 });
const sent = (calls: RecordedRequest[], method: string, path: string) =>
  calls.filter((call) => call.method === method && call.path === path);

const menu = () => within(screen.getByRole('navigation', { name: ptBR.shell.menu }));
const menuCount = (count: number) =>
  (count === 1 ? ptBR.menu.newsUnread_one : ptBR.menu.newsUnread_other).replace(
    '{{count}}',
    String(count),
  );
const card = (title: string) => within(screen.getByRole('article', { name: title }));
const findCard = async (title: string) =>
  within(await screen.findByRole('article', { name: title }));

/** Mural com a lista e o contador dados; `seen` zera o contador, como a API. */
function muralRoutes(items: () => Announcement[], unread: number, handlers: Handlers = {}) {
  let count = unread;
  return apiRoutes({
    [LIST]: () => jsonResponse(page(items())),
    [UNREAD]: () => jsonResponse({ unreadCount: count }),
    [SEEN]: () => {
      count = 0;
      return seen();
    },
    ...handlers,
  });
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.reset();
});

describe('novidades sem sessão', () => {
  it.each(['/novidades', `/novidades/${uuid(1)}`])(
    '%s leva ao login e não consulta novidades',
    async (path) => {
      const { router, requests } = renderApp(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/entrar'));
      expect(requests.some((request) => request.startsWith('/api/v1/announcements'))).toBe(false);
    },
  );
});

describe('/novidades: mural', () => {
  const pinned = announcement({
    id: uuid(2),
    title: 'Regras da comunidade',
    pinned: true,
    publishedAt: '2026-10-01T12:00:00.000Z',
  });
  const fresh = announcement({
    id: uuid(3),
    title: 'Live de abertura',
    unread: true,
    coverImageId: uuid(50),
    linkUrl: '/calendario',
    linkLabel: 'Ver a agenda',
    publishedAt: '2026-11-27T12:00:00.000Z',
  });
  const old = announcement({ linkUrl: 'https://escola.test/sql', linkLabel: null });

  it('mostra fixadas no topo, capa e links, marca como visto, zera o contador e é acessível', async () => {
    const { calls } = renderApp(
      '/novidades',
      muralRoutes(() => [pinned, fresh, old], 1),
      {
        session,
      },
    );

    expect(await screen.findByRole('heading', { level: 1, name: t.title })).toBeTruthy();
    const list = within(await screen.findByRole('list', { name: t.list }));
    // a ordem é a da API: fixadas primeiro, depois da mais recente para a mais antiga
    expect(
      list.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(['Regras da comunidade', 'Live de abertura', 'Curso novo de SQL']);

    const top = card('Regras da comunidade');
    expect(top.getByText(t.pinned)).toBeTruthy();
    expect(top.queryByText(t.unread)).toBeNull();
    expect(top.getByRole('link', { name: 'Regras da comunidade' }).getAttribute('href')).toBe(
      `/novidades/${uuid(2)}`,
    );
    expect(top.getByText(t.publishedAt.replace('{{date}}', '1 de outubro de 2026'))).toBeTruthy();

    const news = card('Live de abertura');
    expect(news.getByText(t.unread)).toBeTruthy();
    expect(news.queryByText(t.pinned)).toBeNull();
    const cover = news.getByRole('presentation');
    expect(cover.getAttribute('src')).toBe(`/api/v1/images/${uuid(50)}/1600.webp`);
    expect(cover.className).toContain('aspect-[1.91/1]');
    const internal = news.getByRole('link', { name: /^Ver a agenda/ });
    expect(internal.getAttribute('href')).toBe('/calendario');
    expect(internal.getAttribute('target')).toBeNull();

    const external = card('Curso novo de SQL').getByRole('link', {
      name: new RegExp(`^${t.link}`),
    });
    expect(external.getAttribute('href')).toBe('https://escola.test/sql');
    expect(external.getAttribute('target')).toBe('_blank');
    expect(external.getAttribute('rel')).toBe('noopener noreferrer');
    expect(external.textContent).toContain(ptBR.common.newTab);

    // abrir o mural marca como visto: POST sem corpo, com CSRF, depois da lista
    await waitFor(() => expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(1));
    const post = sent(calls, 'POST', SEEN_PATH)[0];
    expect(post?.body).toBeUndefined();
    expect(post?.csrf).toBe(session.csrfToken);
    const order = calls.map((call) => `${call.method} ${call.path}`);
    expect(order.indexOf(LIST)).toBeLessThan(order.indexOf(SEEN));
    expect(
      new URLSearchParams(sent(calls, 'GET', '/api/v1/announcements')[0]?.search).get('limit'),
    ).toBe('20');

    // o contador do menu zera, e o que era novo nesta abertura continua marcado
    await waitFor(() =>
      expect(menu().getByRole('link', { name: ptBR.menu.items.news })).toBeTruthy(),
    );
    expect(menu().queryByRole('link', { name: menuCount(1) })).toBeNull();
    expect(card('Live de abertura').getByText(t.unread)).toBeTruthy();
    expect(sent(calls, 'GET', '/api/v1/announcements')).toHaveLength(1);
    await expectNoAxeViolations();
  });

  it('recém-cadastrado não vê como novas as novidades anteriores ao cadastro', async () => {
    const { calls } = renderApp(
      '/novidades',
      muralRoutes(() => [pinned, old], 0),
      { session },
    );
    await findCard('Curso novo de SQL');
    expect(screen.queryByText(t.unread)).toBeNull();
    expect(menu().getByRole('link', { name: ptBR.menu.items.news })).toBeTruthy();
    await waitFor(() => expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(1));
  });

  it('mural vazio: quem está fora de todos os públicos não vê nada', async () => {
    renderApp(
      '/novidades',
      muralRoutes(() => [], 0),
      { session },
    );
    expect(await screen.findByText(t.emptyTitle)).toBeTruthy();
    expect(screen.queryByRole('list', { name: t.list })).toBeNull();
  });

  it('"carregar mais" pede a página seguinte pelo cursor', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      '/novidades',
      apiRoutes({
        [LIST]: (request) =>
          new URL(request.url).searchParams.get('cursor') === 'pagina-2'
            ? jsonResponse(page([old]))
            : jsonResponse(page([fresh], 'pagina-2')),
        [UNREAD]: () => jsonResponse({ unreadCount: 0 }),
        [SEEN]: seen,
      }),
      { session },
    );
    await findCard('Live de abertura');
    await user.click(screen.getByRole('button', { name: t.more }));
    await findCard('Curso novo de SQL');
    expect(screen.queryByRole('button', { name: t.more })).toBeNull();
    expect(sent(calls, 'GET', '/api/v1/announcements')).toHaveLength(2);
    expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(1);
  });

  it('falha ao carregar mostra o erro com "tentar de novo" e não marca como visto', async () => {
    const user = userEvent.setup();
    let fail = true;
    const { calls } = renderApp(
      '/novidades',
      muralRoutes(() => [old], 0, {
        [LIST]: () =>
          fail ? problemResponse(503, 'database_unavailable') : jsonResponse(page([old])),
      }),
      { session },
    );
    expect(await screen.findByText(t.errorTitle)).toBeTruthy();
    expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(0);
    fail = false;
    await user.click(screen.getByRole('button', { name: ptBR.common.retry }));
    await findCard('Curso novo de SQL');
    await waitFor(() => expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(1));
  });
});

describe('contador de novidades no menu', () => {
  const published = (unreadCount: number) =>
    act(() =>
      FakeEventSource.latest.emit('announcement.published', {
        announcementId: uuid(9),
        unreadCount,
      }),
    );

  it('mostra as não lidas e muda com announcement.published, sem nova consulta', async () => {
    const { calls } = renderApp(
      '/',
      apiRoutes({ [UNREAD]: () => jsonResponse({ unreadCount: 1 }) }),
      {
        session,
      },
    );
    const link = await menu().findByRole('link', { name: menuCount(1) });
    expect(link.getAttribute('href')).toBe('/novidades');
    expect(FakeEventSource.instances).toHaveLength(1);

    act(() => FakeEventSource.latest.open());
    published(3);
    await waitFor(() => expect(menu().getByRole('link', { name: menuCount(3) })).toBeTruthy());
    expect(sent(calls, 'GET', '/api/v1/announcements/unread-count')).toHaveLength(1);

    // depois de cair e voltar, o número vem da API
    act(() => FakeEventSource.latest.fail());
    act(() => FakeEventSource.latest.open());
    await waitFor(() =>
      expect(sent(calls, 'GET', '/api/v1/announcements/unread-count')).toHaveLength(2),
    );
    await waitFor(() => expect(menu().getByRole('link', { name: menuCount(1) })).toBeTruthy());
  });

  it('visitante não consulta o contador', async () => {
    const { requests } = renderApp('/');
    expect(await menu().findByRole('link', { name: ptBR.menu.items.news })).toBeTruthy();
    expect(requests.some((request) => request.startsWith('/api/v1/announcements'))).toBe(false);
  });

  it('novidade que chega com o mural aberto entra na lista e já conta como vista', async () => {
    const first = announcement();
    const arrived = announcement({ id: uuid(9), title: 'Aviso de manutenção', unread: true });
    let items = [first];
    const { calls } = renderApp(
      '/novidades',
      muralRoutes(() => items, 0),
      { session },
    );
    await findCard('Curso novo de SQL');
    await waitFor(() => expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(1));

    items = [arrived, first];
    act(() => FakeEventSource.latest.open());
    published(1);
    expect((await findCard('Aviso de manutenção')).getByText(t.unread)).toBeTruthy();
    await waitFor(() => expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(2));
    await waitFor(() =>
      expect(menu().getByRole('link', { name: ptBR.menu.items.news })).toBeTruthy(),
    );
  });
});

describe('/novidades/:id', () => {
  const id = uuid(1);
  const open = (shown: Announcement, handlers: Handlers = {}) =>
    renderApp(
      `/novidades/${id}`,
      apiRoutes({
        [detail(id)]: () => jsonResponse(shown),
        [UNREAD]: () => jsonResponse({ unreadCount: 2 }),
        ...handlers,
      }),
      { session },
    );

  it('mostra título, data, capa, corpo e link, sem marcar como lida, e é acessível', async () => {
    const { calls } = open(
      announcement({
        coverImageId: uuid(50),
        linkUrl: 'https://escola.test/sql',
        linkLabel: 'Conhecer o curso',
        unread: true,
      }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Curso novo de SQL' }),
    ).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('segunda').tagName).toBe('STRONG');
    expect(
      main.getByText(t.publishedAt.replace('{{date}}', '20 de novembro de 2026')),
    ).toBeTruthy();
    const cover = main.getByRole('presentation');
    expect(cover.getAttribute('src')).toBe(`/api/v1/images/${uuid(50)}/1600.webp`);
    expect(cover.className).toContain('aspect-[1.91/1]');
    const link = main.getByRole('link', { name: /^Conhecer o curso/ });
    expect(link.getAttribute('href')).toBe('https://escola.test/sql');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(main.getByRole('link', { name: t.back }).getAttribute('href')).toBe('/novidades');

    // ler uma novidade não mexe no contador
    expect(await menu().findByRole('link', { name: menuCount(2) })).toBeTruthy();
    expect(sent(calls, 'POST', SEEN_PATH)).toHaveLength(0);
    await expectNoAxeViolations();
  });

  it('conteúdo perigoso fica inerte', async () => {
    open(
      announcement({
        bodyHtml:
          '<p onclick="alert(1)">Texto seguro</p><script>window.__xss = 1</script>' +
          '<img src="x" onerror="alert(1)"><a href="javascript:alert(1)">Link inativo</a>' +
          '<iframe src="https://mal.test"></iframe>',
        linkUrl: 'javascript:alert(1)',
        linkLabel: 'Clique aqui',
      }),
    );
    const text = await screen.findByText('Texto seguro');
    const main = screen.getByRole('main');
    expect(text.getAttribute('onclick')).toBeNull();
    expect(main.querySelector('script, iframe, [onerror], [onclick]')).toBeNull();
    expect(main.innerHTML).not.toContain('javascript:');
    expect((window as { __xss?: number }).__xss).toBeUndefined();
    expect(within(main).queryByRole('link', { name: /Clique aqui/ })).toBeNull();
    expect(within(main).queryByRole('link', { name: /Link inativo/ })).toBeNull();
  });

  it('fora do público, não publicada ou inexistente (404): "não encontrada", sem conteúdo', async () => {
    open(announcement(), { [detail(id)]: () => problemResponse(404, 'not_found') });
    expect(await screen.findByText(t.detail.missingTitle)).toBeTruthy();
    expect(screen.getByText(t.detail.missingText)).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Curso novo de SQL' })).toBeNull();
    expect(screen.getByRole('link', { name: t.back })).toBeTruthy();
  });

  it('falha ao carregar mostra o erro com "tentar de novo"', async () => {
    const user = userEvent.setup();
    let fail = true;
    open(announcement(), {
      [detail(id)]: () =>
        fail ? problemResponse(503, 'database_unavailable') : jsonResponse(announcement()),
    });
    expect(await screen.findByText(t.detail.errorTitle)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: ptBR.common.retry }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Curso novo de SQL' }),
    ).toBeTruthy();
  });
});

describe('link de destino', () => {
  it('aceita rota interna e URL https; recusa o resto', () => {
    expect(announcementLinkTarget('/cursos/sql')).toEqual({ href: '/cursos/sql', external: false });
    expect(announcementLinkTarget('https://escola.test/a')).toEqual({
      href: 'https://escola.test/a',
      external: true,
    });
    for (const raw of [
      null,
      '',
      'http://escola.test',
      'javascript:alert(1)',
      '//mal.test',
      '/\\mal.test',
      'mailto:a@b.test',
      '#topo',
      'data:text/html,oi',
    ]) {
      expect(announcementLinkTarget(raw)).toBeNull();
    }
  });
});
