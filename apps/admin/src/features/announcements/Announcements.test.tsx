import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANNOUNCEMENT_COURSE_ID,
  ANNOUNCEMENT_COVER_ID,
  ANNOUNCEMENT_COVER_IMAGE,
  ANNOUNCEMENT_ID,
  adminAnnouncement,
  announcementPage,
  publishedAnnouncement,
} from '../../test/announcements';
import { defaultRoutes, problem, type Routes, type StaffRole } from '../../test/api';
import { expectNoAxeViolations } from '../../test/axe';
import { courseSummary } from '../../test/courses';
import { findMenu, jsonResponse, renderApp } from '../../test/render';

const LIST = '/novidades';
const NEW = '/novidades/nova';
const DETAIL = `/novidades/${ANNOUNCEMENT_ID}`;
const LIST_API = 'GET /api/v1/announcements';
const CREATE_API = 'POST /api/v1/announcements';
const DETAIL_API = `GET /api/v1/announcements/${ANNOUNCEMENT_ID}`;
const PATCH_API = `PATCH /api/v1/announcements/${ANNOUNCEMENT_ID}`;
const DELETE_API = `DELETE /api/v1/announcements/${ANNOUNCEMENT_ID}`;
const PUBLISH_API = `POST /api/v1/announcements/${ANNOUNCEMENT_ID}/publish`;
const UNSCHEDULE_API = `POST /api/v1/announcements/${ANNOUNCEMENT_ID}/unschedule`;
const ARCHIVE_API = `POST /api/v1/announcements/${ANNOUNCEMENT_ID}/archive`;
const IMAGES_API = 'POST /api/v1/images';

const COURSE_PRODUCT = {
  productType: 'course' as const,
  productId: ANNOUNCEMENT_COURSE_ID,
  title: 'Curso de Violão',
  slug: 'curso-de-violao',
};

/** Instante UTC de uma hora digitada no fuso de quem roda o teste (o do "navegador"). */
const utc = (local: string) => new Date(local).toISOString();

function open(path: string, extra: Routes = {}, role: StaffRole = 'admin') {
  const queries: URLSearchParams[] = [];
  const bodies: Record<string, unknown[]> = {};
  const calls: string[] = [];
  const base: Routes = {
    ...defaultRoutes(role),
    [LIST_API]: announcementPage(),
    [DETAIL_API]: adminAnnouncement(),
    'GET /api/v1/courses': {
      items: [courseSummary({ id: ANNOUNCEMENT_COURSE_ID, title: 'Curso de Violão' })],
      nextCursor: null,
    },
    'GET /api/v1/ebooks': { items: [], nextCursor: null },
    'GET /api/v1/bundles': { items: [], nextCursor: null },
    ...extra,
  };
  const wrapped = Object.fromEntries(
    Object.entries(base).map(([key, handler]) => [
      key,
      async (request: Request) => {
        calls.push(key);
        if (key === LIST_API) queries.push(new URL(request.url).searchParams);
        const text = await request.clone().text();
        let body: unknown = null;
        if (text) {
          body = text;
          try {
            body = JSON.parse(text);
          } catch {
            // corpo `multipart/form-data` do envio de imagem: fica como texto
          }
        }
        // As escritas sem corpo (publicar agora, arquivar) também ficam registradas, como `null`.
        if (text || request.method !== 'GET') bodies[key] = [...(bodies[key] ?? []), body];
        if (typeof handler === 'function') return (handler as (r: Request) => unknown)(request);
        return handler instanceof Response ? handler.clone() : handler;
      },
    ]),
  ) as Routes;
  const view = renderApp(path, wrapped);
  return { ...view, queries, bodies, calls };
}

const lastQuery = (queries: URLSearchParams[]) =>
  Object.fromEntries(queries[queries.length - 1] ?? []);

const setValue = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Preenche o mínimo de uma novidade: título e texto. */
async function fillBasics(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Título'), 'Turma nova em janeiro');
  await user.type(screen.getByLabelText('Texto'), 'As inscrições abrem dia 5.');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T13:00:00Z') });
  URL.createObjectURL = () => 'blob:previa';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  vi.useRealTimers();
});

