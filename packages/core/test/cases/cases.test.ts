import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  CASE_COMMENTS_PER_HOUR,
  type CaseInput,
  type CatalogRequest,
  clearCaseFeatured,
  closeDatabase,
  createAccount,
  createCase,
  createCaseCategory,
  createCaseComment,
  createCaseTool,
  createCourse,
  createDatabase,
  type Database,
  DomainError,
  deleteCase,
  deleteCaseCategory,
  deleteCaseComment,
  deleteCaseTool,
  deleteOrphanImages,
  deleteUnreferencedImage,
  findOrphanImageIds,
  getCase,
  getCaseFacets,
  getCaseForStaff,
  getFeaturedCase,
  getImageVariantInfo,
  getMyCase,
  getPublicCase,
  getPublicFeaturedCase,
  grantEntitlement,
  likeCase,
  listCaseCategories,
  listCaseCategoriesForStaff,
  listCaseComments,
  listCases,
  listCasesForStaff,
  listCaseToolsForStaff,
  listMemberCases,
  listMyCases,
  listPublicCases,
  listSavedCases,
  type MyCase,
  mergeCaseTool,
  publishCase,
  purgeCaseViews,
  type Role,
  recordCaseView,
  saveCase,
  searchCaseTools,
  setCaseFeatured,
  setCaseImages,
  setCasesConsentVersion,
  unlikeCase,
  unpublishCase,
  unsaveCase,
  updateCase,
  updateCaseCategory,
  updateCaseComment,
  updateCaseTool,
  uploadImage,
} from '../../src/index.ts';

// Cada cenário cria contas, direitos, imagens e cases: com a máquina carregada passa dos 5 s.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let db: Database;
let admin: CatalogRequest;
let courseId: string;
let categoryIds: string[];
const RUN = randomUUID().slice(0, 8);
let counter = 0;

interface TestUser {
  id: string;
  handle: string;
  name: string;
}

async function member(
  options: { role?: Role; name?: string; verified?: boolean; access?: boolean } = {},
): Promise<TestUser> {
  counter += 1;
  const name = options.name ?? `Pessoa ${RUN} n${counter}x`;
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `case-${randomUUID()}@example.test`,
      name,
      password: null,
      role: options.role ?? 'student',
      emailVerified: options.verified ?? true,
    }),
  );
  const profile = await db
    .selectFrom('profiles')
    .select('handle')
    .where('userId', '=', id)
    .executeTakeFirstOrThrow();
  if (options.access) await grantAccess(id);
  return { id, handle: profile.handle, name };
}

const student = (name?: string) =>
  member(name === undefined ? { access: true } : { access: true, name });

async function grantAccess(userId: string): Promise<void> {
  await db.transaction().execute((trx) =>
    grantEntitlement(trx, {
      userId,
      productType: 'course',
      productId: courseId,
      source: 'grant',
      sourceId: admin.actor.id,
      grantedReason: 'Teste dos cases',
    }),
  );
}

async function loseAccess(userId: string): Promise<void> {
  await sql`UPDATE entitlements SET expires_at = clock_timestamp() WHERE user_id = ${userId}`.execute(
    db,
  );
}

async function suspend(userId: string, kind: 'posting' | 'full'): Promise<void> {
  await sql`
    UPDATE users
       SET suspended_kind = ${kind}, suspended_at = now(), suspended_reason = 'Teste'
     WHERE id = ${userId}`.execute(db);
}

/** Imagem gravada direto no banco (sem variantes), com idade escolhida. */
async function image(ownerId: string, purpose = 'case_image', ageHours = 0): Promise<string> {
  const row = await sql<{ id: string }>`
    INSERT INTO images (owner_user_id, purpose, original_width, original_height, created_at)
    VALUES (${ownerId}, ${purpose}, 800, 600, now() - make_interval(secs => ${ageHours * 3600}))
    RETURNING id`.execute(db);
  const id = row.rows[0]?.id;
  if (!id) throw new Error('imagem não criada');
  return id;
}

const FIELDS = (title: string): CaseInput => ({
  title,
  summary: 'Resumo do projeto',
  bodyMd: 'Descrição **do** projeto.',
  stage: 'running',
  categoryIds: [categoryIds[0]],
});

/** Rascunho completo, com uma imagem. */
async function draft(author: TestUser, title: string, extra: CaseInput = {}): Promise<MyCase> {
  const created = await createCase(db, author.id, { ...FIELDS(title), ...extra });
  return setCaseImages(db, author.id, created.id, [await image(author.id)]);
}

/** Case publicado. */
async function published(author: TestUser, title: string, extra: CaseInput = {}): Promise<MyCase> {
  const created = await draft(author, title, extra);
  return publishCase(db, author.id, created.id, { consent: true });
}

async function hide(caseId: string): Promise<void> {
  await sql`UPDATE cases SET status = 'hidden', hidden_at = now() WHERE id = ${caseId}`.execute(db);
}

/** Afasta as publicações do autor no tempo (para o limite semanal). */
async function agePublications(authorId: string, days: number): Promise<void> {
  await sql`
    UPDATE cases SET published_at = published_at - make_interval(days => ${days})
     WHERE author_id = ${authorId} AND published_at IS NOT NULL`.execute(db);
}

async function jobs(type: string, filter: Record<string, string>) {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'payload'])
    .where('type', '=', type)
    .execute();
  return rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter((payload) => Object.entries(filter).every(([key, value]) => payload[key] === value));
}

const awards = (action: string, refId: string) => jobs('gamification.award', { action, refId });
const notifications = (type: string, userId: string, targetId: string) =>
  jobs('notify', { type, userId, targetId });

async function communityActions(userId: string): Promise<number> {
  const row = await sql<{ total: number }>`
    SELECT coalesce(sum(community_actions), 0)::int AS total FROM activity_days
     WHERE user_id = ${userId}`.execute(db);
  return row.rows[0]?.total ?? 0;
}

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect({ status: (error as DomainError).status, code: (error as DomainError).code }).toEqual({
    status,
    code,
  });
  return error as DomainError;
}

beforeAll(async () => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 4 });
  const boss = await member({ role: 'admin', name: `Diretora ${RUN}` });
  admin = { actor: { id: boss.id, role: 'admin' }, context: { ip: '127.0.0.1' } };
  const course = await createCourse(db, admin, {
    title: `Curso pago dos cases ${randomUUID()}`,
    accessMode: 'paid',
    priceCents: 900,
  });
  courseId = course.id;
  categoryIds = (await listCaseCategories(db)).map((category) => category.id);
});

afterAll(async () => {
  await closeDatabase(db);
});

