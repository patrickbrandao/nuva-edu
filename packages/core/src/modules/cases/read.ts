// Leituras dos cases (spec 022, RF-05 a RF-07 e "Decisões da Fase 6").
//
// - Públicas (sem sessão): "Explorar" com busca, ordenação e filtros, contagens dos filtros,
//   detalhe pelo `slug` e destaque. Só case `published`; a forma não tem `@handle`, id do autor
//   nem comentários.
// - Logado: as mesmas, com o autor completo e o que quem olha fez (curtiu, salvou); o case
//   `hidden` aparece só ao autor e à equipe. "Meus cases", rascunho por id, salvos e os cases
//   publicados de um membro (aba "Trabalho" do perfil).
// - Equipe (admin-api): lista e detalhe em qualquer estado, com `case.moderate`.
//
// A busca é a união de três fontes (título, autor, ferramenta aprovada), cada uma pelo seu
// índice de trigramas; um `OR` entre elas varre os publicados (migration 0027).

import { type RawBuilder, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound } from '../../errors/domain-error.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  loadProfileViewer,
  requireProfileTarget,
  timestampCursorColumn,
} from '../profiles/common.ts';
import {
  CASE_COLUMNS,
  CASE_FEATURED_WINDOW_DAYS,
  CASE_FROM,
  CASE_SORTS,
  CASE_STAGES,
  CASES_PAGE_MAX_SIZE,
  CASES_PAGE_SIZE,
  type CaseCard,
  type CaseCategoryRef,
  type CaseDetail,
  type CasePage,
  type CaseRow,
  type CaseSort,
  type CaseStage,
  type CaseStatus,
  type CaseToolRef,
  caseFieldError,
  caseLikeEscape,
  caseVisibleTo,
  findCaseRow,
  isCaseId,
  isCaseSlug,
  isCaseStage,
  isCaseStatus,
  loadCaseActor,
  loadCaseParts,
  loadCaseViewerStates,
  type MyCase,
  type PublicCase,
  type PublicCaseCard,
  readCasePageLimit,
  readCaseSearch,
  requireOwnCase,
  type StaffCase,
  toCaseCard,
  toCaseDetail,
  toMyCase,
  toPublicCase,
  toPublicCaseCard,
  toStaffCase,
} from './common.ts';
import { loadCaseStaff } from './taxonomy.ts';

/** Máximo de ferramentas devolvidas nas contagens dos filtros. */
export const CASE_FACET_TOOLS_LIMIT = 50;

export interface CaseListQuery {
  /** Busca por título, autor ou ferramenta, sem diferença de acento e de maiúsculas. */
  q?: unknown;
  /** `recent` (padrão), `likes` ou `views`. */
  sort?: unknown;
  /** Endereço (`slug`) da categoria. */
  category?: unknown;
  /** Endereço (`slug`) da ferramenta aprovada. */
  tool?: unknown;
  stage?: unknown;
  cursor?: unknown;
  /** Padrão 24, até 48. */
  limit?: unknown;
}

interface Filters {
  q: string | undefined;
  category: string | undefined;
  tool: string | undefined;
  stage: CaseStage | undefined;
}

function readSlugFilter(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isCaseSlug(value)) throw caseFieldError(path, 'Filtro inválido.');
  return value;
}

function readFilters(query: CaseListQuery): Filters {
  let stage: CaseStage | undefined;
  if (query.stage !== undefined && query.stage !== null && query.stage !== '') {
    if (!isCaseStage(query.stage)) {
      throw caseFieldError('query.stage', 'Use first_project, building ou running.');
    }
    stage = query.stage;
  }
  return {
    q: readCaseSearch(query.q),
    category: readSlugFilter(query.category, 'query.category'),
    tool: readSlugFilter(query.tool, 'query.tool'),
    stage,
  };
}

function readSort(value: unknown): CaseSort {
  if (value === undefined || value === null || value === '') return 'recent';
  if (typeof value !== 'string' || !(CASE_SORTS as readonly string[]).includes(value)) {
    throw caseFieldError('query.sort', 'Use recent, likes ou views.');
  }
  return value as CaseSort;
}

/** Os cases publicados que casam com o termo, pela união das três fontes. */
function searchHits(q: string): RawBuilder<unknown> {
  const pattern = sql`'%' || search_normalize(${caseLikeEscape(q)}) || '%'`;
  return sql`(
    SELECT sc.id FROM cases sc
     WHERE sc.status = 'published' AND search_normalize(sc.title) LIKE ${pattern}
    UNION
    SELECT sc.id FROM users su JOIN cases sc ON sc.author_id = su.id
     WHERE sc.status = 'published' AND search_normalize(su.name) LIKE ${pattern}
    UNION
    SELECT sl.case_id FROM case_tools st JOIN case_tool_links sl ON sl.tool_id = st.id
     WHERE st.approved AND search_normalize(st.name) LIKE ${pattern})`;
}

