// Escritas do autor (spec 022, RF-01 a RF-03 e "Decisões da Fase 6"; classroom-api): criar
// rascunho, editar, galeria, publicar, despublicar e apagar.
//
// - Criar e publicar pela primeira vez exigem acesso ativo e e-mail confirmado (ou equipe).
//   Quem perdeu o acesso ativo continua editando, republicando, despublicando e apagando.
// - Suspensão `posting` não cria, edita nem publica; despublica e apaga (é a retirada do
//   consentimento).
// - Case `hidden` não é editado, publicado nem despublicado pelo autor; só apagado.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import type { FieldError } from '../../errors/domain-error.ts';
import { recordCommunityAction } from '../learning/community.ts';
import { assertMarkdownWithinLimit, renderMarkdownToHtml } from '../markdown/render.ts';
import { getCasesConsentVersion } from '../settings/community.ts';
import {
  assertCanCreateCase,
  assertCaseNotSuspended,
  CASE_BODY_MAX_LENGTH,
  CASE_EXTERNAL_URL_MAX_LENGTH,
  CASE_MAX_CATEGORIES,
  CASE_MAX_IMAGES,
  CASE_MAX_TOOLS,
  CASE_MIN_CATEGORIES,
  CASE_PUBLICATIONS_PER_WEEK,
  CASE_RESULT_MAX_LENGTH,
  CASE_SUMMARY_MAX_LENGTH,
  CASE_TITLE_MAX_LENGTH,
  CASE_TITLE_MIN_LENGTH,
  type CaseRow,
  type CaseStage,
  caseCategoryInvalid,
  caseConsentRequired,
  caseFieldError,
  caseHidden,
  caseImageMismatch,
  caseImagesLimit,
  caseIncomplete,
  caseRateLimited,
  enqueueCasePublishedPoints,
  findCaseRow,
  isCaseId,
  isCaseStage,
  loadCaseActor,
  loadCaseParts,
  lockCaseUser,
  type MyCase,
  requireOwnCase,
  toMyCase,
} from './common.ts';
import {
  dropOrphanCaseToolSuggestions,
  readCaseCategoryIds,
  readCaseToolNames,
  replaceCaseCategories,
  replaceCaseTools,
} from './taxonomy.ts';

/** Campos de `POST /cases` e `PATCH /cases/{id}`; ausente não muda. */
export interface CaseInput {
  title?: unknown;
  summary?: unknown;
  /** Descrição em Markdown. */
  bodyMd?: unknown;
  /** `null` limpa (só em rascunho). */
  stage?: unknown;
  /** `null` ou vazio limpa. */
  result?: unknown;
  /** URL `https`; `null` ou vazio limpa. */
  externalUrl?: unknown;
  /** Identificadores das categorias (a lista substitui a anterior). */
  categoryIds?: unknown;
  /** Nomes das ferramentas (a lista substitui a anterior); nome novo vira sugestão. */
  tools?: unknown;
}

interface ParsedCase {
  title?: string;
  summary?: string;
  bodyMd?: string;
  bodyHtml?: string;
  stage?: CaseStage | null;
  result?: string | null;
  externalUrl?: string | null;
  categoryIds?: string[];
  tools?: Array<{ name: string; slug: string }>;
}

function length(text: string): number {
  return [...text].length;
}

function readText(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string') throw caseFieldError(path, 'Informe um texto.');
  const clean = value.trim();
  if (length(clean) > max) throw caseFieldError(path, `Use até ${max} caracteres.`);
  return clean;
}

function readOptionalText(value: unknown, path: string, max: number): string | null {
  if (value === null) return null;
  const clean = readText(value, path, max);
  return clean === '' ? null : clean;
}

function readExternalUrl(value: unknown): string | null {
  const clean = readOptionalText(value, 'body.externalUrl', CASE_EXTERNAL_URL_MAX_LENGTH);
  if (clean === null) return null;
  let valid = /^https:\/\/\S+$/.test(clean);
  try {
    valid = valid && new URL(clean).protocol === 'https:';
  } catch {
    valid = false;
  }
  if (!valid) throw caseFieldError('body.externalUrl', 'Use um endereço https.');
  return clean;
}

