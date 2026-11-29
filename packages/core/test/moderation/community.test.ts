import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  applyModerationAction,
  blockMember,
  type CatalogRequest,
  closeDatabase,
  createAccount,
  createCase,
  createCaseComment,
  createCourse,
  createDatabase,
  createReport,
  type Database,
  DomainError,
  deleteCaseComment,
  deleteDirectMessage,
  getCase,
  getMyCase,
  grantEntitlement,
  listCaseCategories,
  listCaseComments,
  listDmMessages,
  listModerationQueue,
  listMyReports,
  listUserModerationHistory,
  openDmConversation,
  publishCase,
  type ReportTargetType,
  type Role,
  readModerationTarget,
  sendDirectMessage,
  setCaseFeatured,
  setCaseImages,
  updateMyProfile,
} from '../../src/index.ts';

// Cada cenário cria contas, direitos, cases e conversas: com a máquina carregada passa dos 5 s.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let db: Database;
let admin: CatalogRequest;
let manager: TestUser;
let instructor: TestUser;
let courseId: string;
let categoryId: string;
const RUN = randomUUID().slice(0, 8);
let counter = 0;

interface TestUser {
  id: string;
  handle: string;
  name: string;
}

async function member(
  options: { role?: Role; name?: string; access?: boolean } = {},
): Promise<TestUser> {
  counter += 1;
  const name = options.name ?? `Moderada ${RUN} n${counter}x`;
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `mod-${randomUUID()}@example.test`,
      name,
      password: null,
      role: options.role ?? 'student',
      emailVerified: true,
    }),
  );
  const profile = await db
    .selectFrom('profiles')
    .select('handle')
    .where('userId', '=', id)
    .executeTakeFirstOrThrow();
  if (options.access ?? true) {
    await db.transaction().execute((trx) =>
      grantEntitlement(trx, {
        userId: id,
        productType: 'course',
        productId: courseId,
        source: 'grant',
        sourceId: admin.actor.id,
        grantedReason: 'Teste da moderação',
      }),
    );
  }
  return { id, handle: profile.handle, name };
}

async function suspend(userId: string): Promise<void> {
  await sql`
    UPDATE users
       SET suspended_kind = 'posting', suspended_at = now(), suspended_reason = 'Teste'
     WHERE id = ${userId}`.execute(db);
}

async function image(ownerId: string, purpose = 'case_image'): Promise<string> {
  const row = await sql<{ id: string }>`
    INSERT INTO images (owner_user_id, purpose, original_width, original_height)
    VALUES (${ownerId}, ${purpose}, 800, 600) RETURNING id`.execute(db);
  const id = row.rows[0]?.id;
  if (!id) throw new Error('imagem não criada');
  return id;
}

async function published(author: TestUser, title: string) {
  const created = await createCase(db, author.id, {
    title,
    summary: 'Resumo do projeto',
    bodyMd: 'Descrição **do** projeto.',
    stage: 'running',
    categoryIds: [categoryId],
  });
  await setCaseImages(db, author.id, created.id, [await image(author.id)]);
  return publishCase(db, author.id, created.id, { consent: true });
}

async function jobs(type: string, filter: Record<string, unknown>) {
  const rows = await db.selectFrom('jobs').select('payload').where('type', '=', type).execute();
  return rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter((payload) => Object.entries(filter).every(([key, value]) => payload[key] === value));
}

async function audits(action: string, targetId: string) {
  return db
    .selectFrom('auditLog')
    .selectAll()
    .where('action', '=', action)
    .where('targetId', '=', targetId)
    .execute();
}

async function expectError(promise: Promise<unknown>, status: number, code?: string) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect((error as DomainError).status).toBe(status);
  if (code !== undefined) expect((error as DomainError).code).toBe(code);
}

const report = (reporter: TestUser, targetType: ReportTargetType, targetId: string) =>
  createReport(db, reporter.id, { targetType, targetId, reason: 'spam' });

/** O item do alvo na fila de quem modera, ou `undefined`. */
async function queued(actorId: string, targetType: ReportTargetType, targetId: string) {
  const page = await listModerationQueue(db, actorId, { targetType, limit: 100 });
  return page.items.find((item) => item.targetId === targetId);
}

