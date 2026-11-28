// Critério de saída da Fase 4 (specs/PLAN.md): fórum, moderação, chamados, eventos, novidades,
// notificações (sino, e-mail, preferências, descadastro) e SSE dos dois hosts. O preparo vai pela
// API; o comportamento em teste fica nas telas e nas respostas que o aluno e a equipe recebem.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { isolatedLogin } from '../support/accounts.ts';
import { collectCsp, watchCsp } from '../support/csp.ts';
import { ADMIN_URL, CLASSROOM_URL, USES_LOCAL_COMPOSE } from '../support/env.ts';
import {
  adminCall,
  adminPage,
  createStaff as createStaffAccount,
  learningPath,
  runTag,
  siteApi,
  staffPage,
} from '../support/fase2.ts';
import {
  adminBell,
  ageResolvedTicket,
  classroomBell,
  countNotices,
  createTopic,
  freeCategory,
  grantAccess,
  minutesFromNow,
  type Notice,
  notices,
  type Post,
  replyTo,
  SUBJECTS_FASE4,
  type Ticket,
  type TopicDetail,
  verifiedStudent,
  waitForNotice,
} from '../support/fase4.ts';
import { countMail, waitForMail } from '../support/mailpit.ts';
import { classroom, paidCourse } from '../support/vendas.ts';

test.skip(!USES_LOCAL_COMPOSE, 'Os fluxos da Fase 4 preparam contas pela rede interna do Compose.');

const IMAGE_HOST = 'https://imagens.nuva-e2e.test';
const IMAGE = readFileSync(resolve(import.meta.dirname, '..', 'fixtures', 'capa.png'));

interface AdminEvent {
  id: string;
  title: string;
  status: string;
  streamUrl: string | null;
}

interface Announcement {
  id: string;
  title: string;
  status: string;
  pinned: boolean;
}

/**
 * O responsável recebe dois `ticket.opened` do mesmo chamado, entregues pelo worker em momentos
 * diferentes: o da abertura (toda a equipe) e o da atribuição (`data.assigned`). Espera os dois,
 * separados ou fundidos numa notificação só, antes de o teste zerar a central.
 */
async function waitForAssignmentNotice(panel: Page, ticketId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const opened = (await notices(panel, ADMIN_URL)).filter(
          (item) => item.type === 'ticket.opened' && item.targetId === ticketId,
        );
        const total = opened.reduce((sum, item) => sum + item.count, 0);
        return total >= 2 && opened.some((item) => item.data.assigned === true || item.count >= 2);
      },
      { timeout: 30_000, message: 'avisos de abertura e de atribuição do chamado' },
    )
    .toBe(true);
}

/**
 * Equipe criada pelo teste em curso. Todo gerente ativo é avisado (sino e e-mail) de cada chamado
 * e de cada denúncia: gerente esquecido no banco multiplica a fila do worker das execuções
 * seguintes até os e-mails de confirmação passarem do prazo. Por isso cada teste rebaixa os seus.
 */
const createdStaff: string[] = [];

async function createStaff(admin: Page, role: 'instructor' | 'manager', name: string) {
  const staff = await createStaffAccount(admin, role, name);
  createdStaff.push(staff.id);
  return staff;
}

test.afterEach(async ({ browser }) => {
  if (createdStaff.length === 0) return;
  const admin = await adminPage(browser);
  for (const id of createdStaff.splice(0)) {
    await adminCall(admin, 'PATCH', `/api/v1/users/${id}/role`, { role: 'student' });
  }
  await admin.context().close();
});

/**
 * Suspende o usuário pelo painel. DEFEITO (tarefa 783, `nucleo`): a suspensão entra em deadlock
 * com a gravação de notificações do worker e a API devolve 500 de vez em quando. Até a correção,
 * o 500 é repetido (no máximo duas vezes); qualquer outra resposta falha na hora. Retirar a
 * repetição quando a 783 sair da fila.
 */
async function suspend(staff: Page, userId: string, kind: 'posting' | 'full', reason: string) {
  const path = `/api/v1/users/${userId}/suspend`;
  for (let attempt = 0; ; attempt += 1) {
    const response = await siteApi(staff, ADMIN_URL, 'POST', path, {
      kind,
      reason,
      durationDays: 1,
    });
    if (response.status() === 500 && attempt < 2) continue;
    expect(response.status(), `POST ${path}: ${await response.text()}`).toBe(200);
    return;
  }
}

function bellLabel(unread: number): string {
  if (unread === 0) return 'Notificações: nenhuma não lida';
  return unread === 1 ? 'Notificações: 1 não lida' : `Notificações: ${unread} não lidas`;
}

/**
 * Espera o sino do painel mostrar, sem recarregar, o mesmo total de não lidas da central no
 * servidor; devolve as não lidas. Todo gerente é avisado dos chamados abertos pelos outros testes
 * em paralelo, então o total não é fixo: o que o teste afirma é o que há (ou não) entre elas.
 */
async function bellInStep(panel: Page, timeout = 30_000): Promise<Notice[]> {
  let unread: Notice[] = [];
  await expect
    .poll(
      async () => {
        unread = (await notices(panel, ADMIN_URL)).filter((item) => item.readAt === null);
        return (await adminBell(panel).getAttribute('aria-label')) === bellLabel(unread.length);
      },
      { timeout, message: 'sino do painel igual à central do servidor' },
    )
    .toBe(true);
  return unread;
}

/**
 * Sessão própria de um gerente novo para o preparo do teste. A sessão do admin inicial é uma só
 * para a suíte inteira e tem limite de 300 pedidos por minuto: fica para o que só o admin faz
 * (preço do curso, auditoria).
 */
async function teamPage(browser: Browser, admin: Page, tag: string): Promise<Page> {
  return staffPage(browser, await createStaff(admin, 'manager', `Gerente preparo ${tag}`));
}

function createEvent(admin: Page, body: Record<string, unknown>) {
  return adminCall<{ items: AdminEvent[] }>(admin, 'POST', '/api/v1/events', {
    kind: 'live',
    descriptionMd: 'Encontro de teste da Fase 4.',
    ...body,
  });
}

async function publishedAnnouncement(admin: Page, body: Record<string, unknown>) {
  const draft = await adminCall<Announcement>(admin, 'POST', '/api/v1/announcements', {
    bodyMd: 'Aviso de teste da Fase 4.',
    ...body,
  });
  expect(draft.status).toBe('draft');
  return adminCall<Announcement>(
    admin,
    'POST',
    `/api/v1/announcements/${draft.id}/publish`,
    {},
    200,
  );
}