describe('criar e editar', () => {
  it('as seis categorias de fábrica estão na ordem da spec', async () => {
    const categories = await listCaseCategories(db);
    expect(categories.slice(0, 6).map((category) => category.slug)).toEqual([
      'sistema-interno',
      'agente-de-ia',
      'app-e-ferramenta',
      'dados-e-analises',
      'automacao',
      'site-e-conteudo',
    ]);
  });

  it('aluno com acesso ativo cria rascunho incompleto; equipe também', async () => {
    const author = await student();
    const empty = await createCase(db, author.id);
    expect(empty).toMatchObject({
      status: 'draft',
      slug: null,
      title: '',
      stage: null,
      images: [],
      categories: [],
      tools: [],
      consentAt: null,
      publishedAt: null,
    });
    const instructor = await member({ role: 'instructor' });
    expect((await createCase(db, instructor.id, { title: 'Da equipe' })).title).toBe('Da equipe');
  });

  it('sem acesso ativo, sem e-mail confirmado ou suspenso não cria', async () => {
    const noAccess = await member();
    await expectError(createCase(db, noAccess.id), 403, 'permission_denied');
    const unverified = await member({ verified: false, access: true });
    await expectError(createCase(db, unverified.id), 403, 'email_not_verified');
    const suspended = await student();
    await suspend(suspended.id, 'posting');
    await expectError(createCase(db, suspended.id), 403, 'case_suspended');
    const banned = await student();
    await suspend(banned.id, 'full');
    await expectError(createCase(db, banned.id), 401, 'unauthenticated');
    await expectError(createCase(db, 'x'), 401, 'unauthenticated');
  });

  it('confere a forma de cada campo', async () => {
    const author = await student();
    const bad = (input: CaseInput, status = 400, code = 'validation_failed') =>
      expectError(createCase(db, author.id, input), status, code);
    await bad({ title: 'x'.repeat(121) });
    await bad({ title: 7 });
    await bad({ summary: 'x'.repeat(281) });
    await bad({ stage: 'done' });
    await bad({ result: 'x'.repeat(121) });
    await bad({ externalUrl: 'http://inseguro.example' });
    await bad({ externalUrl: 'https://com espaco.example' });
    await bad({ categoryIds: 'x' });
    await bad({ categoryIds: categoryIds.slice(0, 4) });
    await bad({ tools: Array.from({ length: 11 }, (_, index) => `Ferramenta ${RUN} ${index}`) });
    await bad({ tools: ['???'] });
    await bad({ tools: [''] });
    await bad({ bodyMd: 'x'.repeat(20_001) }, 422, 'markdown_too_long');
    await bad({ categoryIds: [randomUUID()] }, 422, 'case_category_invalid');

    const ok = await createCase(db, author.id, {
      title: '  Meu projeto  ',
      result: '  ',
      externalUrl: 'https://exemplo.example/projeto',
      tools: [`Zeta ${RUN}`, `zeta ${RUN}`],
      categoryIds: [categoryIds[1], categoryIds[0]],
    });
    expect(ok.title).toBe('Meu projeto');
    expect(ok.result).toBeNull();
    expect(ok.externalUrl).toBe('https://exemplo.example/projeto');
    expect(ok.tools).toHaveLength(1);
    expect(ok.tools[0]).toMatchObject({ name: `Zeta ${RUN}`, approved: false });
    expect(ok.categories.map((category) => category.id)).toEqual([categoryIds[0], categoryIds[1]]);
  });

  it('edita o próprio case; de outro autor é 404; XSS na descrição sai saneado', async () => {
    const author = await student();
    const other = await student();
    const created = await createCase(db, author.id, { title: 'Original' });
    await expectError(updateCase(db, other.id, created.id, { title: 'Invasão' }), 404, 'not_found');
    await expectError(updateCase(db, author.id, 'x', { title: 'Nada' }), 404, 'not_found');
    await expectError(getMyCase(db, other.id, created.id), 404, 'not_found');
    const updated = await updateCase(db, author.id, created.id, {
      bodyMd:
        'Olá <script>alert(1)</script> <img src=x onerror=alert(1)> [clique](javascript:alert(1))',
      stage: 'building',
      result: 'Economia de 10 horas',
    });
    expect(updated.bodyHtml).not.toMatch(/<script|<img|href="javascript:/i);
    expect(updated.bodyMd).toContain('<script>');
    expect(updated.stage).toBe('building');
    expect((await getMyCase(db, author.id, created.id)).result).toBe('Economia de 10 horas');
    expect((await updateCase(db, author.id, created.id, { stage: null })).stage).toBeNull();
  });
});

describe('galeria e imagens', () => {
  it('grava a lista ordenada; a primeira é a capa; a nona imagem é recusada', async () => {
    const author = await student();
    const created = await createCase(db, author.id, { title: 'Galeria' });
    const ids = await Promise.all(Array.from({ length: 9 }, () => image(author.id)));
    await expectError(setCaseImages(db, author.id, created.id, ids), 422, 'case_images_limit');
    await expectError(
      setCaseImages(db, author.id, created.id, ids.slice(0, 3), { maxImages: 2 }),
      422,
      'case_images_limit',
    );
    const eight = await setCaseImages(db, author.id, created.id, ids.slice(0, 8));
    expect(eight.images.map((item) => item.imageId)).toEqual(ids.slice(0, 8));
    expect(eight.images[0]).toMatchObject({ width: 800, height: 600 });
    expect(eight.images[0]?.url).toContain(ids[0]);

    const reordered = await setCaseImages(db, author.id, created.id, [ids[2], ids[0]]);
    expect(reordered.images.map((item) => item.imageId)).toEqual([ids[2], ids[0]]);
    await expectError(
      setCaseImages(db, author.id, created.id, [ids[0], ids[0]]),
      400,
      'validation_failed',
    );
    await expectError(setCaseImages(db, author.id, created.id, 'x'), 400, 'validation_failed');
  });

  it('só entra case_image do próprio autor e fora de outro case', async () => {
    const author = await student();
    const other = await student();
    const created = await createCase(db, author.id, { title: 'Regras da galeria' });
    const mismatch = (ids: string[]) =>
      expectError(setCaseImages(db, author.id, created.id, ids), 422, 'image_purpose_mismatch');
    await mismatch([await image(other.id)]);
    await mismatch([await image(author.id, 'avatar')]);
    await mismatch([randomUUID()]);
    await mismatch(['nao-e-uuid']);
    const used = await image(author.id);
    const second = await createCase(db, author.id, { title: 'Outro case' });
    await setCaseImages(db, author.id, second.id, [used]);
    await mismatch([used]);
    const hidden = await image(author.id);
    await sql`UPDATE images SET hidden_at = now() WHERE id = ${hidden}`.execute(db);
    await mismatch([hidden]);
  });

  it('imagem na galeria sobrevive ao expurgo; a retirada perde a referência e é apagada', async () => {
    const author = await student();
    const created = await createCase(db, author.id, { title: 'Expurgo' });
    const kept = await image(author.id, 'case_image', 48);
    const dropped = await image(author.id, 'case_image', 48);
    await setCaseImages(db, author.id, created.id, [kept, dropped]);
    const mine = (ids: string[]) => ids.filter((id) => id === kept || id === dropped);

    expect(mine(await findOrphanImageIds(db, { limit: 10_000 }))).toEqual([]);
    await expectError(
      deleteUnreferencedImage(db, { imageId: kept, userId: author.id }),
      409,
      'image_in_use',
    );

    await setCaseImages(db, author.id, created.id, [kept]);
    expect(mine(await findOrphanImageIds(db, { limit: 10_000 }))).toEqual([dropped]);
    // Com a galeria no banco, o lote do expurgo não bate na chave estrangeira.
    await deleteOrphanImages(db, { limit: 10_000 });
    const left = await sql<{ id: string }>`
      SELECT id FROM images WHERE id IN (${kept}, ${dropped})`.execute(db);
    expect(left.rows.map((row) => row.id)).toEqual([kept]);
  });

  it('imagem de case oculto responde como inexistente na entrega e volta ao reexibir', async () => {
    const author = await student();
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: '#22aa66' },
    })
      .png()
      .toBuffer();
    const uploaded = await uploadImage(
      db,
      {
        uploader: { id: author.id, role: 'student' },
        site: 'classroom',
        purpose: 'case_image',
        data: png,
      },
      { limits: { maxUploadMb: 5, uploadsPerHour: 30 } },
    );
    const created = await createCase(db, author.id, FIELDS(`Entrega ${RUN}`));
    await setCaseImages(db, author.id, created.id, [uploaded.id]);
    await publishCase(db, author.id, created.id, { consent: true });
    expect((await getImageVariantInfo(db, uploaded.id, 480)).imageId).toBe(uploaded.id);

    await hide(created.id);
    await expectError(getImageVariantInfo(db, uploaded.id, 480), 404, 'not_found');
    await sql`UPDATE cases SET status = 'published', hidden_at = NULL WHERE id = ${created.id}`.execute(
      db,
    );
    expect((await getImageVariantInfo(db, uploaded.id, 480)).imageId).toBe(uploaded.id);
  });
});