const inCategory = (slug: string) => sql`EXISTS (
  SELECT 1 FROM case_category_links fl JOIN case_categories fg ON fg.id = fl.category_id
   WHERE fl.case_id = c.id AND fg.slug = ${slug})`;

const withTool = (slug: string) => sql`EXISTS (
  SELECT 1 FROM case_tool_links fl JOIN case_tools ft ON ft.id = fl.tool_id
   WHERE fl.case_id = c.id AND ft.slug = ${slug} AND ft.approved)`;

/** Condições do "Explorar" sobre `c`, deixando de fora a dimensão `skip` (para as contagens). */
function filterConditions(
  filters: Filters,
  skip?: 'category' | 'tool' | 'stage',
): RawBuilder<unknown>[] {
  const conditions: RawBuilder<unknown>[] = [sql`c.status = 'published'`];
  if (filters.q !== undefined) conditions.push(sql`c.id IN ${searchHits(filters.q)}`);
  if (filters.category !== undefined && skip !== 'category') {
    conditions.push(inCategory(filters.category));
  }
  if (filters.tool !== undefined && skip !== 'tool') conditions.push(withTool(filters.tool));
  if (filters.stage !== undefined && skip !== 'stage') {
    conditions.push(sql`c.stage = ${filters.stage}`);
  }
  return conditions;
}

const and = (conditions: RawBuilder<unknown>[]) => sql.join(conditions, sql` AND `);

type PageRow = CaseRow & { cursorAt: string | null };

