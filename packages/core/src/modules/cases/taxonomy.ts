// Categorias e ferramentas dos cases (spec 022, RF-08 e "Decisões da Fase 6"). A lista para o
// formulário é leitura do classroom; criar, editar, excluir, aprovar, fundir e recusar são da
// admin-api, com `settings.manage` (só `admin`); a equipe com `case.moderate` só lê. As
// sugestões de ferramenta (`approved = false`) nascem na gravação do case, pela classroom-api.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound, permissionDenied, unauthenticated } from '../../errors/domain-error.ts';
import { type AuditContext, recordAudit } from '../audit/record.ts';
import type { PermissionAction } from '../permissions/actions.ts';
import { can } from '../permissions/matrix.ts';
import { isRole, type Role } from '../permissions/roles.ts';
import {
  CASE_TAXONOMY_NAME_MAX_LENGTH,
  type CaseCategoryRef,
  type CaseToolRef,
  caseCategoryInUse,
  caseFieldError,
  caseLikeEscape,
  caseTaxonomyExists,
  caseToolMergeSelf,
  isCaseId,
  readCaseSearch,
} from './common.ts';

export const CASE_TOOL_SEARCH_DEFAULT_LIMIT = 10;
export const CASE_TOOL_SEARCH_MAX_LIMIT = 50;

const DEFAULT_CONTEXT: AuditContext = { origin: 'admin_panel' };

/**
 * Nome aparado, com espaços internos reduzidos a um; vazio ou acima de 60 caracteres: `400`.
 */
export function caseTaxonomyName(value: unknown, path: string): string {
  const clean = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  if (clean === '' || [...clean].length > CASE_TAXONOMY_NAME_MAX_LENGTH) {
    throw caseFieldError(path, `Use de 1 a ${CASE_TAXONOMY_NAME_MAX_LENGTH} caracteres.`);
  }
  return clean;
}

/**
 * Endereço do nome: sem acento, minúsculo, com hífens. `+` e `#` viram palavra para que "C",
 * "C++" e "C#" não caiam no mesmo endereço. Nome sem letra nem dígito: `400`.
 */
export function caseTaxonomySlug(name: string, path: string): string {
  const slug = name
    .replace(/\+/g, ' plus ')
    .replace(/#/g, ' sharp ')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, CASE_TAXONOMY_NAME_MAX_LENGTH)
    .replace(/-+$/, '');
  if (slug === '') throw caseFieldError(path, 'Use ao menos uma letra ou um número.');
  return slug;
}

// ---------------------------------------------------------------------------------------------
// Leituras do formulário (classroom)

/** As categorias, na ordem de cadastro (as de fábrica na ordem da spec). */
export async function listCaseCategories(db: Database): Promise<CaseCategoryRef[]> {
  return db.selectFrom('caseCategories').select(['id', 'name', 'slug']).orderBy('id').execute();
}

/**
 * Autocompletar de ferramentas: só as aprovadas, por nome (sem acento), as mais usadas antes.
 */
export async function searchCaseTools(
  db: Database,
  input: { q?: unknown; limit?: unknown } = {},
): Promise<CaseToolRef[]> {
  const q = readCaseSearch(input.q);
  const limit = input.limit ?? CASE_TOOL_SEARCH_DEFAULT_LIMIT;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > CASE_TOOL_SEARCH_MAX_LIMIT
  ) {
    throw caseFieldError('query.limit', `Use de 1 a ${CASE_TOOL_SEARCH_MAX_LIMIT}.`);
  }
  const result = await sql<CaseToolRef>`
    SELECT t.id, t.name, t.slug, t.approved
      FROM case_tools t
     WHERE t.approved
       ${
         q === undefined
           ? sql``
           : sql`AND search_normalize(t.name) LIKE '%' || search_normalize(${caseLikeEscape(q)}) || '%'`
       }
     ORDER BY (SELECT count(*) FROM case_tool_links l WHERE l.tool_id = t.id) DESC,
              search_normalize(t.name), t.id
     LIMIT ${limit}`.execute(db);
  return result.rows;
}

// ---------------------------------------------------------------------------------------------
// Vínculos do case (escrita da classroom-api, dentro da transação do case)