async function caseRow(id: string) {
  return db
    .selectFrom('cases')
    .select(['status', 'hiddenAt', 'hiddenBy', 'featuredAt', 'commentsCount'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

beforeAll(async () => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 4 });
  const bossId = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `mod-${randomUUID()}@example.test`,
      name: `Diretora ${RUN}`,
      password: null,
      role: 'admin',
      emailVerified: true,
    }),
  );
  admin = { actor: { id: bossId, role: 'admin' }, context: { ip: '127.0.0.1' } };
  const course = await createCourse(db, admin, {
    title: `Curso da moderação ${randomUUID()}`,
    accessMode: 'paid',
    priceCents: 900,
  });
  courseId = course.id;
  categoryId = (await listCaseCategories(db))[0]?.id as string;
  manager = await member({ role: 'manager', access: false });
  instructor = await member({ role: 'instructor', access: false });
});

afterAll(async () => {
  await closeDatabase(db);
});

describe('case', () => {
  it('denúncia entra na fila de gerente e admin, com o contexto do case; instrutor não vê', async () => {
    const author = await member();
    const reporter = await member();
    const live = await published(author, `Case denunciado ${RUN}`);

    await expectError(report(author, 'case', live.id), 422, 'report_own_content');
    await expectError(report(reporter, 'case', randomUUID()), 404);
    const first = await report(reporter, 'case', live.id);
    expect(first).toMatchObject({
      created: true,
      report: { targetType: 'case', targetId: live.id, status: 'open' },
    });
    expect(await report(reporter, 'case', live.id)).toMatchObject({
      created: false,
      report: { id: first.report.id },
    });

    expect(await queued(manager.id, 'case', live.id)).toMatchObject({
      targetType: 'case',
      caseId: live.id,
      topicId: null,
      categoryId: null,
      title: `Case denunciado ${RUN}`,
      hidden: false,
      reporterCount: 1,
      author: { id: author.id },
    });
    // Sem filtro, a fila junta o fórum e os alvos novos.
    const all = await listModerationQueue(db, admin.actor.id, { limit: 100 });
    expect(all.items.some((item) => item.targetId === live.id)).toBe(true);
    expect(await queued(instructor.id, 'case', live.id)).toBeUndefined();
    const unfiltered = await listModerationQueue(db, instructor.id, { limit: 100 });
    expect(unfiltered.items.some((item) => item.targetId === live.id)).toBe(false);
    await expectError(listModerationQueue(db, author.id), 403);

    await expectError(readModerationTarget(db, instructor.id, 'case', live.id), 403);
    const detail = await readModerationTarget(db, manager.id, 'case', live.id);
    expect(detail).toMatchObject({
      item: { targetType: 'case', targetId: live.id, caseId: live.id, reporterCount: 1 },
      context: { kind: 'case', case: { id: live.id, status: 'published' } },
      reports: [{ reason: 'spam', reporter: { id: reporter.id } }],
    });
    expect(detail.bodyHtml).toContain('<strong>do</strong>');

    // A notificação à equipe vai a gerentes e admins, nunca ao instrutor.
    const notified = await jobs('notify', { type: 'report.created', targetId: first.report.id });
    const recipients = notified.map((payload) => payload.userId);
    expect(recipients).toEqual(expect.arrayContaining([manager.id, admin.actor.id]));
    expect(recipients).not.toContain(instructor.id);
  });

  it('cinco denunciantes ocultam o case, estornam os pontos e avisam com prioridade', async () => {
    const author = await member();
    const live = await published(author, `Case de cinco ${RUN}`);
    await setCaseFeatured(db, admin.actor.id, live.id);
    const reporters = await Promise.all(Array.from({ length: 5 }, () => member()));
    const created = [];
    for (const reporter of reporters) created.push(await report(reporter, 'case', live.id));

    const row = await caseRow(live.id);
    expect(row).toMatchObject({ status: 'hidden', hiddenBy: null, featuredAt: null });
    expect(row.hiddenAt).not.toBeNull();
    expect(await audits('case.auto_hide', live.id)).toHaveLength(1);
    const awards = await jobs('gamification.award', { action: 'case.published', refId: live.id });
    expect(awards.filter((payload) => payload.reverse === true)).toHaveLength(1);
    expect(
      await jobs('notify', {
        type: 'moderation.content_hidden',
        userId: author.id,
        targetId: live.id,
      }),
    ).toHaveLength(1);
    const last = await jobs('notify', {
      type: 'report.created',
      targetId: created.at(-1)?.report.id,
    });
    expect(last[0]?.data).toMatchObject({ priority: true });

    // Oculto: some para os demais, continua para o autor.
    await expectError(getCase(db, reporters[0]?.id as string, live.id), 404);
    expect((await getMyCase(db, author.id, live.id)).status).toBe('hidden');
    expect(await queued(manager.id, 'case', live.id)).toMatchObject({
      hidden: true,
      reporterCount: 5,
    });

    // Reexibir volta a publicado, resolve as denúncias e não pontua de novo.
    const action = await applyModerationAction(db, manager.id, {
      action: 'unhide',
      targetType: 'case',
      targetId: live.id,
      reason: 'Conteúdo adequado.',
    });
    expect(action).toMatchObject({ action: 'unhide', targetType: 'case', userId: author.id });
    expect(await caseRow(live.id)).toMatchObject({ status: 'published', hiddenAt: null });
    expect(await audits('case.unhide', live.id)).toHaveLength(1);
    expect(
      await jobs('gamification.award', { action: 'case.published', refId: live.id }),
    ).toHaveLength(awards.length);
    expect(await queued(manager.id, 'case', live.id)).toBeUndefined();
    const mine = await listMyReports(db, reporters[0]?.id as string);
    expect(mine.items).toEqual([
      expect.objectContaining({ targetType: 'case', targetId: live.id, status: 'reviewed' }),
    ]);
  });

  it('a equipe oculta por conta própria; ações de outro alvo são recusadas', async () => {
    const author = await member();
    const live = await published(author, `Case moderado ${RUN}`);
    const input = {
      targetType: 'case',
      targetId: live.id,
      reason: 'Divulga conteúdo pago.',
    } as const;

    await expectError(applyModerationAction(db, instructor.id, { ...input, action: 'hide' }), 403);
    await expectError(applyModerationAction(db, author.id, { ...input, action: 'hide' }), 403);
    await expectError(
      applyModerationAction(db, manager.id, { ...input, action: 'edit', bodyMd: 'x' }),
      422,
      'moderation_action_invalid',
    );
    await expectError(
      applyModerationAction(db, manager.id, { ...input, action: 'clear_profile' }),
      422,
      'moderation_action_invalid',
    );
    await expectError(
      applyModerationAction(db, manager.id, { ...input, action: 'hide', reason: ' ' }),
      422,
      'moderation_reason_required',
    );

    await applyModerationAction(db, manager.id, { ...input, action: 'hide' });
    expect(await caseRow(live.id)).toMatchObject({ status: 'hidden', hiddenBy: manager.id });
    const [audit] = await audits('case.hide', live.id);
    expect(audit).toMatchObject({ actorUserId: manager.id, targetType: 'case' });
    expect(audit?.details).toMatchObject({ reason: 'Divulga conteúdo pago.' });
    const history = await listUserModerationHistory(db, manager.id, author.id);
    expect(history.items).toEqual([
      expect.objectContaining({ action: 'hide', targetType: 'case', targetId: live.id }),
    ]);
    await expectError(listUserModerationHistory(db, instructor.id, author.id), 403);

    // Ocultar de novo não estorna nem avisa outra vez.
    await applyModerationAction(db, manager.id, { ...input, action: 'hide' });
    const awards = await jobs('gamification.award', { action: 'case.published', refId: live.id });
    expect(awards.filter((payload) => payload.reverse === true)).toHaveLength(1);
    expect(
      await jobs('notify', {
        type: 'moderation.content_hidden',
        userId: author.id,
        targetId: live.id,
      }),
    ).toHaveLength(1);
  });

  it('denúncia contra a equipe só aparece para o admin', async () => {
    const staffAuthor = await member({ role: 'instructor', access: false });
    const reporter = await member();
    const live = await published(staffAuthor, `Case da equipe ${RUN}`);
    const created = await report(reporter, 'case', live.id);

    expect(await queued(manager.id, 'case', live.id)).toBeUndefined();
    await expectError(readModerationTarget(db, manager.id, 'case', live.id), 403);
    await expectError(
      applyModerationAction(db, manager.id, {
        action: 'hide',
        targetType: 'case',
        targetId: live.id,
        reason: 'Teste',
      }),
      403,
    );
    expect(await queued(admin.actor.id, 'case', live.id)).toMatchObject({ reporterCount: 1 });
    const notified = await jobs('notify', { type: 'report.created', targetId: created.report.id });
    expect(notified.map((payload) => payload.userId)).not.toContain(manager.id);

    await applyModerationAction(db, admin.actor.id, {
      action: 'dismiss',
      targetType: 'case',
      targetId: live.id,
      reason: 'Sem irregularidade.',
    });
    expect(await caseRow(live.id)).toMatchObject({ status: 'published' });
    expect(await audits('report.resolve', live.id)).toHaveLength(1);
    expect(await queued(admin.actor.id, 'case', live.id)).toBeUndefined();
  });
});