test('curso publicado ganha categoria e tópico da aula; comentário no player; sem direito não lê', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const course = await paidCourse(admin, `forum-${tag}`);
  const owner = await verifiedStudent(browser, `forum-dono-${tag}`);
  const outsider = await verifiedStudent(browser, `forum-fora-${tag}`);
  const grant = await grantAccess(staff, owner.id, 'course', course.id);

  // Publicar a aula criou o tópico; publicar o curso criou a categoria dele.
  let topicId = '';
  await expect
    .poll(
      async () => {
        const state = await classroom<{ topicId: string | null; canRead: boolean }>(
          owner.page,
          'GET',
          `/lessons/${course.lessonId}/topic`,
          200,
        );
        topicId = state.topicId ?? '';
        return state.canRead && topicId !== '';
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const lessonTopic = await classroom<TopicDetail>(
    owner.page,
    'GET',
    `/forum/topics/${topicId}`,
    200,
  );
  expect(lessonTopic.topic).toMatchObject({ lessonId: course.lessonId, title: 'Primeira aula' });
  expect(lessonTopic.canWrite).toBe(true);
  const category = await adminCall<{ kind: string; courseId: string }>(
    staff,
    'GET',
    `/api/v1/forum/categories/${lessonTopic.topic.categoryId}`,
  );
  expect(category).toMatchObject({ kind: 'course', courseId: course.id });

  // O comentário do player é a resposta do tópico da aula.
  const comment = `Comentário do player ${tag}`;
  await owner.page.goto(`${learningPath(course.slug)}/aulas/${course.lessonId}`);
  await owner.page.getByRole('tab', { name: 'Comentários' }).click();
  await owner.page.getByRole('button', { name: 'Responder', exact: true }).click();
  const composer = owner.page.getByRole('form', { name: 'Responder' });
  await composer.getByLabel('Mensagem').fill(comment);
  // A prévia do editor já mostra o texto: só a resposta do servidor prova que o comentário foi
  // gravado antes de a página mudar.
  const posted = owner.page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith(`/forum/topics/${topicId}/posts`),
  );
  await composer.getByRole('button', { name: 'Responder', exact: true }).click();
  expect((await posted).status()).toBe(201);
  await expect(owner.page.getByText(comment)).toBeVisible();
  await owner.page.goto(`${CLASSROOM_URL}/forum/t/${topicId}`);
  await expect(owner.page.getByRole('heading', { name: 'Primeira aula' })).toBeVisible();
  await expect(owner.page.getByText(comment)).toBeVisible();

  // Discussão livre na categoria do curso, achada pela busca só por quem tem o curso.
  const discussion = await createTopic(
    owner.page,
    lessonTopic.topic.categoryId,
    `Dúvida geral ${tag}`,
    'Onde fica o material de apoio?',
  );
  const search = (page: Page) =>
    classroom<{ items: Array<{ id: string }> }>(
      page,
      'GET',
      `/forum/search?q=${encodeURIComponent(`Dúvida geral ${tag}`)}`,
      200,
    );
  expect((await search(owner.page)).items.map((item) => item.id)).toContain(discussion.topic.id);

  // Quem não tem o curso não vê por busca nem por URL direta, e não escreve.
  expect((await search(outsider.page)).items).toEqual([]);
  await classroom(outsider.page, 'GET', `/forum/topics/${topicId}`, 404);
  await classroom(outsider.page, 'GET', `/forum/topics/${topicId}/posts`, 404);
  await classroom(outsider.page, 'POST', `/forum/topics/${topicId}/posts`, 404, {
    bodyMd: 'Não devia entrar.',
  });
  await outsider.page.goto(`${CLASSROOM_URL}/forum/t/${topicId}`);
  await expect(outsider.page.getByText('Não foi possível carregar o fórum')).toBeVisible();
  await expect(outsider.page.getByText(comment)).toHaveCount(0);

  // Perda de acesso: a categoria fecha para o aluno, e o que ele publicou continua lá.
  await adminCall(
    staff,
    'POST',
    `/api/v1/entitlements/${grant.id}/revoke`,
    { reason: 'Fim do acesso de teste' },
    200,
  );
  await expect
    .poll(
      async () =>
        (await owner.page.request.get(`${CLASSROOM_URL}/api/v1/forum/topics/${topicId}`)).status(),
      { timeout: 20_000 },
    )
    .toBe(404);
  await classroom(owner.page, 'POST', `/forum/topics/${topicId}/posts`, 404, {
    bodyMd: 'Depois da perda de acesso.',
  });
  const kept = await adminCall<{ items: Post[] }>(
    staff,
    'GET',
    `/api/v1/forum/topics/${topicId}/posts`,
  );
  expect(kept.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ author: expect.objectContaining({ id: owner.id }) }),
    ]),
  );
  expect(kept.items.some((post) => post.bodyHtml.includes(comment))).toBe(true);
});