describe('novidades (/novidades)', () => {
  it('lista as novidades com estado, fixação, público e data, sem violações de acessibilidade', async () => {
    open(LIST, {
      [LIST_API]: announcementPage([
        publishedAnnouncement({ pinned: true }),
        adminAnnouncement({
          id: '0193a5b2-0000-7000-8000-0000000000ea',
          title: 'Aula extra de acordes',
          status: 'scheduled',
          publishAt: '2026-12-01T12:00:00Z',
          audience: 'product',
          products: [COURSE_PRODUCT],
        }),
        adminAnnouncement({
          id: '0193a5b2-0000-7000-8000-0000000000eb',
          title: 'Rascunho de aviso',
          audience: 'active',
        }),
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Novidades' });
    const rows = within(region).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const [pinned, scheduled, draft] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(
      within(pinned).getByRole('link', { name: 'Curso novo de violão' }).getAttribute('href'),
    ).toBe(DETAIL);
    expect(within(pinned).getByText('Fixada')).toBeTruthy();
    expect(within(pinned).getByText('Publicada')).toBeTruthy();
    expect(within(pinned).getByText('Todos os cadastrados')).toBeTruthy();
    expect(within(pinned).getByText(/^Publicada em /)).toBeTruthy();
    expect(within(scheduled).getByText('Agendada')).toBeTruthy();
    expect(within(scheduled).getByText('Alunos de 1 produto')).toBeTruthy();
    expect(within(scheduled).getByText(/^Agendada para /)).toBeTruthy();
    expect(within(scheduled).queryByText('Fixada')).toBeNull();
    expect(within(draft).getByText('Rascunho')).toBeTruthy();
    expect(within(draft).getByText('Alunos com acesso ativo')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Nova novidade' }).getAttribute('href')).toBe(NEW);
    await expectNoAxeViolations();
  });

  it('o filtro por estado vai para a API e, sem resultado, oferece limpar', async () => {
    const user = userEvent.setup();
    const { queries } = open(LIST, {
      [LIST_API]: (request: Request) =>
        new URL(request.url).searchParams.get('status') === 'archived'
          ? announcementPage([])
          : announcementPage(),
    });
    await screen.findByRole('link', { name: 'Curso novo de violão' });
    expect(lastQuery(queries)).toEqual({ limit: '25' });

    await user.selectOptions(screen.getByLabelText('Estado'), 'Arquivada');
    expect(await screen.findByText('Nenhuma novidade neste estado')).toBeTruthy();
    expect(lastQuery(queries)).toEqual({ limit: '25', status: 'archived' });

    await user.click(screen.getByRole('button', { name: 'Limpar filtro' }));
    expect(await screen.findByRole('link', { name: 'Curso novo de violão' })).toBeTruthy();
    expect((screen.getByLabelText('Estado') as HTMLSelectElement).value).toBe('');
  });

  it('carrega a página seguinte pelo cursor', async () => {
    const user = userEvent.setup();
    const { queries } = open(LIST, {
      [LIST_API]: (request: Request) =>
        new URL(request.url).searchParams.get('cursor') === 'c2'
          ? announcementPage([
              adminAnnouncement({
                id: '0193a5b2-0000-7000-8000-0000000000ec',
                title: 'Novidade antiga',
              }),
            ])
          : announcementPage([adminAnnouncement()], 'c2'),
    });
    await user.click(await screen.findByRole('button', { name: 'Carregar mais' }));
    expect(await screen.findByRole('link', { name: 'Novidade antiga' })).toBeTruthy();
    expect(lastQuery(queries)).toEqual({ limit: '25', cursor: 'c2' });
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
  });

  it('o menu leva o instrutor às novidades; a lista vazia convida a criar', async () => {
    open(LIST, { [LIST_API]: announcementPage([]) }, 'instructor');
    const menu = await findMenu();
    expect(within(menu).getByRole('link', { name: 'Novidades' }).getAttribute('href')).toBe(LIST);
    expect(await screen.findByText('Nenhuma novidade ainda')).toBeTruthy();
  });

  it('erro ao listar mostra o aviso com nova tentativa', async () => {
    const user = userEvent.setup();
    let fail = true;
    open(LIST, {
      [LIST_API]: () => (fail ? problem(500, 'internal_error') : announcementPage()),
    });
    expect(await screen.findByText('Não foi possível carregar as novidades')).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('link', { name: 'Curso novo de violão' })).toBeTruthy();
  });
});

describe('nova novidade (/novidades/nova)', () => {
  it('cria o rascunho com público por produto, link, capa, fixação e aviso, e abre a tela dele', async () => {
    const user = userEvent.setup();
    const created = adminAnnouncement({ title: 'Turma nova em janeiro' });
    const { bodies } = open(NEW, {
      [CREATE_API]: () => jsonResponse(created, 201),
      [DETAIL_API]: created,
      [IMAGES_API]: () => jsonResponse(ANNOUNCEMENT_COVER_IMAGE, 201),
    });
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(await screen.findByRole('checkbox', { name: 'Curso de Violão' }));
    await user.type(screen.getByLabelText('Link do botão'), '/cursos/curso-de-violao');
    await user.type(screen.getByLabelText('Texto do botão'), 'Ver o curso');
    await user.upload(
      screen.getByTestId('image-picker-input'),
      new File(['capa'], 'capa.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(bodies[IMAGES_API]).toHaveLength(1));
    expect(bodies[IMAGES_API]?.[0]).toMatch(/name="purpose"\r\n\r\ncontent_image\r\n/);
    await user.click(screen.getByRole('checkbox', { name: /Fixar no topo do mural/ }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Avisar o público por notificação ao publicar' }),
    );
    // Publicar é ação da novidade gravada: no rascunho novo ainda não existe.
    expect(screen.queryByRole('button', { name: 'Publicar agora' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Avisar novamente' })).toBeNull();
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(
      await screen.findByText('Rascunho criado. Publique quando estiver pronto.'),
    ).toBeTruthy();
    expect(bodies[CREATE_API]).toEqual([
      {
        title: 'Turma nova em janeiro',
        bodyMd: 'As inscrições abrem dia 5.',
        audience: 'product',
        products: [{ productType: 'course', productId: ANNOUNCEMENT_COURSE_ID }],
        linkUrl: '/cursos/curso-de-violao',
        linkLabel: 'Ver o curso',
        coverImageId: ANNOUNCEMENT_COVER_ID,
        pinned: true,
        notify: true,
      },
    ]);
    expect(await screen.findByRole('button', { name: 'Publicar agora' })).toBeTruthy();
  });

  it('envia sempre `pinned` e `notify`, mesmo desligados, e nenhum produto fora do público por produto', async () => {
    const user = userEvent.setup();
    const { bodies } = open(NEW, { [CREATE_API]: () => jsonResponse(adminAnnouncement(), 201) });
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    await waitFor(() => expect(bodies[CREATE_API]).toHaveLength(1));
    expect(bodies[CREATE_API]?.[0]).toEqual({
      title: 'Turma nova em janeiro',
      bodyMd: 'As inscrições abrem dia 5.',
      audience: 'all',
      linkUrl: null,
      linkLabel: null,
      coverImageId: null,
      pinned: false,
      notify: false,
    });
  });

  it('confere título, texto, link e produtos antes de enviar', async () => {
    const user = userEvent.setup();
    const { bodies } = open(NEW);
    await user.type(await screen.findByLabelText('Título'), 'Oi');
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(await screen.findByText('O título precisa ter de 5 a 150 caracteres.')).toBeTruthy();
    expect(screen.getByLabelText('Título').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Escreva o texto da novidade.')).toBeTruthy();

    await user.type(screen.getByLabelText('Título'), ' pessoal, tudo bem?');
    await user.type(screen.getByLabelText('Texto'), 'Aviso.');
    await user.type(screen.getByLabelText('Link do botão'), 'http://exemplo.test/x');
    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(
      await screen.findByText(
        'Informe uma rota começando com / ou um endereço que comece com https://.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Marque ao menos um produto.')).toBeTruthy();

    await user.clear(screen.getByLabelText('Link do botão'));
    await user.type(screen.getByLabelText('Texto do botão'), 'Saiba mais');
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(await screen.findByText('O texto do botão precisa do link.')).toBeTruthy();
    expect(bodies[CREATE_API]).toBeUndefined();
  });

  it.each([
    ['announcement_title_invalid', 'O título precisa ter de 5 a 150 caracteres.'],
    ['markdown_invalid', 'Escreva o texto da novidade.'],
    [
      'announcement_link_invalid',
      'Informe uma rota começando com / ou um endereço que comece com https://.',
    ],
    [
      'cover_image_invalid',
      'A imagem enviada não serve como capa de novidade. Envie a capa de novo.',
    ],
    [
      'announcement_pinned_limit',
      'Já há 3 novidades fixadas. Solte uma delas antes de fixar esta.',
    ],
  ])('recusa %s da API aparece no campo', async (code, text) => {
    const user = userEvent.setup();
    const { bodies } = open(NEW, { [CREATE_API]: () => problem(422, code) });
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(bodies[CREATE_API]).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Criar rascunho' })).toBeTruthy();
  });

  it('instrutor: só o público por produto, sem fixar; o 403 da API aparece na tela', async () => {
    const user = userEvent.setup();
    const { bodies } = open(
      NEW,
      { [CREATE_API]: () => problem(403, 'permission_denied') },
      'instructor',
    );
    await fillBasics(user);
    const audience = screen.getByLabelText('Público') as HTMLSelectElement;
    expect(audience.value).toBe('product');
    expect(within(audience).getAllByRole('option')).toHaveLength(1);
    expect(
      screen.getByText('Você publica para os alunos dos seus cursos: marque ao menos um.'),
    ).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Fixar no topo do mural/ })).toBeNull();
    // A capa de novidade (`content_image`) também é do instrutor (spec 029).
    expect(screen.getByTestId('image-picker-input')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(await screen.findByText('Marque ao menos um produto.')).toBeTruthy();
    expect(bodies[CREATE_API]).toBeUndefined();

    await user.click(await screen.findByRole('checkbox', { name: 'Curso de Violão' }));
    await user.click(screen.getByRole('button', { name: 'Criar rascunho' }));
    expect(
      await screen.findByText(/Você só publica novidades para os alunos dos seus cursos/),
    ).toBeTruthy();
    expect(bodies[CREATE_API]?.[0]).toMatchObject({
      audience: 'product',
      products: [{ productType: 'course', productId: ANNOUNCEMENT_COURSE_ID }],
      pinned: false,
    });
  });
});

describe('novidade (/novidades/:id)', () => {
  it('rascunho: envia só o campo alterado e pede para salvar antes de publicar', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, {
      [PATCH_API]: () =>
        adminAnnouncement({ title: 'Curso novo de violão!', updatedAt: '2026-11-27T13:00:00Z' }),
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Curso novo de violão' }),
    ).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement;
    const publishNow = screen.getByRole('button', { name: 'Publicar agora' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(publishNow.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Arquivar novidade' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar agendamento' })).toBeNull();
    await expectNoAxeViolations();

    await user.type(screen.getByLabelText('Título'), '!');
    expect(screen.getByText('Salve as alterações antes de publicar ou agendar.')).toBeTruthy();
    expect(publishNow.disabled).toBe(true);
    await user.click(save);
    expect(await screen.findByText('Novidade salva.')).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([{ title: 'Curso novo de violão!' }]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Curso novo de violão!' }),
    ).toBeTruthy();
  });

  it('troca público, link, capa, fixação e aviso num só PATCH', async () => {
    const user = userEvent.setup();
    const saved = adminAnnouncement({
      coverImageId: ANNOUNCEMENT_COVER_ID,
      linkUrl: 'https://escola.test/turma',
      linkLabel: 'Ver a turma',
    });
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: saved,
      [PATCH_API]: () => adminAnnouncement({ ...saved, updatedAt: '2026-11-27T13:00:00Z' }),
    });
    await screen.findByRole('heading', { level: 1, name: 'Curso novo de violão' });
    expect(screen.getByRole('img', { name: 'Capa da novidade' }).getAttribute('src')).toBe(
      `/api/v1/images/${ANNOUNCEMENT_COVER_ID}/1600.webp`,
    );

    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(await screen.findByRole('checkbox', { name: 'Curso de Violão' }));
    await user.clear(screen.getByLabelText('Link do botão'));
    await user.clear(screen.getByLabelText('Texto do botão'));
    await user.click(screen.getByRole('button', { name: 'Remover a capa' }));
    await user.click(screen.getByRole('checkbox', { name: /Fixar no topo do mural/ }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Avisar o público por notificação ao publicar' }),
    );
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Novidade salva.')).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([
      {
        audience: 'product',
        products: [{ productType: 'course', productId: ANNOUNCEMENT_COURSE_ID }],
        linkUrl: null,
        linkLabel: null,
        coverImageId: null,
        pinned: true,
        notify: true,
      },
    ]);
  });

  it('a quarta fixada é recusada (422 announcement_pinned_limit) junto da caixa de fixar', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: publishedAnnouncement(),
      [PATCH_API]: () => problem(422, 'announcement_pinned_limit'),
    });
    const pin = await screen.findByRole('checkbox', { name: /Fixar no topo do mural/ });
    await user.click(pin);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(
      await screen.findByText('Já há 3 novidades fixadas. Solte uma delas antes de fixar esta.'),
    ).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([{ pinned: true }]);
    // Nada foi gravado: a caixa segue marcada e o formulário, por salvar.
    expect((pin as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('publica agora, sem corpo, e passa a oferecer arquivar e avisar novamente', async () => {
    const user = userEvent.setup();
    const { bodies } = open(DETAIL, {
      [PUBLISH_API]: () =>
        publishedAnnouncement({
          publishedAt: '2026-11-27T13:00:00Z',
          updatedAt: '2026-11-27T13:00:00Z',
        }),
    });
    await user.click(await screen.findByRole('button', { name: 'Publicar agora' }));
    expect(await screen.findByText('Novidade publicada.')).toBeTruthy();
    expect(bodies[PUBLISH_API]).toEqual([null]);
    expect(await screen.findByRole('button', { name: 'Arquivar novidade' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Publicar agora' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Avisar novamente' })).toBeTruthy();
    expect(screen.getByText(/^Publicada em /)).toBeTruthy();
  });

  it('agenda só com horário futuro, em UTC; a agendada troca o horário ou cancela o agendamento', async () => {
    const user = userEvent.setup();
    const scheduled = adminAnnouncement({
      status: 'scheduled',
      publishAt: utc('2026-12-01T09:00'),
      updatedAt: '2026-11-27T13:00:00Z',
    });
    const { bodies } = open(DETAIL, {
      [PUBLISH_API]: () => scheduled,
      [UNSCHEDULE_API]: () => adminAnnouncement({ updatedAt: '2026-11-27T13:05:00Z' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Agendar' }));
    expect(await screen.findByText('Escolha um horário no futuro.')).toBeTruthy();
    setValue('Publicar em', '2026-11-20T09:00');
    await user.click(screen.getByRole('button', { name: 'Agendar' }));
    expect(screen.getByText('Escolha um horário no futuro.')).toBeTruthy();
    expect(screen.getByLabelText('Publicar em').getAttribute('aria-invalid')).toBe('true');
    expect(bodies[PUBLISH_API]).toBeUndefined();

    setValue('Publicar em', '2026-12-01T09:00');
    await user.click(screen.getByRole('button', { name: 'Agendar' }));
    expect(await screen.findByText('Publicação agendada.')).toBeTruthy();
    expect(bodies[PUBLISH_API]).toEqual([{ publishAt: utc('2026-12-01T09:00') }]);
    expect(await screen.findByRole('button', { name: 'Trocar horário' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publicar agora' })).toBeTruthy();
    expect(screen.getByText(/^Agendada para /)).toBeTruthy();
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: 'Cancelar agendamento' }));
    expect(
      await screen.findByText('Agendamento cancelado. A novidade voltou a rascunho.'),
    ).toBeTruthy();
    expect(bodies[UNSCHEDULE_API]).toEqual([null]);
    expect(await screen.findByRole('button', { name: 'Agendar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancelar agendamento' })).toBeNull();
  });

  it('409 announcement_not_scheduled ao cancelar o agendamento avisa e relê a novidade', async () => {
    const user = userEvent.setup();
    let published = false;
    open(DETAIL, {
      [DETAIL_API]: () =>
        published
          ? publishedAnnouncement()
          : adminAnnouncement({ status: 'scheduled', publishAt: '2026-12-01T12:00:00Z' }),
      [UNSCHEDULE_API]: () => {
        published = true;
        return problem(409, 'announcement_not_scheduled');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Cancelar agendamento' }));
    expect(await screen.findByText('Esta novidade não está mais agendada.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Arquivar novidade' })).toBeTruthy();
  });

  it('avisar novamente segue no PATCH como `notifyAgain`, sozinho ou com a edição', async () => {
    const user = userEvent.setup();
    let version = 0;
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: publishedAnnouncement({ notify: true }),
      [PATCH_API]: () => {
        version += 1;
        return publishedAnnouncement({
          notify: true,
          publishedAt: `2026-11-27T13:0${version}:00Z`,
          updatedAt: `2026-11-27T13:0${version}:00Z`,
        });
      },
    });
    const again = await screen.findByRole('checkbox', { name: 'Avisar novamente' });
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(again);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Novidade salva e avisada de novo.')).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([{ notifyAgain: true }]);

    // Salva, a caixa volta desmarcada: o aviso não se repete sem pedir de novo.
    await waitFor(() =>
      expect(
        (screen.getByRole('checkbox', { name: 'Avisar novamente' }) as HTMLInputElement).checked,
      ).toBe(false),
    );
    await user.type(screen.getByLabelText('Texto'), ' Corrigido.');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(bodies[PATCH_API]).toHaveLength(2));
    expect(bodies[PATCH_API]?.[1]).toEqual({ bodyMd: 'As matrículas **abriram**. Corrigido.' });
  });

  it('arquiva só depois da confirmação; a arquivada fica travada e só pode ser apagada', async () => {
    const user = userEvent.setup();
    const { calls } = open(DETAIL, {
      [DETAIL_API]: publishedAnnouncement({ pinned: true }),
      [ARCHIVE_API]: () =>
        publishedAnnouncement({
          status: 'archived',
          pinned: false,
          archivedAt: '2026-11-27T13:00:00Z',
          updatedAt: '2026-11-27T13:00:00Z',
        }),
    });
    await user.click(await screen.findByRole('button', { name: 'Arquivar novidade' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Arquivar a novidade?' });
    expect(within(dialog).getByText('Curso novo de violão')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(calls).not.toContain(ARCHIVE_API);

    await user.click(screen.getByRole('button', { name: 'Arquivar novidade' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Arquivar novidade',
      }),
    );
    expect(await screen.findByText('Novidade arquivada.')).toBeTruthy();
    expect(calls.filter((call) => call === ARCHIVE_API)).toHaveLength(1);
    expect(
      await screen.findByText(/Novidade arquivada não é editada nem republicada/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publicar agora' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Arquivar novidade' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Avisar novamente' })).toBeNull();
    expect((screen.getByLabelText('Título') as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole('checkbox', { name: /Fixar no topo do mural/ }) as HTMLInputElement)
        .checked,
    ).toBe(false);
    expect(screen.getByRole('button', { name: 'Apagar novidade' })).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('409 announcement_archived ao salvar avisa e relê a novidade', async () => {
    const user = userEvent.setup();
    let archived = false;
    open(DETAIL, {
      [DETAIL_API]: () =>
        archived
          ? publishedAnnouncement({
              status: 'archived',
              archivedAt: '2026-11-27T12:00:00Z',
              updatedAt: '2026-11-27T12:00:00Z',
            })
          : publishedAnnouncement(),
      [PATCH_API]: () => {
        archived = true;
        return problem(409, 'announcement_archived');
      },
    });
    await user.type(await screen.findByLabelText('Título'), '!');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(
      await screen.findByText(/Novidade arquivada não é editada nem republicada/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
  });

  it('apaga depois da confirmação e volta à lista', async () => {
    const user = userEvent.setup();
    const { calls } = open(DETAIL, {
      [DELETE_API]: () => new Response(null, { status: 204 }),
    });
    await user.click(await screen.findByRole('button', { name: 'Apagar novidade' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar a novidade?' });
    expect(within(dialog).getByText('Curso novo de violão')).toBeTruthy();
    expect(calls).not.toContain(DELETE_API);
    await user.click(within(dialog).getByRole('button', { name: 'Apagar novidade' }));
    expect(await screen.findByText('Novidade apagada.')).toBeTruthy();
    expect(calls).toContain(DELETE_API);
    expect(await screen.findByRole('region', { name: 'Novidades' })).toBeTruthy();
  });

  it('instrutor: o 403 ao publicar fica na tela, com o motivo', async () => {
    const user = userEvent.setup();
    open(
      DETAIL,
      {
        [DETAIL_API]: adminAnnouncement({ audience: 'product', products: [COURSE_PRODUCT] }),
        [PUBLISH_API]: () => problem(403, 'permission_denied'),
      },
      'instructor',
    );
    await user.click(await screen.findByRole('button', { name: 'Publicar agora' }));
    expect(
      await screen.findByText(/Você só publica novidades para os alunos dos seus cursos/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publicar agora' })).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: 'Curso de Violão' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('novidade fora do alcance (404) mostra "não encontrada" com a volta à lista', async () => {
    open(DETAIL, { [DETAIL_API]: () => problem(404, 'not_found') }, 'instructor');
    expect(await screen.findByText('Novidade não encontrada')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar às novidades' }).getAttribute('href')).toBe(
      LIST,
    );
  });
});