describe('comentário de case', () => {
  it('ocultar desconta o contador e reexibir devolve; apagar o oculto não desconta de novo', async () => {
    const author = await member();
    const commenter = await member();
    const reporter = await member();
    const live = await published(author, `Case comentado ${RUN}`);
    const comment = await createCaseComment(db, commenter.id, live.id, { bodyMd: 'Compre aqui!' });
    await createCaseComment(db, reporter.id, live.id, { bodyMd: 'Belo projeto.' });
    expect((await caseRow(live.id)).commentsCount).toBe(2);

    await expectError(report(commenter, 'case_comment', comment.id), 422, 'report_own_content');
    await report(reporter, 'case_comment', comment.id);
    expect(await queued(manager.id, 'case_comment', comment.id)).toMatchObject({
      caseId: live.id,
      title: `Case comentado ${RUN}`,
      author: { id: commenter.id },
    });
    expect(await queued(instructor.id, 'case_comment', comment.id)).toBeUndefined();
    const detail = await readModerationTarget(db, manager.id, 'case_comment', comment.id);
    expect(detail.context).toMatchObject({ kind: 'case_comment', case: { id: live.id } });
    expect(detail.bodyHtml).toContain('Compre aqui!');

    const input = { targetType: 'case_comment', targetId: comment.id, reason: 'Spam.' } as const;
    await applyModerationAction(db, manager.id, { ...input, action: 'hide' });
    expect((await caseRow(live.id)).commentsCount).toBe(1);
    expect(await audits('case.comment_hide', comment.id)).toHaveLength(1);
    expect(
      await jobs('notify', {
        type: 'moderation.content_hidden',
        userId: commenter.id,
        targetId: comment.id,
      }),
    ).toHaveLength(1);
    const seen = await listCaseComments(db, reporter.id, live.id);
    expect(seen.items.find((item) => item.id === comment.id)).toMatchObject({
      state: 'hidden',
      bodyHtml: null,
    });
    // Já oculto, não se denuncia.
    await expectError(report(author, 'case_comment', comment.id), 404);

    await applyModerationAction(db, manager.id, { ...input, action: 'unhide' });
    expect((await caseRow(live.id)).commentsCount).toBe(2);

    await applyModerationAction(db, manager.id, { ...input, action: 'hide' });
    await deleteCaseComment(db, commenter.id, comment.id);
    expect((await caseRow(live.id)).commentsCount).toBe(1);
  });

  it('cinco denunciantes ocultam o comentário', async () => {
    const author = await member();
    const commenter = await member();
    const live = await published(author, `Case de comentário ${RUN}`);
    const comment = await createCaseComment(db, commenter.id, live.id, { bodyMd: 'Ofensa.' });
    for (const reporter of await Promise.all(Array.from({ length: 5 }, () => member()))) {
      await report(reporter, 'case_comment', comment.id);
    }
    const row = await db
      .selectFrom('caseComments')
      .select(['hiddenAt', 'hiddenBy'])
      .where('id', '=', comment.id)
      .executeTakeFirstOrThrow();
    expect(row.hiddenAt).not.toBeNull();
    expect(row.hiddenBy).toBeNull();
    expect((await caseRow(live.id)).commentsCount).toBe(0);
    expect(await audits('case.comment_auto_hide', comment.id)).toHaveLength(1);
  });
});