test('Markdown perigoso fica inerte e imagem https passa pela CSP nos dois sites', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const category = await freeCategory(staff, `Livre ${tag}`);
  const author = await verifiedStudent(browser, `md-${tag}`);
  const body = [
    `Texto **seguro** ${tag}.`,
    '',
    '<script>window.__nuvaXss = 1</script>',
    '',
    '<img src="x" onerror="window.__nuvaXss = 2">',
    '',
    '[link perigoso](javascript:window.__nuvaXss=3)',
    '',
    '[link bom](https://example.test/ok)',
    '',
    `![Foto de teste](${IMAGE_HOST}/foto-${tag}.png)`,
    '',
    '![Imagem http](http://imagens.nuva-e2e.test/insegura.png)',
  ].join('\n');
  const created = await createTopic(author.page, category.id, `Markdown ${tag}`, body);
  expect(created.bodyHtml).not.toMatch(/<script|<img[^>]+onerror|href="javascript:/i);
  expect(created.bodyHtml).not.toContain('http://imagens.nuva-e2e.test');

  const check = async (page: Page, url: string) => {
    await page
      .context()
      .route(`${IMAGE_HOST}/**`, (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', body: IMAGE }),
      );
    const watch = await watchCsp(page);
    await page.goto(url);
    await expect(page.getByText(`seguro ${tag}`)).toBeVisible();
    const image = page.getByRole('img', { name: 'Foto de teste' });
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    const good = page.getByRole('link', { name: /link bom/ });
    await expect(good).toHaveAttribute('rel', /nofollow/);
    await expect(good).toHaveAttribute('target', '_blank');
    expect(
      await page.evaluate(() => ({
        flag: (window as Window & { __nuvaXss?: number }).__nuvaXss ?? null,
        active: document.querySelectorAll(
          'main script, main [onerror], main a[href^="javascript:"], main img[src^="http:"]',
        ).length,
      })),
    ).toEqual({ flag: null, active: 0 });
    await collectCsp(page, watch);
    watch.assertClean();
  };
  await check(author.page, `${CLASSROOM_URL}/forum/t/${created.topic.id}`);
  await check(staff, `${ADMIN_URL}/forum/t/${created.topic.id}`);
});

test('denúncia chega à fila, cinco denunciantes ocultam e o gerente modera com auditoria', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const manager = await createStaff(admin, 'manager', `Gerente moderação ${tag}`);
  const panel = await staffPage(browser, manager);
  const category = await freeCategory(staff, `Moderação ${tag}`);
  const author = await verifiedStudent(browser, `mod-autor-${tag}`);
  const reporters = await Promise.all(
    [1, 2, 3, 4, 5].map((n) => verifiedStudent(browser, `mod-den${n}-${tag}`)),
  );
  const reader = await verifiedStudent(browser, `mod-leitor-${tag}`);
  const title = `Tópico denunciado ${tag}`;
  const topic = await createTopic(author.page, category.id, title, 'Tópico em ordem.');
  const spam = await replyTo(author.page, topic.topic.id, `Propaganda repetida ${tag}`);
  const rude = await replyTo(author.page, topic.topic.id, `Resposta grosseira ${tag}`);
  const topicUrl = `${CLASSROOM_URL}/forum/t/${topic.topic.id}`;

  // Primeira denúncia pela tela; o próprio conteúdo não se denuncia.
  const first = reporters[0];
  if (!first) throw new Error('Sem denunciante.');
  await first.page.goto(topicUrl);
  const card = first.page.getByRole('article').filter({ hasText: `Propaganda repetida ${tag}` });
  await card.getByRole('button', { name: 'Denunciar' }).click();
  const dialog = first.page.getByRole('dialog', { name: 'Denunciar' });
  await dialog.getByRole('radio', { name: 'Spam' }).check();
  await dialog.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(first.page.getByText('Denúncia enviada.')).toBeVisible();
  await classroom(author.page, 'POST', '/reports', 422, {
    targetType: 'forum_post',
    targetId: spam.id,
    reason: 'spam',
  });

  // A denúncia aparece na fila do gerente, com a contagem, e avisa a equipe.
  await panel.goto(`${ADMIN_URL}/denuncias`);
  await expect(panel.getByRole('heading', { name: 'Denúncias', level: 1 })).toBeVisible();
  const queue = () =>
    adminCall<{ items: Array<{ targetId: string; reporterCount: number; hidden: boolean }> }>(
      panel,
      'GET',
      '/api/v1/moderation/queue?targetType=forum_post&limit=100',
    );
  expect((await queue()).items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ targetId: spam.id, reporterCount: 1, hidden: false }),
    ]),
  );
  await waitForNotice(panel, ADMIN_URL, 'report.created');

  // Cinco denunciantes distintos ocultam sozinhos; repetir a própria denúncia não conta.
  await classroom(first.page, 'POST', '/reports', 200, {
    targetType: 'forum_post',
    targetId: spam.id,
    reason: 'spam',
  });
  for (const reporter of reporters.slice(1)) {
    await classroom(reporter.page, 'POST', '/reports', 201, {
      targetType: 'forum_post',
      targetId: spam.id,
      reason: 'spam',
    });
  }
  const visibleTo = async (page: Page, text: string) => {
    const posts = await classroom<{ items: Post[] }>(
      page,
      'GET',
      `/forum/topics/${topic.topic.id}/posts`,
      200,
    );
    return posts.items.some((post) => post.bodyHtml.includes(text));
  };
  await expect
    .poll(() => visibleTo(reader.page, `Propaganda repetida ${tag}`), { timeout: 20_000 })
    .toBe(false);
  expect((await queue()).items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ targetId: spam.id, reporterCount: 5, hidden: true }),
    ]),
  );
  // O autor continua vendo, com o aviso da moderação.
  await author.page.goto(topicUrl);
  await expect(author.page.getByText('Ocultado pela moderação').first()).toBeVisible();

  // O gerente oculta outra resposta pela tela, com motivo.
  await classroom(first.page, 'POST', '/reports', 201, {
    targetType: 'forum_post',
    targetId: rude.id,
    reason: 'harassment',
  });
  await panel.goto(`${ADMIN_URL}/denuncias/forum_post/${rude.id}`);
  await expect(panel.getByRole('heading', { name: 'Conteúdo denunciado' })).toBeVisible();
  await expect(panel.getByText(`Resposta grosseira ${tag}`).first()).toBeVisible();
  await expect(panel.getByText(first.student.name).first()).toBeVisible();
  await panel.getByRole('button', { name: 'Ocultar', exact: true }).click();
  await panel.getByLabel('Motivo').fill(`Ofensa a colegas ${tag}`);
  await panel.getByRole('button', { name: 'Salvar' }).click();
  await expect(panel.getByText('Alteração salva.')).toBeVisible();
  expect(await visibleTo(reader.page, `Resposta grosseira ${tag}`)).toBe(false);

  // Registro em `moderation_actions` (histórico do autor) e na auditoria, com o moderador.
  const history = await adminCall<{
    items: Array<{ action: string; targetId: string; moderator: { id: string }; reason: string }>;
  }>(panel, 'GET', `/api/v1/users/${author.id}/moderation-history`);
  expect(history.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: 'hide',
        targetId: rude.id,
        moderator: expect.objectContaining({ id: manager.id }),
        reason: `Ofensa a colegas ${tag}`,
      }),
    ]),
  );
  const audit = await adminCall<{ items: Array<{ action: string; actorId?: string }> }>(
    admin,
    'GET',
    `/api/v1/audit?targetType=forum_post&targetId=${rude.id}`,
  );
  expect(audit.items.length).toBeGreaterThan(0);
  expect(JSON.stringify(audit.items)).toContain(manager.id);

  // O autor é avisado; o denunciante vê "Analisada", sem a punição.
  await waitForNotice(author.page, CLASSROOM_URL, 'moderation.content_hidden');
  await first.page.goto(`${CLASSROOM_URL}/forum/denuncias`);
  await expect(first.page.getByText('Assédio ou ofensa · Analisada')).toBeVisible();
  await expect(first.page.getByText(`Ofensa a colegas ${tag}`)).toHaveCount(0);
});