/** Categorias pedidas: identificadores válidos, sem repetição. */
export function readCaseCategoryIds(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.some((id) => !isCaseId(id))) {
    throw caseFieldError('body.categoryIds', 'Informe a lista de categorias.');
  }
  const ids = [...new Set((value as string[]).map((id) => id.toLowerCase()))];
  if (ids.length > max) {
    throw caseFieldError('body.categoryIds', `Escolha até ${max} categorias.`);
  }
  return ids;
}

/** Ferramentas pedidas, pelo nome: sem repetição (pelo endereço), até `max`. */
export function readCaseToolNames(
  value: unknown,
  max: number,
): Array<{ name: string; slug: string }> {
  if (!Array.isArray(value)) {
    throw caseFieldError('body.tools', 'Informe a lista de ferramentas.');
  }
  const bySlug = new Map<string, { name: string; slug: string }>();
  value.forEach((item, index) => {
    const name = caseTaxonomyName(item, `body.tools[${index}]`);
    const slug = caseTaxonomySlug(name, `body.tools[${index}]`);
    if (!bySlug.has(slug)) bySlug.set(slug, { name, slug });
  });
  if (bySlug.size > max) throw caseFieldError('body.tools', `Use até ${max} ferramentas.`);
  return [...bySlug.values()];
}

/** Regrava as categorias do case. Categoria inexistente: `false`. */
export async function replaceCaseCategories(
  trx: Database,
  caseId: string,
  categoryIds: readonly string[],
): Promise<boolean> {
  if (categoryIds.length > 0) {
    const found = await trx
      .selectFrom('caseCategories')
      .select('id')
      .where('id', 'in', [...categoryIds])
      // Segura a categoria contra a exclusão até o vínculo existir.
      .forShare()
      .execute();
    if (found.length !== categoryIds.length) return false;
  }
  await trx.deleteFrom('caseCategoryLinks').where('caseId', '=', caseId).execute();
  if (categoryIds.length > 0) {
    await trx
      .insertInto('caseCategoryLinks')
      .values(categoryIds.map((categoryId) => ({ caseId, categoryId })))
      .execute();
  }
  return true;
}

/** Apaga as sugestões não aprovadas que ficaram sem nenhum case. */
export async function dropOrphanCaseToolSuggestions(
  trx: Database,
  toolIds: readonly string[],
): Promise<void> {
  if (toolIds.length === 0) return;
  await sql`
    DELETE FROM case_tools t
     WHERE NOT t.approved
       AND t.id IN (${sql.join(toolIds.map((id) => sql`${id}::uuid`))})
       AND NOT EXISTS (SELECT 1 FROM case_tool_links l WHERE l.tool_id = t.id)`.execute(trx);
}

/**
 * Regrava as ferramentas do case pelo nome. A que já existe (pelo endereço) é vinculada; a que
 * não existe nasce como sugestão (`approved = false`, `suggested_by` = autor) e aparece só nos
 * cases que a usam até o admin aprová-la. Sugestão que ficou sem case é apagada.
 */
export async function replaceCaseTools(
  trx: Database,
  caseId: string,
  authorId: string,
  tools: ReadonlyArray<{ name: string; slug: string }>,
): Promise<void> {
  const before = await trx
    .deleteFrom('caseToolLinks')
    .where('caseId', '=', caseId)
    .returning('toolId')
    .execute();
  const ids: string[] = [];
  for (const tool of tools) {
    // O `DO UPDATE` sem mudança devolve a linha existente e a trava contra a recusa do admin.
    const row = await sql<{ id: string }>`
      INSERT INTO case_tools (name, slug, approved, suggested_by)
      VALUES (${tool.name}, ${tool.slug}, false, ${authorId}::uuid)
      ON CONFLICT (slug) DO UPDATE SET slug = excluded.slug
      RETURNING id`.execute(trx);
    const id = row.rows[0]?.id;
    if (id) ids.push(id);
  }
  if (ids.length > 0) {
    await trx
      .insertInto('caseToolLinks')
      .values(ids.map((toolId) => ({ caseId, toolId })))
      .execute();
  }
  await dropOrphanCaseToolSuggestions(
    trx,
    before.map((row) => row.toolId).filter((id) => !ids.includes(id)),
  );
}

// ---------------------------------------------------------------------------------------------
// Equipe (admin-api)

export interface CaseStaff {
  id: string;
  role: Role;
}

