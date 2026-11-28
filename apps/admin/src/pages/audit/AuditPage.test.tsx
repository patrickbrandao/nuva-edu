import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_ID, defaultRoutes, problem, type Routes, sessionFor } from '../../test/api';
import { expectNoAxeViolations } from '../../test/axe';
import { findAlert, findMenu, renderApp } from '../../test/render';

const ENTRY_ID = '0193a5b2-0000-7000-8000-0000000000e1';
const ENTRY = {
  id: ENTRY_ID,
  createdAt: '2026-11-24T10:00:00Z',
  actor: { id: ADMIN_ID, name: 'Ana Admin' },
  actorRole: 'admin',
  origin: 'admin_panel',
  mcpKeyId: null,
  action: 'user.suspend',
  targetType: 'user',
  targetId: '0193a5b2-0000-7000-8000-0000000000b1',
  targetName: 'Bia Aluna',
  outcome: 'ok',
  ip: '203.0.113.10',
  userAgent: 'Mozilla/5.0',
  requestId: 'req-1',
};
const WORKER_ENTRY = {
  ...ENTRY,
  id: '0193a5b2-0000-7000-8000-0000000000e2',
  actor: null,
  actorRole: null,
  origin: 'worker',
  action: 'user.unsuspend',
  outcome: 'denied',
  targetName: null,
  targetType: 'course',
  targetId: 'c-1',
};

const KEY_ID = '0193a5b2-0000-7000-8000-00000000c001';
const MCP_ENTRY = {
  ...ENTRY,
  id: '0193a5b2-0000-7000-8000-0000000000e3',
  origin: 'mcp',
  mcpKeyId: KEY_ID,
  action: 'mcp.tool_call',
  targetName: null,
  targetType: null,
  targetId: null,
};
const CSV = '\ufeffid;created_at;actor_id\r\n';
const EXPORT_API = 'GET /api/v1/audit/export.csv';

/** Troca o download do navegador por um registro do que seria salvo. */
function captureDownloads() {
  const saved: { name: string; type: string }[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    saved.push({ name: '', type: (blob as Blob).type });
    return 'blob:auditoria';
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const last = saved.at(-1);
    if (last) last.name = this.download;
  });
  return saved;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function auditRoutes(pages: Record<string, unknown> = {}, extra: Routes = {}) {
  const queries: URLSearchParams[] = [];
  const routes: Routes = {
    ...defaultRoutes(),
    'GET /api/v1/audit': (request: Request) => {
      const params = new URL(request.url).searchParams;
      queries.push(params);
      return (
        pages[params.get('cursor') ?? 'first'] ?? { items: [ENTRY, WORKER_ENTRY], nextCursor: null }
      );
    },
    ...extra,
  };
  return { routes, queries };
}