/** Confere a forma de cada campo enviado. Rascunho pode estar incompleto. */
function parseCaseInput(input: CaseInput): ParsedCase {
  const parsed: ParsedCase = {};
  if (input.title !== undefined) {
    parsed.title = readText(input.title, 'body.title', CASE_TITLE_MAX_LENGTH);
  }
  if (input.summary !== undefined) {
    parsed.summary = readText(input.summary, 'body.summary', CASE_SUMMARY_MAX_LENGTH);
  }
  if (input.bodyMd !== undefined) {
    parsed.bodyMd = assertMarkdownWithinLimit(input.bodyMd, CASE_BODY_MAX_LENGTH).trim();
    parsed.bodyHtml = renderMarkdownToHtml(parsed.bodyMd);
  }
  if (input.stage !== undefined) {
    if (input.stage !== null && !isCaseStage(input.stage)) {
      throw caseFieldError('body.stage', 'Use first_project, building ou running.');
    }
    parsed.stage = input.stage;
  }
  if (input.result !== undefined) {
    parsed.result = readOptionalText(input.result, 'body.result', CASE_RESULT_MAX_LENGTH);
  }
  if (input.externalUrl !== undefined) parsed.externalUrl = readExternalUrl(input.externalUrl);
  if (input.categoryIds !== undefined) {
    parsed.categoryIds = readCaseCategoryIds(input.categoryIds, CASE_MAX_CATEGORIES);
  }
  if (input.tools !== undefined) parsed.tools = readCaseToolNames(input.tools, CASE_MAX_TOOLS);
  return parsed;
}

/** O que falta para o case ficar (ou continuar) público; vazio quando está completo. */
function missingForPublication(state: {
  title: string;
  stage: string | null;
  images: number;
  categories: number;
}): FieldError[] {
  const errors: FieldError[] = [];
  if (length(state.title.trim()) < CASE_TITLE_MIN_LENGTH) {
    errors.push({
      path: 'body.title',
      message: `O título precisa de ${CASE_TITLE_MIN_LENGTH} a ${CASE_TITLE_MAX_LENGTH} caracteres.`,
    });
  }
  if (state.images < 1) {
    errors.push({ path: 'body.images', message: 'Inclua ao menos uma imagem.' });
  }
  if (state.categories < CASE_MIN_CATEGORIES || state.categories > CASE_MAX_CATEGORIES) {
    errors.push({
      path: 'body.categoryIds',
      message: `Escolha de ${CASE_MIN_CATEGORIES} a ${CASE_MAX_CATEGORIES} categorias.`,
    });
  }
  if (state.stage === null) {
    errors.push({ path: 'body.stage', message: 'Escolha o estágio do projeto.' });
  }
  return errors;
}

async function countParts(
  trx: Database,
  caseId: string,
): Promise<{ images: number; categories: number }> {
  const result = await sql<{ images: number; categories: number }>`
    SELECT (SELECT count(*)::int FROM case_images WHERE case_id = ${caseId}::uuid) AS images,
           (SELECT count(*)::int FROM case_category_links WHERE case_id = ${caseId}::uuid)
             AS categories`.execute(trx);
  return result.rows[0] ?? { images: 0, categories: 0 };
}

async function readMyCase(db: Database, caseId: string): Promise<MyCase> {
  const row = await findCaseRow(db, caseId);
  if (!row) throw new Error('cases: o case gravado não foi encontrado');
  return toMyCase(row, await loadCaseParts(db, [row.id]));
}

async function applyFields(
  trx: Database,
  row: Pick<CaseRow, 'id' | 'authorId'>,
  parsed: ParsedCase,
): Promise<void> {
  const { categoryIds, tools, ...columns } = parsed;
  if (Object.keys(columns).length > 0) {
    await trx.updateTable('cases').set(columns).where('id', '=', row.id).execute();
  }
  if (categoryIds !== undefined && !(await replaceCaseCategories(trx, row.id, categoryIds))) {
    throw caseCategoryInvalid();
  }
  if (tools !== undefined) await replaceCaseTools(trx, row.id, row.authorId, tools);
}

