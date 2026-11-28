import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRoutes, problem, type Routes, type StaffRole } from '../../test/api';
import { expectNoAxeViolations } from '../../test/axe';
import { courseDetail, courseModule, courseSummary, lessonSummary } from '../../test/courses';
import {
  adminEvent,
  EVENT_COURSE_ID,
  EVENT_COVER_ID,
  EVENT_COVER_IMAGE,
  EVENT_ID,
  EVENT_LESSON_ID,
  EVENT_SERIES_ID,
  eventPage,
} from '../../test/events';
import { findMenu, jsonResponse, renderApp } from '../../test/render';

const LIST = '/eventos';
const NEW = '/eventos/novo';
const DETAIL = `/eventos/${EVENT_ID}`;
const LIST_API = 'GET /api/v1/events';
const CREATE_API = 'POST /api/v1/events';
const DETAIL_API = `GET /api/v1/events/${EVENT_ID}`;
const PATCH_API = `PATCH /api/v1/events/${EVENT_ID}`;
const DELETE_API = `DELETE /api/v1/events/${EVENT_ID}`;
const CANCEL_API = `POST /api/v1/events/${EVENT_ID}/cancel`;
const IMAGES_API = 'POST /api/v1/images';

/** Instante UTC de uma hora digitada no fuso de quem roda o teste (o do "navegador"). */
const utc = (local: string) => new Date(local).toISOString();