test('chamado: abertura sem compra, resposta com sino e e-mail, nota interna, resolução e autoclose', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const manager = await createStaff(admin, 'manager', `Gerente suporte ${tag}`);
  const panel = await staffPage(browser, manager);
  const { student, page } = await verifiedStudent(browser, `chamado-${tag}`);
  const subject = `Dúvida sobre o acesso ${tag}`;

  // O aluno, sem nenhuma compra, abre o chamado pela tela.
  await page.goto(`${CLASSROOM_URL}/suporte/novo`);
  const form = page.getByRole('form', { name: 'Novo chamado' });
  await form.getByLabel('Assunto').fill(subject);
  await form.getByLabel('Descrição').fill('Não encontrei onde ver os meus cursos.');
  await form.getByRole('button', { name: 'Abrir chamado' }).click();
  await expect(page).toHaveURL(/\/suporte\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: subject })).toBeVisible();
  const ticketId = page.url().split('/').pop() ?? '';
  await expect(page.getByText('Aguardando a equipe').first()).toBeVisible();

  // A equipe é avisada e responde pela tela: uma nota interna e uma resposta ao aluno.
  await waitForNotice(panel, ADMIN_URL, 'ticket.opened', ticketId);
  await expect(classroomBell(page)).toHaveAccessibleName('Notificações, nenhuma não lida');
  await panel.goto(`${ADMIN_URL}/chamados/${ticketId}`);
  await expect(panel.getByRole('heading', { name: new RegExp(subject) })).toBeVisible();
  const reply = panel.getByRole('form', { name: 'Responder ao chamado' });
  const note = `Nota só da equipe ${tag}`;
  await reply.getByLabel('Mensagem').fill(note);
  const internal = reply.getByRole('checkbox', { name: 'Nota interna' });
  await internal.focus();
  await panel.keyboard.press('Space');
  await expect(internal).toBeChecked();
  await reply.getByRole('button', { name: 'Gravar nota interna' }).click();
  await expect(panel.getByText('Nota interna gravada.')).toBeVisible();
  const answer = `Seus cursos ficam em Meus cursos ${tag}`;
  await internal.focus();
  await panel.keyboard.press('Space');
  await expect(internal).not.toBeChecked();
  await reply.getByLabel('Mensagem').fill(answer);
  await reply.getByRole('button', { name: 'Enviar resposta' }).click();
  await expect(panel.getByText('Resposta enviada.')).toBeVisible();

  // O sino do aluno sobe sem recarregar, e o e-mail chega.
  await expect(classroomBell(page)).toHaveAccessibleName('Notificações, 1 não lida', {
    timeout: 30_000,
  });
  await waitForNotice(page, CLASSROOM_URL, 'ticket.reply', ticketId);
  const mail = await waitForMail(student.email, SUBJECTS_FASE4.ticketReply);
  expect(mail.text).not.toContain(note);

  // O aluno vê a resposta e o estado; a nota interna não sai pela classroom-api.
  await page.reload();
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.getByText('Aguardando você').first()).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
  const raw = await page.request.get(`${CLASSROOM_URL}/api/v1/tickets/${ticketId}`);
  expect(await raw.text()).not.toContain(note);
  const list = await page.request.get(`${CLASSROOM_URL}/api/v1/tickets`);
  expect(await list.text()).not.toContain(note);

  // O aluno responde (reabre) e a equipe resolve; o aluno é avisado da mudança de estado.
  const back = page.getByRole('form', { name: 'Responder ao chamado' });
  await back.getByLabel('Sua mensagem').fill('Achei, obrigado!');
  await back.getByRole('button', { name: 'Enviar resposta' }).click();
  await expect(page.getByText('Aguardando a equipe').first()).toBeVisible();
  await waitForNotice(panel, ADMIN_URL, 'ticket.user_reply', ticketId);
  await adminCall(panel, 'PATCH', `/api/v1/tickets/${ticketId}`, { status: 'resolved' });
  await waitForNotice(page, CLASSROOM_URL, 'ticket.status_changed', ticketId);

  // Resolvido há mais de 7 dias: a tarefa `ticket.autoclose` encerra, e o chamado não aceita mais
  // respostas.
  await ageResolvedTicket(ticketId);
  await expect
    .poll(async () => (await classroom<Ticket>(page, 'GET', `/tickets/${ticketId}`, 200)).status, {
      timeout: 30_000,
    })
    .toBe('closed');
  await page.reload();
  await expect(
    page.getByText(/Este chamado foi encerrado e não aceita novas respostas/),
  ).toBeVisible();
  await classroom(page, 'POST', `/tickets/${ticketId}/messages`, 409, { bodyMd: 'Ainda aí?' });

  // Trilha de auditoria da abertura, da resposta e das mudanças de estado.
  const audit = await adminCall<{ items: Array<{ action: string }> }>(
    admin,
    'GET',
    `/api/v1/audit?targetType=ticket&targetId=${ticketId}&limit=100`,
  );
  const actions = audit.items.map((entry) => entry.action);
  expect(actions).toEqual(
    expect.arrayContaining(['ticket.open', 'ticket.reply', 'ticket.set_status']),
  );
});

