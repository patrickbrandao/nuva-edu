// Apoio aos fluxos do critério de saída da Fase 4 (fórum, moderação, chamados, eventos,
// novidades, notificações): alunos com e-mail confirmado, leitura das centrais e o relógio de
// teste dos chamados. O preparo vai pela API; o comportamento em teste fica nas telas.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type Browser, type BrowserContext, expect, type Page } from '@playwright/test';
import type { Student } from './accounts.ts';
import { ADMIN_URL, CLASSROOM_URL, ROOT_DIR } from './env.ts';
import { adminCall, siteApi, studentPage } from './fase2.ts';
import { isolatedRequest } from './isolated.ts';
import { linkIn, SUBJECTS, waitForMail } from './mailpit.ts';
import { classroom } from './vendas.ts';

const run = promisify(execFile);

export interface Learner {
  id: string;
  student: Student;
  page: Page;
  context: BrowserContext;
}

/**
 * Aluno novo com a sessão aberta e o e-mail confirmado. A confirmação usa o link do e-mail, mas
 * vai pela rede interna: é preparo, e pelo navegador contaria no limite de taxa por IP.
 */
export async function verifiedStudent(browser: Browser, tag: string): Promise<Learner> {
  const { student, page } = await studentPage(browser, tag);
  const mail = await waitForMail(student.email, SUBJECTS.verify);
  const token = new URL(linkIn(mail, '/confirmar')).searchParams.get('token');
  const response = await isolatedRequest('classroom-api', {
    path: '/api/v1/auth/email/verify',
    body: { token },
  });
  if (response.status >= 300) {
    throw new Error(`Confirmação do e-mail de ${student.email} respondeu ${response.status}`);
  }
  const { user } = await classroom<{ user: { id: string; emailVerified: boolean } }>(
    page,
    'GET',
    '/session',
    200,
  );
  expect(user.emailVerified, 'e-mail confirmado').toBe(true);
  return { id: user.id, student, page, context: page.context() };
}

/** Concessão manual de acesso a um produto (spec 010); devolve o direito criado. */
export async function grantAccess(
  admin: Page,
  userId: string,
  productType: 'course' | 'bundle' | 'ebook',
  productId: string,
): Promise<{ id: string }> {
  const response = await siteApi(admin, ADMIN_URL, 'POST', `/api/v1/users/${userId}/entitlements`, {
    productType,
    productId,
    reason: 'Acesso de teste da Fase 4',
  });
  expect([200, 201], `concessão: ${await response.text()}`).toContain(response.status());
  return (await response.json()) as { id: string };
}

export interface Notice {
  id: string;
  type: string;
  group: string;
  targetType: string | null;
  targetId: string | null;
  data: Record<string, unknown>;
  count: number;
  readAt: string | null;
}

/** Notificações da central do site aberto na página (as 50 mais recentes). */
export async function notices(page: Page, base: string): Promise<Notice[]> {
  const response = await page.request.get(`${base}/api/v1/notifications?limit=50`);
  expect(response.status(), `GET ${base}/api/v1/notifications`).toBe(200);
  return ((await response.json()) as { items: Notice[] }).items;
}

/** Espera a notificação do tipo (e do alvo, se dado) chegar à central; devolve-a. */
export async function waitForNotice(
  page: Page,
  base: string,
  type: string,
  targetId?: string,
  timeout = 30_000,
): Promise<Notice> {
  let found: Notice | undefined;
  await expect
    .poll(
      async () => {
        found = (await notices(page, base)).find(
          (item) => item.type === type && (targetId === undefined || item.targetId === targetId),
        );
        return found !== undefined;
      },
      { timeout, message: `notificação ${type} em ${base}` },
    )
    .toBe(true);
  return found as Notice;
}

/** Quantas notificações do tipo e do alvo a central tem agora. */
export async function countNotices(
  page: Page,
  base: string,
  type: string,
  targetId?: string,
): Promise<number> {
  return (await notices(page, base)).filter(
    (item) => item.type === type && (targetId === undefined || item.targetId === targetId),
  ).length;
}

/** Sino do classroom, com qualquer contagem. */
export function classroomBell(page: Page) {
  return page.getByRole('button', { name: /^Notificações, / });
}

/** Sino do painel, com qualquer contagem. */
export function adminBell(page: Page) {
  return page.getByRole('button', { name: /^Notificações: / });
}

export interface Category {
  id: string;
  kind: 'course' | 'free';
  courseId: string | null;
  audience: 'all' | 'active';
  name: string;
}

/** Categoria livre do fórum, criada pela equipe. */
export function freeCategory(admin: Page, name: string, audience: 'all' | 'active' = 'all') {
  return adminCall<Category>(admin, 'POST', '/api/v1/forum/categories', { name, audience });
}

export interface TopicDetail {
  topic: {
    id: string;
    categoryId: string;
    lessonId: string | null;
    title: string;
    status: string;
    postsCount: number;
  };
  bodyHtml: string;
  canWrite: boolean;
}

export interface Post {
  id: string;
  author: { id: string | null; displayName: string };
  bodyHtml: string;
  hiddenAt: string | null;
}

export function createTopic(page: Page, categoryId: string, title: string, bodyMd: string) {
  return classroom<TopicDetail>(page, 'POST', `/forum/categories/${categoryId}/topics`, 201, {
    title,
    bodyMd,
  });
}

export function replyTo(page: Page, topicId: string, bodyMd: string) {
  return classroom<Post>(page, 'POST', `/forum/topics/${topicId}/posts`, 201, { bodyMd });
}

export interface Ticket {
  id: string;
  number: number;
  status: string;
  kind: string;
  reportsCount: number;
  relation?: string;
  messages?: Array<{ bodyMd: string; bodyHtml: string; fromStaff: boolean }>;
}

// Só adianta a data da fixture; quem fecha o chamado é o worker real, pela tarefa da fila.
const TICKET_CLOCK = `
import { createDatabase, enqueue, loadConfig } from '@nuva-edu/core';
const [id] = JSON.parse(process.argv[1]);
const db = createDatabase({ connectionString: loadConfig().databaseUrl });
try {
  const old = new Date(Date.now() - 8 * 86400000);
  const result = await db.updateTable('tickets').set({ resolvedAt: old })
    .where('id', '=', id).where('status', '=', 'resolved').executeTakeFirst();
  console.log(String(result.numUpdatedRows));
  await enqueue(db, 'ticket.autoclose', {});
} finally {
  await db.destroy();
}
`;

/**
 * Envelhece em 8 dias a resolução do chamado e enfileira `ticket.autoclose` (spec 023, RNF-03):
 * o prazo padrão é de 7 dias e a tarefa é diária, então o teste não tem como esperar por ela.
 */
export async function ageResolvedTicket(id: string): Promise<void> {
  const { stdout } = await run(
    process.execPath,
    [
      'scripts/dev.mjs',
      'compose',
      'exec',
      '-T',
      'worker',
      'node',
      '--input-type=module',
      '-e',
      TICKET_CLOCK,
      JSON.stringify([id]),
    ],
    { cwd: ROOT_DIR, timeout: 20_000 },
  );
  expect(stdout.trim(), 'chamado resolvido envelhecido').toBe('1');
}

/** Data ISO a `minutes` minutos de agora (negativo: no passado). */
export function minutesFromNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

export const SUBJECTS_FASE4 = {
  ticketReply: /^Resposta ao seu chamado/,
  eventCreated: /^Novo evento da escola/,
  eventReminder: /^Lembrete de evento/,
  forumReply: /^Nova resposta no fórum/,
} as const;

export { CLASSROOM_URL };