async function explore(
  db: Database,
  query: CaseListQuery,
): Promise<{ rows: CaseRow[]; nextCursor: string | null }> {
  const filters = readFilters(query);
  const sort = readSort(query.sort);
  const limit = readCasePageLimit(query.limit, CASES_PAGE_SIZE, CASES_PAGE_MAX_SIZE);
  const scope = `cases:${sort}`;
  const conditions = filterConditions(filters);
  const column =
    sort === 'recent'
      ? sql`c.published_at`
      : sort === 'likes'
        ? sql`c.likes_count`
        : sql`c.views_count`;
  if (query.cursor !== undefined && query.cursor !== null) {
    const [value, id] = decodeProfileCursor(query.cursor, scope, 2);
    if (sort === 'recent') {
      conditions.push(
        sql`(c.published_at, c.id) < (${cursorTimestamp(value)}::timestamptz, ${cursorUuid(id)}::uuid)`,
      );
    } else {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw caseFieldError('query.cursor', 'Cursor inválido.');
      }
      conditions.push(sql`(${column}, c.id) < (${value}::int, ${cursorUuid(id)}::uuid)`);
    }
  }
  const result = await sql<PageRow>`
    SELECT ${CASE_COLUMNS}, ${timestampCursorColumn(sql`c.published_at`)} AS cursor_at
      FROM ${CASE_FROM}
     WHERE ${and(conditions)}
     ORDER BY ${column} DESC, c.id DESC
     LIMIT ${limit + 1}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  const more = result.rows.length > limit && last !== undefined;
  return {
    rows,
    nextCursor: more
      ? encodeProfileCursor(scope, [
          sort === 'recent' ? last.cursorAt : sort === 'likes' ? last.likesCount : last.viewsCount,
          last.id,
        ])
      : null,
  };
}

async function publicCards(db: Database, rows: readonly CaseRow[]): Promise<PublicCaseCard[]> {
  const parts = await loadCaseParts(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toPublicCaseCard(row, parts));
}

async function memberCards(
  db: Database,
  viewerId: string,
  rows: readonly CaseRow[],
): Promise<CaseCard[]> {
  const parts = await loadCaseParts(
    db,
    rows.map((row) => row.id),
  );
  const states = await loadCaseViewerStates(db, viewerId, rows);
  return rows.map((row) =>
    toCaseCard(row, parts, states.get(row.id) ?? { liked: false, saved: false, mine: false }),
  );
}

/**
 * `GET /cases` do visitante: os publicados, 24 por página, por cursor. Filtro ou ordenação fora
 * da forma e cursor de outra listagem: `400 validation_failed`.
 */
export async function listPublicCases(
  db: Database,
  query: CaseListQuery = {},
): Promise<CasePage<PublicCaseCard>> {
  const page = await explore(db, query);
  return { items: await publicCards(db, page.rows), nextCursor: page.nextCursor };
}

/** `GET /cases` de quem está logado: o mesmo "Explorar", com o autor e o estado de quem olha. */
export async function listCases(
  db: Database,
  viewerId: string,
  query: CaseListQuery = {},
): Promise<CasePage<CaseCard>> {
  const viewer = await loadCaseActor(db, viewerId);
  const page = await explore(db, query);
  return { items: await memberCards(db, viewer.id, page.rows), nextCursor: page.nextCursor };
}

export interface CaseFacets {
  /** Cases que casam com a busca e todos os filtros. */
  total: number;
  /** Todas as categorias; a contagem considera a busca e os outros filtros. */
  categories: Array<CaseCategoryRef & { count: number }>;
  /** Ferramentas aprovadas com ao menos um case, as mais usadas antes (até 50). */
  tools: Array<Pick<CaseToolRef, 'id' | 'name' | 'slug'> & { count: number }>;
  stages: Array<{ stage: CaseStage; count: number }>;
}

/**
 * `GET /cases/facets`: contagens dos filtros do "Explorar" (RF-05). A contagem de cada dimensão
 * aplica a busca e os filtros das outras dimensões, não o da própria: mostra quantos cases
 * cada opção daria. Pública.
 */
export async function getCaseFacets(db: Database, query: CaseListQuery = {}): Promise<CaseFacets> {
  const filters = readFilters(query);
  const total = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM cases c WHERE ${and(filterConditions(filters))}`.execute(db);
  const categories = await sql<CaseCategoryRef & { count: number }>`
    SELECT g.id, g.name, g.slug,
           (SELECT count(*)::int FROM case_category_links l JOIN cases c ON c.id = l.case_id
             WHERE l.category_id = g.id AND ${and(filterConditions(filters, 'category'))}) AS count
      FROM case_categories g ORDER BY g.id`.execute(db);
  const tools = await sql<{ id: string; name: string; slug: string; count: number }>`
    SELECT t.id, t.name, t.slug, count(*)::int AS count
      FROM case_tools t
      JOIN case_tool_links l ON l.tool_id = t.id
      JOIN cases c ON c.id = l.case_id
     WHERE t.approved AND ${and(filterConditions(filters, 'tool'))}
     GROUP BY t.id
     ORDER BY count(*) DESC, search_normalize(t.name), t.id
     LIMIT ${sql.lit(CASE_FACET_TOOLS_LIMIT)}`.execute(db);
  const stages = await sql<{ stage: string; count: number }>`
    SELECT c.stage, count(*)::int AS count FROM cases c
     WHERE ${and(filterConditions(filters, 'stage'))}
     GROUP BY c.stage`.execute(db);
  const byStage = new Map(stages.rows.map((row) => [row.stage, row.count]));
  return {
    total: total.rows[0]?.count ?? 0,
    categories: categories.rows,
    tools: tools.rows,
    stages: CASE_STAGES.map((stage) => ({ stage, count: byStage.get(stage) ?? 0 })),
  };
}

async function findBySlug(
  db: Database,
  slug: unknown,
  visible: RawBuilder<unknown>,
): Promise<CaseRow> {
  if (!isCaseSlug(slug)) throw notFound();
  const result = await sql<CaseRow>`
    SELECT ${CASE_COLUMNS} FROM ${CASE_FROM}
     WHERE c.slug = ${slug} AND ${visible}`.execute(db);
  const row = result.rows[0];
  if (!row) throw notFound();
  return row;
}

/**
 * `GET /cases/{slug}` do visitante: só case publicado; rascunho, oculto e inexistente dão o
 * mesmo `404`. Sem comentários, sem `@handle`, sem id do autor.
 */
export async function getPublicCase(db: Database, slug: unknown): Promise<PublicCase> {
  const row = await findBySlug(db, slug, sql`c.status = 'published'`);
  return toPublicCase(row, await loadCaseParts(db, [row.id]));
}

/**
 * `GET /cases/{slug}` de quem está logado: publicado para todos; oculto só para o autor e a
 * equipe (com `status: 'hidden'`); rascunho nunca (o autor usa `getMyCase`).
 */
export async function getCase(db: Database, viewerId: string, slug: unknown): Promise<CaseDetail> {
  const viewer = await loadCaseActor(db, viewerId);
  const row = await findBySlug(db, slug, caseVisibleTo(viewer));
  const parts = await loadCaseParts(db, [row.id]);
  const states = await loadCaseViewerStates(db, viewer.id, [row]);
  return toCaseDetail(
    row,
    parts,
    states.get(row.id) ?? { liked: false, saved: false, mine: false },
  );
}