test('relatos do mesmo link somam num chamado; suspensão full bloqueia o suporte, posting não', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const course = await paidCourse(admin, `link-${tag}`);
  const first = await verifiedStudent(browser, `link-a-${tag}`);
  const second = await verifiedStudent(browser, `link-b-${tag}`);
  const outsider = await verifiedStudent(browser, `link-c-${tag}`);
  await grantAccess(staff, first.id, 'course', course.id);
  await grantAccess(staff, second.id, 'course', course.id);
  const lesson = (page: Page) =>
    page.request.get(`${CLASSROOM_URL}/api/v1/lessons/${course.lessonId}`);
  await expect
    .poll(async () => (await lesson(second.page)).status(), { timeout: 20_000 })
    .toBe(200);
  await expect.poll(async () => (await lesson(first.page)).status(), { timeout: 20_000 }).toBe(200);

  // "Reportar problema" no player abre o chamado já preenchido pelo servidor.
  await first.page.goto(`${learningPath(course.slug)}/aulas/${course.lessonId}`);
  await first.page.getByRole('button', { name: /^Reportar problema/ }).click();
  const dialog = first.page.getByRole('dialog', { name: 'Reportar problema' });
  await dialog.getByLabel(/Observação/).fill('O vídeo não carrega.');
  await dialog.getByRole('button', { name: 'Enviar relato' }).click();
  await expect(first.page.getByText(/Chamado nº \d+ aberto/)).toBeVisible();
  const mine = await classroom<{ items: Ticket[] }>(first.page, 'GET', '/tickets', 200);
  const ticket = mine.items.find((item) => item.kind === 'broken_link');
  if (!ticket) throw new Error('O relato não abriu chamado.');
  expect(ticket).toMatchObject({ reportsCount: 1, relation: 'owner' });

  // O segundo relato soma ao mesmo chamado; quem só acompanha não vê as mensagens nem responde.
  const merged = await second.page.request.post(
    `${CLASSROOM_URL}/api/v1/lessons/${course.lessonId}/report-link`,
    {
      headers: {
        'x-csrf-token': (
          await classroom<{ csrfToken: string }>(second.page, 'GET', '/session', 200)
        ).csrfToken,
      },
      data: { note: 'Comigo também.' },
    },
  );
  expect(merged.status(), await merged.text()).toBe(200);
  expect(await merged.json()).toMatchObject({
    merged: true,
    ticket: { id: ticket.id, reportsCount: 2, relation: 'follower' },
  });
  const followed = await classroom<Ticket>(second.page, 'GET', `/tickets/${ticket.id}`, 200);
  expect(JSON.stringify(followed.messages)).not.toContain('O vídeo não carrega.');
  await classroom(second.page, 'POST', `/tickets/${ticket.id}/messages`, 403, {
    bodyMd: 'Eu também.',
  });
  await second.page.goto(`${CLASSROOM_URL}/suporte/${ticket.id}`);
  await expect(second.page.getByText('2 alunos relataram')).toBeVisible();
  await expect(second.page.getByText('Você acompanha').first()).toBeVisible();
  // Sem acesso ao conteúdo não há relato.
  await classroom(outsider.page, 'POST', `/lessons/${course.lessonId}/report-link`, 403, {});

  // Suspensão `posting` não impede o suporte.
  await suspend(staff, second.id, 'posting', 'Teste de suspensão de publicações');
  await classroom(second.page, 'GET', `/tickets/${ticket.id}`, 200);
  await classroom(second.page, 'POST', '/tickets', 201, {
    kind: 'question',
    subject: `Chamado com publicações restritas ${tag}`,
    bodyMd: 'Consigo abrir chamado?',
  });

  // Suspensão `full`: a sessão cai, o link antigo do chamado não abre e o login é recusado.
  await suspend(staff, first.id, 'full', 'Teste de suspensão total');
  const blocked = async (path: string) =>
    (await first.page.request.get(`${CLASSROOM_URL}/api/v1${path}`)).status();
  expect(await blocked(`/tickets/${ticket.id}`)).toBe(401);
  expect(await blocked('/tickets')).toBe(401);
  await first.page.goto(`${CLASSROOM_URL}/suporte/${ticket.id}`);
  await expect(first.page.getByText('O vídeo não carrega.')).toHaveCount(0);
  await expect(first.page.getByRole('heading', { name: /Chamado nº/ })).toHaveCount(0);
  await expect(first.page.getByRole('link', { name: 'Entrar' }).first()).toBeVisible();
  const refused = await isolatedLogin('classroom-api', first.student.email, first.student.password);
  expect(refused.status).not.toBe(200);
  expect(refused.cookies.nuva_classroom_session).toBeUndefined();

  // Retirada a suspensão, o acesso normal volta.
  await adminCall(
    staff,
    'POST',
    `/api/v1/users/${first.id}/unsuspend`,
    { reason: 'Fim do teste' },
    200,
  );
  const again = await isolatedLogin('classroom-api', first.student.email, first.student.password);
  expect(again.status).toBe(200);
  const cookie = again.cookies.nuva_classroom_session;
  const restored = await first.page.request.get(`${CLASSROOM_URL}/api/v1/tickets/${ticket.id}`, {
    headers: { cookie: `nuva_classroom_session=${cookie}` },
  });
  expect(restored.status()).toBe(200);
});