describe('perfil', () => {
  it('denúncia por quem vê o perfil; sem ocultação automática; limpar perfil esvazia os campos', async () => {
    const owner = await member();
    await updateMyProfile(db, owner.id, {
      headline: 'Vendo curso pirata',
      city: 'Recife',
      aboutMd: 'Chame no **privado**.',
      links: [{ label: 'Site', url: 'https://example.test/pirata' }],
      skills: ['spam'],
    });
    const avatarId = await image(owner.id, 'avatar');
    const coverId = await image(owner.id, 'profile_cover');
    await db
      .updateTable('profiles')
      .set({ avatarImageId: avatarId, coverImageId: coverId })
      .where('userId', '=', owner.id)
      .execute();

    await expectError(report(owner, 'profile', owner.id), 422, 'report_own_content');
    const blocked = await member();
    await blockMember(db, owner.id, blocked.id);
    await expectError(report(blocked, 'profile', owner.id), 404);

    const reporters = await Promise.all(Array.from({ length: 5 }, () => member()));
    for (const reporter of reporters) await report(reporter, 'profile', owner.id);
    expect(await queued(manager.id, 'profile', owner.id)).toMatchObject({
      title: `@${owner.handle}`,
      hidden: false,
      reporterCount: 5,
      caseId: null,
    });
    expect(await queued(instructor.id, 'profile', owner.id)).toBeUndefined();
    const detail = await readModerationTarget(db, manager.id, 'profile', owner.id);
    expect(detail.context).toMatchObject({
      kind: 'profile',
      profile: {
        userId: owner.id,
        handle: owner.handle,
        headline: 'Vendo curso pirata',
        skills: ['spam'],
        links: [{ label: 'Site', url: 'https://example.test/pirata' }],
      },
    });
    expect(detail.bodyHtml).toContain('<strong>privado</strong>');

    const input = { targetType: 'profile', targetId: owner.id, reason: 'Pirataria.' } as const;
    await expectError(
      applyModerationAction(db, manager.id, { ...input, action: 'hide' }),
      422,
      'moderation_action_invalid',
    );
    await expectError(
      applyModerationAction(db, manager.id, { ...input, action: 'clear_profile', fields: [] }),
      400,
      'validation_failed',
    );
    await expectError(
      applyModerationAction(db, instructor.id, {
        ...input,
        action: 'clear_profile',
        fields: ['about'],
      }),
      403,
    );

    await applyModerationAction(db, manager.id, {
      ...input,
      action: 'clear_profile',
      fields: ['headline', 'about', 'links', 'avatar'],
    });
    const profile = await db
      .selectFrom('profiles')
      .selectAll()
      .where('userId', '=', owner.id)
      .executeTakeFirstOrThrow();
    expect(profile).toMatchObject({
      headline: null,
      aboutMd: null,
      aboutHtml: null,
      links: [],
      avatarImageId: null,
      // O que não foi pedido fica.
      city: 'Recife',
      skills: ['spam'],
      coverImageId: coverId,
    });
    const [audit] = await audits('profile.clear', owner.id);
    expect(audit?.details).toMatchObject({
      reason: 'Pirataria.',
      fields: ['headline', 'about', 'links', 'avatar'],
      before: {
        headline: 'Vendo curso pirata',
        aboutMd: 'Chame no **privado**.',
        avatarImageId: avatarId,
      },
    });
    const history = await listUserModerationHistory(db, manager.id, owner.id);
    expect(history.items).toEqual([
      expect.objectContaining({ action: 'clear_profile', targetType: 'profile' }),
    ]);
    expect(await queued(manager.id, 'profile', owner.id)).toBeUndefined();
    expect(
      await jobs('notify', {
        type: 'moderation.content_hidden',
        userId: owner.id,
        targetId: owner.id,
      }),
    ).toHaveLength(1);
  });
});

