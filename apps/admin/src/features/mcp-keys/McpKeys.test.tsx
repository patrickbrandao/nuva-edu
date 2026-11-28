import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDateTime } from '../../format';
import { calls, defaultRoutes, problem, type Routes, type StaffRole } from '../../test/api';
import { expectNoAxeViolations } from '../../test/axe';
import {
  MCP_KEY_ID,
  MCP_KEY_ID_2,
  MCP_KEY_ID_3,
  MCP_KEY_VALUE,
  mcpKey,
  mcpKeyCreated,
  mcpKeyList,
} from '../../test/mcpKeys';
import { CONFIG, findMenu, renderApp } from '../../test/render';

const PAGE = '/chaves-mcp';
const LIST_API = 'GET /api/v1/mcp-keys';
const CREATE_API = 'POST /api/v1/mcp-keys';
const REVOKE_API = `DELETE /api/v1/mcp-keys/${MCP_KEY_ID}`;

const noContent = () => new Response(null, { status: 204 });

function open(extra: Routes = {}, role: StaffRole = 'admin') {
  return renderApp(PAGE, { ...defaultRoutes(role), [LIST_API]: mcpKeyList([]), ...extra });
}

const table = async () =>
  within(await screen.findByRole('region', { name: 'Suas chaves MCP' })).getByRole('table');

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

/** Abre o formulário de emissão e devolve o diálogo. */
async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await table();
  await user.click(screen.getAllByRole('button', { name: 'Emitir chave' })[0] as HTMLElement);
  return screen.findByRole('dialog', { name: 'Emitir chave MCP' });
}

const submit = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: 'Emitir chave' });