/**
 * `POST /cases`: cria um rascunho, que pode nascer incompleto. Exige acesso ativo e e-mail
 * confirmado (ou equipe): `403 email_not_verified`, `403 permission_denied`; suspensão
 * `posting`: `403 case_suspended`. Campo fora da forma: `400`; categoria inexistente: `422
 * case_category_invalid`; descrição longa: `422 markdown_too_long`.
 */
export async function createCase(
  db: Database,
  userId: string,
  input: CaseInput = {},
): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  await assertCanCreateCase(db, actor);
  const parsed = parseCaseInput(input);
  const id = await db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto('cases')
      .values({ authorId: actor.id })
      .returning('id')
      .executeTakeFirstOrThrow();
    await applyFields(trx, { id: row.id, authorId: actor.id }, parsed);
    return row.id;
  });
  return readMyCase(db, id);
}

/**
 * `PATCH /cases/{id}`: edita o próprio case. De outro autor ou inexistente: `404`; oculto:
 * `409 case_hidden`; suspensão `posting`: `403 case_suspended`. Em case publicado a edição não
 * pode tirar o que a publicação exige (`422 case_incomplete`, com o campo). Editar não pede
 * novo consentimento nem muda o endereço.
 */
export async function updateCase(
  db: Database,
  userId: string,
  caseId: unknown,
  input: CaseInput,
): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  assertCaseNotSuspended(actor);
  const parsed = parseCaseInput(input);
  const id = await db.transaction().execute(async (trx) => {
    const row = await requireOwnCase(trx, actor.id, caseId, { lock: true });
    if (row.status === 'hidden') throw caseHidden();
    const live = row.status === 'published';
    const next = {
      title: parsed.title ?? row.title,
      stage: parsed.stage === undefined ? row.stage : parsed.stage,
    };
    if (live) {
      // Título e estágio antes de gravar (o banco também os exige); os vínculos, depois.
      const errors = missingForPublication({
        ...next,
        images: 1,
        categories: parsed.categoryIds?.length ?? CASE_MIN_CATEGORIES,
      });
      if (errors.length > 0) throw caseIncomplete(errors);
    }
    await applyFields(trx, row, parsed);
    if (live) {
      const errors = missingForPublication({ ...next, ...(await countParts(trx, row.id)) });
      if (errors.length > 0) throw caseIncomplete(errors);
    }
    return row.id;
  });
  return readMyCase(db, id);
}

export interface CaseImagesOptions {
  /** `config.images.caseMaxImages` (`NUVA_CASE_MAX_IMAGES`); nunca acima de 8. */
  maxImages?: number;
}

/**
 * `PUT /cases/{id}/images`: grava a galeria como lista ordenada (a primeira é a capa). Imagem
 * que sai da lista perde a referência e some no expurgo. Acima do máximo (a nona imagem):
 * `422 case_images_limit`. Só entra imagem `case_image`, enviada pelo próprio autor, não oculta
 * e fora de outro case: senão `422 image_purpose_mismatch`. Case publicado não fica sem imagem
 * (`422 case_incomplete`). Oculto: `409`; suspensão `posting`: `403`.
 */