describe('mensagem', () => {
  it('só o outro participante denuncia; o contexto é copiado e a leitura é auditada', async () => {
    const ana = await member();
    const bia = await member();
    const outsider = await member();
    const conversationId = (await openDmConversation(db, ana.id, bia.handle)).conversation.id;
    const send = (from: TestUser, body: string) =>
      sendDirectMessage(db, from.id, conversationId, { body });

    const before = [];
    for (let index = 1; index <= 12; index += 1) {
      before.push(await send(index % 2 === 0 ? ana : bia, `antes ${index}`));
    }
    // Apagada antes da denúncia: não entra no contexto.
    await deleteDirectMessage(db, ana.id, before[11]?.id);
    const offensive = await send(bia, `ofensa secreta ${RUN}`);
    const after = [];
    for (let index = 1; index <= 12; index += 1) after.push(await send(ana, `depois ${index}`));

    await expectError(report(outsider, 'message', offensive.id), 404);
    await expectError(report(bia, 'message', offensive.id), 422, 'report_own_content');
    const created = await report(ana, 'message', offensive.id);
    expect(created).toMatchObject({ created: true, report: { targetType: 'message' } });
    // Apagada depois da denúncia: a cópia fica.
    await deleteDirectMessage(db, ana.id, after[0]?.id);

    expect(await queued(manager.id, 'message', offensive.id)).toMatchObject({
      author: { id: bia.id },
      title: '',
      hidden: false,
      reporterCount: 1,
    });
    expect(await queued(instructor.id, 'message', offensive.id)).toBeUndefined();
    await expectError(readModerationTarget(db, instructor.id, 'message', offensive.id), 403);
    expect(await audits('moderation.dm_context_viewed', created.report.id)).toHaveLength(0);

    const detail = await readModerationTarget(db, manager.id, 'message', offensive.id, {
      origin: 'admin_panel',
      requestId: 'req-dm',
    });
    expect(detail.bodyHtml).toBeNull();
    if (detail.context?.kind !== 'message') throw new Error('contexto de mensagem ausente');
    const bodies = detail.context.messages.map((message) => message.body);
    expect(bodies).toEqual([
      ...Array.from({ length: 10 }, (_, index) => `antes ${index + 2}`).filter(
        (body) => body !== 'antes 12',
      ),
      `ofensa secreta ${RUN}`,
      ...Array.from({ length: 10 }, (_, index) => `depois ${index + 1}`),
    ]);
    // Com a 12ª apagada, as dez anteriores visíveis são da 2ª à 11ª.
    expect(bodies).toHaveLength(21);
    expect(detail.context.messages.filter((message) => message.reported)).toEqual([
      expect.objectContaining({
        id: offensive.id,
        fromAuthor: true,
        sender: { id: bia.id, displayName: bia.name },
      }),
    ]);

    const viewed = await audits('moderation.dm_context_viewed', created.report.id);
    expect(viewed).toHaveLength(1);
    expect(viewed[0]).toMatchObject({
      actorUserId: manager.id,
      targetType: 'report',
      requestId: 'req-dm',
    });
    expect(JSON.stringify(viewed[0]?.details)).not.toContain('ofensa');

    // Ocultar: quem recebeu deixa de ver o texto; o autor continua vendo, com o aviso.
    const input = { targetType: 'message', targetId: offensive.id, reason: 'Assédio.' } as const;
    await applyModerationAction(db, manager.id, { ...input, action: 'hide' });
    const forAna = (await listDmMessages(db, ana.id, conversationId)).items;
    expect(forAna.find((message) => message.id === offensive.id)).toMatchObject({
      state: 'hidden',
      body: null,
    });
    const forBia = (await listDmMessages(db, bia.id, conversationId)).items;
    expect(forBia.find((message) => message.id === offensive.id)).toMatchObject({
      state: 'hidden',
      body: `ofensa secreta ${RUN}`,
    });
    const [audit] = await audits('message.hide', offensive.id);
    expect(JSON.stringify(audit?.details)).not.toContain('ofensa');
    const notice = await jobs('notify', {
      type: 'moderation.content_hidden',
      userId: bia.id,
      targetId: offensive.id,
    });
    expect(notice).toHaveLength(1);
    expect(JSON.stringify(notice[0])).not.toContain('ofensa');
    expect((await listMyReports(db, ana.id)).items[0]).toMatchObject({ status: 'reviewed' });

    await applyModerationAction(db, manager.id, { ...input, action: 'unhide' });
    const shown = (await listDmMessages(db, ana.id, conversationId)).items;
    expect(shown.find((message) => message.id === offensive.id)?.body).toContain('ofensa');
  });
});