function open(path: string, extra: Routes = {}, role: StaffRole = 'admin') {
  const queries: URLSearchParams[] = [];
  const bodies: Record<string, unknown[]> = {};
  const calls: string[] = [];
  const base: Routes = {
    ...defaultRoutes(role),
    [LIST_API]: eventPage(),
    [DETAIL_API]: adminEvent(),
    'GET /api/v1/courses': {
      items: [courseSummary({ id: EVENT_COURSE_ID, title: 'Curso de Violão' })],
      nextCursor: null,
    },
    [`GET /api/v1/courses/${EVENT_COURSE_ID}`]: courseDetail({
      id: EVENT_COURSE_ID,
      title: 'Curso de Violão',
      modules: [
        courseModule({
          courseId: EVENT_COURSE_ID,
          lessons: [lessonSummary({ id: EVENT_LESSON_ID, title: 'Gravação da live' })],
        }),
      ],
    }),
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
        if (text) {
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            // corpo `multipart/form-data` do envio de imagem: fica como texto
          }
          bodies[key] = [...(bodies[key] ?? []), body];
        }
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

/** Preenche o mínimo de um evento novo: título, horários e descrição. */
async function fillBasics(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Título'), 'Live de dúvidas');
  setValue('Início', '2026-12-10T19:00');
  setValue('Fim', '2026-12-10T20:30');
  await user.type(screen.getByLabelText('Descrição'), 'Traga as suas perguntas.');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T13:00:00Z') });
  URL.createObjectURL = () => 'blob:previa';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário de eventos (/eventos)', () => {
  it('lista os eventos com tipo, série, público, curso e o estado pela hora do servidor', async () => {
    open(LIST, {
      [LIST_API]: eventPage(
        [
          // Pelo relógio do navegador (13h) ainda não começou; pelo do servidor (19h30), está ao vivo.
          adminEvent({ startsAt: '2026-11-27T19:00:00Z', endsAt: '2026-11-27T20:00:00Z' }),
          adminEvent({
            id: '0193a5b2-0000-7000-8000-0000000000fa',
            title: 'Oficina de acordes',
            kind: 'workshop',
            seriesId: EVENT_SERIES_ID,
            audience: 'product',
            products: [
              {
                productType: 'course',
                productId: EVENT_COURSE_ID,
                title: 'Curso de Violão',
                slug: 'curso-de-violao',
              },
            ],
            courseId: null,
            startsAt: '2026-12-05T19:00:00Z',
            endsAt: '2026-12-05T21:00:00Z',
          }),
          adminEvent({
            id: '0193a5b2-0000-7000-8000-0000000000fb',
            title: 'Encontro adiado',
            kind: 'meeting',
            status: 'canceled',
            canceledAt: '2026-11-26T12:00:00Z',
          }),
        ],
        '2026-11-27T19:30:00Z',
      ),
    });

    const region = await screen.findByRole('region', { name: 'Eventos' });
    const link = within(region).getByRole('link', { name: 'Live de abertura' });
    expect(link.getAttribute('href')).toBe(DETAIL);
    const rows = within(region).getAllByRole('row');
    expect(within(rows[1] as HTMLElement).getByText('Ao vivo')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText('Todos os cadastrados')).toBeTruthy();
    expect(await within(rows[1] as HTMLElement).findByText('Curso de Violão')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Oficina · Série semanal')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Em breve')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Alunos de 1 produto')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Sem curso')).toBeTruthy();
    expect(within(rows[3] as HTMLElement).getByText('Cancelado')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Novo evento' }).getAttribute('href')).toBe(NEW);
    await expectNoAxeViolations();
  });

  it('filtra por período (dias do navegador, fim inclusive) e por curso', async () => {
    const user = userEvent.setup();
    const { queries } = open(LIST);
    await screen.findByRole('link', { name: 'Live de abertura' });
    expect(lastQuery(queries)).toEqual({ limit: '25' });

    setValue('De', '2026-12-01');
    setValue('Até', '2026-12-31');
    await user.selectOptions(
      screen.getByLabelText('Curso'),
      await screen.findByRole('option', { name: 'Curso de Violão' }),
    );
    await waitFor(() =>
      expect(lastQuery(queries)).toEqual({
        from: utc('2026-12-01T00:00'),
        to: utc('2027-01-01T00:00'),
        courseId: EVENT_COURSE_ID,
        limit: '25',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await waitFor(() => expect(lastQuery(queries)).toEqual({ limit: '25' }));
  });

  it('sem eventos no filtro, oferece limpar; sem evento algum, oferece criar', async () => {
    open(`${LIST}?course=${EVENT_COURSE_ID}`, { [LIST_API]: eventPage([]) });
    expect(await screen.findByText('Nenhum evento com esses filtros')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Limpar filtros' })).toHaveLength(2);
  });

  it('o instrutor abre a tela pelo menu; a recusa da API vira "sem permissão"', async () => {
    open(LIST, { [LIST_API]: () => problem(403, 'permission_denied') }, 'instructor');
    const menu = await findMenu();
    expect(within(menu).getByRole('link', { name: 'Calendário de eventos' })).toBeTruthy();
    expect(await screen.findByText('Seu papel não permite abrir esta tela.')).toBeTruthy();
  });
});

describe('novo evento (/eventos/novo)', () => {
  it('cria com tipo, horários em UTC, link, público por produto, curso e capa event_cover', async () => {
    const user = userEvent.setup();
    const created = adminEvent({ title: 'Live de dúvidas' });
    const { bodies } = open(NEW, {
      [CREATE_API]: () => jsonResponse({ items: [created] }, 201),
      [IMAGES_API]: () => jsonResponse(EVENT_COVER_IMAGE, 201),
    });
    await fillBasics(user);
    await user.selectOptions(screen.getByLabelText('Tipo'), 'Oficina');
    await user.type(screen.getByLabelText('Link de transmissão'), 'https://meet.example/duvidas');
    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(await screen.findByRole('checkbox', { name: 'Curso de Violão' }));
    await user.selectOptions(screen.getByLabelText('Curso relacionado'), 'Curso de Violão');
    await user.upload(
      screen.getByTestId('image-picker-input'),
      new File(['capa'], 'capa.png', { type: 'image/png' }),
    );
    await waitFor(() => expect(bodies[IMAGES_API]).toHaveLength(1));
    expect(bodies[IMAGES_API]?.[0]).toMatch(/name="purpose"\r\n\r\nevent_cover\r\n/);
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText('Evento criado.')).toBeTruthy();
    expect(bodies[CREATE_API]).toEqual([
      {
        title: 'Live de dúvidas',
        descriptionMd: 'Traga as suas perguntas.',
        kind: 'workshop',
        startsAt: utc('2026-12-10T19:00'),
        endsAt: utc('2026-12-10T20:30'),
        streamUrl: 'https://meet.example/duvidas',
        audience: 'product',
        products: [{ productType: 'course', productId: EVENT_COURSE_ID }],
        courseId: EVENT_COURSE_ID,
        recordingLessonId: null,
        coverImageId: EVENT_COVER_ID,
        repeatWeeks: 1,
      },
    ]);
    // volta à lista
    expect(await screen.findByRole('region', { name: 'Eventos' })).toBeTruthy();
  });

  it('repetição semanal envia o total de eventos e avisa quantos foram criados', async () => {
    const user = userEvent.setup();
    const { bodies } = open(NEW, {
      [CREATE_API]: () =>
        jsonResponse(
          {
            items: [0, 1, 2].map((week) =>
              adminEvent({
                id: `0193a5b2-0000-7000-8000-0000000000e${week}`,
                seriesId: EVENT_SERIES_ID,
              }),
            ),
          },
          201,
        ),
    });
    await fillBasics(user);
    await user.click(screen.getByRole('checkbox', { name: 'Repetir toda semana' }));
    setValue('Total de eventos', '40');
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText('Informe um total de 2 a 26 eventos.')).toBeTruthy();
    expect(bodies[CREATE_API]).toBeUndefined();

    setValue('Total de eventos', '3');
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText('3 eventos criados, um por semana.')).toBeTruthy();
    expect(bodies[CREATE_API]?.[0]).toMatchObject({ repeatWeeks: 3, audience: 'all' });
    expect(bodies[CREATE_API]?.[0]).not.toHaveProperty('products');
  });

  it('confere título, descrição, horários, link e produtos antes de enviar', async () => {
    const user = userEvent.setup();
    const { bodies } = open(NEW);
    await screen.findByLabelText('Título');
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText('Preencha este campo.')).toBeTruthy();
    expect(screen.getByText('Escreva a descrição do evento.')).toBeTruthy();
    expect(screen.getByText('Informe o início e o fim.')).toBeTruthy();

    await fillBasics(user);
    setValue('Fim', '2026-12-10T18:00');
    await user.type(screen.getByLabelText('Link de transmissão'), 'http://meet.example/x');
    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(
      await screen.findByText('O fim precisa ser depois do início, no máximo 12 horas depois.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Fim').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Informe um endereço que comece com https://.')).toBeTruthy();
    expect(screen.getByText('Marque ao menos um produto.')).toBeTruthy();

    // mais de 12 horas
    setValue('Fim', '2026-12-11T08:00');
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(
      screen.getByText('O fim precisa ser depois do início, no máximo 12 horas depois.'),
    ).toBeTruthy();
    expect(bodies[CREATE_API]).toBeUndefined();
  });

  it.each([
    ['event_time_invalid', 'O fim precisa ser depois do início, no máximo 12 horas depois.'],
    ['markdown_invalid', 'Escreva a descrição do evento.'],
    [
      'cover_image_invalid',
      'A imagem enviada não serve como capa de evento. Envie a capa de novo.',
    ],
  ])('recusa %s da API aparece no campo', async (code, text) => {
    const user = userEvent.setup();
    const { bodies } = open(NEW, { [CREATE_API]: () => problem(422, code) });
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(bodies[CREATE_API]).toHaveLength(1);
    // continua no formulário, com o que foi digitado
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('Live de dúvidas');
  });

  it('instrutor: sem envio de capa, curso obrigatório e o 403 de curso alheio explicado', async () => {
    const user = userEvent.setup();
    const { bodies } = open(
      NEW,
      { [CREATE_API]: () => problem(403, 'permission_denied') },
      'instructor',
    );
    await fillBasics(user);
    expect(screen.queryByTestId('image-picker-input')).toBeNull();
    expect(screen.getByText('A capa do evento é enviada por gerente ou admin.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(await screen.findByText('Escolha um dos seus cursos.')).toBeTruthy();
    expect(bodies[CREATE_API]).toBeUndefined();

    const course = screen.getByLabelText('Curso relacionado');
    await user.selectOptions(
      course,
      await within(course).findByRole('option', { name: 'Curso de Violão' }),
    );
    await user.click(screen.getByRole('button', { name: 'Criar evento' }));
    expect(
      await screen.findByText(
        'Você só gere eventos ligados aos seus cursos. Escolha um curso seu e tente de novo.',
      ),
    ).toBeTruthy();
    expect(bodies[CREATE_API]?.[0]).toMatchObject({ courseId: EVENT_COURSE_ID });
    expect(bodies[CREATE_API]?.[0]).not.toHaveProperty('coverImageId');
  });
});

describe('evento (/eventos/:id)', () => {
  it('mostra os horários no fuso do navegador e envia só o campo alterado de um item da série', async () => {
    const user = userEvent.setup();
    const saved = adminEvent({ seriesId: EVENT_SERIES_ID, coverImageId: EVENT_COVER_ID });
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: saved,
      [PATCH_API]: () =>
        adminEvent({
          ...saved,
          title: 'Live de abertura (nova data)',
          updatedAt: '2026-11-27T13:00:00Z',
        }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Live de abertura' })).toBeTruthy();
    const start = new Date(saved.startsAt);
    const local = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}T${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    expect((screen.getByLabelText('Início') as HTMLInputElement).value).toBe(local);
    expect(
      screen.getByText(
        'Este evento faz parte de uma série semanal. As alterações valem só para ele.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Capa do evento' }).getAttribute('src')).toBe(
      `/api/v1/images/${EVENT_COVER_ID}/480.webp`,
    );
    expect(screen.queryByLabelText('Repetir toda semana')).toBeNull();
    const save = screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await expectNoAxeViolations();

    await user.type(screen.getByLabelText('Título'), ' (nova data)');
    await user.click(save);
    expect(await screen.findByText('Evento salvo.')).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([{ title: 'Live de abertura (nova data)' }]);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Live de abertura (nova data)' }),
    ).toBeTruthy();
  });

  it('troca horário, público, link, gravação e capa num só PATCH', async () => {
    const user = userEvent.setup();
    const saved = adminEvent({ coverImageId: EVENT_COVER_ID });
    const { bodies } = open(DETAIL, {
      [DETAIL_API]: saved,
      [PATCH_API]: () => adminEvent({ ...saved, updatedAt: '2026-11-27T13:00:00Z' }),
    });
    await screen.findByRole('heading', { level: 1, name: 'Live de abertura' });

    setValue('Início', '2026-12-02T19:00');
    setValue('Fim', '2026-12-02T20:00');
    await user.clear(screen.getByLabelText('Link de transmissão'));
    await user.selectOptions(screen.getByLabelText('Público'), 'Alunos de produtos escolhidos');
    await user.click(await screen.findByRole('checkbox', { name: 'Curso de Violão' }));
    await user.selectOptions(
      screen.getByLabelText('Aula da gravação'),
      await screen.findByRole('option', { name: 'Módulo 1 · Gravação da live' }),
    );
    await user.click(screen.getByRole('button', { name: 'Remover a capa' }));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Evento salvo.')).toBeTruthy();
    expect(bodies[PATCH_API]).toEqual([
      {
        startsAt: utc('2026-12-02T19:00'),
        endsAt: utc('2026-12-02T20:00'),
        streamUrl: null,
        audience: 'product',
        products: [{ productType: 'course', productId: EVENT_COURSE_ID }],
        recordingLessonId: EVENT_LESSON_ID,
        coverImageId: null,
      },
    ]);
  });

  it('409 event_canceled ao salvar avisa e relê o evento, que passa a só poder ser apagado', async () => {
    const user = userEvent.setup();
    let canceled = false;
    open(DETAIL, {
      [DETAIL_API]: () =>
        canceled
          ? adminEvent({
              status: 'canceled',
              canceledAt: '2026-11-27T12:00:00Z',
              updatedAt: '2026-11-27T12:00:00Z',
            })
          : adminEvent(),
      [PATCH_API]: () => {
        canceled = true;
        return problem(409, 'event_canceled');
      },
    });
    await user.type(await screen.findByLabelText('Título'), '!');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(
      await screen.findByText(/Evento cancelado não é editado: só pode ser apagado\./),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar evento' })).toBeNull();
    expect((screen.getByLabelText('Título') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Apagar evento' })).toBeTruthy();
  });

  it('cancela só depois da confirmação, que cita o evento', async () => {
    const user = userEvent.setup();
    const { calls } = open(DETAIL, {
      [CANCEL_API]: () =>
        adminEvent({
          status: 'canceled',
          canceledAt: '2026-11-27T13:00:00Z',
          updatedAt: '2026-11-27T13:00:00Z',
        }),
    });
    await user.click(await screen.findByRole('button', { name: 'Cancelar evento' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancelar o evento?' });
    expect(within(dialog).getByText('Live de abertura')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Manter evento' }));
    expect(calls).not.toContain(CANCEL_API);

    await user.click(screen.getByRole('button', { name: 'Cancelar evento' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Cancelar evento',
      }),
    );
    expect(await screen.findByText('Evento cancelado.')).toBeTruthy();
    expect(calls.filter((call) => call === CANCEL_API)).toHaveLength(1);
    expect(
      await screen.findByText(/Evento cancelado não é editado: só pode ser apagado\./),
    ).toBeTruthy();
  });

  it('apaga depois da confirmação e volta à lista', async () => {
    const user = userEvent.setup();
    const { calls } = open(DETAIL, {
      [DETAIL_API]: adminEvent({ status: 'canceled', canceledAt: '2026-11-26T12:00:00Z' }),
      [DELETE_API]: () => new Response(null, { status: 204 }),
    });
    await user.click(await screen.findByRole('button', { name: 'Apagar evento' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar o evento?' });
    expect(within(dialog).getByText('Live de abertura')).toBeTruthy();
    expect(calls).not.toContain(DELETE_API);
    await user.click(within(dialog).getByRole('button', { name: 'Apagar evento' }));
    expect(await screen.findByText('Evento apagado.')).toBeTruthy();
    expect(calls).toContain(DELETE_API);
    expect(await screen.findByRole('region', { name: 'Eventos' })).toBeTruthy();
  });

  it('recusa ao apagar (403) fica na tela, com o motivo', async () => {
    const user = userEvent.setup();
    open(DETAIL, { [DELETE_API]: () => problem(403, 'permission_denied') }, 'instructor');
    await user.click(await screen.findByRole('button', { name: 'Apagar evento' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Apagar evento',
      }),
    );
    expect(await screen.findByText(/Você só gere eventos ligados aos seus cursos/)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Live de abertura' })).toBeTruthy();
  });

  it('evento fora do alcance (404) mostra "não encontrado" com a volta à lista', async () => {
    open(DETAIL, { [DETAIL_API]: () => problem(404, 'not_found') }, 'instructor');
    expect(await screen.findByText('Evento não encontrado')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar aos eventos' }).getAttribute('href')).toBe(
      LIST,
    );
  });
});