/**
 * Quem age no admin, relido nesta requisição. Sem conta válida: `401`. Sem nenhuma das
 * permissões pedidas, ou com qualquer suspensão: `403 permission_denied`.
 */
export async function loadCaseStaff(
  db: Database,
  actorId: unknown,
  actions: readonly PermissionAction[],
): Promise<CaseStaff> {
  if (!isCaseId(actorId)) throw unauthenticated();
  const user = await db
    .selectFrom('users')
    .select(['id', 'role', 'suspendedKind'])
    .where('id', '=', actorId.toLowerCase())
    .where('deletedAt', 'is', null)
    .executeTakeFirst();
  if (!user || user.suspendedKind === 'full') throw unauthenticated();
  if (!isRole(user.role) || user.suspendedKind !== null) throw permissionDenied();
  const staff = { id: user.id, role: user.role };
  if (!actions.some((action) => can(staff, action))) throw permissionDenied();
  return staff;
}

export function caseAuditContext(context: AuditContext, staff: CaseStaff): AuditContext {
  return { ...context, actorUserId: staff.id, actorRole: staff.role };
}

const READ = ['case.moderate', 'settings.manage'] as const;
const MANAGE = ['settings.manage'] as const;

export interface StaffCaseCategory extends CaseCategoryRef {
  /** Cases (em qualquer estado) que usam a categoria. */
  casesCount: number;
  createdAt: Date;
}

export interface StaffCaseTool extends CaseToolRef {
  casesCount: number;
  /** Quem sugeriu; nulo na ferramenta criada pelo admin. */
  suggestedBy: { userId: string; name: string } | null;
  createdAt: Date;
}

interface ToolRow extends CaseToolRef {
  casesCount: number;
  suggestedById: string | null;
  suggestedByName: string | null;
  createdAt: Date;
}

function toStaffTool(row: ToolRow): StaffCaseTool {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    approved: row.approved,
    casesCount: row.casesCount,
    suggestedBy:
      row.suggestedById === null
        ? null
        : { userId: row.suggestedById, name: row.suggestedByName ?? '' },
    createdAt: row.createdAt,
  };
}

const CATEGORY_COLUMNS = sql`
  g.id, g.name, g.slug, g.created_at,
  (SELECT count(*)::int FROM case_category_links l WHERE l.category_id = g.id) AS cases_count`;

const TOOL_COLUMNS = sql`
  t.id, t.name, t.slug, t.approved, t.created_at, t.suggested_by AS suggested_by_id,
  su.name AS suggested_by_name,
  (SELECT count(*)::int FROM case_tool_links l WHERE l.tool_id = t.id) AS cases_count`;

async function readCategory(db: Database, id: string): Promise<StaffCaseCategory> {
  const result = await sql<StaffCaseCategory>`
    SELECT ${CATEGORY_COLUMNS} FROM case_categories g WHERE g.id = ${id}::uuid`.execute(db);
  const row = result.rows[0];
  if (!row) throw notFound();
  return row;
}

async function readTool(db: Database, id: string): Promise<StaffCaseTool> {
  const result = await sql<ToolRow>`
    SELECT ${TOOL_COLUMNS}
      FROM case_tools t LEFT JOIN users su ON su.id = t.suggested_by
     WHERE t.id = ${id}::uuid`.execute(db);
  const row = result.rows[0];
  if (!row) throw notFound();
  return toStaffTool(row);
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === '23505';
}

function isForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === '23503';
}

/** `GET /cases/categories` do admin: todas, com o número de cases. */
export async function listCaseCategoriesForStaff(
  db: Database,
  actorId: string,
): Promise<StaffCaseCategory[]> {
  await loadCaseStaff(db, actorId, READ);
  const result = await sql<StaffCaseCategory>`
    SELECT ${CATEGORY_COLUMNS} FROM case_categories g ORDER BY g.id`.execute(db);
  return result.rows;
}

/** Cria categoria (`settings.manage`). Nome que cai no endereço de outra: `409`. */
export async function createCaseCategory(
  db: Database,
  actorId: string,
  input: { name: unknown },
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCaseCategory> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  const name = caseTaxonomyName(input.name, 'body.name');
  const slug = caseTaxonomySlug(name, 'body.name');
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto('caseCategories')
      .values({ name, slug })
      .onConflict((oc) => oc.column('slug').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) throw caseTaxonomyExists('category');
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.category_created',
      targetType: 'case_category',
      targetId: row.id,
      details: { name, slug },
    });
    return readCategory(trx, row.id);
  });
}