/** Hora local, no formato do campo `datetime-local`, a `days` dias de agora. */
function localInput(days: number) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chaves MCP', () => {
  it('o menu leva o gerente à tela; a lista vazia convida a emitir', async () => {
    const user = userEvent.setup();
    renderApp('/', { ...defaultRoutes('manager'), [LIST_API]: mcpKeyList([]) });
    await user.click(within(await findMenu()).getByRole('link', { name: 'Chaves MCP' }));

    expect(await screen.findByRole('heading', { name: 'Chaves MCP' })).toBeTruthy();
    expect(await screen.findByText('Nenhuma chave emitida')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Emitir chave' }).length).toBe(2);
    await expectNoAxeViolations();
  });

  it('lista nome, prefixo, estado, datas, último uso e quem revogou', async () => {
    const active = mcpKey({
      lastUsedAt: '2026-11-27T10:15:00.000Z',
      lastUsedIp: '203.0.113.7',
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
    const expired = mcpKey({
      id: MCP_KEY_ID_2,
      name: 'Relatórios',
      keyPrefix: 'zZ9yY8xX',
      status: 'expired',
      expiresAt: '2026-11-01T00:00:00.000Z',
    });
    const revoked = mcpKey({
      id: MCP_KEY_ID_3,
      name: 'Agente antigo',
      keyPrefix: 'q1W2e3R4',
      status: 'revoked',
      revokedAt: '2026-11-10T09:00:00.000Z',
      revokedBy: { id: '0193a5b2-0000-7000-8000-000000000001', name: 'Ana Admin' },
    });
    open({ [LIST_API]: mcpKeyList([active, expired, revoked]) });
    const view = await table();

    expect(
      within(view)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Nome', 'Estado', 'Criada em', 'Expira em', 'Último uso', 'Revogada', 'Ações']);

    const first = within(rowOf('Agente de suporte'));
    expect(first.getByText('Começa com nuva_mcp_a1B2c3D4')).toBeTruthy();
    expect(first.getByText('Ativa')).toBeTruthy();
    expect(first.getByText(formatDateTime(active.createdAt))).toBeTruthy();
    expect(first.getByText(formatDateTime(active.expiresAt))).toBeTruthy();
    expect(first.getByText(`${formatDateTime(active.lastUsedAt)}, do IP 203.0.113.7`)).toBeTruthy();
    expect(first.getByRole('button', { name: 'Revogar a chave Agente de suporte' })).toBeTruthy();

    const second = within(rowOf('Relatórios'));
    expect(second.getByText('Expirada')).toBeTruthy();
    expect(second.getByText('Nunca usada')).toBeTruthy();
    // Chave expirada ainda pode ser revogada (spec 027).
    expect(second.getByRole('button', { name: 'Revogar a chave Relatórios' })).toBeTruthy();

    const third = within(rowOf('Agente antigo'));
    expect(third.getAllByText('Revogada').length).toBeGreaterThan(0);
    expect(third.getByText('Sem validade')).toBeTruthy();
    expect(third.getByText(`${formatDateTime(revoked.revokedAt)}, por Ana Admin`)).toBeTruthy();
    expect(third.queryByRole('button')).toBeNull();
    await expectNoAxeViolations();
  });

  it('emite com nome e validade e mostra o valor uma única vez, com endereço e cabeçalho', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    let issued = false;
    const view = open({
      [LIST_API]: () => mcpKeyList(issued ? [mcpKey()] : []),
      [CREATE_API]: async (request: Request) => {
        bodies.push(await request.json());
        issued = true;
        return new Response(JSON.stringify(mcpKeyCreated()), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const form = await openForm(user);
    await expectNoAxeViolations();

    const expires = localInput(30);
    await user.type(within(form).getByLabelText('Nome'), '  Agente de suporte  ');
    fireEvent.change(within(form).getByLabelText('Validade (opcional)'), {
      target: { value: expires },
    });
    await user.click(submit(form));

    const dialog = await screen.findByRole('dialog', { name: 'Chave emitida' });
    expect(bodies).toEqual([
      { name: 'Agente de suporte', expiresAt: new Date(expires).toISOString() },
    ]);
    expect(screen.queryByRole('dialog', { name: 'Emitir chave MCP' })).toBeNull();
    expect((within(dialog).getByLabelText('Valor da chave') as HTMLInputElement).value).toBe(
      MCP_KEY_VALUE,
    );
    expect((within(dialog).getByLabelText('Valor da chave') as HTMLInputElement).readOnly).toBe(
      true,
    );
    expect(within(dialog).getByText(/Ele não será mostrado de novo/)).toBeTruthy();
    expect(within(dialog).getByText(`${CONFIG.adminUrl}/mcp`)).toBeTruthy();
    expect(within(dialog).getByText(`Authorization: Bearer ${MCP_KEY_VALUE}`)).toBeTruthy();
    await expectNoAxeViolations();

    // A lista por trás já tem a chave nova, sem o valor.
    await waitFor(() => expect(screen.getByText('Começa com nuva_mcp_a1B2c3D4')).toBeTruthy());
    expect(calls(view.fetchMock).filter((call) => call === CREATE_API).length).toBe(1);
  });

  it('copia o valor para a área de transferência', async () => {
    const user = userEvent.setup();
    open({ [CREATE_API]: mcpKeyCreated() });
    const form = await openForm(user);
    await user.type(within(form).getByLabelText('Nome'), 'Agente');
    await user.click(submit(form));

    const dialog = await screen.findByRole('dialog', { name: 'Chave emitida' });
    await user.click(within(dialog).getByRole('button', { name: 'Copiar chave' }));
    expect(await navigator.clipboard.readText()).toBe(MCP_KEY_VALUE);
    expect(await screen.findByText('Chave copiada.')).toBeTruthy();
  });

  it('avisa quando a cópia falha e deixa o valor à mão', async () => {
    const user = userEvent.setup();
    open({ [CREATE_API]: mcpKeyCreated() });
    const form = await openForm(user);
    await user.type(within(form).getByLabelText('Nome'), 'Agente');
    await user.click(submit(form));

    const dialog = await screen.findByRole('dialog', { name: 'Chave emitida' });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('negado'));
    await user.click(within(dialog).getByRole('button', { name: 'Copiar chave' }));
    expect(await screen.findByText(/Não foi possível copiar/)).toBeTruthy();
    expect((within(dialog).getByLabelText('Valor da chave') as HTMLInputElement).value).toBe(
      MCP_KEY_VALUE,
    );
  });

  it('o valor some ao fechar o diálogo: nem na tela, nem no cache, nem no navegador, nem no console', async () => {
    const user = userEvent.setup();
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const view = open({ [CREATE_API]: mcpKeyCreated(), [LIST_API]: mcpKeyList([mcpKey()]) });
    const form = await openForm(user);
    await user.type(within(form).getByLabelText('Nome'), 'Agente');
    await user.click(submit(form));
    const dialog = await screen.findByRole('dialog', { name: 'Chave emitida' });

    // Com o diálogo aberto o valor está só na tela.
    const cached = () =>
      JSON.stringify([
        view.queryClient
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
        view.queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => [mutation.state.data, mutation.state.variables]),
      ]);
    const stored = () =>
      JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]);
    expect(cached()).not.toContain(MCP_KEY_VALUE);
    expect(stored()).not.toContain(MCP_KEY_VALUE);

    await user.click(within(dialog).getByRole('button', { name: 'Já copiei, fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(document.body.innerHTML).not.toContain(MCP_KEY_VALUE);
    expect(
      Array.from(document.querySelectorAll('input')).some((input) => input.value === MCP_KEY_VALUE),
    ).toBe(false);
    expect(cached()).not.toContain(MCP_KEY_VALUE);
    expect(stored()).not.toContain(MCP_KEY_VALUE);
    expect(view.router.state.location.pathname + view.router.state.location.search).toBe(PAGE);
    for (const spy of consoles) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(MCP_KEY_VALUE);
    }

    // Emitir de novo abre o formulário vazio; o valor anterior não volta.
    const again = await openForm(user);
    expect((within(again).getByLabelText('Nome') as HTMLInputElement).value).toBe('');
    expect(document.body.innerHTML).not.toContain(MCP_KEY_VALUE);
  });

  it('clique fora não fecha o diálogo do valor', async () => {
    const user = userEvent.setup();
    open({ [CREATE_API]: mcpKeyCreated() });
    const form = await openForm(user);
    await user.type(within(form).getByLabelText('Nome'), 'Agente');
    await user.click(submit(form));
    await screen.findByRole('dialog', { name: 'Chave emitida' });

    fireEvent.click(screen.getByTestId('dialog-backdrop'));
    expect(screen.getByRole('dialog', { name: 'Chave emitida' })).toBeTruthy();
  });

  it('valida nome e validade antes de chamar a API', async () => {
    const user = userEvent.setup();
    const view = open();
    const form = await openForm(user);

    await user.type(within(form).getByLabelText('Nome'), '   ');
    fireEvent.change(within(form).getByLabelText('Validade (opcional)'), {
      target: { value: localInput(-1) },
    });
    await user.click(submit(form));
    expect(within(form).getByText('Informe um nome de 1 a 60 caracteres.')).toBeTruthy();
    expect(
      within(form).getByText('A validade precisa ser uma data e hora no futuro.'),
    ).toBeTruthy();

    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'x'.repeat(61) } });
    await user.click(submit(form));
    expect(within(form).getByText('Informe um nome de 1 a 60 caracteres.')).toBeTruthy();
    expect(calls(view.fetchMock)).not.toContain(CREATE_API);
  });

  it('mostra as recusas da API: limite no topo, nome e validade no campo', async () => {
    const user = userEvent.setup();
    let refusal = problem(409, 'mcp_key_limit_reached');
    open({ [CREATE_API]: () => refusal.clone() });
    const form = await openForm(user);
    await user.type(within(form).getByLabelText('Nome'), 'Agente');

    await user.click(submit(form));
    expect((await within(form).findByRole('alert')).textContent).toContain(
      'Você atingiu o limite de chaves ativas.',
    );

    refusal = problem(422, 'mcp_key_name_invalid');
    await user.click(submit(form));
    expect(await within(form).findByText('O nome precisa ter de 1 a 60 caracteres.')).toBeTruthy();
    expect(within(form).queryByRole('alert')).toBeNull();

    refusal = problem(422, 'mcp_key_expires_at_invalid');
    await user.click(submit(form));
    expect(
      await within(form).findByText('A validade precisa ser uma data e hora no futuro.'),
    ).toBeTruthy();

    refusal = problem(403, 'permission_denied');
    await user.click(submit(form));
    expect((await within(form).findByRole('alert')).textContent).toContain(
      'Você não tem permissão para gerir chaves MCP.',
    );
    expect(screen.queryByRole('dialog', { name: 'Chave emitida' })).toBeNull();
  });

  it('revoga com confirmação que cita a chave e recarrega a lista', async () => {
    const user = userEvent.setup();
    let revoked = false;
    const view = open({
      [LIST_API]: () =>
        mcpKeyList([
          revoked
            ? mcpKey({
                status: 'revoked',
                revokedAt: '2026-11-28T12:00:00.000Z',
                revokedBy: { id: '0193a5b2-0000-7000-8000-000000000001', name: 'Ana Admin' },
              })
            : mcpKey(),
        ]),
      [REVOKE_API]: () => {
        revoked = true;
        return noContent();
      },
    });
    await table();
    await user.click(screen.getByRole('button', { name: 'Revogar a chave Agente de suporte' }));

    const confirm = await screen.findByRole('alertdialog', { name: 'Revogar a chave?' });
    expect(within(confirm).getByText('Agente de suporte')).toBeTruthy();
    expect(calls(view.fetchMock)).not.toContain(REVOKE_API);
    await expectNoAxeViolations();

    await user.click(within(confirm).getByRole('button', { name: 'Revogar' }));
    expect(await screen.findByText('Chave “Agente de suporte” revogada.')).toBeTruthy();
    await waitFor(() =>
      expect(
        within(rowOf('Agente de suporte')).queryByRole('button', { name: /Revogar/ }),
      ).toBeNull(),
    );
    expect(calls(view.fetchMock)).toContain(REVOKE_API);
  });

  it('admin vai de cada chave aos registros dela na auditoria; gerente não vê o link', async () => {
    const first = open({ [LIST_API]: mcpKeyList([mcpKey()]) });
    await table();
    expect(
      screen
        .getByRole('link', { name: 'Ver na auditoria os registros da chave Agente de suporte' })
        .getAttribute('href'),
    ).toBe(`/auditoria?mcpKeyId=${MCP_KEY_ID}`);
    first.unmount();

    open({ [LIST_API]: mcpKeyList([mcpKey()]) }, 'manager');
    await table();
    expect(screen.queryByRole('link', { name: /Ver na auditoria/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Revogar a chave Agente de suporte' })).toBeTruthy();
  });

  it('cancelar a confirmação não revoga', async () => {
    const user = userEvent.setup();
    const view = open({ [LIST_API]: mcpKeyList([mcpKey()]), [REVOKE_API]: noContent });
    await table();
    await user.click(screen.getByRole('button', { name: 'Revogar a chave Agente de suporte' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Revogar a chave?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls(view.fetchMock)).not.toContain(REVOKE_API);
  });

  it('chave já revogada: avisa e recarrega a lista', async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    open({
      [LIST_API]: () => {
        listCalls += 1;
        return mcpKeyList([mcpKey()]);
      },
      [REVOKE_API]: problem(409, 'mcp_key_already_revoked'),
    });
    await table();
    const before = listCalls;
    await user.click(screen.getByRole('button', { name: 'Revogar a chave Agente de suporte' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Revogar a chave?' });
    await user.click(within(confirm).getByRole('button', { name: 'Revogar' }));
    expect(await screen.findByText('Esta chave já estava revogada.')).toBeTruthy();
    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
  });

  it('falha ao carregar a lista oferece tentar de novo', async () => {
    const user = userEvent.setup();
    let fail = true;
    open({
      [LIST_API]: () => (fail ? problem(500, 'internal_error') : mcpKeyList([mcpKey()])),
    });
    expect(await screen.findByText('Não foi possível carregar as chaves')).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Agente de suporte')).toBeTruthy();
  });

  it('instrutor não vê o item no menu nem abre a tela', async () => {
    const view = renderApp(PAGE, { ...defaultRoutes('instructor'), [LIST_API]: mcpKeyList([]) });
    expect(await screen.findByText('Sem permissão')).toBeTruthy();
    expect(within(await findMenu()).queryByRole('link', { name: 'Chaves MCP' })).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(calls(view.fetchMock)).not.toContain(LIST_API);
  });

  it('o 403 da API na lista aparece na tela', async () => {
    open({ [LIST_API]: problem(403, 'permission_denied') }, 'manager');
    expect(await screen.findByText('Sem permissão')).toBeTruthy();
  });
});
