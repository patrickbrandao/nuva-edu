// Abre uma sessão do admin inicial pela API (spec 007, "Login por senha") e a guarda para os
// testes do painel. Uma só por execução: o login conta no limite por IP da autenticação.
import { type APIRequestContext, expect, test as setup } from '@playwright/test';
import { ADMIN_STATE } from '../support/auth-state.ts';
import { adminCredentials } from '../support/credentials.ts';
import { ADMIN_URL, USES_LOCAL_COMPOSE } from '../support/env.ts';

setup('sessão do admin inicial', async ({ request }) => {
  setup.setTimeout(600_000);
  const { email, password } = adminCredentials();
  const response = await request.post(`${ADMIN_URL}/api/v1/auth/login`, {
    data: { email, password },
  });
  expect(response.status(), 'POST /api/v1/auth/login do admin inicial').toBe(200);
  expect((await response.json()).user.role).toBe('admin');
  await request.storageState({ path: ADMIN_STATE });
  if (USES_LOCAL_COMPOSE) {
    await retireStaleManagers(request);
  }
});

// Meia hora por padrão; `NUVA_E2E_STALE_STAFF_MINUTES` muda o prazo (0 rebaixa todos).
const STALE_AFTER_MS = Number(process.env.NUVA_E2E_STALE_STAFF_MINUTES ?? 30) * 60 * 1000;

interface UserRow {
  id: string;
  email: string;
  createdAt: string;
}

/**
 * Rebaixa a aluno os gerentes de teste de execuções antigas (e-mail `e2e-manager-…@example.test`,
 * criados há mais de meia hora, para não tocar em execução vizinha em curso). Todo gerente ativo
 * é avisado de cada chamado e de cada denúncia; centenas deles, acumulados no banco local,
 * enchem a fila do worker e atrasam os e-mails que os testes esperam. Só no Compose local.
 */
async function retireStaleManagers(request: APIRequestContext): Promise<void> {
  const stale: string[] = [];
  let cursor: string | null = null;
  do {
    const query = `role=manager&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await request.get(`${ADMIN_URL}/api/v1/users?${query}`);
    expect(response.status(), 'GET /api/v1/users?role=manager').toBe(200);
    const page = (await response.json()) as { items: UserRow[]; nextCursor: string | null };
    for (const user of page.items) {
      const old = Date.now() - Date.parse(user.createdAt) >= STALE_AFTER_MS;
      if (old && /^e2e-manager-[^@]+@example\.test$/.test(user.email)) stale.push(user.id);
    }
    cursor = page.nextCursor ?? null;
  } while (cursor);
  if (stale.length === 0) return;

  const session = await request.get(`${ADMIN_URL}/api/v1/session`);
  const { csrfToken } = (await session.json()) as { csrfToken: string };
  for (const id of stale) {
    for (let attempt = 0; ; attempt += 1) {
      const response = await request.patch(`${ADMIN_URL}/api/v1/users/${id}/role`, {
        headers: { 'x-csrf-token': csrfToken },
        data: { role: 'student' },
      });
      if (response.status() === 429 && attempt < 20) {
        // Limite por sessão do painel: espera a janela andar e repete.
        await new Promise((done) => setTimeout(done, 5000));
        continue;
      }
      expect(response.status(), `PATCH /api/v1/users/${id}/role`).toBe(200);
      break;
    }
  }
}