export async function setCaseImages(
  db: Database,
  userId: string,
  caseId: unknown,
  imageIds: unknown,
  options: CaseImagesOptions = {},
): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  assertCaseNotSuspended(actor);
  if (!Array.isArray(imageIds) || imageIds.some((id) => typeof id !== 'string')) {
    throw caseFieldError('body.imageIds', 'Informe a lista de imagens.');
  }
  const max = Math.min(CASE_MAX_IMAGES, Math.max(1, options.maxImages ?? CASE_MAX_IMAGES));
  if (imageIds.length > max) throw caseImagesLimit(max);
  if (imageIds.some((id) => !isCaseId(id))) throw caseImageMismatch();
  const ids = (imageIds as string[]).map((id) => id.toLowerCase());
  if (new Set(ids).size !== ids.length) {
    throw caseFieldError('body.imageIds', 'A lista tem imagem repetida.');
  }
  const id = await db.transaction().execute(async (trx) => {
    const row = await requireOwnCase(trx, actor.id, caseId, { lock: true });
    if (row.status === 'hidden') throw caseHidden();
    if (row.status === 'published' && ids.length === 0) {
      throw caseIncomplete([{ path: 'body.images', message: 'Inclua ao menos uma imagem.' }]);
    }
    if (ids.length > 0) {
      // FOR SHARE segura as imagens contra a exclusão até a referência existir.
      const usable = await sql<{ id: string }>`
        SELECT i.id FROM images i
         WHERE i.id IN (${sql.join(ids.map((imageId) => sql`${imageId}::uuid`))})
           AND i.purpose = 'case_image' AND i.owner_user_id = ${actor.id}::uuid
           AND i.hidden_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM case_images o
                            WHERE o.image_id = i.id AND o.case_id <> ${row.id}::uuid)
           FOR SHARE OF i`.execute(trx);
      if (usable.rows.length !== ids.length) throw caseImageMismatch();
    }
    await trx.deleteFrom('caseImages').where('caseId', '=', row.id).execute();
    if (ids.length > 0) {
      await trx
        .insertInto('caseImages')
        .values(ids.map((imageId, position) => ({ caseId: row.id, imageId, position })))
        .execute();
    }
    return row.id;
  });
  return readMyCase(db, id);
}

/** `429` quando o autor já fez 3 primeiras publicações nos últimos 7 dias. */
async function assertPublicationRate(trx: Database, authorId: string): Promise<void> {
  const result = await sql<{ count: number; retry: number | null }>`
    SELECT count(*)::int AS count,
           extract(epoch FROM (min(published_at) + interval '7 days' - clock_timestamp()))::float8
             AS retry
      FROM cases
     WHERE author_id = ${authorId}::uuid
       AND published_at > clock_timestamp() - interval '7 days'`.execute(trx);
  const row = result.rows[0];
  if ((row?.count ?? 0) >= CASE_PUBLICATIONS_PER_WEEK) {
    throw caseRateLimited(
      row?.retry ?? null,
      `O limite é de ${CASE_PUBLICATIONS_PER_WEEK} cases publicados por semana.`,
    );
  }
}

/**
 * `POST /cases/{id}/publish`: torna o case público na hora (pós-moderação).
 *
 * - Sem `consent: true`: `422 case_consent_required`, e o case continua rascunho.
 * - Faltando título, imagem, categoria ou estágio: `422 case_incomplete`, com o campo.
 * - Primeira publicação: exige quem pode criar (acesso ativo e e-mail confirmado, ou equipe),
 *   conta no limite de 3 por semana (`429`), fixa o `slug` (título normalizado e 8 caracteres do
 *   id) e a data, e soma uma ação de comunidade. Republicar mantém endereço e data e não conta
 *   no limite.
 * - Grava `consent_at` e a versão em vigor do texto (`cases.consent_version`).
 * - Já publicado: devolve o case sem mudar nada. Oculto: `409 case_hidden`.
 * - Suspensão `posting`: `403 case_suspended`.
 * - Enfileira `case.published` (pontos) para o autor aluno.
 */