async function featuredRow(db: Database): Promise<CaseRow | undefined> {
  const manual = await sql<CaseRow>`
    SELECT ${CASE_COLUMNS} FROM ${CASE_FROM}
     WHERE c.featured_at IS NOT NULL AND c.status = 'published'`.execute(db);
  if (manual.rows[0]) return manual.rows[0];
  const top = await sql<CaseRow>`
    SELECT ${CASE_COLUMNS} FROM ${CASE_FROM}
     WHERE c.status = 'published' AND c.likes_count > 0
       AND c.published_at > now() - make_interval(days => ${sql.lit(CASE_FEATURED_WINDOW_DAYS)})
     ORDER BY c.likes_count DESC, c.published_at DESC, c.id DESC
     LIMIT 1`.execute(db);
  return top.rows[0];
}

/**
 * `GET /cases/featured` do visitante: o destaque manual, se houver e estiver publicado; senão o
 * mais curtido (com ao menos uma curtida) entre os publicados nos últimos 30 dias; senão `null`.
 */
export async function getPublicFeaturedCase(db: Database): Promise<PublicCaseCard | null> {
  const row = await featuredRow(db);
  return row ? ((await publicCards(db, [row]))[0] ?? null) : null;
}

/** `GET /cases/featured` de quem está logado. */
export async function getFeaturedCase(db: Database, viewerId: string): Promise<CaseCard | null> {
  const viewer = await loadCaseActor(db, viewerId);
  const row = await featuredRow(db);
  return row ? ((await memberCards(db, viewer.id, [row]))[0] ?? null) : null;
}

export interface CasePageQuery {
  cursor?: unknown;
  limit?: unknown;
}