/** Renomeia a categoria; o endereço (usado nos filtros) não muda. */
export async function updateCaseCategory(
  db: Database,
  actorId: string,
  categoryId: unknown,
  input: { name: unknown },
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCaseCategory> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  if (!isCaseId(categoryId)) throw notFound();
  const name = caseTaxonomyName(input.name, 'body.name');
  return db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('caseCategories')
      .select(['id', 'name'])
      .where('id', '=', categoryId.toLowerCase())
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw notFound();
    await trx.updateTable('caseCategories').set({ name }).where('id', '=', before.id).execute();
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.category_updated',
      targetType: 'case_category',
      targetId: before.id,
      details: { before: { name: before.name }, after: { name } },
    });
    return readCategory(trx, before.id);
  });
}

/** Exclui a categoria. Em uso por algum case: `409 case_category_in_use`. */
export async function deleteCaseCategory(
  db: Database,
  actorId: string,
  categoryId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<void> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  if (!isCaseId(categoryId)) throw notFound();
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('caseCategories')
      .select(['id', 'name', 'slug'])
      .where('id', '=', categoryId.toLowerCase())
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw notFound();
    const used = await trx
      .selectFrom('caseCategoryLinks')
      .select('caseId')
      .where('categoryId', '=', before.id)
      .limit(1)
      .executeTakeFirst();
    if (used) throw caseCategoryInUse();
    try {
      // Ponto de salvamento: a chave estrangeira ainda pode recusar (vínculo criado agora).
      await sql`SAVEPOINT case_category_delete`.execute(trx);
      await trx.deleteFrom('caseCategories').where('id', '=', before.id).execute();
    } catch (error) {
      if (!isForeignKeyViolation(error)) throw error;
      await sql`ROLLBACK TO SAVEPOINT case_category_delete`.execute(trx);
      throw caseCategoryInUse();
    }
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.category_deleted',
      targetType: 'case_category',
      targetId: before.id,
      details: { name: before.name, slug: before.slug },
    });
  });
}

export interface StaffCaseToolsQuery {
  /** `true`: só aprovadas; `false`: só sugestões pendentes; ausente: todas. */
  approved?: unknown;
  q?: unknown;
}

/** `GET /cases/tools` do admin: pendentes primeiro (as mais antigas antes), depois por nome. */
export async function listCaseToolsForStaff(
  db: Database,
  actorId: string,
  query: StaffCaseToolsQuery = {},
): Promise<StaffCaseTool[]> {
  await loadCaseStaff(db, actorId, READ);
  if (query.approved !== undefined && typeof query.approved !== 'boolean') {
    throw caseFieldError('query.approved', 'Use true ou false.');
  }
  const q = readCaseSearch(query.q);
  const result = await sql<ToolRow>`
    SELECT ${TOOL_COLUMNS}
      FROM case_tools t LEFT JOIN users su ON su.id = t.suggested_by
     WHERE TRUE
       ${query.approved === undefined ? sql`` : sql`AND t.approved = ${query.approved}`}
       ${
         q === undefined
           ? sql``
           : sql`AND search_normalize(t.name) LIKE '%' || search_normalize(${caseLikeEscape(q)}) || '%'`
       }
     ORDER BY t.approved, CASE WHEN t.approved THEN NULL ELSE t.created_at END,
              search_normalize(t.name), t.id`.execute(db);
  return result.rows.map(toStaffTool);
}

/** Cria ferramenta já aprovada (`settings.manage`). Mesmo endereço de outra: `409`. */
export async function createCaseTool(
  db: Database,
  actorId: string,
  input: { name: unknown },
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCaseTool> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  const name = caseTaxonomyName(input.name, 'body.name');
  const slug = caseTaxonomySlug(name, 'body.name');
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto('caseTools')
      .values({ name, slug, approved: true })
      .onConflict((oc) => oc.column('slug').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) throw caseTaxonomyExists('tool');
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.tool_created',
      targetType: 'case_tool',
      targetId: row.id,
      details: { name, slug },
    });
    return readTool(trx, row.id);
  });
}

