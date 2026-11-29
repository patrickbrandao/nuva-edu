// Base dos cases (spec 022 e "Decisões da Fase 6"; migration 0027): limites, erros, quem age,
// as formas devolvidas e a montagem delas. Dono de `cases`, `case_images`, `case_comments`,
// vínculos, curtidas, salvos e visualizações: classroom-api; a admin-api marca destaque e gere
// categorias e ferramentas (ocultar e reexibir são da moderação, spec 026).
//
// A leitura pública (visitante) nunca leva `@handle`, identificador do autor nem comentários:
// as formas `Public*` não têm esses campos.

import { type RawBuilder, type SqlBool, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import {
  businessRule,
  conflict,
  DomainError,
  type FieldError,
  notFound,
  permissionDenied,
  rateLimited,
  unauthenticated,
  validationFailed,
} from '../../errors/domain-error.ts';
import { emailNotVerified } from '../accounts/errors.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { hasActiveAccess } from '../entitlements/access.ts';
import { imagePath } from '../images/image-url.ts';
import { enqueueGamificationAward } from '../jobs/gamification.ts';
import { isRole, isStaffRole, type Role } from '../permissions/roles.ts';
import { type ProfileBadge, profileBadge } from '../profiles/common.ts';

export const CASE_TITLE_MIN_LENGTH = 5;
export const CASE_TITLE_MAX_LENGTH = 120;
export const CASE_SUMMARY_MAX_LENGTH = 280;
export const CASE_BODY_MAX_LENGTH = 20_000;
export const CASE_RESULT_MAX_LENGTH = 120;
export const CASE_EXTERNAL_URL_MAX_LENGTH = 2048;
/** Teto da galeria: o banco só tem as posições 0 a 7 (spec 029, RNF-04). */
export const CASE_MAX_IMAGES = 8;
export const CASE_MIN_CATEGORIES = 1;
export const CASE_MAX_CATEGORIES = 3;
export const CASE_MAX_TOOLS = 10;
export const CASE_TAXONOMY_NAME_MAX_LENGTH = 60;
export const CASE_COMMENT_MAX_LENGTH = 5000;
/** RNF-03: primeiras publicações por usuário em 7 dias. */
export const CASE_PUBLICATIONS_PER_WEEK = 3;
/** RNF-03: comentários por usuário em uma hora. */
export const CASE_COMMENTS_PER_HOUR = 30;
/** RNF-01: cases por página do "Explorar". */
export const CASES_PAGE_SIZE = 24;
export const CASES_PAGE_MAX_SIZE = 48;
export const CASE_COMMENTS_PAGE_SIZE = 30;
export const CASE_COMMENTS_PAGE_MAX_SIZE = 100;
export const CASE_SEARCH_MAX_LENGTH = 80;
/** Intervalo mínimo entre duas notificações `case.liked` do mesmo case. */
export const CASE_LIKED_NOTIFY_INTERVAL_MINUTES = 60;
/** Janela do destaque automático (o mais curtido entre os publicados no período). */
export const CASE_FEATURED_WINDOW_DAYS = 30;
/** Retenção de `case_views` (spec 033); o contador do case fica. */
export const CASE_VIEWS_RETENTION_DAYS = 90;
/** `targetType` das notificações `case.liked` e `case.commented`; o `targetId` é o case. */
export const CASE_NOTIFICATION_TARGET_TYPE = 'case';
/** `ref_type` do extrato em `case.published`; o `ref_id` é o case. */
export const CASE_POINTS_REF = 'case';
/** `ref_type` do extrato em `case.liked`; o `ref_id` é `caseLikeRef(case, quem curtiu)`. */
export const CASE_LIKE_POINTS_REF = 'case_like';

export const CASE_STAGES = ['first_project', 'building', 'running'] as const;
export type CaseStage = (typeof CASE_STAGES)[number];

export const CASE_STATUSES = ['draft', 'published', 'hidden'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_SORTS = ['recent', 'likes', 'views'] as const;
export type CaseSort = (typeof CASE_SORTS)[number];

export function isCaseStage(value: unknown): value is CaseStage {
  return typeof value === 'string' && (CASE_STAGES as readonly string[]).includes(value);
}

export function isCaseStatus(value: unknown): value is CaseStatus {
  return typeof value === 'string' && (CASE_STATUSES as readonly string[]).includes(value);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function isCaseId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isCaseSlug(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160 && SLUG_PATTERN.test(value);
}

// ---------------------------------------------------------------------------------------------
// Erros

/** `403 case_suspended`: suspensão `posting` não cria, edita, publica nem comenta. */
export function caseSuspended(): DomainError {
  return new DomainError({
    code: 'case_suspended',
    status: 403,
    title: 'Publicação suspensa',
    detail: 'Sua conta está suspensa para publicar e comentar.',
  });
}

/** `403 permission_denied`: criar e publicar pela primeira vez exigem acesso ativo. */
export function caseRequiresAccess(): DomainError {
  return permissionDenied('Só quem tem acesso ativo a um curso publica cases.');
}

/** `422 case_consent_required`: publicar sem marcar o consentimento de exibição pública. */
export function caseConsentRequired(): DomainError {
  return businessRule(
    'case_consent_required',
    'Para publicar, aceite a exibição pública do case, do seu nome e da sua foto.',
  );
}

/** `422 case_incomplete`: falta campo obrigatório para o case ficar público; `errors` diz qual. */
export function caseIncomplete(errors: readonly FieldError[]): DomainError {
  return new DomainError({
    code: 'case_incomplete',
    status: 422,
    title: 'Regra de negócio não atendida',
    detail: 'Complete os campos obrigatórios do case.',
    errors,
  });
}

/** `409 case_hidden`: case ocultado pela moderação não é editado, publicado nem despublicado. */
export function caseHidden(): DomainError {
  return conflict('case_hidden', 'Este case foi ocultado pela moderação e só pode ser apagado.');
}

/** `409 case_not_published`: só case publicado vira destaque. */
export function caseNotPublished(): DomainError {
  return conflict('case_not_published', 'Só um case publicado pode ser destaque.');
}

/** `422 case_own_like`: o autor não curte o próprio case. */
export function caseOwnLike(): DomainError {
  return businessRule('case_own_like', 'Você não pode curtir o próprio case.');
}

/** `422 case_images_limit`: a galeria passa do máximo (a nona imagem). */
export function caseImagesLimit(max: number): DomainError {
  return businessRule('case_images_limit', `A galeria aceita até ${max} imagens.`);
}

/** `422 image_purpose_mismatch`: só entra `case_image` enviada pelo autor e fora de outro case. */
export function caseImageMismatch(): DomainError {
  return businessRule(
    'image_purpose_mismatch',
    'A galeria só aceita imagens enviadas por você com a finalidade case_image.',
  );
}

/** `422 case_category_invalid`: categoria que não existe. */
export function caseCategoryInvalid(): DomainError {
  return businessRule('case_category_invalid', 'Escolha categorias da lista.');
}

/** `422 case_comment_invalid_parent`: só se responde a comentário visível do mesmo case. */
export function caseCommentInvalidParent(): DomainError {
  return businessRule(
    'case_comment_invalid_parent',
    'Responda ao case ou a um comentário principal visível.',
  );
}

/** `409 case_comment_hidden`: comentário ocultado pela moderação não é editado. */
export function caseCommentHidden(): DomainError {
  return conflict('case_comment_hidden', 'Este comentário foi ocultado pela moderação.');
}

/** `409 case_category_in_use`: categoria com cases não é excluída. */
export function caseCategoryInUse(): DomainError {
  return conflict('case_category_in_use', 'A categoria está em uso por cases.');
}

/** `409 case_category_exists` / `case_tool_exists`: já há outra com o mesmo nome. */
export function caseTaxonomyExists(kind: 'category' | 'tool'): DomainError {
  return conflict(
    kind === 'category' ? 'case_category_exists' : 'case_tool_exists',
    kind === 'category'
      ? 'Já existe uma categoria com esse nome.'
      : 'Já existe uma ferramenta com esse nome.',
  );
}

/** `422 case_tool_merge_self`: fundir a ferramenta com ela mesma. */
export function caseToolMergeSelf(): DomainError {
  return businessRule('case_tool_merge_self', 'Escolha outra ferramenta para a fusão.');
}

export function caseRateLimited(retryAfterSeconds: number | null, detail: string): DomainError {
  return rateLimited(Math.max(1, Math.ceil(retryAfterSeconds ?? 1)), detail);
}

export function caseFieldError(path: string, message: string): DomainError {
  return validationFailed([{ path, message }]);
}

// ---------------------------------------------------------------------------------------------
// Quem age

/** O usuário da sessão, relido nesta requisição. */
export interface CaseActor {
  id: string;
  role: Role;
  staff: boolean;
  name: string;
  emailVerified: boolean;
  /** Suspensão `posting`. */
  postingSuspended: boolean;
}

/** Sem conta válida (inexistente, removida ou com suspensão `full`): `401`. */
export async function loadCaseActor(db: Database, userId: unknown): Promise<CaseActor> {
  const row = isCaseId(userId)
    ? await db
        .selectFrom('users')
        .select(['id', 'role', 'name', 'emailVerifiedAt', 'suspendedKind'])
        .where('id', '=', userId.toLowerCase())
        .where('deletedAt', 'is', null)
        .executeTakeFirst()
    : undefined;
  if (!row || row.suspendedKind === 'full' || !isRole(row.role)) throw unauthenticated();
  return {
    id: row.id,
    role: row.role,
    staff: isStaffRole(row.role),
    name: row.name,
    emailVerified: row.emailVerifiedAt !== null,
    postingSuspended: row.suspendedKind !== null,
  };
}

/** `403 case_suspended` para quem está com suspensão `posting`. */
export function assertCaseNotSuspended(actor: CaseActor): void {
  if (actor.postingSuspended) throw caseSuspended();
}

/**
 * Quem pode criar case e publicar pela primeira vez (RF-01): a equipe, ou o aluno com e-mail
 * confirmado e acesso ativo. A suspensão `posting` barra antes.
 */
export async function assertCanCreateCase(db: Database, actor: CaseActor): Promise<void> {
  assertCaseNotSuspended(actor);
  if (actor.staff) return;
  if (!actor.emailVerified) throw emailNotVerified();
  if (!(await hasActiveAccess(db, { id: actor.id, role: actor.role }))) {
    throw caseRequiresAccess();
  }
}

/** Serializa as escritas limitadas de um usuário (publicações, comentários) até o fim da transação. */
export async function lockCaseUser(trx: Database, userId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`cases:${userId}`}, 0))`.execute(trx);
}

// ---------------------------------------------------------------------------------------------
// Formas devolvidas

export interface CaseImageView {
  imageId: string;
  /** Variante de 480 px no maior lado (cartão). */
  url: string;
  /** Variante de 1600 px no maior lado. */
  largeUrl: string;
  /** Dimensões da imagem enviada: dão a proporção antes de a imagem carregar. */
  width: number;
  height: number;
}

export interface CaseCategoryRef {
  id: string;
  name: string;
  slug: string;
}

export interface CaseToolRef {
  id: string;
  name: string;
  slug: string;
  /** `false`: sugestão ainda não aprovada, visível só nos cases que a usam. */
  approved: boolean;
}

/** O autor como o visitante vê: nome de exibição e foto, nada mais. */
export interface CasePublicAuthor {
  name: string;
  avatarUrl: string | null;
}

/** O autor para quem está logado. */
export interface CaseAuthor extends CasePublicAuthor {
  userId: string;
  handle: string;
  badge: ProfileBadge;
}

export interface CaseCounters {
  likesCount: number;
  commentsCount: number;
  viewsCount: number;
}

interface CaseCardBase extends CaseCounters {
  id: string;
  slug: string;
  title: string;
  summary: string;
  stage: CaseStage;
  /** A primeira imagem da galeria. */
  cover: CaseImageView | null;
  categories: CaseCategoryRef[];
  tools: CaseToolRef[];
  /** Data da primeira publicação. */
  publishedAt: Date;
  /** Destaque manual da equipe. */
  featured: boolean;
}

/** Cartão do "Explorar" para o visitante. */
export interface PublicCaseCard extends CaseCardBase {
  author: CasePublicAuthor;
}

/** O que quem olha fez com o case. */
export interface CaseViewerState {
  liked: boolean;
  saved: boolean;
  /** Quem olha é o autor. */
  mine: boolean;
}

/** Cartão para quem está logado. */
export interface CaseCard extends CaseCardBase {
  /** `hidden` só chega ao autor e à equipe. */
  status: CaseStatus;
  author: CaseAuthor;
  viewer: CaseViewerState;
}

interface CaseDetailBase {
  /** HTML saneado da descrição (ADR 0027). */
  bodyHtml: string;
  result: string | null;
  externalUrl: string | null;
  images: CaseImageView[];
}

/** `GET /cases/{slug}` do visitante: sem comentários, sem `@handle`. */
export interface PublicCase extends PublicCaseCard, CaseDetailBase {}

/** `GET /cases/{slug}` de quem está logado. */
export interface CaseDetail extends CaseCard, CaseDetailBase {}

/** O case para o próprio autor (rascunho, publicado ou oculto), com o Markdown para editar. */
export interface MyCase extends CaseCounters {
  id: string;
  /** Nulo até a primeira publicação. */
  slug: string | null;
  status: CaseStatus;
  title: string;
  summary: string;
  bodyMd: string;
  bodyHtml: string;
  stage: CaseStage | null;
  result: string | null;
  externalUrl: string | null;
  images: CaseImageView[];
  categories: CaseCategoryRef[];
  tools: CaseToolRef[];
  featured: boolean;
  consentAt: Date | null;
  consentVersion: number | null;
  publishedAt: Date | null;
  hiddenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** O case para a equipe (admin-api), em qualquer estado. */
export interface StaffCase extends MyCase {
  author: CaseAuthor;
  /** Quem ocultou; nulo na ocultação automática por denúncias. */
  hiddenBy: string | null;
}

export interface CasePage<T> {
  items: T[];
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------------------------
// Montagem

export interface CaseRow {
  id: string;
  authorId: string;
  slug: string | null;
  status: string;
  title: string;
  summary: string;
  bodyMd: string;
  bodyHtml: string;
  stage: string | null;
  result: string | null;
  externalUrl: string | null;
  consentAt: Date | null;
  consentVersion: number | null;
  featuredAt: Date | null;
  publishedAt: Date | null;
  likesCount: number;
  commentsCount: number;
  viewsCount: number;
  hiddenAt: Date | null;
  hiddenBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  authorName: string;
  authorRole: string;
  authorHandle: string | null;
  authorAvatarImageId: string | null;
}

/** Colunas de `CaseRow`, sobre os apelidos `c` (cases), `u` (users) e `p` (profiles). */
export const CASE_COLUMNS = sql`
  c.id, c.author_id, c.slug, c.status, c.title, c.summary, c.body_md, c.body_html, c.stage,
  c.result, c.external_url, c.consent_at, c.consent_version, c.featured_at, c.published_at,
  c.likes_count, c.comments_count, c.views_count, c.hidden_at, c.hidden_by, c.created_at,
  c.updated_at, u.name AS author_name, u.role AS author_role, p.handle AS author_handle,
  p.avatar_image_id AS author_avatar_image_id`;

/** `FROM` que acompanha `CASE_COLUMNS`. */
export const CASE_FROM = sql`
  cases c JOIN users u ON u.id = c.author_id LEFT JOIN profiles p ON p.user_id = c.author_id`;

export interface CaseParts {
  images: Map<string, CaseImageView[]>;
  categories: Map<string, CaseCategoryRef[]>;
  tools: Map<string, CaseToolRef[]>;
}

function group<T>(rows: readonly (T & { caseId: string })[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.caseId);
    if (list) list.push(row);
    else map.set(row.caseId, [row]);
  }
  return map;
}

function uuidList(ids: readonly string[]): RawBuilder<unknown> {
  return sql`(${sql.join(ids.map((id) => sql`${id}::uuid`))})`;
}

/** Galeria, categorias e ferramentas de um lote de cases, em três consultas. */
export async function loadCaseParts(db: Database, ids: readonly string[]): Promise<CaseParts> {
  if (ids.length === 0) return { images: new Map(), categories: new Map(), tools: new Map() };
  const list = uuidList(ids);
  const images = await sql<{ caseId: string; imageId: string; width: number; height: number }>`
    SELECT ci.case_id, ci.image_id, i.original_width AS width, i.original_height AS height
      FROM case_images ci JOIN images i ON i.id = ci.image_id
     WHERE ci.case_id IN ${list}
     ORDER BY ci.case_id, ci.position`.execute(db);
  const categories = await sql<CaseCategoryRef & { caseId: string }>`
    SELECT l.case_id, g.id, g.name, g.slug
      FROM case_category_links l JOIN case_categories g ON g.id = l.category_id
     WHERE l.case_id IN ${list}
     ORDER BY l.case_id, g.id`.execute(db);
  const tools = await sql<CaseToolRef & { caseId: string }>`
    SELECT l.case_id, t.id, t.name, t.slug, t.approved
      FROM case_tool_links l JOIN case_tools t ON t.id = l.tool_id
     WHERE l.case_id IN ${list}
     ORDER BY l.case_id, search_normalize(t.name), t.id`.execute(db);
  return {
    images: new Map(
      [...group(images.rows)].map(([caseId, rows]) => [
        caseId,
        rows.map((row) => ({
          imageId: row.imageId,
          url: imagePath(row.imageId, 480),
          largeUrl: imagePath(row.imageId, 1600),
          width: row.width,
          height: row.height,
        })),
      ]),
    ),
    categories: new Map(
      [...group(categories.rows)].map(([caseId, rows]) => [
        caseId,
        rows.map(({ id, name, slug }) => ({ id, name, slug })),
      ]),
    ),
    tools: new Map(
      [...group(tools.rows)].map(([caseId, rows]) => [
        caseId,
        rows.map(({ id, name, slug, approved }) => ({ id, name, slug, approved })),
      ]),
    ),
  };
}

function counters(row: CaseRow): CaseCounters {
  return {
    likesCount: row.likesCount,
    commentsCount: row.commentsCount,
    viewsCount: row.viewsCount,
  };
}

function publicAuthor(row: CaseRow): CasePublicAuthor {
  return { name: row.authorName, avatarUrl: avatarUrlFor(row.authorAvatarImageId) };
}

export function toCaseAuthor(row: CaseRow): CaseAuthor {
  return {
    ...publicAuthor(row),
    userId: row.authorId,
    handle: row.authorHandle ?? '',
    badge: profileBadge(row.authorRole),
  };
}

function cardBase(row: CaseRow, parts: CaseParts): CaseCardBase {
  const images = parts.images.get(row.id) ?? [];
  return {
    id: row.id,
    // Fora de `draft` o banco garante `slug`, `stage` e `published_at` (cases_published_fields).
    slug: row.slug ?? '',
    title: row.title,
    summary: row.summary,
    stage: row.stage as CaseStage,
    cover: images[0] ?? null,
    categories: parts.categories.get(row.id) ?? [],
    tools: parts.tools.get(row.id) ?? [],
    publishedAt: row.publishedAt ?? row.createdAt,
    featured: row.featuredAt !== null && row.status === 'published',
    ...counters(row),
  };
}

function detailBase(row: CaseRow, parts: CaseParts): CaseDetailBase {
  return {
    bodyHtml: row.bodyHtml,
    result: row.result,
    externalUrl: row.externalUrl,
    images: parts.images.get(row.id) ?? [],
  };
}

export function toPublicCaseCard(row: CaseRow, parts: CaseParts): PublicCaseCard {
  return { ...cardBase(row, parts), author: publicAuthor(row) };
}

export function toPublicCase(row: CaseRow, parts: CaseParts): PublicCase {
  return { ...toPublicCaseCard(row, parts), ...detailBase(row, parts) };
}

export function toCaseCard(row: CaseRow, parts: CaseParts, viewer: CaseViewerState): CaseCard {
  return {
    ...cardBase(row, parts),
    status: row.status as CaseStatus,
    author: toCaseAuthor(row),
    viewer,
  };
}

export function toCaseDetail(row: CaseRow, parts: CaseParts, viewer: CaseViewerState): CaseDetail {
  return { ...toCaseCard(row, parts, viewer), ...detailBase(row, parts) };
}

export function toMyCase(row: CaseRow, parts: CaseParts): MyCase {
  return {
    id: row.id,
    slug: row.slug,
    status: row.status as CaseStatus,
    title: row.title,
    summary: row.summary,
    bodyMd: row.bodyMd,
    bodyHtml: row.bodyHtml,
    stage: row.stage as CaseStage | null,
    result: row.result,
    externalUrl: row.externalUrl,
    images: parts.images.get(row.id) ?? [],
    categories: parts.categories.get(row.id) ?? [],
    tools: parts.tools.get(row.id) ?? [],
    featured: row.featuredAt !== null && row.status === 'published',
    consentAt: row.consentAt,
    consentVersion: row.consentVersion,
    publishedAt: row.publishedAt,
    hiddenAt: row.hiddenAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...counters(row),
  };
}

export function toStaffCase(row: CaseRow, parts: CaseParts): StaffCase {
  return { ...toMyCase(row, parts), author: toCaseAuthor(row), hiddenBy: row.hiddenBy };
}

/** Curtidas e salvos de quem olha num lote de cases. */
export async function loadCaseViewerStates(
  db: Database,
  viewerId: string,
  rows: readonly CaseRow[],
): Promise<Map<string, CaseViewerState>> {
  const map = new Map<string, CaseViewerState>();
  if (rows.length === 0) return map;
  const list = uuidList(rows.map((row) => row.id));
  const marks = await sql<{ caseId: string; liked: boolean; saved: boolean }>`
    SELECT c.id AS case_id,
           EXISTS (SELECT 1 FROM case_likes k
                    WHERE k.case_id = c.id AND k.user_id = ${viewerId}::uuid) AS liked,
           EXISTS (SELECT 1 FROM case_saves s
                    WHERE s.case_id = c.id AND s.user_id = ${viewerId}::uuid) AS saved
      FROM cases c WHERE c.id IN ${list}`.execute(db);
  const byId = new Map(marks.rows.map((row) => [row.caseId, row]));
  for (const row of rows) {
    const mark = byId.get(row.id);
    map.set(row.id, {
      liked: mark?.liked ?? false,
      saved: mark?.saved ?? false,
      mine: row.authorId === viewerId,
    });
  }
  return map;
}

/** O case pelo id, com o autor; `undefined` se não existe. `lock` trava a linha do case. */
export async function findCaseRow(
  db: Database,
  caseId: unknown,
  options: { lock?: boolean } = {},
): Promise<CaseRow | undefined> {
  if (!isCaseId(caseId)) return undefined;
  const result = await sql<CaseRow>`
    SELECT ${CASE_COLUMNS} FROM ${CASE_FROM}
     WHERE c.id = ${caseId.toLowerCase()}::uuid
     ${options.lock ? sql`FOR UPDATE OF c` : sql``}`.execute(db);
  return result.rows[0];
}

/** O case do próprio autor; de outro autor, inexistente ou id fora do formato: `404`. */
export async function requireOwnCase(
  db: Database,
  authorId: string,
  caseId: unknown,
  options: { lock?: boolean } = {},
): Promise<CaseRow> {
  const row = await findCaseRow(db, caseId, options);
  if (!row || row.authorId !== authorId) throw notFound();
  return row;
}

/** Condição "quem olha pode ver o case `c`": publicado, ou oculto para o autor e a equipe. */
export function caseVisibleTo(viewer: { id: string; staff: boolean }): RawBuilder<SqlBool> {
  return viewer.staff
    ? sql<SqlBool>`(c.status IN ('published', 'hidden'))`
    : sql<SqlBool>`(c.status = 'published'
        OR (c.status = 'hidden' AND c.author_id = ${viewer.id}::uuid))`;
}

// ---------------------------------------------------------------------------------------------
// Pontos (spec 020): `case.published` para o autor e `case.liked` para quem recebeu a curtida.

/** `ref_id` do extrato de uma curtida: o case e quem curtiu. */
export function caseLikeRef(caseId: string, likerId: string): string {
  return `${caseId}:${likerId}`;
}

/**
 * Enfileira `case.published` (ou o estorno, ao despublicar, apagar e ocultar) na transação do
 * fato. Só aluno pontua: para a equipe não enfileira nada.
 */
export async function enqueueCasePublishedPoints(
  trx: Database,
  input: { authorId: string; authorRole: string; caseId: string; reverse?: boolean },
): Promise<void> {
  if (input.authorRole !== 'student') return;
  await enqueueGamificationAward(trx, {
    userId: input.authorId,
    action: 'case.published',
    refType: CASE_POINTS_REF,
    refId: input.caseId,
    ...(input.reverse ? { reverse: true } : {}),
  });
}

/** Enfileira `case.liked` para o autor do case (ou o estorno, ao descurtir). */
export async function enqueueCaseLikedPoints(
  trx: Database,
  input: {
    authorId: string;
    authorRole: string;
    caseId: string;
    likerId: string;
    reverse?: boolean;
  },
): Promise<void> {
  if (input.authorRole !== 'student') return;
  await enqueueGamificationAward(trx, {
    userId: input.authorId,
    action: 'case.liked',
    refType: CASE_LIKE_POINTS_REF,
    refId: caseLikeRef(input.caseId, input.likerId),
    ...(input.reverse ? { reverse: true } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Páginas

export function readCasePageLimit(limit: unknown, fallback: number, max: number): number {
  const value = limit ?? fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw caseFieldError('query.limit', `Use de 1 a ${max}.`);
  }
  return value;
}

/** Escapa `%`, `_` e `\` do termo para o `LIKE`. */
export function caseLikeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Termo de busca: texto aparado; vazio vira `undefined`; longo demais é `400`. */
export function readCaseSearch(q: unknown): string | undefined {
  if (q === undefined || q === null) return undefined;
  if (typeof q !== 'string') throw caseFieldError('query.q', 'Informe um texto.');
  const clean = q.trim();
  if (clean === '') return undefined;
  if ([...clean].length > CASE_SEARCH_MAX_LENGTH) {
    throw caseFieldError('query.q', `Use até ${CASE_SEARCH_MAX_LENGTH} caracteres.`);
  }
  return clean;
}