describe('publicar, despublicar e apagar', () => {
  it('sem consentimento a publicação é recusada e o case continua rascunho', async () => {
    const author = await student();
    const created = await draft(author, `Sem consentimento ${RUN}`);
    await expectError(publishCase(db, author.id, created.id, {}), 422, 'case_consent_required');
    await expectError(
      publishCase(db, author.id, created.id, { consent: 'true' }),
      422,
      'case_consent_required',
    );
    expect(await getMyCase(db, author.id, created.id)).toMatchObject({
      status: 'draft',
      slug: null,
      consentAt: null,
    });
  });

  it('faltando campo obrigatório, 422 com o campo', async () => {
    const author = await student();
    const created = await createCase(db, author.id, { title: 'abc' });
    const error = await expectError(
      publishCase(db, author.id, created.id, { consent: true }),
      422,
      'case_incomplete',
    );
    expect(error.errors?.map((item) => item.path)).toEqual([
      'body.title',
      'body.images',
      'body.categoryIds',
      'body.stage',
    ]);
  });

  it('publica com endereço, consentimento, pontos e atividade; editar não muda o endereço', async () => {
    await setCasesConsentVersion(db, 3);
    const author = await student();
    const created = await draft(author, `Automação de Relatórios ${RUN}`);
    const live = await publishCase(db, author.id, created.id, { consent: true });
    expect(live.status).toBe('published');
    expect(live.slug).toBe(
      `automacao-de-relatorios-${RUN}-${created.id.replaceAll('-', '').slice(-8)}`,
    );
    expect(live.consentVersion).toBe(3);
    expect(live.consentAt).toBeInstanceOf(Date);
    expect(live.publishedAt).toBeInstanceOf(Date);
    expect(await awards('case.published', created.id)).toEqual([
      expect.objectContaining({ userId: author.id, refType: 'case' }),
    ]);
    expect(await communityActions(author.id)).toBe(1);

    // Publicar de novo não muda nada nem pontua de novo.
    await setCasesConsentVersion(db, 4);
    const again = await publishCase(db, author.id, created.id, {});
    expect(again.consentVersion).toBe(3);
    expect(await awards('case.published', created.id)).toHaveLength(1);

    const edited = await updateCase(db, author.id, created.id, { title: 'Outro título inteiro' });
    expect(edited.slug).toBe(live.slug);
    expect(edited.consentVersion).toBe(3);

    // Publicado não pode perder o que a publicação exige.
    await expectError(
      updateCase(db, author.id, created.id, { title: 'abc' }),
      422,
      'case_incomplete',
    );
    await expectError(
      updateCase(db, author.id, created.id, { stage: null }),
      422,
      'case_incomplete',
    );
    await expectError(
      updateCase(db, author.id, created.id, { categoryIds: [] }),
      422,
      'case_incomplete',
    );
    await expectError(setCaseImages(db, author.id, created.id, []), 422, 'case_incomplete');
    expect((await getMyCase(db, author.id, created.id)).title).toBe('Outro título inteiro');
    await setCasesConsentVersion(db, 1);
  });

  it('despublicar volta a rascunho, estorna e mantém endereço e data; republicar pede consentimento', async () => {
    const author = await student();
    const live = await published(author, `Vai e volta ${RUN}`);
    const back = await unpublishCase(db, author.id, live.id);
    expect(back).toMatchObject({
      status: 'draft',
      slug: live.slug,
      consentAt: null,
      consentVersion: null,
    });
    expect(back.publishedAt).toEqual(live.publishedAt);
    expect(await awards('case.published', live.id)).toEqual([
      expect.not.objectContaining({ reverse: true }),
      expect.objectContaining({ reverse: true }),
    ]);
    await expectError(getPublicCase(db, live.slug), 404, 'not_found');
    // Rascunho: sem efeito.
    expect((await unpublishCase(db, author.id, live.id)).status).toBe('draft');
    expect(await awards('case.published', live.id)).toHaveLength(2);

    await expectError(publishCase(db, author.id, live.id, {}), 422, 'case_consent_required');
    const again = await publishCase(db, author.id, live.id, { consent: true });
    expect(again.slug).toBe(live.slug);
    expect(again.publishedAt).toEqual(live.publishedAt);
    // A republicação não soma outra ação de comunidade.
    expect(await communityActions(author.id)).toBe(1);
  });

  it('a quarta primeira publicação em 7 dias é 429; rascunhos e republicação não contam', async () => {
    const author = await student();
    const first = await published(author, `Semana um ${RUN}`);
    await published(author, `Semana dois ${RUN}`);
    await published(author, `Semana três ${RUN}`);
    const fourth = await draft(author, `Semana quatro ${RUN}`);
    const error = await expectError(
      publishCase(db, author.id, fourth.id, { consent: true }),
      429,
      'rate_limited',
    );
    expect(error.extras?.retryAfterSeconds).toBeGreaterThan(0);
    await unpublishCase(db, author.id, first.id);
    expect((await publishCase(db, author.id, first.id, { consent: true })).status).toBe(
      'published',
    );
    await agePublications(author.id, 8);
    expect((await publishCase(db, author.id, fourth.id, { consent: true })).status).toBe(
      'published',
    );
  });

  it('quem perdeu o acesso ativo edita, republica e apaga, mas não cria nem publica o primeiro', async () => {
    const author = await student();
    const live = await published(author, `Antes de perder ${RUN}`);
    const pending = await draft(author, `Rascunho antigo ${RUN}`);
    await loseAccess(author.id);
    await expectError(createCase(db, author.id), 403, 'permission_denied');
    await expectError(
      publishCase(db, author.id, pending.id, { consent: true }),
      403,
      'permission_denied',
    );
    expect((await updateCase(db, author.id, live.id, { summary: 'Novo resumo' })).summary).toBe(
      'Novo resumo',
    );
    await unpublishCase(db, author.id, live.id);
    expect((await publishCase(db, author.id, live.id, { consent: true })).status).toBe('published');
    await deleteCase(db, author.id, live.id);
    await expectError(getMyCase(db, author.id, live.id), 404, 'not_found');
  });

  it('suspensão posting não edita nem publica; despublica e apaga', async () => {
    const author = await student();
    const live = await published(author, `Suspenso ${RUN}`);
    const pending = await draft(author, `Suspenso rascunho ${RUN}`);
    await suspend(author.id, 'posting');
    await expectError(
      updateCase(db, author.id, live.id, { title: 'Editado' }),
      403,
      'case_suspended',
    );
    await expectError(setCaseImages(db, author.id, live.id, []), 403, 'case_suspended');
    await expectError(
      publishCase(db, author.id, pending.id, { consent: true }),
      403,
      'case_suspended',
    );
    expect((await unpublishCase(db, author.id, live.id)).status).toBe('draft');
    await deleteCase(db, author.id, pending.id);
  });

  it('apagar leva imagens, comentários, curtidas, salvos e sugestões órfãs, e estorna', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Para apagar ${RUN}`, { tools: [`Só deste ${RUN}`] });
    const imageId = live.images[0]?.imageId ?? '';
    await likeCase(db, fan.id, live.id);
    await saveCase(db, fan.id, live.id);
    await createCaseComment(db, fan.id, live.id, { bodyMd: 'Muito bom' });
    await recordCaseView(db, { slug: live.slug, viewerId: fan.id });
    await expectError(deleteCase(db, fan.id, live.id), 404, 'not_found');

    await deleteCase(db, author.id, live.id);
    const left = await sql<{ n: number }>`
      SELECT (SELECT count(*) FROM cases WHERE id = ${live.id})
           + (SELECT count(*) FROM images WHERE id = ${imageId})
           + (SELECT count(*) FROM case_comments WHERE case_id = ${live.id})
           + (SELECT count(*) FROM case_likes WHERE case_id = ${live.id})
           + (SELECT count(*) FROM case_saves WHERE case_id = ${live.id})
           + (SELECT count(*) FROM case_views WHERE case_id = ${live.id})
           + (SELECT count(*) FROM case_tools WHERE name = ${`Só deste ${RUN}`}) AS n`.execute(db);
    expect(Number(left.rows[0]?.n)).toBe(0);
    expect((await awards('case.published', live.id)).at(-1)).toMatchObject({ reverse: true });
    await expectError(deleteCase(db, author.id, live.id), 404, 'not_found');
  });

  it('equipe publica sem pontuar', async () => {
    const instructor = await member({ role: 'instructor' });
    const live = await published(instructor, `Da equipe ${RUN}`);
    expect(live.status).toBe('published');
    expect(await awards('case.published', live.id)).toEqual([]);
  });
});

describe('leitura pública e de quem está logado', () => {
  it('visitante lê o publicado sem comentários, sem handle e sem id do autor; XSS saneado', async () => {
    const author = await student(`Autora Visível ${RUN}`);
    const fan = await student();
    const live = await published(author, `Vitrine pública ${RUN}`, {
      bodyMd: 'Texto <script>alert(1)</script> e <a href="javascript:alert(1)">link</a>',
      tools: [`Ferramenta nova ${RUN}`],
    });
    await createCaseComment(db, fan.id, live.id, { bodyMd: 'Comentário reservado' });

    const page = await getPublicCase(db, live.slug);
    expect(page).toMatchObject({
      id: live.id,
      slug: live.slug,
      title: `Vitrine pública ${RUN}`,
      stage: 'running',
      commentsCount: 1,
      author: { name: author.name, avatarUrl: null },
    });
    expect(Object.keys(page.author).sort()).toEqual(['avatarUrl', 'name']);
    expect(page.images).toHaveLength(1);
    expect(page.cover?.imageId).toBe(page.images[0]?.imageId);
    // A sugestão não aprovada aparece no próprio case.
    expect(page.tools).toEqual([expect.objectContaining({ approved: false })]);
    const json = JSON.stringify(page);
    expect(json).not.toContain(author.handle);
    expect(json).not.toContain(author.id);
    expect(json).not.toContain('Comentário reservado');
    expect(json).not.toContain('bodyMd');
    expect(page.bodyHtml).not.toMatch(/<script|<a /i);

    const listed = await listPublicCases(db, { q: `Vitrine pública ${RUN}` });
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(author.handle);
    expect(Object.keys(listed.items[0]?.author ?? {}).sort()).toEqual(['avatarUrl', 'name']);

    const logged = await getCase(db, fan.id, live.slug);
    expect(logged.author).toMatchObject({
      userId: author.id,
      handle: author.handle,
      badge: 'student',
    });
    expect(logged.viewer).toEqual({ liked: false, saved: false, mine: false });
    expect((await getCase(db, author.id, live.slug)).viewer.mine).toBe(true);
  });

  it('rascunho e oculto não vazam; oculto aparece só ao autor e à equipe', async () => {
    const author = await student();
    const other = await student();
    const manager = await member({ role: 'manager' });
    const pending = await draft(author, `Só rascunho ${RUN}`);
    const live = await published(author, `Vai ser oculto ${RUN}`);
    await unpublishCase(db, author.id, live.id);
    // Rascunho com endereço (já foi publicado) não abre pelo slug, nem para o autor.
    await expectError(getPublicCase(db, live.slug), 404, 'not_found');
    await expectError(getCase(db, author.id, live.slug), 404, 'not_found');
    await expectError(getPublicCase(db, pending.id), 404, 'not_found');
    await expectError(getPublicCase(db, 'Não é slug'), 404, 'not_found');
    await publishCase(db, author.id, live.id, { consent: true });

    await hide(live.id);
    await expectError(getPublicCase(db, live.slug), 404, 'not_found');
    await expectError(getCase(db, other.id, live.slug), 404, 'not_found');
    expect((await listPublicCases(db, { q: `Vai ser oculto ${RUN}` })).items).toEqual([]);
    expect((await listCases(db, other.id, { q: `Vai ser oculto ${RUN}` })).items).toEqual([]);
    expect((await getCaseFacets(db, { q: `Vai ser oculto ${RUN}` })).total).toBe(0);
    expect((await getCase(db, author.id, live.slug)).status).toBe('hidden');
    expect((await getCase(db, manager.id, live.slug)).status).toBe('hidden');
    expect((await getMyCase(db, author.id, live.id)).hiddenAt).toBeInstanceOf(Date);
    expect((await listMemberCases(db, other.id, author.handle)).items).toEqual([]);

    // O autor não edita, não republica nem despublica; pode apagar.
    await expectError(
      updateCase(db, author.id, live.id, { title: 'Editar oculto' }),
      409,
      'case_hidden',
    );
    await expectError(setCaseImages(db, author.id, live.id, []), 409, 'case_hidden');
    await expectError(publishCase(db, author.id, live.id, { consent: true }), 409, 'case_hidden');
    await expectError(unpublishCase(db, author.id, live.id), 409, 'case_hidden');
    await expectError(likeCase(db, other.id, live.id), 404, 'not_found');
    await expectError(saveCase(db, other.id, live.id), 404, 'not_found');
    await expectError(createCaseComment(db, other.id, live.id, { bodyMd: 'Oi' }), 404, 'not_found');
    await deleteCase(db, author.id, live.id);
  });

  it('busca por título, autor e ferramenta, sem acento; ordena e pagina', async () => {
    const token = `busca${randomUUID().slice(0, 6)}`;
    const author = await student(`Mariângela ${token}`);
    const other = await student();
    const admins = admin.actor.id;
    await createCaseTool(db, admins, { name: `Ação ${token}` });
    const byTitle = await published(other, `Órgão público ${token}x`);
    const byAuthor = await published(author, 'Projeto sem a marca');
    const byTool = await published(other, 'Projeto com ferramenta', { tools: [`Ação ${token}`] });
    const suggestion = await published(other, 'Projeto com sugestão', {
      tools: [`Pendente ${token}`],
    });

    const ids = async (q: string) =>
      (await listPublicCases(db, { q })).items.map((item) => item.id).sort();
    expect(await ids(`orgao publico ${token}`)).toEqual([byTitle.id]);
    expect(await ids(`mariangela ${token}`)).toEqual([byAuthor.id]);
    expect(await ids(`acao ${token}`)).toEqual([byTool.id]);
    // Sugestão não aprovada não entra na busca.
    expect(await ids(`pendente ${token}`)).toEqual([]);
    expect(await ids(token)).toEqual([byTitle.id, byAuthor.id, byTool.id].sort());
    expect(await ids('100%_\\')).toEqual([]);
    expect(suggestion.tools[0]?.approved).toBe(false);

    await sql`UPDATE cases SET likes_count = 5, views_count = 1 WHERE id = ${byAuthor.id}`.execute(
      db,
    );
    await sql`UPDATE cases SET likes_count = 2, views_count = 9 WHERE id = ${byTool.id}`.execute(
      db,
    );
    const order = async (sort: string) =>
      (await listPublicCases(db, { q: token, sort })).items.map((item) => item.id);
    expect(await order('likes')).toEqual([byAuthor.id, byTool.id, byTitle.id]);
    expect(await order('views')).toEqual([byTool.id, byAuthor.id, byTitle.id]);
    expect(await order('recent')).toEqual([byTool.id, byAuthor.id, byTitle.id]);

    for (const sort of ['recent', 'likes', 'views']) {
      const first = await listPublicCases(db, { q: token, sort, limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await listPublicCases(db, {
        q: token,
        sort,
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(second.nextCursor).toBeNull();
      expect([...first.items, ...second.items].map((item) => item.id)).toEqual(await order(sort));
    }
    const cursor = (await listPublicCases(db, { q: token, limit: 2 })).nextCursor;
    await expectError(
      listPublicCases(db, { q: token, sort: 'likes', cursor }),
      400,
      'validation_failed',
    );
    await expectError(listPublicCases(db, { sort: 'x' }), 400, 'validation_failed');
    await expectError(listPublicCases(db, { limit: 49 }), 400, 'validation_failed');
    await expectError(listPublicCases(db, { stage: 'x' }), 400, 'validation_failed');
    await expectError(listPublicCases(db, { category: 'Não' }), 400, 'validation_failed');
    await expectError(listPublicCases(db, { q: 'x'.repeat(81) }), 400, 'validation_failed');
  });

  it('filtros por categoria, ferramenta e estágio com contagens corretas', async () => {
    const token = `filtro${randomUUID().slice(0, 6)}`;
    const author = await student();
    const second = await student();
    const categories = await listCaseCategories(db);
    const [catA, catB] = [categories[2], categories[3]];
    if (!catA || !catB) throw new Error('categorias de fábrica ausentes');
    const tool = await createCaseTool(db, admin.actor.id, { name: `Planilha ${token}` });
    const one = await published(author, `Um ${token}`, {
      categoryIds: [catA.id],
      stage: 'running',
      tools: [tool.name],
    });
    const two = await published(author, `Dois ${token}`, {
      categoryIds: [catA.id, catB.id],
      stage: 'building',
      tools: [tool.name],
    });
    const three = await published(second, `Três ${token}`, {
      categoryIds: [catB.id],
      stage: 'building',
    });
    await draft(second, `Rascunho ${token}`, { categoryIds: [catA.id] });

    const ids = async (query: Record<string, unknown>) =>
      (await listPublicCases(db, { q: token, ...query })).items.map((item) => item.id).sort();
    expect(await ids({ category: catA.slug })).toEqual([one.id, two.id].sort());
    expect(await ids({ tool: tool.slug })).toEqual([one.id, two.id].sort());
    expect(await ids({ stage: 'building' })).toEqual([two.id, three.id].sort());
    expect(await ids({ category: catB.slug, stage: 'building', tool: tool.slug })).toEqual([
      two.id,
    ]);

    const count = (list: Array<{ slug: string; count: number }>, slug: string) =>
      list.find((item) => item.slug === slug)?.count;
    const all = await getCaseFacets(db, { q: token });
    expect(all.total).toBe(3);
    expect(count(all.categories, catA.slug)).toBe(2);
    expect(count(all.categories, catB.slug)).toBe(2);
    expect(count(all.categories, categories[5]?.slug ?? '')).toBe(0);
    expect(all.tools).toEqual([expect.objectContaining({ slug: tool.slug, count: 2 })]);
    expect(all.stages).toEqual([
      { stage: 'first_project', count: 0 },
      { stage: 'building', count: 2 },
      { stage: 'running', count: 1 },
    ]);

    // Cada dimensão conta com os filtros das outras, não com o próprio.
    const filtered = await getCaseFacets(db, { q: token, category: catA.slug, stage: 'building' });
    expect(filtered.total).toBe(1);
    expect(count(filtered.categories, catA.slug)).toBe(1);
    expect(count(filtered.categories, catB.slug)).toBe(2);
    expect(filtered.stages).toEqual([
      { stage: 'first_project', count: 0 },
      { stage: 'building', count: 1 },
      { stage: 'running', count: 1 },
    ]);
    expect(count(filtered.tools, tool.slug)).toBe(1);
  });

  it('meus cases, cases do membro e leitura da equipe', async () => {
    const author = await student();
    const other = await student();
    const manager = await member({ role: 'manager' });
    const instructor = await member({ role: 'instructor' });
    const first = await draft(author, `Meu rascunho ${RUN}`);
    const second = await published(author, `Meu publicado ${RUN}`);

    const mine = await listMyCases(db, author.id, { limit: 1 });
    expect(mine.items.map((item) => item.id)).toEqual([second.id]);
    const rest = await listMyCases(db, author.id, { limit: 1, cursor: mine.nextCursor });
    expect(rest.items.map((item) => item.id)).toEqual([first.id]);
    expect(rest.nextCursor).toBeNull();
    expect((await listMyCases(db, other.id)).items).toEqual([]);

    const work = await listMemberCases(db, other.id, author.handle);
    expect(work.items.map((item) => item.id)).toEqual([second.id]);
    expect(work.items[0]?.author.handle).toBe(author.handle);
    await expectError(listMemberCases(db, other.id, 'nao-existe-esse'), 404, 'not_found');

    const staffList = await listCasesForStaff(db, manager.id, { authorId: author.id });
    expect(staffList.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(
      (await listCasesForStaff(db, manager.id, { authorId: author.id, status: 'draft' })).items.map(
        (item) => item.id,
      ),
    ).toEqual([first.id]);
    expect(
      (await listCasesForStaff(db, manager.id, { q: `Meu rascunho ${RUN}`, limit: 1 })).items.map(
        (item) => item.id,
      ),
    ).toEqual([first.id]);
    const page = await listCasesForStaff(db, manager.id, { authorId: author.id, limit: 1 });
    expect(
      (await listCasesForStaff(db, manager.id, { authorId: author.id, cursor: page.nextCursor }))
        .items[0]?.id,
    ).toBe(first.id);
    expect(await getCaseForStaff(db, manager.id, first.id)).toMatchObject({
      status: 'draft',
      author: { userId: author.id, handle: author.handle },
      hiddenBy: null,
    });
    await expectError(getCaseForStaff(db, manager.id, randomUUID()), 404, 'not_found');
    await expectError(listCasesForStaff(db, instructor.id), 403, 'permission_denied');
    await expectError(listCasesForStaff(db, author.id), 403, 'permission_denied');
    await expectError(listCasesForStaff(db, manager.id, { status: 'x' }), 400, 'validation_failed');
  });
});

describe('curtir, salvar e visualizar', () => {
  it('curtir duas vezes conta uma; o autor não curte o próprio; descurtir estorna', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Curtidas ${RUN}`);
    expect(await likeCase(db, fan.id, live.id)).toEqual({ liked: true, likesCount: 1 });
    expect(await likeCase(db, fan.id, live.id)).toEqual({ liked: true, likesCount: 1 });
    await expectError(likeCase(db, author.id, live.id), 422, 'case_own_like');
    await expectError(likeCase(db, fan.id, randomUUID()), 404, 'not_found');
    expect((await getCase(db, fan.id, live.slug)).viewer.liked).toBe(true);
    expect((await getPublicCase(db, live.slug)).likesCount).toBe(1);

    const ref = `${live.id}:${fan.id}`;
    expect(await awards('case.liked', ref)).toEqual([
      expect.objectContaining({ userId: author.id, refType: 'case_like' }),
    ]);
    expect(await unlikeCase(db, fan.id, live.id)).toEqual({ liked: false, likesCount: 0 });
    expect(await unlikeCase(db, fan.id, live.id)).toEqual({ liked: false, likesCount: 0 });
    expect(await awards('case.liked', ref)).toEqual([
      expect.not.objectContaining({ reverse: true }),
      expect.objectContaining({ reverse: true }),
    ]);
    await expectError(unlikeCase(db, fan.id, randomUUID()), 404, 'not_found');
  });

  it('o banco também recusa a curtida do autor (gatilho)', async () => {
    const author = await student();
    const live = await published(author, `Gatilho ${RUN}`);
    await expect(
      sql`INSERT INTO case_likes (case_id, user_id) VALUES (${live.id}, ${author.id})`.execute(db),
    ).rejects.toMatchObject({ code: '23514', constraint: 'case_likes_not_author' });
  });

  it('case.liked é agrupada: uma por case a cada 60 minutos, com a contagem do período', async () => {
    const author = await student();
    const live = await published(author, `Agrupada ${RUN}`);
    const fans = await Promise.all([student(), student(), student(), student()]);
    const sent = () => notifications('case.liked', author.id, live.id);

    await likeCase(db, fans[0]?.id ?? '', live.id);
    expect(await sent()).toEqual([
      expect.objectContaining({
        actorId: fans[0]?.id,
        targetType: 'case',
        data: expect.objectContaining({ caseSlug: live.slug, count: 1 }),
      }),
    ]);
    // Com a primeira ainda na fila, a segunda curtida não gera outra.
    await likeCase(db, fans[1]?.id ?? '', live.id);
    expect(await sent()).toHaveLength(1);

    // O worker entregou há 10 minutos: dentro da hora, nada novo.
    await sql`
      UPDATE jobs SET status = 'done', finished_at = now()
       WHERE type = 'notify' AND payload->>'targetId' = ${live.id}`.execute(db);
    await sql`
      INSERT INTO notifications (user_id, type, actor_id, target_type, target_id, created_at)
      VALUES (${author.id}, 'case.liked', ${fans[0]?.id}, 'case', ${live.id},
              now() - interval '10 minutes')`.execute(db);
    await likeCase(db, fans[2]?.id ?? '', live.id);
    expect(await sent()).toHaveLength(1);

    // Passada a hora, a próxima curtida notifica com as curtidas desde a anterior.
    await sql`
      UPDATE notifications SET created_at = now() - interval '61 minutes'
       WHERE user_id = ${author.id} AND target_id = ${live.id}`.execute(db);
    await sql`
      UPDATE case_likes SET created_at = now() - interval '90 minutes'
       WHERE case_id = ${live.id} AND user_id = ${fans[0]?.id}`.execute(db);
    await likeCase(db, fans[3]?.id ?? '', live.id);
    const all = await sent();
    expect(all).toHaveLength(2);
    expect(all.at(-1)).toMatchObject({ actorId: fans[3]?.id, data: { count: 3 } });
  });

  it('salvar é privado e idempotente; a lista traz só os publicados', async () => {
    const author = await student();
    const fan = await student();
    const one = await published(author, `Salvo um ${RUN}`);
    const two = await published(author, `Salvo dois ${RUN}`);
    expect(await saveCase(db, fan.id, one.id)).toEqual({ saved: true });
    expect(await saveCase(db, fan.id, one.id)).toEqual({ saved: true });
    await saveCase(db, fan.id, two.id);
    const saved = await listSavedCases(db, fan.id, { limit: 1 });
    expect(saved.items.map((item) => item.id)).toEqual([two.id]);
    expect(saved.items[0]?.viewer.saved).toBe(true);
    const next = await listSavedCases(db, fan.id, { limit: 1, cursor: saved.nextCursor });
    expect(next.items.map((item) => item.id)).toEqual([one.id]);
    expect((await listSavedCases(db, author.id)).items).toEqual([]);

    await unpublishCase(db, author.id, two.id);
    expect((await listSavedCases(db, fan.id)).items.map((item) => item.id)).toEqual([one.id]);
    expect(await unsaveCase(db, fan.id, one.id)).toEqual({ saved: false });
    expect(await unsaveCase(db, fan.id, two.id)).toEqual({ saved: false });
    expect((await listSavedCases(db, fan.id)).items).toEqual([]);
    await expectError(unsaveCase(db, fan.id, 'x'), 404, 'not_found');
  });

  it('visualização: uma por usuário por dia, uma por chave anônima por dia, sem o autor', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Visualizações ${RUN}`);
    const anonymous = `sessao-${randomUUID()}`;
    expect(await recordCaseView(db, { slug: live.slug, viewerId: fan.id })).toBe(true);
    expect(await recordCaseView(db, { slug: live.slug, viewerId: fan.id })).toBe(false);
    expect(await recordCaseView(db, { slug: live.slug, anonymousKey: anonymous })).toBe(true);
    expect(await recordCaseView(db, { slug: live.slug, anonymousKey: anonymous })).toBe(false);
    expect(await recordCaseView(db, { slug: live.slug, viewerId: author.id })).toBe(false);
    expect(await recordCaseView(db, { slug: live.slug })).toBe(false);
    expect(await recordCaseView(db, { slug: live.slug, anonymousKey: 'curta' })).toBe(false);
    expect(await recordCaseView(db, { slug: 'nao-existe-00000000', viewerId: fan.id })).toBe(false);
    expect(await recordCaseView(db, { slug: 7, viewerId: fan.id })).toBe(false);
    expect((await getPublicCase(db, live.slug)).viewsCount).toBe(2);

    // No dia seguinte conta de novo.
    await sql`UPDATE case_views SET day = day - 1 WHERE case_id = ${live.id}`.execute(db);
    expect(await recordCaseView(db, { slug: live.slug, viewerId: fan.id })).toBe(true);
    expect((await getPublicCase(db, live.slug)).viewsCount).toBe(3);
  });

  it('o expurgo apaga case_views com mais de 90 dias e mantém o contador', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Expurgo de visualizações ${RUN}`);
    await recordCaseView(db, { slug: live.slug, viewerId: fan.id });
    await sql`
      INSERT INTO case_views (case_id, viewer_key, day)
      VALUES (${live.id}, 'anon:antiga-de-91-dias', current_date - 91),
             (${live.id}, 'anon:antiga-de-200-dias', current_date - 200),
             (${live.id}, 'anon:de-89-dias', current_date - 89)`.execute(db);
    expect(await purgeCaseViews(db, { limit: 1 })).toBe(1);
    expect(await purgeCaseViews(db)).toBe(1);
    expect(await purgeCaseViews(db)).toBe(0);
    const left = await sql<{ viewerKey: string }>`
      SELECT viewer_key FROM case_views WHERE case_id = ${live.id} ORDER BY day`.execute(db);
    expect(left.rows.map((row) => row.viewerKey)).toEqual(['anon:de-89-dias', fan.id]);
    expect((await getPublicCase(db, live.slug)).viewsCount).toBe(1);
    await expect(purgeCaseViews(db, { limit: 0 })).rejects.toBeInstanceOf(TypeError);
  });
});