/** `GET /me/cases`: os cases do autor em qualquer estado, os mais novos antes. */
export async function listMyCases(
  db: Database,
  userId: string,
  query: CasePageQuery = {},
): Promise<CasePage<MyCase>> {
  const actor = await loadCaseActor(db, userId);
  const limit = readCasePageLimit(query.limit, CASES_PAGE_SIZE, CASES_PAGE_MAX_SIZE);
  let after = sql`TRUE`;
  if (query.cursor !== undefined && query.cursor !== null) {
    const [at, id] = decodeProfileCursor(query.cursor, 'cases:mine', 2);
    after = sql`(c.created_at, c.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<PageRow>`
    SELECT ${CASE_COLUMNS}, ${timestampCursorColumn(sql`c.created_at`)} AS cursor_at
      FROM ${CASE_FROM}
     WHERE c.author_id = ${actor.id}::uuid AND ${after}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT ${limit + 1}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const parts = await loadCaseParts(
    db,
    rows.map((row) => row.id),
  );
  const last = rows.at(-1);
  return {
    items: rows.map((row) => toMyCase(row, parts)),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor('cases:mine', [last.cursorAt, last.id])
        : null,
  };
}

/** `GET /me/cases/{id}`: o próprio case, com o Markdown; de outro autor ou inexistente: `404`. */
export async function getMyCase(db: Database, userId: string, caseId: unknown): Promise<MyCase> {
  const actor = await loadCaseActor(db, userId);
  const row = await requireOwnCase(db, actor.id, caseId);
  return toMyCase(row, await loadCaseParts(db, [row.id]));
}

/**
 * `GET /me/cases/saved`: os salvos de quem olha, os salvos por último antes. Case que deixou
 * de estar publicado não aparece (volta se for republicado ou reexibido).
 */
export async function listSavedCases(
  db: Database,
  userId: string,
  query: CasePageQuery = {},
): Promise<CasePage<CaseCard>> {
  const actor = await loadCaseActor(db, userId);
  const limit = readCasePageLimit(query.limit, CASES_PAGE_SIZE, CASES_PAGE_MAX_SIZE);
  let after = sql`TRUE`;
  if (query.cursor !== undefined && query.cursor !== null) {
    const [at, id] = decodeProfileCursor(query.cursor, 'cases:saved', 2);
    after = sql`(s.created_at, s.case_id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<PageRow>`
    SELECT ${CASE_COLUMNS}, ${timestampCursorColumn(sql`s.created_at`)} AS cursor_at
      FROM ${CASE_FROM} JOIN case_saves s ON s.case_id = c.id
     WHERE s.user_id = ${actor.id}::uuid AND c.status = 'published' AND ${after}
     ORDER BY s.created_at DESC, s.case_id DESC
     LIMIT ${limit + 1}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  return {
    items: await memberCards(db, actor.id, rows),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor('cases:saved', [last.cursorAt, last.id])
        : null,
  };
}

/**
 * `GET /members/{handle}/cases`: os cases publicados de um membro (aba "Trabalho" do perfil,
 * spec 019), os mais recentes antes. Segue as regras do perfil: exige e-mail confirmado de quem
 * olha (`403 email_not_verified`) e dá `404` para perfil que quem olha não vê.
 */
export async function listMemberCases(
  db: Database,
  viewerId: string,
  handle: unknown,
  query: CasePageQuery = {},
): Promise<CasePage<CaseCard>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  const limit = readCasePageLimit(query.limit, CASES_PAGE_SIZE, CASES_PAGE_MAX_SIZE);
  let after = sql`TRUE`;
  if (query.cursor !== undefined && query.cursor !== null) {
    const [at, id] = decodeProfileCursor(query.cursor, 'cases:member', 2);
    after = sql`(c.published_at, c.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<PageRow>`
    SELECT ${CASE_COLUMNS}, ${timestampCursorColumn(sql`c.published_at`)} AS cursor_at
      FROM ${CASE_FROM}
     WHERE c.author_id = ${target.userId}::uuid AND c.status = 'published' AND ${after}
     ORDER BY c.published_at DESC, c.id DESC
     LIMIT ${limit + 1}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const last = rows.at(-1);
  return {
    items: await memberCards(db, viewer.id, rows),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor('cases:member', [last.cursorAt, last.id])
        : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Equipe (admin-api)

const MODERATE = ['case.moderate'] as const;

export interface StaffCaseListQuery extends CasePageQuery {
  /** `draft`, `published` ou `hidden`; ausente: todos. */
  status?: unknown;
  /** Busca pelo título ou pelo nome do autor. */
  q?: unknown;
  authorId?: unknown;
}

/** `GET /cases` do admin: todos os cases, inclusive rascunhos e ocultos, os mais novos antes. */
export async function listCasesForStaff(
  db: Database,
  actorId: string,
  query: StaffCaseListQuery = {},
): Promise<CasePage<StaffCase>> {
  await loadCaseStaff(db, actorId, MODERATE);
  const limit = readCasePageLimit(query.limit, CASES_PAGE_SIZE, CASES_PAGE_MAX_SIZE);
  const conditions: RawBuilder<unknown>[] = [sql`TRUE`];
  if (query.status !== undefined && query.status !== null && query.status !== '') {
    if (!isCaseStatus(query.status)) {
      throw caseFieldError('query.status', 'Use draft, published ou hidden.');
    }
    const status: CaseStatus = query.status;
    conditions.push(sql`c.status = ${status}`);
  }
  if (query.authorId !== undefined && query.authorId !== null && query.authorId !== '') {
    if (!isCaseId(query.authorId)) throw caseFieldError('query.authorId', 'Autor inválido.');
    conditions.push(sql`c.author_id = ${query.authorId.toLowerCase()}::uuid`);
  }
  const q = readCaseSearch(query.q);
  if (q !== undefined) {
    const pattern = sql`'%' || search_normalize(${caseLikeEscape(q)}) || '%'`;
    conditions.push(sql`c.id IN (
      SELECT sc.id FROM cases sc WHERE search_normalize(sc.title) LIKE ${pattern}
      UNION
      SELECT sc.id FROM users su JOIN cases sc ON sc.author_id = su.id
       WHERE search_normalize(su.name) LIKE ${pattern})`);
  }
  if (query.cursor !== undefined && query.cursor !== null) {
    const [at, id] = decodeProfileCursor(query.cursor, 'cases:staff', 2);
    conditions.push(
      sql`(c.created_at, c.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`,
    );
  }
  const result = await sql<PageRow>`
    SELECT ${CASE_COLUMNS}, ${timestampCursorColumn(sql`c.created_at`)} AS cursor_at
      FROM ${CASE_FROM}
     WHERE ${and(conditions)}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT ${limit + 1}`.execute(db);
  const rows = result.rows.slice(0, limit);
  const parts = await loadCaseParts(
    db,
    rows.map((row) => row.id),
  );
  const last = rows.at(-1);
  return {
    items: rows.map((row) => toStaffCase(row, parts)),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor('cases:staff', [last.cursorAt, last.id])
        : null,
  };
}

/** `GET /cases/{id}` do admin: o case em qualquer estado. Inexistente: `404`. */
export async function getCaseForStaff(
  db: Database,
  actorId: string,
  caseId: unknown,
): Promise<StaffCase> {
  await loadCaseStaff(db, actorId, MODERATE);
  const row = await findCaseRow(db, caseId);
  if (!row) throw notFound();
  return toStaffCase(row, await loadCaseParts(db, [row.id]));
}