test('evento restrito mostra o bloqueio, entrega o link só na janela e ao público, lembra e aponta a gravação', async ({
  browser,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const course = await paidCourse(admin, `evento-${tag}`);
  const member = await verifiedStudent(browser, `evento-a-${tag}`);
  const outsider = await verifiedStudent(browser, `evento-b-${tag}`);
  await grantAccess(staff, member.id, 'course', course.id);
  await expect
    .poll(
      async () =>
        (
          await member.page.request.get(`${CLASSROOM_URL}/api/v1/lessons/${course.lessonId}`)
        ).status(),
      { timeout: 20_000 },
    )
    .toBe(200);
  const title = `Live exclusiva ${tag}`;
  const streamUrl = `https://transmissao.example.test/${tag}`;
  const created = await createEvent(staff, {
    title,
    startsAt: minutesFromNow(25),
    endsAt: minutesFromNow(85),
    streamUrl,
    audience: 'product',
    products: [{ productType: 'course', productId: course.id }],
  });
  const event = created.items[0];
  if (!event) throw new Error('O evento não foi criado.');

  // Criação e lembrete (faltam menos de 30 minutos) avisam só o público, na central e por e-mail.
  await waitForNotice(member.page, CLASSROOM_URL, 'event.created', event.id);
  await waitForNotice(member.page, CLASSROOM_URL, 'event.reminder', event.id);
  await waitForMail(member.student.email, SUBJECTS_FASE4.eventCreated);
  await waitForMail(member.student.email, SUBJECTS_FASE4.eventReminder);
  expect(await countNotices(outsider.page, CLASSROOM_URL, 'event.created', event.id)).toBe(0);
  expect(await countNotices(outsider.page, CLASSROOM_URL, 'event.reminder', event.id)).toBe(0);
  expect(await countMail(outsider.student.email, SUBJECTS_FASE4.eventCreated)).toBe(0);

  // Fora do público: vê o evento com o bloqueio e o caminho, nunca o link.
  await outsider.page.goto(`${CLASSROOM_URL}/calendario/${event.id}`);
  await expect(outsider.page.getByRole('heading', { name: title })).toBeVisible();
  await expect(outsider.page.getByText('Exclusivo para alunos')).toBeVisible();
  await expect(
    outsider.page.getByRole('list', { name: 'Produtos que dão acesso' }).getByRole('link'),
  ).toHaveCount(1);
  await expect(outsider.page.getByRole('button', { name: /Entrar na transmissão/ })).toHaveCount(0);
  const denied = await outsider.page.request.get(`${CLASSROOM_URL}/api/v1/events/${event.id}/join`);
  expect(denied.status()).toBe(403);
  const outside = await outsider.page.request.get(`${CLASSROOM_URL}/api/v1/events/${event.id}`);
  expect(await outside.text()).not.toContain(streamUrl);
  expect(await denied.text()).not.toContain(streamUrl);

  // No público, antes da janela de 15 minutos: 409 com o horário de abertura.
  const early = await member.page.request.get(`${CLASSROOM_URL}/api/v1/events/${event.id}/join`);
  expect(early.status()).toBe(409);
  expect(await early.text()).toContain('event_not_open');
  expect(await early.text()).not.toContain(streamUrl);
  await member.page.goto(`${CLASSROOM_URL}/calendario/${event.id}`);
  await expect(
    member.page.getByText(/A entrada abre em .+, 15 minutos antes do início\./),
  ).toBeVisible();

  // Na janela: o link é entregue pela tela.
  await adminCall(staff, 'PATCH', `/api/v1/events/${event.id}`, {
    startsAt: minutesFromNow(10),
    endsAt: minutesFromNow(70),
  });
  await member.page.reload();
  const popup = member.page.context().waitForEvent('page');
  await member.page.getByRole('button', { name: `Entrar na transmissão: ${title}` }).click();
  await expect(member.page.getByRole('link', { name: 'Abrir a transmissão' })).toHaveAttribute(
    'href',
    streamUrl,
  );
  await (await popup).close();
  // A agenda do mês lista o evento.
  await member.page.goto(`${CLASSROOM_URL}/calendario`);
  await expect(member.page.getByText(title).first()).toBeVisible();

  // Evento encerrado com gravação: sem link, e a aba "Gravações" leva à aula.
  const pastTitle = `Live gravada ${tag}`;
  const past = await createEvent(staff, {
    title: pastTitle,
    startsAt: minutesFromNow(-120),
    endsAt: minutesFromNow(-60),
    streamUrl,
    audience: 'product',
    products: [{ productType: 'course', productId: course.id }],
    courseId: course.id,
    recordingLessonId: course.lessonId,
  });
  const pastEvent = past.items[0];
  if (!pastEvent) throw new Error('O evento passado não foi criado.');
  const ended = await member.page.request.get(
    `${CLASSROOM_URL}/api/v1/events/${pastEvent.id}/join`,
  );
  expect(ended.status()).toBe(409);
  expect(await ended.text()).toContain('event_ended');
  await member.page.goto(`${CLASSROOM_URL}/calendario`);
  await member.page.getByRole('tab', { name: 'Gravações' }).click();
  const recording = member.page
    .getByRole('list', { name: 'Gravações de eventos' })
    .getByRole('listitem')
    .filter({ hasText: pastTitle });
  await recording.getByRole('link', { name: /Assistir à gravação/ }).click();
  await expect(member.page).toHaveURL(new RegExp(`/aulas/${course.lessonId}`));

  // Cancelar avisa o público e tira o link do ar.
  await adminCall(staff, 'POST', `/api/v1/events/${event.id}/cancel`, undefined, 200);
  await waitForNotice(member.page, CLASSROOM_URL, 'event.canceled', event.id);
  const canceled = await member.page.request.get(`${CLASSROOM_URL}/api/v1/events/${event.id}/join`);
  expect(canceled.status()).toBe(404);
  // O painel lista os eventos da equipe, do mais recente ao mais antigo. O evento de duas horas
  // atrás pode ficar além da primeira página no banco compartilhado; o de agora abre a lista.
  await staff.goto(`${ADMIN_URL}/eventos`);
  await expect(staff.getByText(title).first()).toBeVisible();
});

test('novidade respeita público, agenda, fixação, contador e SSE', async ({ browser }) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const course = await paidCourse(admin, `novidade-${tag}`);
  const member = await verifiedStudent(browser, `novidade-a-${tag}`);
  const outsider = await verifiedStudent(browser, `novidade-b-${tag}`);
  await grantAccess(staff, member.id, 'course', course.id);
  await expect
    .poll(
      async () =>
        (
          await member.page.request.get(`${CLASSROOM_URL}/api/v1/lessons/${course.lessonId}`)
        ).status(),
      { timeout: 20_000 },
    )
    .toBe(200);
  const unread = async (page: Page) =>
    (await classroom<{ unreadCount: number }>(page, 'GET', '/announcements/unread-count', 200))
      .unreadCount;
  // Novidades anteriores ao cadastro não contam como não lidas.
  expect(await unread(member.page)).toBe(0);
  expect(await unread(outsider.page)).toBe(0);

  // Com o classroom aberto, publicar para o produto sobe o contador do menu sem recarregar.
  await member.page.goto(`${CLASSROOM_URL}/`);
  await outsider.page.goto(`${CLASSROOM_URL}/`);
  const menu = (page: Page) => page.getByRole('navigation', { name: 'Menu principal' });
  await expect(
    menu(member.page).getByRole('link', { name: 'Novidades', exact: true }),
  ).toBeVisible();
  const restricted = await publishedAnnouncement(staff, {
    title: `Aviso do curso ${tag}`,
    audience: 'product',
    products: [{ productType: 'course', productId: course.id }],
    notify: true,
  });
  expect(restricted.status).toBe('published');
  await expect(menu(member.page).getByRole('link', { name: 'Novidades (1 nova)' })).toBeVisible({
    timeout: 30_000,
  });
  await waitForNotice(member.page, CLASSROOM_URL, 'announcement.published', restricted.id);

  // Fora do público: não conta, não lista, não abre.
  expect(await unread(outsider.page)).toBe(0);
  await classroom(outsider.page, 'GET', `/announcements/${restricted.id}`, 404);
  await outsider.page.goto(`${CLASSROOM_URL}/novidades`);
  await expect(outsider.page.getByRole('heading', { name: 'Novidades', level: 1 })).toBeVisible();
  await expect(outsider.page.getByText(`Aviso do curso ${tag}`)).toHaveCount(0);
  expect(
    await countNotices(outsider.page, CLASSROOM_URL, 'announcement.published', restricted.id),
  ).toBe(0);

  // Agendada: fica fora do mural até o horário e sai sozinha, com no máximo 1 minuto de atraso.
  const scheduledTitle = `Aviso agendado ${tag}`;
  const draft = await adminCall<Announcement>(staff, 'POST', '/api/v1/announcements', {
    title: scheduledTitle,
    bodyMd: 'Sai em instantes.',
    audience: 'all',
  });
  const publishAt = new Date(Date.now() + 8_000);
  const scheduled = await adminCall<Announcement>(
    staff,
    'POST',
    `/api/v1/announcements/${draft.id}/publish`,
    { publishAt: publishAt.toISOString() },
    200,
  );
  expect(scheduled.status).toBe('scheduled');
  await classroom(member.page, 'GET', `/announcements/${draft.id}`, 404);
  await expect
    .poll(
      async () =>
        (
          await member.page.request.get(`${CLASSROOM_URL}/api/v1/announcements/${draft.id}`)
        ).status(),
      { timeout: 75_000, intervals: [1_000] },
    )
    .toBe(200);
  expect(Date.now() - publishAt.getTime()).toBeLessThan(62_000);
  await expect(menu(member.page).getByRole('link', { name: 'Novidades (2 novas)' })).toBeVisible({
    timeout: 30_000,
  });

  // Fixação: no máximo três fixadas na escola; a fixada vem antes das outras no mural.
  const all = await adminCall<{ items: Announcement[] }>(
    staff,
    'GET',
    '/api/v1/announcements?status=published&limit=100',
  );
  const free = Math.max(0, 3 - all.items.filter((item) => item.pinned).length);
  const pinned: Announcement[] = [];
  try {
    for (let n = 0; n < free; n += 1) {
      const item = await publishedAnnouncement(staff, {
        title: `Aviso fixado ${n + 1} ${tag}`,
        audience: 'all',
        pinned: true,
      });
      expect(item.pinned).toBe(true);
      pinned.push(item);
    }
    const refused = await adminCall<{ error?: { code?: string }; code?: string }>(
      staff,
      'POST',
      '/api/v1/announcements',
      {
        title: `Aviso fixado demais ${tag}`,
        bodyMd: 'Quarta fixada.',
        audience: 'all',
        pinned: true,
      },
      422,
    );
    expect(JSON.stringify(refused)).toContain('announcement_pinned_limit');

    // Abrir o mural mostra as do público, fixadas no topo, e zera o contador.
    await member.page.getByRole('link', { name: /^Novidades \(/ }).click();
    const wall = member.page.getByRole('list', { name: 'Novidades da escola' });
    await expect(wall.getByText(`Aviso do curso ${tag}`)).toBeVisible();
    await expect(wall.getByText(scheduledTitle)).toBeVisible();
    const order = await wall.getByRole('listitem').allInnerTexts();
    const firstPinned = pinned[0];
    if (firstPinned) {
      const pinnedAt = order.findIndex((text) => text.includes(firstPinned.title));
      const plainAt = order.findIndex((text) => text.includes(`Aviso do curso ${tag}`));
      expect(pinnedAt).toBeGreaterThanOrEqual(0);
      expect(pinnedAt).toBeLessThan(plainAt);
    }
    await expect(
      menu(member.page).getByRole('link', { name: 'Novidades', exact: true }),
    ).toBeVisible();
    expect(await unread(member.page)).toBe(0);
  } finally {
    for (const item of pinned) {
      await adminCall(staff, 'DELETE', `/api/v1/announcements/${item.id}`, undefined, 204);
    }
  }
  // O painel lista as novidades da equipe.
  await staff.goto(`${ADMIN_URL}/novidades`);
  await expect(staff.getByText(scheduledTitle).first()).toBeVisible();
});

test('sino do admin recebe só o evento do titular, e o stream recusa quem não tem sessão', async ({
  browser,
  request,
}) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const assignee = await createStaff(admin, 'manager', `Gerente titular ${tag}`);
  const other = await createStaff(admin, 'manager', `Gerente vizinho ${tag}`);
  const titular = await staffPage(browser, assignee);
  const neighbor = await staffPage(browser, other);
  const { page } = await verifiedStudent(browser, `sse-${tag}`);

  // Sem sessão o stream responde 401; o cookie do classroom não vale no staff.
  expect((await request.get(`${ADMIN_URL}/api/v1/stream`)).status()).toBe(401);
  const cookies = await page.context().cookies(CLASSROOM_URL);
  const classroomCookie = cookies.find((cookie) => cookie.name === 'nuva_classroom_session');
  const foreign = await request.get(`${ADMIN_URL}/api/v1/stream`, {
    headers: { cookie: `nuva_admin_session=${classroomCookie?.value ?? ''}` },
  });
  expect(foreign.status()).toBe(401);
  expect((await request.get(`${CLASSROOM_URL}/api/v1/stream`)).status()).toBe(401);

  const ticket = await classroom<Ticket>(page, 'POST', '/tickets', 201, {
    kind: 'question',
    subject: `Chamado do sino ${tag}`,
    bodyMd: 'Primeira mensagem.',
  });
  await adminCall(staff, 'PATCH', `/api/v1/tickets/${ticket.id}`, { assigneeId: assignee.id });

  // Os dois gerentes com o painel aberto; cada um zera a própria central.
  // O titular espera também o aviso da atribuição: se ele chegasse depois do `read-all`,
  // nasceria como não lida e somaria ao sino.
  await waitForAssignmentNotice(titular, ticket.id);
  for (const panel of [titular, neighbor]) {
    await waitForNotice(panel, ADMIN_URL, 'ticket.opened', ticket.id);
    await adminCall(panel, 'POST', '/api/v1/notifications/read-all', undefined, 200);
    await panel.goto(`${ADMIN_URL}/`);
    expect((await bellInStep(panel)).filter((item) => item.targetId === ticket.id)).toEqual([]);
  }

  // A resposta do aluno vai só ao responsável: o sino dele sobe sem recarregar; o do vizinho não.
  await classroom(page, 'POST', `/tickets/${ticket.id}/messages`, 201, {
    bodyMd: 'Alguma novidade?',
  });
  await waitForNotice(titular, ADMIN_URL, 'ticket.user_reply', ticket.id);
  expect((await bellInStep(titular)).filter((item) => item.targetId === ticket.id)).toEqual([
    expect.objectContaining({ type: 'ticket.user_reply' }),
  ]);
  expect(await countNotices(neighbor, ADMIN_URL, 'ticket.user_reply', ticket.id)).toBe(0);
  expect((await bellInStep(neighbor)).filter((item) => item.targetId === ticket.id)).toEqual([]);

  await adminBell(titular).click();
  await expect(
    titular
      .getByRole('dialog', { name: 'Notificações' })
      .getByText(/Nova resposta do aluno/)
      .first(),
  ).toBeVisible();
});

