// Fumaça do MVP: os 5 fluxos, de ponta a ponta, pelas telas.
// 1. O admin cria um curso pago com módulo e aulas e publica.
// 2. O visitante vê a vitrine, se cadastra com e-mail e senha e confirma o e-mail.
// 3. O admin concede o acesso; o aluno assiste e o progresso fica salvo.
// 4. Com o template salvo, o aluno conclui e baixa o certificado.
// 5. O admin vê as vendas e suspende o aluno.
import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { testPassword, uniqueEmail } from '../support/accounts.ts';
import { ADMIN_URL, CLASSROOM_URL } from '../support/env.ts';
import {
  adminPage,
  learningPath,
  runTag,
  serveVideo,
  videoUrl,
  visitorPage,
} from '../support/fase2.ts';
import { linkIn, SUBJECTS, waitForMail } from '../support/mailpit.ts';
import { compact, compactPdfText } from '../support/pdf.ts';
import { accountMenu, signUpWithPassword } from '../support/ui.ts';

const TAG = runTag();
const COURSE = `Fumaça MVP ${TAG}`;
const MODULE = 'Módulo único';
const LESSONS = ['Primeira aula', 'Segunda aula'] as const;
const TEMPLATE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<h1>Certificado</h1><p>Fumaça ${TAG}</p><p>{{aluno.nome}}</p><p>{{curso.titulo}}</p>
<p>{{certificado.codigo}} {{certificado.url_validacao}}</p></body></html>`;

test.describe.configure({ mode: 'serial', timeout: 300_000 });

async function expandModule(page: Page) {
  const toggle = page.getByRole('button', { name: new RegExp(`^${MODULE}\\b`) });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  return page.getByRole('region', { name: new RegExp(`^${MODULE}\\b`) });
}

test('os 5 fluxos do MVP', async ({ browser }) => {
  const admin = await adminPage(browser);
  let courseId = '';
  let slug = '';

  await test.step('1. o admin cria o curso pago, o módulo e as aulas, e publica', async () => {
    await admin.goto(`${ADMIN_URL}/cursos`);
    await admin.getByRole('button', { name: 'Novo curso' }).first().click();
    const dialog = admin.getByRole('dialog', { name: 'Novo curso' });
    await dialog.getByLabel('Título', { exact: true }).fill(COURSE);
    await dialog.getByLabel('Resumo', { exact: true }).fill('Curso da fumaça do MVP.');
    await dialog.getByRole('button', { name: 'Criar curso' }).click();
    await expect(admin).toHaveURL(/\/cursos\/[0-9a-f-]{36}/);
    courseId = /\/cursos\/([0-9a-f-]{36})/.exec(admin.url())?.[1] ?? '';

    await admin.getByRole('button', { name: /^Modo de acesso:/ }).click();
    await admin.getByRole('option', { name: 'Pago' }).click();
    await admin.getByLabel('Preço (BRL)').fill('49,90');
    await admin.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(admin.getByText('Dados do curso salvos.')).toBeVisible();
    slug = (await admin.getByLabel('Endereço (slug)').inputValue()).trim();

    await admin.goto(`${ADMIN_URL}/cursos/${courseId}?aba=conteudo`);
    await admin.getByRole('button', { name: 'Novo módulo' }).first().click();
    const moduleDialog = admin.getByRole('dialog', { name: 'Novo módulo' });
    await moduleDialog.getByLabel('Nome do módulo').fill(MODULE);
    await moduleDialog.getByRole('button', { name: 'Criar módulo' }).click();
    await expect(admin.getByText(`Módulo “${MODULE}” criado.`)).toBeVisible();
    for (const [index, lesson] of LESSONS.entries()) {
      await admin.getByRole('button', { name: `Nova aula no módulo ${MODULE}` }).click();
      const lessonDialog = admin.getByRole('dialog', { name: 'Nova aula' });
      await lessonDialog.getByLabel('Título', { exact: true }).fill(lesson);
      await lessonDialog.getByLabel('Endereço do vídeo').fill(videoUrl(`${TAG}-${index}`));
      await lessonDialog.getByLabel('Duração').fill('0:03');
      await lessonDialog.getByRole('button', { name: 'Criar aula' }).click();
      await expect(admin.getByText(`Aula “${lesson}” criada.`)).toBeVisible();
      await admin.getByRole('button', { name: `Publicar a aula ${lesson}` }).click();
      await expect(admin.getByText(`Aula “${lesson}” publicada.`)).toBeVisible();
    }
    await admin.getByRole('button', { name: 'Publicar', exact: true }).click();
    await admin
      .getByRole('alertdialog', { name: 'Publicar o curso?' })
      .getByRole('button', { name: 'Publicar', exact: true })
      .click();
    await expect(admin.getByText('Curso publicado.')).toBeVisible();

    await admin.goto(`${ADMIN_URL}/cursos/${courseId}?aba=template`);
    await admin.getByLabel('HTML do template').fill(TEMPLATE);
    await admin.getByRole('button', { name: 'Salvar template' }).click();
    await expect(admin.getByText('Template do certificado salvo.')).toBeVisible();
  });

  const student = {
    name: `Aluna Fumaça ${TAG}`,
    email: uniqueEmail('fumaca'),
    password: testPassword(),
  };
  const page = await visitorPage(browser);
  await serveVideo(page.context());

  await test.step('2. o visitante vê a vitrine, se cadastra e confirma o e-mail', async () => {
    await page.goto(`${CLASSROOM_URL}/`);
    const search = page.getByRole('searchbox', { name: 'Buscar por título ou resumo' });
    await search.fill(COURSE);
    await search.press('Enter');
    const card = page
      .getByRole('list', { name: 'Produtos da vitrine' })
      .getByRole('listitem')
      .filter({ hasText: COURSE });
    await expect(card).toContainText(/R\$\s?49,90/);
    await signUpWithPassword(page, student);
    const mail = await waitForMail(student.email, SUBJECTS.verify);
    await page.goto(linkIn(mail, '/confirmar'));
    await expect
      .poll(async () => {
        const session = await page.request.get(`${CLASSROOM_URL}/api/v1/session`);
        return (await session.json()).user?.emailVerified;
      })
      .toBe(true);
  });

  await test.step('3. o admin concede o acesso; o aluno assiste e o progresso fica salvo', async () => {
    await admin.goto(`${ADMIN_URL}/alunos?q=${encodeURIComponent(student.email)}`);
    await admin.getByRole('link', { name: student.name, exact: true }).click();
    await admin.getByRole('button', { name: 'Conceder acesso' }).click();
    const dialog = admin.getByRole('dialog', { name: `Conceder acesso a ${student.name}` });
    await dialog
      .getByRole('searchbox', { name: 'Buscar produto por título ou resumo' })
      .fill(COURSE);
    await dialog.getByRole('button', { name: 'Buscar', exact: true }).click();
    await dialog.getByRole('button', { name: `Escolher ${COURSE}` }).click();
    await dialog.getByLabel('Motivo').fill('Fumaça do MVP.');
    await dialog.getByRole('button', { name: 'Conceder', exact: true }).click();
    await expect(admin.getByText(`Acesso a “${COURSE}” concedido.`)).toBeVisible();

    await page.goto(learningPath(slug));
    await (await expandModule(page)).getByRole('link', { name: LESSONS[0], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: LESSONS[0] })).toBeVisible();
    await expect(page.locator('video')).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Navegação da aula' });
    await nav.getByRole('button', { name: 'Marcar como concluída' }).click();
    await expect(nav.getByRole('button', { name: 'Desmarcar conclusão' })).toBeVisible();
    await page.goto(learningPath(slug));
    await expect(page.getByText(`1 de ${LESSONS.length} aulas concluídas`).first()).toBeVisible();
  });

  await test.step('4. o aluno conclui o curso e baixa o certificado', async () => {
    await (await expandModule(page)).getByRole('link', { name: LESSONS[1], exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Navegação da aula' })
      .getByRole('button', { name: 'Concluir curso' })
      .click();
    await expect(page).toHaveURL(learningPath(slug));
    const section = page.getByRole('region', { name: 'Certificados' });
    await expect(async () => {
      await page.reload();
      await expect(section.getByRole('heading', { name: 'Certificado emitido' })).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 60_000 });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      section.getByRole('button', { name: `Baixar certificado: ${COURSE}` }).click(),
    ]);
    const text = compactPdfText(await readFile(await download.path()));
    expect(text).toContain(compact(student.name));
    expect(text).toContain(compact(COURSE));
  });

  await test.step('5. o admin vê as vendas e suspende o aluno', async () => {
    await admin.goto(`${ADMIN_URL}/pedidos`);
    await expect(admin.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeVisible();
    await admin.goto(`${ADMIN_URL}/alunos?q=${encodeURIComponent(student.email)}`);
    await admin.getByRole('link', { name: student.name, exact: true }).click();
    await admin.getByRole('button', { name: 'Suspender' }).click();
    const dialog = admin.getByRole('dialog', { name: `Suspender ${student.name}` });
    await dialog.getByRole('button', { name: /^Tipo:/ }).click();
    await admin.getByRole('option', { name: 'Total', exact: true }).click();
    await dialog.getByLabel('Motivo').fill('Fumaça do MVP.');
    await dialog.getByRole('button', { name: 'Continuar' }).click();
    await admin
      .getByRole('alertdialog')
      .or(admin.getByRole('dialog', { name: 'Suspender o usuário?' }))
      .getByRole('button', { name: 'Suspender', exact: true })
      .click();
    await expect(admin.getByText(`${student.name} foi suspenso.`)).toBeVisible();
    await page.reload();
    await expect(accountMenu(page, student.name)).toBeHidden();
  });

  await page.context().close();
  await admin.context().close();
});