describe('entrada e suspensão', () => {
  it('tipo de alvo desconhecido é recusado', async () => {
    const someone = await member();
    await expectError(
      createReport(db, someone.id, {
        targetType: 'user' as ReportTargetType,
        targetId: someone.id,
        reason: 'spam',
      }),
      422,
      'report_target_invalid',
    );
    await expectError(
      applyModerationAction(db, manager.id, {
        action: 'clear_profile',
        targetType: 'forum_topic',
        targetId: randomUUID(),
        reason: 'Teste',
        fields: ['about'],
      }),
      422,
      'moderation_action_invalid',
    );
    await expectError(readModerationTarget(db, manager.id, 'case', randomUUID()), 404);
  });

  it('suspensão posting bloqueia textos do perfil, cases, comentários e mensagens', async () => {
    const author = await member();
    const peer = await member();
    const live = await published(author, `Case antes da suspensão ${RUN}`);
    const conversationId = (await openDmConversation(db, author.id, peer.handle)).conversation.id;
    await suspend(author.id);

    await expectError(updateMyProfile(db, author.id, { headline: 'Novo título' }), 403);
    await expectError(createCase(db, author.id), 403, 'case_suspended');
    await expectError(
      createCaseComment(db, author.id, live.id, { bodyMd: 'Comentário' }),
      403,
      'case_suspended',
    );
    await expectError(
      sendDirectMessage(db, author.id, conversationId, { body: 'Olá' }),
      403,
      'dm_suspended',
    );
    // As opções do perfil continuam editáveis.
    await updateMyProfile(db, author.id, { available: false });
  });
});