describe('comentários', () => {
  it('comenta, responde em um nível, notifica e soma contador e atividade', async () => {
    const author = await student();
    const fan = await student();
    const third = await student();
    const live = await published(author, `Comentado ${RUN}`);
    const top = await createCaseComment(db, fan.id, live.id, {
      bodyMd: 'Gostei **muito** <script>alert(1)</script>',
    });
    expect(top).toMatchObject({
      caseId: live.id,
      parentCommentId: null,
      state: 'visible',
      mine: true,
      canEdit: true,
      canDelete: true,
      author: { userId: fan.id, handle: fan.handle },
    });
    expect(top.bodyHtml).toContain('<strong>muito</strong>');
    expect(top.bodyHtml).not.toMatch(/<script/i);
    expect(await notifications('case.commented', author.id, live.id)).toEqual([
      expect.objectContaining({
        actorId: fan.id,
        data: expect.objectContaining({ commentId: top.id, reply: false, caseSlug: live.slug }),
      }),
    ]);
    expect(await communityActions(fan.id)).toBe(1);

    // Resposta de terceiro: avisa o dono do case e o autor do comentário respondido.
    const reply = await createCaseComment(db, third.id, live.id, {
      bodyMd: 'Concordo',
      parentCommentId: top.id,
    });
    expect(reply.parentCommentId).toBe(top.id);
    expect(await notifications('case.commented', author.id, live.id)).toHaveLength(2);
    expect(await notifications('case.commented', fan.id, live.id)).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ commentId: reply.id, reply: true }),
      }),
    ]);
    // O dono responde: só o autor do comentário é avisado.
    await createCaseComment(db, author.id, live.id, {
      bodyMd: 'Obrigado',
      parentCommentId: top.id,
    });
    expect(await notifications('case.commented', author.id, live.id)).toHaveLength(2);
    expect(await notifications('case.commented', fan.id, live.id)).toHaveLength(2);

    await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: 'Nível 2', parentCommentId: reply.id }),
      422,
      'case_comment_invalid_parent',
    );
    const elsewhere = await published(author, `Outro comentado ${RUN}`);
    await expectError(
      createCaseComment(db, fan.id, elsewhere.id, {
        bodyMd: 'Outro case',
        parentCommentId: top.id,
      }),
      422,
      'case_comment_invalid_parent',
    );
    await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: 'Pai inválido', parentCommentId: 'x' }),
      422,
      'case_comment_invalid_parent',
    );
    await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: '   ' }),
      422,
      'markdown_invalid',
    );
    await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: 'x'.repeat(5001) }),
      422,
      'markdown_too_long',
    );

    expect((await getPublicCase(db, live.slug)).commentsCount).toBe(3);
    const list = await listCaseComments(db, author.id, live.id);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: top.id,
      mine: false,
      canEdit: false,
      canDelete: true,
    });
    expect(list.items[0]?.bodyMd).toBeNull();
    expect(list.items[0]?.replies.map((item) => item.author.userId)).toEqual([third.id, author.id]);
    await expectError(listCaseComments(db, fan.id, randomUUID()), 404, 'not_found');
  });

  it('pagina os comentários principais por cursor', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Paginado ${RUN}`);
    const created: string[] = [];
    for (const text of ['um', 'dois', 'três']) {
      created.push((await createCaseComment(db, fan.id, live.id, { bodyMd: text })).id);
    }
    const first = await listCaseComments(db, fan.id, live.id, { limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(created.slice(0, 2));
    const second = await listCaseComments(db, fan.id, live.id, {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.id)).toEqual(created.slice(2));
    expect(second.nextCursor).toBeNull();
    await expectError(
      listCaseComments(db, fan.id, live.id, { limit: 101 }),
      400,
      'validation_failed',
    );
  });

  it('edita e apaga o próprio; o dono do case apaga; terceiros não', async () => {
    const author = await student();
    const fan = await student();
    const third = await student();
    const live = await published(author, `Moderado pelo dono ${RUN}`);
    const top = await createCaseComment(db, fan.id, live.id, { bodyMd: 'Primeiro' });
    const reply = await createCaseComment(db, third.id, live.id, {
      bodyMd: 'Resposta',
      parentCommentId: top.id,
    });

    const edited = await updateCaseComment(db, fan.id, top.id, { bodyMd: 'Primeiro, editado' });
    expect(edited.bodyMd).toBe('Primeiro, editado');
    expect(edited.editedAt).toBeInstanceOf(Date);
    await expectError(
      updateCaseComment(db, third.id, top.id, { bodyMd: 'Invasão' }),
      404,
      'not_found',
    );
    await expectError(updateCaseComment(db, fan.id, 'x', { bodyMd: 'Nada' }), 404, 'not_found');
    await expectError(deleteCaseComment(db, third.id, top.id), 404, 'not_found');

    // Com respostas, a linha fica marcada e o texto some.
    await deleteCaseComment(db, fan.id, top.id);
    await deleteCaseComment(db, fan.id, top.id);
    const list = await listCaseComments(db, third.id, live.id);
    expect(list.items[0]).toMatchObject({
      id: top.id,
      state: 'deleted',
      bodyHtml: null,
      canDelete: false,
    });
    expect(list.items[0]?.replies).toHaveLength(1);
    expect((await getPublicCase(db, live.slug)).commentsCount).toBe(1);
    await expectError(
      updateCaseComment(db, fan.id, top.id, { bodyMd: 'Voltar' }),
      404,
      'not_found',
    );
    await expectError(
      createCaseComment(db, third.id, live.id, { bodyMd: 'Ao apagado', parentCommentId: top.id }),
      422,
      'case_comment_invalid_parent',
    );

    // O dono do case apaga a resposta; o pai apagado, sem respostas, vai junto.
    await deleteCaseComment(db, author.id, reply.id);
    expect((await listCaseComments(db, third.id, live.id)).items).toEqual([]);
    expect((await getPublicCase(db, live.slug)).commentsCount).toBe(0);
  });

  it('comentário oculto: texto só para o autor e a equipe; não é editado', async () => {
    const author = await student();
    const fan = await student();
    const manager = await member({ role: 'manager' });
    const live = await published(author, `Comentário oculto ${RUN}`);
    const top = await createCaseComment(db, fan.id, live.id, { bodyMd: 'Texto ocultado' });
    await sql`UPDATE case_comments SET hidden_at = now() WHERE id = ${top.id}`.execute(db);
    const seenBy = async (viewerId: string) =>
      (await listCaseComments(db, viewerId, live.id)).items[0];
    expect(await seenBy(author.id)).toMatchObject({ state: 'hidden', bodyHtml: null });
    expect((await seenBy(fan.id))?.bodyHtml).toContain('Texto ocultado');
    expect((await seenBy(manager.id))?.bodyHtml).toContain('Texto ocultado');
    await expectError(
      updateCaseComment(db, fan.id, top.id, { bodyMd: 'Novo' }),
      409,
      'case_comment_hidden',
    );
    await expectError(
      createCaseComment(db, author.id, live.id, { bodyMd: 'Ao oculto', parentCommentId: top.id }),
      422,
      'case_comment_invalid_parent',
    );
  });

  it('o 31º comentário da hora é 429; suspenso e sem e-mail confirmado não comentam', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Limite de comentários ${RUN}`);
    await sql`
      INSERT INTO case_comments (case_id, author_id, body_md, body_html, created_at)
      SELECT ${live.id}, ${fan.id}, 'x', '<p>x</p>', now() - interval '30 minutes'
        FROM generate_series(1, ${CASE_COMMENTS_PER_HOUR})`.execute(db);
    const error = await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: 'O 31º' }),
      429,
      'rate_limited',
    );
    expect(error.extras?.retryAfterSeconds).toBeGreaterThan(0);
    await sql`
      UPDATE case_comments SET created_at = now() - interval '61 minutes'
       WHERE author_id = ${fan.id}`.execute(db);
    const ok = await createCaseComment(db, fan.id, live.id, { bodyMd: 'Agora vai' });

    await suspend(fan.id, 'posting');
    await expectError(
      createCaseComment(db, fan.id, live.id, { bodyMd: 'Suspenso' }),
      403,
      'case_suspended',
    );
    await expectError(
      updateCaseComment(db, fan.id, ok.id, { bodyMd: 'Suspenso' }),
      403,
      'case_suspended',
    );
    // Apagar o próprio continua permitido.
    await deleteCaseComment(db, fan.id, ok.id);

    const unverified = await member({ verified: false });
    await expectError(
      createCaseComment(db, unverified.id, live.id, { bodyMd: 'Sem e-mail' }),
      403,
      'email_not_verified',
    );
    // Curtir e salvar continuam abertos a quem está logado, inclusive ao suspenso.
    expect((await likeCase(db, fan.id, live.id)).liked).toBe(true);
    expect((await saveCase(db, unverified.id, live.id)).saved).toBe(true);
  });

  it('comentários de case despublicado ficam só para o autor', async () => {
    const author = await student();
    const fan = await student();
    const live = await published(author, `Despublicado com comentários ${RUN}`);
    const top = await createCaseComment(db, fan.id, live.id, { bodyMd: 'Antes de sair' });
    await unpublishCase(db, author.id, live.id);
    await expectError(listCaseComments(db, fan.id, live.id), 404, 'not_found');
    expect((await listCaseComments(db, author.id, live.id)).items).toHaveLength(1);
    await expectError(updateCaseComment(db, fan.id, top.id, { bodyMd: 'Tarde' }), 404, 'not_found');
    await hide((await published(author, `Oculto com comentários ${RUN}`)).id);
  });
});