// As tarefas 780 (web-admin) e 781 (web-classroom) fizeram a central conferir contador e lista no
// servidor já na primeira abertura do stream. Derrubar um stream já aberto não é possível pelo
// navegador de teste (o modo offline do Chromium não fecha a conexão SSE viva), então a queda é
// simulada barrando o stream na carga.
test('sino do admin recupera a central quando o stream volta', async ({ browser }) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const assignee = await createStaff(admin, 'manager', `Gerente reconexão ${tag}`);
  const titular = await staffPage(browser, assignee);
  const { page } = await verifiedStudent(browser, `sse-volta-${tag}`);
  const ticket = await classroom<Ticket>(page, 'POST', '/tickets', 201, {
    kind: 'question',
    subject: `Chamado da reconexão ${tag}`,
    bodyMd: 'Primeira mensagem.',
  });
  await adminCall(staff, 'PATCH', `/api/v1/tickets/${ticket.id}`, { assigneeId: assignee.id });
  await waitForAssignmentNotice(titular, ticket.id);
  await adminCall(titular, 'POST', '/api/v1/notifications/read-all', undefined, 200);
  await titular.route('**/api/v1/stream', (route) => route.abort('connectionfailed'));
  await titular.goto(`${ADMIN_URL}/`);
  // Total que o sino mostra na carga da página, com o stream barrado.
  await expect(adminBell(titular)).toHaveAccessibleName(/não lidas?$/);
  const label = (await adminBell(titular).getAttribute('aria-label')) ?? '';
  const before = Number(/(\d+) não lida/.exec(label)?.[1] ?? 0);
  await classroom(page, 'POST', `/tickets/${ticket.id}/messages`, 201, {
    bodyMd: 'Alguma novidade?',
  });
  await waitForNotice(titular, ADMIN_URL, 'ticket.user_reply', ticket.id);
  await titular.unroute('**/api/v1/stream');
  const unread = await bellInStep(titular, 90_000);
  expect(unread.length).toBeGreaterThan(before);
  expect(unread.filter((item) => item.targetId === ticket.id)).toEqual([
    expect.objectContaining({ type: 'ticket.user_reply' }),
  ]);
});