export async function publishCase(
  db: Database,
  userId: string,
  caseId: unknown,
  input: { consent?: unknown },
): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  assertCaseNotSuspended(actor);
  const id = await db.transaction().execute(async (trx) => {
    await lockCaseUser(trx, actor.id);
    const row = await requireOwnCase(trx, actor.id, caseId, { lock: true });
    if (row.status === 'hidden') throw caseHidden();
    if (row.status === 'published') return row.id;
    if (input.consent !== true) throw caseConsentRequired();
    const first = row.publishedAt === null;
    if (first) await assertCanCreateCase(trx, actor);
    const errors = missingForPublication({
      title: row.title,
      stage: row.stage,
      ...(await countParts(trx, row.id)),
    });
    if (errors.length > 0) throw caseIncomplete(errors);
    if (first) await assertPublicationRate(trx, actor.id);
    const version = await getCasesConsentVersion(trx);
    // Um só UPDATE: fora de `draft` o banco exige slug, data, consentimento, estágio e título.
    // O final do id é a parte aleatória do UUID v7 (o começo é o relógio).
    await sql`
      UPDATE cases
         SET status = 'published',
             slug = COALESCE(slug, concat_ws('-',
               NULLIF(btrim(left(btrim(regexp_replace(search_normalize(title), '[^a-z0-9]+', '-',
                 'g'), '-'), 100), '-'), ''),
               right(replace(id::text, '-', ''), 8))),
             published_at = COALESCE(published_at, now()),
             consent_at = now(),
             consent_version = ${version}
       WHERE id = ${row.id}::uuid`.execute(trx);
    await enqueueCasePublishedPoints(trx, {
      authorId: actor.id,
      authorRole: actor.role,
      caseId: row.id,
    });
    if (first) await recordCommunityAction(trx, actor.id);
    return row.id;
  });
  return readMyCase(db, id);
}

/**
 * `POST /cases/{id}/unpublish`: volta a rascunho (é a retirada do consentimento, permitida
 * também na suspensão `posting`). Limpa o consentimento e o destaque; mantém o endereço e a
 * data da primeira publicação. Estorna os pontos de `case.published`. Rascunho: sem efeito.
 * Oculto: `409 case_hidden` (despublicar tiraria o case da moderação).
 */
export async function unpublishCase(
  db: Database,
  userId: string,
  caseId: unknown,
): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  const id = await db.transaction().execute(async (trx) => {
    const row = await requireOwnCase(trx, actor.id, caseId, { lock: true });
    if (row.status === 'hidden') throw caseHidden();
    if (row.status === 'draft') return row.id;
    await trx
      .updateTable('cases')
      .set({ status: 'draft', consentAt: null, consentVersion: null, featuredAt: null })
      .where('id', '=', row.id)
      .execute();
    await enqueueCasePublishedPoints(trx, {
      authorId: actor.id,
      authorRole: actor.role,
      caseId: row.id,
      reverse: true,
    });
    return row.id;
  });
  return readMyCase(db, id);
}

/**
 * `DELETE /cases/{id}`: apaga o próprio case em qualquer estado (inclusive oculto e na suspensão
 * `posting`), com comentários, curtidas, salvos, visualizações e as imagens da galeria. Estorna
 * os pontos de `case.published` se estava publicado. De outro autor ou inexistente: `404`.
 */
export async function deleteCase(db: Database, userId: string, caseId: unknown): Promise<void> {
  const actor = await loadCaseActor(db, userId);
  await db.transaction().execute(async (trx) => {
    const row = await requireOwnCase(trx, actor.id, caseId, { lock: true });
    const images = await trx
      .selectFrom('caseImages')
      .select('imageId')
      .where('caseId', '=', row.id)
      .execute();
    const tools = await trx
      .selectFrom('caseToolLinks')
      .select('toolId')
      .where('caseId', '=', row.id)
      .execute();
    await trx.deleteFrom('cases').where('id', '=', row.id).execute();
    if (images.length > 0) {
      // A imagem de case pertence a um só case e a nada mais: sem a galeria, está solta.
      await trx
        .deleteFrom('images')
        .where(
          'id',
          'in',
          images.map((image) => image.imageId),
        )
        .where('purpose', '=', 'case_image')
        .execute();
    }
    await dropOrphanCaseToolSuggestions(
      trx,
      tools.map((tool) => tool.toolId),
    );
    if (row.status === 'published') {
      await enqueueCasePublishedPoints(trx, {
        authorId: actor.id,
        authorRole: actor.role,
        caseId: row.id,
        reverse: true,
      });
    }
  });
}