describe('destaque', () => {
  it('automático: o mais curtido dos últimos 30 dias; manual: um por vez, com case.moderate', async () => {
    const author = await student();
    const fan = await student();
    const manager = await member({ role: 'manager' });
    const instructor = await member({ role: 'instructor' });
    await sql`UPDATE cases SET featured_at = NULL WHERE featured_at IS NOT NULL`.execute(db);
    await sql`UPDATE cases SET likes_count = 0`.execute(db);
    expect(await getPublicFeaturedCase(db)).toBeNull();

    const popular = await published(author, `Popular ${RUN}`);
    const old = await published(author, `Antigo ${RUN}`);
    const chosen = await published(author, `Escolhido ${RUN}`);
    await sql`UPDATE cases SET likes_count = 3 WHERE id = ${popular.id}`.execute(db);
    await sql`
      UPDATE cases SET likes_count = 99, published_at = now() - interval '31 days'
       WHERE id = ${old.id}`.execute(db);
    expect((await getPublicFeaturedCase(db))?.id).toBe(popular.id);
    expect((await getPublicFeaturedCase(db))?.featured).toBe(false);

    await expectError(setCaseFeatured(db, instructor.id, chosen.id), 403, 'permission_denied');
    await expectError(setCaseFeatured(db, author.id, chosen.id), 403, 'permission_denied');
    await expectError(setCaseFeatured(db, manager.id, randomUUID()), 404, 'not_found');
    const pending = await draft(author, `Rascunho sem destaque ${RUN}`);
    await expectError(setCaseFeatured(db, manager.id, pending.id), 409, 'case_not_published');

    expect((await setCaseFeatured(db, manager.id, old.id)).featured).toBe(true);
    expect((await setCaseFeatured(db, manager.id, chosen.id)).featured).toBe(true);
    expect((await setCaseFeatured(db, manager.id, chosen.id)).featured).toBe(true);
    expect((await getCaseForStaff(db, manager.id, old.id)).featured).toBe(false);
    const featured = await getFeaturedCase(db, fan.id);
    expect(featured).toMatchObject({ id: chosen.id, featured: true });
    expect(JSON.stringify(await getPublicFeaturedCase(db))).not.toContain(author.handle);
    const audit = await sql<{ action: string }>`
      SELECT action FROM audit_log WHERE target_id = ${chosen.id} ORDER BY created_at`.execute(db);
    expect(audit.rows.map((row) => row.action)).toEqual(['case.featured']);

    // Despublicar tira o destaque; a leitura cai no automático.
    await unpublishCase(db, author.id, chosen.id);
    expect((await getPublicFeaturedCase(db))?.id).toBe(popular.id);
    await publishCase(db, author.id, chosen.id, { consent: true });
    await setCaseFeatured(db, manager.id, chosen.id);
    // Oculto não aparece como destaque, mesmo marcado.
    await hide(chosen.id);
    expect((await getPublicFeaturedCase(db))?.id).toBe(popular.id);
    expect((await clearCaseFeatured(db, manager.id, chosen.id)).featured).toBe(false);
    expect((await clearCaseFeatured(db, manager.id, chosen.id)).featured).toBe(false);
    await expectError(clearCaseFeatured(db, manager.id, randomUUID()), 404, 'not_found');
  });
});