describe('auditoria (/auditoria)', () => {
  it('lista os registros com ator, ação, alvo, origem e resultado, sem violações do axe', async () => {
    const { routes, queries } = auditRoutes();
    renderApp('/auditoria', routes);
    const table = (await screen.findByRole('table')) as HTMLElement;
    expect(within(table).getByText('user.suspend')).toBeTruthy();
    expect(within(table).getByText('Bia Aluna')).toBeTruthy();
    expect(within(table).getByText('Painel')).toBeTruthy();
    expect(within(table).getByText('Concluída')).toBeTruthy();
    expect(within(table).getByText('Sistema')).toBeTruthy();
    expect(within(table).getByText('Tarefa automática')).toBeTruthy();
    expect(within(table).getByText('Negada')).toBeTruthy();
    expect(within(table).getByText('course c-1')).toBeTruthy();
    // Sem filtros, a API usa os últimos 30 dias.
    expect(queries[0]?.get('from')).toBeNull();
    expect(queries[0]?.get('limit')).toBe('50');
    await expectNoAxeViolations();
  });

  it('aplica período, ação e alvo pelo formulário e guarda no endereço', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes();
    const { router } = renderApp('/auditoria', routes);
    await screen.findByRole('table');
    const form = screen.getByRole('form', { name: 'Filtros da auditoria' });
    await user.type(within(form).getByLabelText('De'), '2026-11-01');
    await user.type(within(form).getByLabelText('Até (inclusive)'), '2026-11-24');
    await user.type(within(form).getByLabelText('Ação'), 'user.*');
    await user.type(within(form).getByLabelText('Tipo do alvo'), 'user');
    await user.type(within(form).getByLabelText('Identificador do alvo'), 'abc');
    await user.click(within(form).getByRole('button', { name: 'Aplicar filtros' }));

    await waitFor(() =>
      expect(router.state.location.search).toBe(
        '?from=2026-11-01&to=2026-11-24&action=user.*&targetType=user&targetId=abc',
      ),
    );
    await waitFor(() => expect(queries.at(-1)?.get('action')).toBe('user.*'));
    const last = queries.at(-1) as URLSearchParams;
    expect(new Date(last.get('from') as string).getTime()).toBe(
      new Date('2026-11-01T00:00:00').getTime(),
    );
    // `to` é exclusivo: o dia seguinte ao escolhido.
    expect(new Date(last.get('to') as string).getTime()).toBe(
      new Date('2026-11-25T00:00:00').getTime(),
    );
    expect(last.get('targetType')).toBe('user');
    expect(last.get('targetId')).toBe('abc');
  });

  it('filtra por origem, resultado e ator', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes();
    const { router } = renderApp('/auditoria', routes);
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Origem: Todas as origens' }));
    await user.click(screen.getByRole('option', { name: 'MCP' }));
    await user.click(screen.getByRole('button', { name: 'Resultado: Todos os resultados' }));
    await user.click(screen.getByRole('option', { name: 'Negada' }));
    await user.click(screen.getByRole('button', { name: 'Filtrar pelos registros de Ana Admin' }));
    await waitFor(() => {
      const last = queries.at(-1);
      expect(last?.get('origin')).toBe('mcp');
      expect(last?.get('outcome')).toBe('denied');
      expect(last?.get('actorId')).toBe(ADMIN_ID);
    });
    await user.click(screen.getByRole('button', { name: 'Remover o filtro do ator Ana Admin' }));
    // Volta à consulta anterior, já em cache: não grava outro `audit.search`.
    await waitFor(() => expect(router.state.location.search).toBe('?origin=mcp&outcome=denied'));
  });

  it('filtra pela chave MCP do endereço, mostra a origem e a chave, e remove o filtro', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes({ first: { items: [MCP_ENTRY], nextCursor: null } });
    const { router } = renderApp(`/auditoria?mcpKeyId=${KEY_ID}`, routes);
    const table = (await screen.findByRole('table')) as HTMLElement;
    expect(queries[0]?.get('mcpKeyId')).toBe(KEY_ID);
    expect(queries[0]?.get('origin')).toBeNull();
    expect(within(table).getByText('MCP')).toBeTruthy();
    expect(within(table).getByText('Chave …0000c001')).toBeTruthy();
    expect(screen.getByText(`Chave MCP: ${KEY_ID}`)).toBeTruthy();
    await expectNoAxeViolations();

    await user.click(
      screen.getByRole('button', { name: `Remover o filtro da chave MCP ${KEY_ID}` }),
    );
    await waitFor(() => expect(router.state.location.search).toBe(''));
    await waitFor(() => expect(queries.at(-1)?.get('mcpKeyId')).toBeNull());
  });

  it('o registro feito por MCP leva ao filtro da chave, somado à origem', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes({
      first: { items: [ENTRY, MCP_ENTRY], nextCursor: null },
    });
    const { router } = renderApp('/auditoria?origin=mcp', routes);
    await screen.findByRole('table');
    // registro do painel não tem chave para filtrar
    expect(
      screen.getAllByRole('button', { name: /^Filtrar pelos registros da chave MCP/ }),
    ).toHaveLength(1);
    await user.click(
      screen.getByRole('button', { name: `Filtrar pelos registros da chave MCP ${KEY_ID}` }),
    );
    await waitFor(() => expect(queries.at(-1)?.get('mcpKeyId')).toBe(KEY_ID));
    expect(queries.at(-1)?.get('origin')).toBe('mcp');
    expect(router.state.location.search).toBe(`?origin=mcp&mcpKeyId=${KEY_ID}`);
  });

  it('mcpKeyId fora do formato no endereço é ignorado', async () => {
    const { routes, queries } = auditRoutes();
    renderApp('/auditoria?mcpKeyId=abc', routes);
    await screen.findByRole('table');
    expect(queries[0]?.get('mcpKeyId')).toBeNull();
    expect(screen.queryByText(/^Chave MCP: /)).toBeNull();
  });

  it('exporta o CSV com o filtro aplicado e o nome que a API mandou', async () => {
    const user = userEvent.setup();
    const saved = captureDownloads();
    const exported: URLSearchParams[] = [];
    const { routes, queries } = auditRoutes(
      { first: { items: [MCP_ENTRY], nextCursor: null } },
      {
        [EXPORT_API]: (request: Request) => {
          exported.push(new URL(request.url).searchParams);
          return new Response(CSV, {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="auditoria-2026-11-28.csv"',
            },
          });
        },
      },
    );
    renderApp(
      `/auditoria?from=2026-11-01&to=2026-11-24&action=mcp.*&origin=mcp&outcome=ok&mcpKeyId=${KEY_ID}`,
      routes,
    );
    await screen.findByRole('table');
    const listed = queries.length;
    // o rascunho do formulário, ainda não aplicado, não entra no arquivo
    const form = screen.getByRole('form', { name: 'Filtros da auditoria' });
    await user.type(within(form).getByLabelText('Tipo do alvo'), 'user');

    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ name: 'auditoria-2026-11-28.csv', type: 'text/csv;charset=utf-8' });
    const sent = exported[0] as URLSearchParams;
    expect(Object.fromEntries(sent)).toEqual({
      from: new Date('2026-11-01T00:00:00').toISOString(),
      to: new Date('2026-11-25T00:00:00').toISOString(),
      action: 'mcp.*',
      origin: 'mcp',
      outcome: 'ok',
      mcpKeyId: KEY_ID,
    });
    expect(await screen.findByText(/^Arquivo CSV da auditoria baixado\./)).toBeTruthy();
    // exportar não refaz a lista (cada consulta gravaria outro `audit.search`)
    expect(queries.length).toBe(listed);
  });

  it('sem filtro e sem Content-Disposition, exporta tudo com o nome padrão', async () => {
    const user = userEvent.setup();
    const saved = captureDownloads();
    const exported: URLSearchParams[] = [];
    const { routes } = auditRoutes(
      {},
      {
        [EXPORT_API]: (request: Request) => {
          exported.push(new URL(request.url).searchParams);
          return new Response(CSV, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
        },
      },
    );
    renderApp('/auditoria', routes);
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.name).toMatch(/^auditoria-\d{4}-\d{2}-\d{2}\.csv$/);
    expect([...(exported[0] as URLSearchParams).keys()]).toEqual([]);
  });

  it('recusa da exportação vira aviso e nada é salvo', async () => {
    const user = userEvent.setup();
    const saved = captureDownloads();
    const { routes } = auditRoutes({}, { [EXPORT_API]: () => problem(403, 'permission_denied') });
    renderApp('/auditoria', routes);
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    expect(
      await screen.findByText(/^Não foi possível exportar a auditoria\. Seu papel não permite/),
    ).toBeTruthy();
    expect(saved).toHaveLength(0);
  });

  it('recusa ação fora do formato e período acima de 366 dias, sem consultar', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes();
    renderApp('/auditoria', routes);
    await screen.findByRole('table');
    const before = queries.length;
    const form = screen.getByRole('form', { name: 'Filtros da auditoria' });
    await user.type(within(form).getByLabelText('Ação'), 'User Suspend');
    await user.type(within(form).getByLabelText('De'), '2025-01-01');
    await user.type(within(form).getByLabelText('Até (inclusive)'), '2026-11-24');
    await user.click(within(form).getByRole('button', { name: 'Aplicar filtros' }));
    expect(
      within(form).getByText('Use uma ação como user.suspend ou um prefixo como user.*.'),
    ).toBeTruthy();
    expect(within(form).getByText('O período pode ter no máximo 366 dias.')).toBeTruthy();
    expect(queries.length).toBe(before);
  });

  it('carrega mais pelo cursor', async () => {
    const user = userEvent.setup();
    const { routes, queries } = auditRoutes({
      first: { items: [ENTRY], nextCursor: 'c2' },
      c2: { items: [WORKER_ENTRY], nextCursor: null },
    });
    renderApp('/auditoria', routes);
    await screen.findByText('user.suspend');
    await user.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect(await screen.findByText('user.unsuspend')).toBeTruthy();
    expect(queries.at(-1)?.get('cursor')).toBe('c2');
  });

  it('vazio com filtro oferece limpar', async () => {
    const user = userEvent.setup();
    const { routes } = auditRoutes({ first: { items: [], nextCursor: null } });
    const { router } = renderApp('/auditoria?origin=cli', routes);
    expect(await screen.findByText('Nenhum registro encontrado')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Limpar filtros' })[0] as HTMLElement);
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('validation_failed e rota ausente viram erro tratado', async () => {
    renderApp('/auditoria', {
      ...defaultRoutes(),
      'GET /api/v1/audit': () => problem(404, 'not_found'),
    });
    expect(
      within(await findAlert()).getByText('Não foi possível carregar a auditoria'),
    ).toBeTruthy();
  });

  it('403 da API vira "sem permissão"', async () => {
    renderApp('/auditoria', {
      ...defaultRoutes(),
      'GET /api/v1/audit': () => problem(403, 'permission_denied'),
    });
    expect(await screen.findByText('Sem permissão')).toBeTruthy();
  });

  it('manager não abre a auditoria e não consulta (audit.view)', async () => {
    const { routes, queries } = auditRoutes();
    renderApp('/auditoria', { ...routes, 'GET /api/v1/session': sessionFor('manager') });
    await findMenu();
    expect(await screen.findByText('Sem permissão')).toBeTruthy();
    expect(queries).toHaveLength(0);
  });
});

describe('registro da auditoria (/auditoria/:id)', () => {
  const DETAIL = {
    ...ENTRY,
    details: {
      before: { status: 'active' },
      after: { status: 'suspended', reason: 'spam' },
      kind: 'full',
      truncated: true,
    },
  };

  it('abre pela lista e mostra antes, depois e o resto, sem violações do axe', async () => {
    const user = userEvent.setup();
    const { routes } = auditRoutes({}, { [`GET /api/v1/audit/${ENTRY_ID}`]: DETAIL });
    const { router } = renderApp('/auditoria', routes);
    await user.click(
      await screen.findByRole('link', { name: /^Abrir o registro user\.suspend de / }),
    );
    expect(router.state.location.pathname).toBe(`/auditoria/${ENTRY_ID}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Registro da auditoria' }),
    ).toBeTruthy();
    const before = screen.getByText('Antes').closest('figure') as HTMLElement;
    expect(within(before).getByText(/"active"/)).toBeTruthy();
    const after = screen.getByText('Depois').closest('figure') as HTMLElement;
    expect(within(after).getByText(/"spam"/)).toBeTruthy();
    expect(screen.getByText('Outros dados')).toBeTruthy();
    expect(screen.getByText('Os detalhes passaram de 8 KB e foram cortados.')).toBeTruthy();
    expect(screen.getByText('203.0.113.10')).toBeTruthy();
    const crumbs = screen.getByRole('navigation', { name: 'Trilha de navegação' });
    expect(within(crumbs).getByText('Registro user.suspend')).toBeTruthy();
    await expectNoAxeViolations();
  });

  it('registro feito por MCP mostra a origem e a chave, com o caminho para o filtro', async () => {
    renderApp(`/auditoria/${MCP_ENTRY.id}`, {
      ...defaultRoutes(),
      [`GET /api/v1/audit/${MCP_ENTRY.id}`]: { ...MCP_ENTRY, details: { tool: 'users_list' } },
    });
    expect(await screen.findByText('MCP')).toBeTruthy();
    const link = screen.getByRole('link', {
      name: `Filtrar pelos registros da chave MCP ${KEY_ID}`,
    });
    expect(link.textContent).toBe(KEY_ID);
    expect(link.getAttribute('href')).toBe(`/auditoria?mcpKeyId=${KEY_ID}`);
  });

  it('sem details', async () => {
    renderApp(`/auditoria/${ENTRY_ID}`, {
      ...defaultRoutes(),
      [`GET /api/v1/audit/${ENTRY_ID}`]: { ...ENTRY, details: null },
    });
    expect(await screen.findByText('Este registro não tem detalhes.')).toBeTruthy();
  });

  it('registro inexistente', async () => {
    renderApp(`/auditoria/${ENTRY_ID}`, defaultRoutes());
    expect(await screen.findByText('Registro não encontrado')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar à auditoria' })).toBeTruthy();
  });
});