/**
 * Edita a ferramenta: nome (o endereço acompanha, porque é por ele que o nome digitado encontra
 * a ferramenta) e aprovação (`approved: true` aprova a sugestão). Endereço de outra: `409`.
 */
export async function updateCaseTool(
  db: Database,
  actorId: string,
  toolId: unknown,
  input: { name?: unknown; approved?: unknown },
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCaseTool> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  if (!isCaseId(toolId)) throw notFound();
  if (input.approved !== undefined && typeof input.approved !== 'boolean') {
    throw caseFieldError('body.approved', 'Use true ou false.');
  }
  const name = input.name === undefined ? undefined : caseTaxonomyName(input.name, 'body.name');
  const slug = name === undefined ? undefined : caseTaxonomySlug(name, 'body.name');
  if (name === undefined && input.approved === undefined) {
    throw caseFieldError('body', 'Informe o que deseja alterar.');
  }
  return db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('caseTools')
      .select(['id', 'name', 'slug', 'approved'])
      .where('id', '=', toolId.toLowerCase())
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw notFound();
    const after = {
      name: name ?? before.name,
      slug: slug ?? before.slug,
      approved: (input.approved as boolean | undefined) ?? before.approved,
    };
    try {
      await sql`SAVEPOINT case_tool_update`.execute(trx);
      await trx.updateTable('caseTools').set(after).where('id', '=', before.id).execute();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await sql`ROLLBACK TO SAVEPOINT case_tool_update`.execute(trx);
      throw caseTaxonomyExists('tool');
    }
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action:
        after.approved && !before.approved && name === undefined
          ? 'case.tool_approved'
          : 'case.tool_updated',
      targetType: 'case_tool',
      targetId: before.id,
      details: {
        before: { name: before.name, approved: before.approved },
        after: { name: after.name, approved: after.approved },
      },
    });
    return readTool(trx, before.id);
  });
}

/**
 * Funde a ferramenta `toolId` em `intoToolId`: os cases passam a apontar para a de destino (sem
 * duplicar o vínculo) e a de origem é apagada. Devolve a de destino.
 */
export async function mergeCaseTool(
  db: Database,
  actorId: string,
  toolId: unknown,
  intoToolId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCaseTool> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  if (!isCaseId(toolId)) throw notFound();
  if (!isCaseId(intoToolId)) {
    throw caseFieldError('body.intoToolId', 'Informe a ferramenta de destino.');
  }
  const sourceId = toolId.toLowerCase();
  const targetId = intoToolId.toLowerCase();
  if (sourceId === targetId) throw caseToolMergeSelf();
  return db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom('caseTools')
      .select(['id', 'name'])
      .where('id', 'in', [sourceId, targetId])
      .orderBy('id')
      .forUpdate()
      .execute();
    const source = rows.find((row) => row.id === sourceId);
    const target = rows.find((row) => row.id === targetId);
    if (!source) throw notFound();
    if (!target) throw caseFieldError('body.intoToolId', 'Ferramenta de destino inexistente.');
    const moved = await sql`
      INSERT INTO case_tool_links (case_id, tool_id)
      SELECT l.case_id, ${targetId}::uuid FROM case_tool_links l WHERE l.tool_id = ${sourceId}::uuid
      ON CONFLICT DO NOTHING`.execute(trx);
    await trx.deleteFrom('caseTools').where('id', '=', sourceId).execute();
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.tool_merged',
      targetType: 'case_tool',
      targetId,
      details: {
        sourceId,
        sourceName: source.name,
        targetName: target.name,
        movedCases: Number(moved.numAffectedRows ?? 0),
      },
    });
    return readTool(trx, targetId);
  });
}

/** Recusa a sugestão ou exclui a ferramenta: ela some dos cases (cascata do vínculo). */
export async function deleteCaseTool(
  db: Database,
  actorId: string,
  toolId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<void> {
  const staff = await loadCaseStaff(db, actorId, MANAGE);
  if (!isCaseId(toolId)) throw notFound();
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .deleteFrom('caseTools')
      .where('id', '=', toolId.toLowerCase())
      .returning(['id', 'name', 'slug', 'approved'])
      .executeTakeFirst();
    if (!before) throw notFound();
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: before.approved ? 'case.tool_deleted' : 'case.tool_rejected',
      targetType: 'case_tool',
      targetId: before.id,
      details: { name: before.name, slug: before.slug },
    });
  });
}