describe('categorias e ferramentas pela equipe', () => {
  it('admin gere categorias; gerente só lê; em uso não é excluída', async () => {
    const manager = await member({ role: 'manager' });
    const instructor = await member({ role: 'instructor' });
    const author = await student();
    const boss = admin.actor.id;
    const name = `Robótica ${RUN}`;
    await expectError(createCaseCategory(db, manager.id, { name }), 403, 'permission_denied');
    await expectError(listCaseCategoriesForStaff(db, instructor.id), 403, 'permission_denied');
    await expectError(createCaseCategory(db, 'x', { name }), 401, 'unauthenticated');
    await expectError(createCaseCategory(db, boss, { name: '  ' }), 400, 'validation_failed');
    await expectError(
      createCaseCategory(db, boss, { name: 'x'.repeat(61) }),
      400,
      'validation_failed',
    );

    const created = await createCaseCategory(db, boss, { name });
    expect(created).toMatchObject({ name, slug: `robotica-${RUN}`, casesCount: 0 });
    await expectError(
      createCaseCategory(db, boss, { name: name.toUpperCase() }),
      409,
      'case_category_exists',
    );
    const renamed = await updateCaseCategory(db, boss, created.id, { name: `Robôs ${RUN}` });
    expect(renamed).toMatchObject({ name: `Robôs ${RUN}`, slug: created.slug });
    await expectError(updateCaseCategory(db, boss, randomUUID(), { name }), 404, 'not_found');
    await expectError(
      updateCaseCategory(db, manager.id, created.id, { name }),
      403,
      'permission_denied',
    );

    const used = await createCase(db, author.id, {
      title: 'Usa a categoria',
      categoryIds: [created.id],
    });
    const listed = await listCaseCategoriesForStaff(db, manager.id);
    expect(listed.find((item) => item.id === created.id)?.casesCount).toBe(1);
    await expectError(deleteCaseCategory(db, boss, created.id), 409, 'case_category_in_use');
    await expectError(deleteCaseCategory(db, manager.id, created.id), 403, 'permission_denied');
    await deleteCase(db, author.id, used.id);
    await deleteCaseCategory(db, boss, created.id);
    await expectError(deleteCaseCategory(db, boss, created.id), 404, 'not_found');
    const audit = await sql<{ action: string }>`
      SELECT action FROM audit_log WHERE target_id = ${created.id} ORDER BY created_at`.execute(db);
    expect(audit.rows.map((row) => row.action)).toEqual([
      'case.category_created',
      'case.category_updated',
      'case.category_deleted',
    ]);
  });

  it('sugestão fica só no case até aprovar; fundir e recusar', async () => {
    const token = `tool${randomUUID().slice(0, 6)}`;
    const manager = await member({ role: 'manager' });
    const author = await student();
    const boss = admin.actor.id;
    const official = await createCaseTool(db, boss, { name: `Oficial ${token}` });
    expect(official).toMatchObject({ approved: true, suggestedBy: null, casesCount: 0 });
    await expectError(
      createCaseTool(db, boss, { name: `oficial ${token}` }),
      409,
      'case_tool_exists',
    );
    await expectError(
      createCaseTool(db, manager.id, { name: `Outra ${token}` }),
      403,
      'permission_denied',
    );

    const first = await published(author, `Com sugestões ${token}`, {
      tools: [`Oficial ${token}`, `Sugerida ${token}`, `Sugerída ${token} B`],
    });
    const second = await published(author, `Segundo ${token}`, { tools: [`sugerida ${token}`] });
    const suggested = first.tools.find((tool) => tool.name === `Sugerida ${token}`);
    const other = first.tools.find((tool) => tool.name === `Sugerída ${token} B`);
    if (!suggested || !other) throw new Error('sugestões não gravadas');
    expect(second.tools.map((tool) => tool.id)).toEqual([suggested.id]);

    // Fora dos cases, só as aprovadas.
    const search = async () => (await searchCaseTools(db, { q: token })).map((tool) => tool.name);
    expect(await search()).toEqual([`Oficial ${token}`]);
    expect((await getCaseFacets(db, { q: token })).tools.map((tool) => tool.name)).toEqual([
      `Oficial ${token}`,
    ]);
    expect((await listPublicCases(db, { tool: suggested.slug })).items).toEqual([]);
    await expectError(searchCaseTools(db, { limit: 51 }), 400, 'validation_failed');

    const pending = await listCaseToolsForStaff(db, manager.id, { approved: false, q: token });
    expect(pending.map((tool) => tool.name)).toEqual([`Sugerida ${token}`, `Sugerída ${token} B`]);
    expect(pending[0]).toMatchObject({
      casesCount: 2,
      suggestedBy: { userId: author.id, name: author.name },
    });
    expect((await listCaseToolsForStaff(db, manager.id, { q: token })).at(-1)?.approved).toBe(true);
    await expectError(
      listCaseToolsForStaff(db, manager.id, { approved: 'x' }),
      400,
      'validation_failed',
    );

    // Aprovar: passa a valer nos filtros e na busca.
    await expectError(
      updateCaseTool(db, manager.id, suggested.id, { approved: true }),
      403,
      'permission_denied',
    );
    await expectError(updateCaseTool(db, boss, suggested.id, {}), 400, 'validation_failed');
    expect((await updateCaseTool(db, boss, suggested.id, { approved: true })).approved).toBe(true);
    expect((await listPublicCases(db, { tool: suggested.slug })).items).toHaveLength(2);
    expect(await search()).toEqual([`Sugerida ${token}`, `Oficial ${token}`]);
    await expectError(
      updateCaseTool(db, boss, suggested.id, { name: `Oficial ${token}` }),
      409,
      'case_tool_exists',
    );
    const renamed = await updateCaseTool(db, boss, suggested.id, { name: `Renomeada ${token}` });
    expect(renamed.slug).toBe(`renomeada-${token}`);

    // Fundir: os cases passam à de destino, sem duplicar.
    await expectError(
      mergeCaseTool(db, boss, suggested.id, suggested.id),
      422,
      'case_tool_merge_self',
    );
    await expectError(mergeCaseTool(db, boss, randomUUID(), official.id), 404, 'not_found');
    await expectError(
      mergeCaseTool(db, boss, suggested.id, randomUUID()),
      400,
      'validation_failed',
    );
    await expectError(
      mergeCaseTool(db, manager.id, suggested.id, official.id),
      403,
      'permission_denied',
    );
    const merged = await mergeCaseTool(db, boss, suggested.id, official.id);
    expect(merged).toMatchObject({ id: official.id, casesCount: 2 });
    expect((await getMyCase(db, author.id, second.id)).tools.map((tool) => tool.id)).toEqual([
      official.id,
    ]);

    // Recusar: some dos cases.
    await expectError(deleteCaseTool(db, manager.id, other.id), 403, 'permission_denied');
    await deleteCaseTool(db, boss, other.id);
    await expectError(deleteCaseTool(db, boss, other.id), 404, 'not_found');
    expect((await getMyCase(db, author.id, first.id)).tools.map((tool) => tool.id)).toEqual([
      official.id,
    ]);
    const audit = await sql<{ action: string }>`
      SELECT action FROM audit_log
       WHERE target_id IN (${suggested.id}, ${other.id}, ${official.id}) ORDER BY created_at, id`.execute(
      db,
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      'case.tool_created',
      'case.tool_approved',
      'case.tool_updated',
      'case.tool_merged',
      'case.tool_rejected',
    ]);
  });

  it('trocar as ferramentas do case apaga a sugestão que ficou sem uso', async () => {
    const author = await student();
    const name = `Passageira ${RUN}`;
    const created = await createCase(db, author.id, {
      title: 'Troca de ferramentas',
      tools: [name],
    });
    const exists = async () =>
      (
        await sql<{
          n: number;
        }>`SELECT count(*)::int AS n FROM case_tools WHERE name = ${name}`.execute(db)
      ).rows[0]?.n;
    expect(await exists()).toBe(1);
    await updateCase(db, author.id, created.id, { tools: [] });
    expect(await exists()).toBe(0);
  });
});