test('preferências por grupo e descadastro por link, sem login', async ({ browser }) => {
  const tag = runTag();
  const admin = await adminPage(browser);
  const staff = await teamPage(browser, admin, tag);
  const category = await freeCategory(staff, `Preferências ${tag}`);
  const author = await verifiedStudent(browser, `pref-autor-${tag}`);
  const replier = await verifiedStudent(browser, `pref-resp-${tag}`);
  type Prefs = Record<string, { inApp: boolean; email: boolean; emailRequired: boolean }>;
  const prefs = () => classroom<Prefs>(author.page, 'GET', '/me/notification-prefs', 200);

  // Padrões da spec 024 e grupos obrigatórios travados na tela.
  const initial = await prefs();
  expect(initial.forum).toMatchObject({ inApp: true, email: true, emailRequired: false });
  expect(initial.events).toMatchObject({ email: true, emailRequired: false });
  for (const group of ['account', 'purchase', 'support', 'moderation']) {
    expect(initial[group], group).toMatchObject({ email: true, emailRequired: true });
  }
  await author.page.goto(`${CLASSROOM_URL}/conta/notificacoes`);
  const region = author.page.getByRole('main');
  await expect(region.getByRole('switch', { name: 'Suporte: E-mail' })).toBeDisabled();
  await expect(region.getByRole('switch', { name: 'Compras: E-mail' })).toBeDisabled();
  // Pela API o e-mail obrigatório também não desliga.
  const forced = await author.page.request.put(`${CLASSROOM_URL}/api/v1/me/notification-prefs`, {
    headers: {
      'x-csrf-token': (await classroom<{ csrfToken: string }>(author.page, 'GET', '/session', 200))
        .csrfToken,
    },
    data: { support: { email: false } },
  });
  expect([200, 400, 422]).toContain(forced.status());
  expect((await prefs()).support?.email).toBe(true);

  // Desligar o e-mail do fórum pela tela, com o teclado.
  const forumEmail = region.getByRole('switch', { name: 'Fórum: E-mail' });
  await expect(forumEmail).toBeChecked();
  await forumEmail.focus();
  await author.page.keyboard.press('Space');
  await expect(forumEmail).not.toBeChecked();
  await expect.poll(async () => (await prefs()).forum?.email).toBe(false);

  // Resposta em tópico seguido: chega à plataforma, sem e-mail.
  const topic = await createTopic(author.page, category.id, `Tópico seguido ${tag}`, 'Alguém aí?');
  await replyTo(replier.page, topic.topic.id, 'Estou aqui.');
  await waitForNotice(author.page, CLASSROOM_URL, 'forum.reply', topic.topic.id);

  // E-mail de grupo desligável traz o descadastro de um clique.
  // O evento é só para um produto: público `all` avisaria todas as contas das outras execuções.
  const course = await paidCourse(admin, `pref-${tag}`);
  await grantAccess(staff, author.id, 'course', course.id);
  await expect
    .poll(
      async () =>
        (
          await author.page.request.get(`${CLASSROOM_URL}/api/v1/lessons/${course.lessonId}`)
        ).status(),
      { timeout: 20_000 },
    )
    .toBe(200);
  const created = await createEvent(staff, {
    title: `Encontro do curso ${tag}`,
    startsAt: minutesFromNow(24 * 60),
    endsAt: minutesFromNow(25 * 60),
    audience: 'product',
    products: [{ productType: 'course', productId: course.id }],
  });
  const event = created.items[0];
  if (!event) throw new Error('O evento não foi criado.');
  try {
    await waitForNotice(author.page, CLASSROOM_URL, 'event.created', event.id);
    const mail = await waitForMail(author.student.email, SUBJECTS_FASE4.eventCreated, {
      timeoutMs: 60_000,
    });
    const link = /https?:\/\/[^\s<>"')\]]+\/descadastro\/[A-Za-z0-9_.~-]+/.exec(mail.text)?.[0];
    expect(link, 'link de descadastro no e-mail').toBeTruthy();
    // A esta altura o e-mail do fórum já teria saído: não saiu.
    expect(await countMail(author.student.email, SUBJECTS_FASE4.forumReply)).toBe(0);

    // O link funciona sem login e só mexe no grupo indicado.
    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(link as string);
    await expect(visitor.getByText('Descadastro concluído')).toBeVisible();
    await expect(visitor.getByText(/Você não vai mais receber e-mails de Agenda/)).toBeVisible();
    const after = await prefs();
    expect(after.events).toMatchObject({ email: false, inApp: true });
    expect(after.courses).toMatchObject(initial.courses ?? {});
    expect(after.forum).toMatchObject({ email: false, inApp: true });
    expect(after.announcements).toMatchObject(initial.announcements ?? {});
  } finally {
    await adminCall(staff, 'DELETE', `/api/v1/events/${event.id}`, undefined, 204);
  }
});
