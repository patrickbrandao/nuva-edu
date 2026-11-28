// Gamificação para a equipe (spec 020, RF-05 e "Decisões da Fase 6"; escritas da `admin-api`).
// Tabela de pontos, níveis, medalhas e ajuste manual: `gamification.configure` (só `admin`).
// Conceder e retirar medalha manual: `badge.award`; o instrutor só alcança aluno com direito
// ativo a um curso dele (fora disso, `404`). Toda escrita grava auditoria na mesma transação.

import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import {
  businessRule,
  conflict,
  type FieldError,
  notFound,
  permissionDenied,
  unauthenticated,
  validationFailed,
} from '../../errors/domain-error.ts';
import { AUDIT_TARGET_USER, type AuditContext, recordAudit } from '../audit/record.ts';
import { enqueueGamificationRelevel } from '../jobs/gamification.ts';
import { notify } from '../notifications/central/notify.ts';
import type { PermissionAction } from '../permissions/actions.ts';
import { can, permissionScope } from '../permissions/matrix.ts';
import { isRole, type Role } from '../permissions/roles.ts';
import {
  getGamificationActionOverrides,
  getGamificationActions,
  setGamificationActions,
} from '../settings/community.ts';
import {
  GAMIFICATION_CONFIGURABLE_ACTIONS,
  GAMIFICATION_DEFAULT_ACTIONS,
  type GamificationConfigurableAction,
  type GamificationLimitPeriod,
  isGamificationConfigurableAction,
} from './actions.ts';
import { type BadgeRuleType, isBadgeColor, isBadgeIcon, isBadgeRuleType } from './badges.ts';
import {
  badgeInactive,
  badgeNotManual,
  type GamificationLevel,
  gamificationTargetNotStudent,
  isGamificationId,
  listGamificationLevels,
  pointsTotalNegative,
  type UserBadgeView,
} from './common.ts';
import { settleUserPoints } from './engine.ts';

const DEFAULT_CONTEXT: AuditContext = { origin: 'admin_panel' };

interface GamificationStaff {
  id: string;
  role: Role;
}

/**
 * Quem age, relido nesta requisição. Sem conta válida: `401`. Sem nenhuma das permissões
 * pedidas, ou com qualquer suspensão: `403 permission_denied`.
 */
async function getStaff(
  db: Database,
  actorId: string,
  actions: readonly PermissionAction[],
): Promise<GamificationStaff> {
  if (!isGamificationId(actorId)) throw unauthenticated();
  const user = await db
    .selectFrom('users')
    .select(['id', 'role', 'suspendedKind'])
    .where('id', '=', actorId)
    .where('deletedAt', 'is', null)
    .executeTakeFirst();
  if (!user || user.suspendedKind === 'full') throw unauthenticated();
  if (!isRole(user.role) || user.suspendedKind !== null) throw permissionDenied();
  const staff = { id: user.id, role: user.role };
  if (!actions.some((action) => can(staff, action))) throw permissionDenied();
  return staff;
}

function audit(context: AuditContext, staff: GamificationStaff): AuditContext {
  return {
    ...context,
    actorUserId: staff.id,
    actorRole: staff.role,
  };
}

const CONFIGURE = ['gamification.configure'] as const;
const AWARD = ['badge.award'] as const;

// ---------------------------------------------------------------------------------------------
// Tabela de pontos

/** Uma linha da tabela de pontos que o admin edita. */
export interface GamificationActionRow {
  action: GamificationConfigurableAction;
  points: number;
  period: GamificationLimitPeriod;
  /** Limite no período; `null` sem limite. */
  max: number | null;
  /** O admin pode alterar `max` (só limites por dia e por semana). */
  limitEditable: boolean;
  /** Valores de fábrica (spec 020). */
  defaultPoints: number;
  defaultMax: number | null;
}

async function actionRows(db: Database): Promise<GamificationActionRow[]> {
  const table = await getGamificationActions(db);
  return GAMIFICATION_CONFIGURABLE_ACTIONS.map((action) => ({
    action,
    ...table[action],
    defaultPoints: GAMIFICATION_DEFAULT_ACTIONS[action].points as number,
    defaultMax: GAMIFICATION_DEFAULT_ACTIONS[action].max,
  }));
}

/** `GET /gamification/actions`: a tabela em vigor, na ordem da spec. `gamification.configure`. */
export async function getGamificationActionTable(
  db: Database,
  actorId: string,
): Promise<GamificationActionRow[]> {
  await getStaff(db, actorId, CONFIGURE);
  return actionRows(db);
}

/**
 * `PUT /gamification/actions`: grava a tabela de pontos. Recebe um objeto `{ <ação>: { points,
 * max } }` com a tabela inteira ou só o que mudou; ação ausente volta ao valor de fábrica. Só
 * as diferenças vão para `settings`, e a mudança vale para as ações futuras. Valor inválido:
 * `400 validation_failed` com `body.<ação>.<campo>`. Auditoria: `gamification.actions_updated`.
 */
export async function saveGamificationActionTable(
  db: Database,
  actorId: string,
  value: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<GamificationActionRow[]> {
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const before = await getGamificationActionOverrides(trx);
    await setGamificationActions(trx, value);
    const after = await getGamificationActionOverrides(trx);
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.actions_updated',
      targetType: 'setting',
      details: { before, after },
    });
    return actionRows(trx);
  });
}

// ---------------------------------------------------------------------------------------------
// Níveis

export const GAMIFICATION_LEVELS_MAX = 20;
export const GAMIFICATION_LEVEL_NAME_MAX_LENGTH = 60;
/** Teto do mínimo de pontos de um nível. */
export const GAMIFICATION_LEVEL_MAX_POINTS = 100_000_000;

export interface GamificationLevelInput {
  name: string;
  minPoints: number;
}

/** `GET /gamification/levels`: a tabela de níveis. `gamification.configure`. */
export async function getGamificationLevels(
  db: Database,
  actorId: string,
): Promise<GamificationLevel[]> {
  await getStaff(db, actorId, CONFIGURE);
  return listGamificationLevels(db);
}

function parseLevels(value: unknown): GamificationLevelInput[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > GAMIFICATION_LEVELS_MAX) {
    throw validationFailed([
      { path: 'body.levels', message: `Informe de 1 a ${GAMIFICATION_LEVELS_MAX} níveis.` },
    ]);
  }
  const errors: FieldError[] = [];
  const levels: GamificationLevelInput[] = [];
  value.forEach((raw: unknown, index) => {
    const item = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name === '' || name.length > GAMIFICATION_LEVEL_NAME_MAX_LENGTH) {
      errors.push({
        path: `body.levels[${index}].name`,
        message: `Informe um nome de até ${GAMIFICATION_LEVEL_NAME_MAX_LENGTH} caracteres.`,
      });
    }
    const minPoints = item.minPoints;
    const previous = levels[index - 1]?.minPoints;
    if (
      typeof minPoints !== 'number' ||
      !Number.isSafeInteger(minPoints) ||
      minPoints < 0 ||
      minPoints > GAMIFICATION_LEVEL_MAX_POINTS
    ) {
      errors.push({
        path: `body.levels[${index}].minPoints`,
        message: `Informe um inteiro de 0 a ${GAMIFICATION_LEVEL_MAX_POINTS}.`,
      });
    } else if (index === 0 && minPoints !== 0) {
      errors.push({
        path: 'body.levels[0].minPoints',
        message: 'O primeiro nível começa em 0 ponto.',
      });
    } else if (previous !== undefined && minPoints <= previous) {
      errors.push({
        path: `body.levels[${index}].minPoints`,
        message: 'Os mínimos devem ser crescentes.',
      });
    }
    levels.push({ name, minPoints: typeof minPoints === 'number' ? minPoints : Number.NaN });
  });
  if (errors.length > 0) throw validationFailed(errors, 'Tabela de níveis inválida.');
  return levels;
}

/**
 * `PUT /gamification/levels`: substitui a tabela inteira (a ordem da lista é a posição). Até 20
 * níveis, mínimos crescentes, o primeiro em 0: fora disso, `400 validation_failed`. Na mesma
 * transação enfileira `gamification.relevel`, que recalcula o nível de todos sem notificar.
 * Auditoria: `gamification.levels_updated`.
 */
export async function saveGamificationLevels(
  db: Database,
  actorId: string,
  levels: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<GamificationLevel[]> {
  const parsed = parseLevels(levels);
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const before = await listGamificationLevels(trx);
    // A sequência é conferida pelo banco no COMMIT (`levels_sequence_valid`); `parseLevels` já
    // garante a mesma regra, então apagar e inserir não deixa estado recusado.
    await trx.deleteFrom('levels').execute();
    await trx
      .insertInto('levels')
      .values(
        parsed.map((level, index) => ({
          position: index + 1,
          name: level.name,
          minPoints: level.minPoints,
        })),
      )
      .execute();
    await enqueueGamificationRelevel(trx);
    const after = await listGamificationLevels(trx);
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.levels_updated',
      targetType: 'setting',
      details: { before, after },
    });
    return after;
  });
}

// ---------------------------------------------------------------------------------------------
// Medalhas

export const BADGE_NAME_MAX_LENGTH = 60;
export const BADGE_DESCRIPTION_MAX_LENGTH = 500;
export const BADGE_NOTE_MAX_LENGTH = 500;
/** Teto dos números de uma regra de medalha (pontos, contagem). */
export const BADGE_RULE_MAX_NUMBER = 10_000_000;
export const BADGE_RULE_MAX_STREAK_DAYS = 3650;

/** Parâmetros da regra, conforme o `ruleType`. */
export type BadgeRuleParams =
  | Record<string, never>
  | { points: number }
  | { action: GamificationConfigurableAction; count: number }
  | { days: number }
  | { courseId: string };

/** A medalha como a equipe a vê. */
export interface AdminBadge {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  ruleType: BadgeRuleType;
  ruleParams: BadgeRuleParams;
  active: boolean;
  /** Quantos usuários a têm. */
  awardedCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface BadgeInput {
  name: string;
  description?: string;
  icon: string;
  color: string;
  ruleType: BadgeRuleType;
  /** Padrão: `{}`. */
  ruleParams?: unknown;
  /** Padrão: `true`. */
  active?: boolean;
}

/** O tipo de regra não muda depois de criada a medalha. */
export type BadgePatch = Partial<Omit<BadgeInput, 'ruleType'>>;

const BADGE_COLUMNS = sql`b.id, b.name, b.description, b.icon, b.color, b.rule_type, b.rule_params,
  b.active, b.created_at, b.updated_at,
  (SELECT count(*)::int FROM user_badges ub WHERE ub.badge_id = b.id) AS awarded_count`;

async function readBadge(db: Database, id: unknown, lock = false): Promise<AdminBadge> {
  if (!isGamificationId(id)) throw notFound('Medalha não encontrada.');
  const result = await sql<AdminBadge>`
    SELECT ${BADGE_COLUMNS} FROM badges b WHERE b.id = ${id}::uuid
    ${lock ? sql`FOR UPDATE OF b` : sql``}`.execute(db);
  const badge = result.rows[0];
  if (!badge) throw notFound('Medalha não encontrada.');
  return badge;
}

function badgeName(value: unknown, errors: FieldError[]): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name === '' || name.length > BADGE_NAME_MAX_LENGTH) {
    errors.push({
      path: 'body.name',
      message: `Informe um nome de até ${BADGE_NAME_MAX_LENGTH} caracteres.`,
    });
  }
  return name;
}

function badgeDescription(value: unknown, errors: FieldError[]): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > BADGE_DESCRIPTION_MAX_LENGTH) {
    errors.push({
      path: 'body.description',
      message: `Use até ${BADGE_DESCRIPTION_MAX_LENGTH} caracteres.`,
    });
    return '';
  }
  return value.trim();
}

/** Ícone e cor da lista fechada do núcleo; fora dela, `422` (spec 020). */
function badgeLook(icon: unknown, color: unknown): void {
  if (!isBadgeIcon(icon)) {
    throw businessRule('badge_icon_invalid', 'Ícone fora da lista de ícones de medalha.');
  }
  if (!isBadgeColor(color)) {
    throw businessRule('badge_color_invalid', 'Cor fora da lista de cores de medalha.');
  }
}

function ruleInteger(value: unknown, max: number, path: string, errors: FieldError[]): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max) {
    return value;
  }
  errors.push({ path, message: `Informe um inteiro de 1 a ${max}.` });
  return 1;
}

/** Confere `ruleParams` contra o tipo de regra e devolve só os campos da regra. */
async function badgeRuleParams(
  db: Database,
  ruleType: BadgeRuleType,
  value: unknown,
  errors: FieldError[],
): Promise<BadgeRuleParams> {
  const raw = value ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push({ path: 'body.ruleParams', message: 'Informe um objeto.' });
    return {};
  }
  const params = raw as Record<string, unknown>;
  if (ruleType === 'points') {
    return {
      points: ruleInteger(params.points, BADGE_RULE_MAX_NUMBER, 'body.ruleParams.points', errors),
    };
  }
  if (ruleType === 'streak') {
    return {
      days: ruleInteger(params.days, BADGE_RULE_MAX_STREAK_DAYS, 'body.ruleParams.days', errors),
    };
  }
  if (ruleType === 'action_count') {
    const count = ruleInteger(params.count, BADGE_RULE_MAX_NUMBER, 'body.ruleParams.count', errors);
    if (!isGamificationConfigurableAction(params.action)) {
      errors.push({ path: 'body.ruleParams.action', message: 'Ação fora da tabela de pontos.' });
      return {};
    }
    return { action: params.action, count };
  }
  if (
    ruleType === 'course_completed' &&
    params.courseId !== undefined &&
    params.courseId !== null
  ) {
    const course = isGamificationId(params.courseId)
      ? await db
          .selectFrom('courses')
          .select('id')
          .where('id', '=', params.courseId)
          .executeTakeFirst()
      : undefined;
    if (!course) {
      errors.push({ path: 'body.ruleParams.courseId', message: 'Curso não encontrado.' });
      return {};
    }
    return { courseId: course.id };
  }
  return {};
}

/**
 * `GET /gamification/badges`: todas as medalhas, ativas primeiro, com quantos usuários têm cada
 * uma. `gamification.configure` ou `badge.award` (quem concede precisa da lista).
 */
export async function listGamificationBadges(
  db: Database,
  actorId: string,
  query: { active?: boolean } = {},
): Promise<AdminBadge[]> {
  await getStaff(db, actorId, [...CONFIGURE, ...AWARD]);
  const result = await sql<AdminBadge>`
    SELECT ${BADGE_COLUMNS} FROM badges b
     ${query.active === undefined ? sql`` : sql`WHERE b.active = ${query.active}`}
     ORDER BY b.active DESC, b.created_at, b.id`.execute(db);
  return result.rows;
}

/** `GET /gamification/badges/{id}`. Mesmas permissões da lista; inexistente: `404`. */
export async function getGamificationBadge(
  db: Database,
  actorId: string,
  id: unknown,
): Promise<AdminBadge> {
  await getStaff(db, actorId, [...CONFIGURE, ...AWARD]);
  return readBadge(db, id);
}

/**
 * `POST /gamification/badges`. Campos inválidos (nome, descrição, tipo de regra, parâmetros da
 * regra): `400 validation_failed`; ícone ou cor fora da lista do núcleo: `422
 * badge_icon_invalid` ou `badge_color_invalid`. Auditoria: `gamification.badge_created`.
 */
export async function createGamificationBadge(
  db: Database,
  actorId: string,
  input: BadgeInput,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<AdminBadge> {
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const errors: FieldError[] = [];
    const name = badgeName(input.name, errors);
    const description = badgeDescription(input.description, errors);
    let ruleParams: BadgeRuleParams = {};
    if (!isBadgeRuleType(input.ruleType)) {
      errors.push({ path: 'body.ruleType', message: 'Tipo de regra desconhecido.' });
    } else {
      ruleParams = await badgeRuleParams(trx, input.ruleType, input.ruleParams, errors);
    }
    if (input.active !== undefined && typeof input.active !== 'boolean') {
      errors.push({ path: 'body.active', message: 'Informe verdadeiro ou falso.' });
    }
    if (errors.length > 0) throw validationFailed(errors);
    badgeLook(input.icon, input.color);
    const row = await trx
      .insertInto('badges')
      .values({
        name,
        description,
        icon: input.icon,
        color: input.color,
        ruleType: input.ruleType,
        ruleParams: JSON.stringify(ruleParams),
        active: input.active ?? true,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const badge = await readBadge(trx, row.id);
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.badge_created',
      targetType: 'badge',
      targetId: badge.id,
      details: {
        name: badge.name,
        ruleType: badge.ruleType,
        ruleParams: badge.ruleParams,
        active: badge.active,
      },
    });
    return badge;
  });
}

/**
 * `PATCH /gamification/badges/{id}`: altera nome, descrição, ícone, cor, parâmetros da regra e
 * `active`. Desativar não retira as já concedidas; o tipo de regra não muda. Erros como na
 * criação, mais `404`. Auditoria: `gamification.badge_updated`, com o antes e o depois.
 */
export async function updateGamificationBadge(
  db: Database,
  actorId: string,
  id: unknown,
  patch: BadgePatch,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<AdminBadge> {
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const current = await readBadge(trx, id, true);
    const errors: FieldError[] = [];
    const changes: Record<string, unknown> = {};
    if (patch.name !== undefined) changes.name = badgeName(patch.name, errors);
    if (patch.description !== undefined) {
      changes.description = badgeDescription(patch.description, errors);
    }
    if (patch.ruleParams !== undefined) {
      changes.ruleParams = JSON.stringify(
        await badgeRuleParams(trx, current.ruleType, patch.ruleParams, errors),
      );
    }
    if (patch.active !== undefined) {
      if (typeof patch.active !== 'boolean') {
        errors.push({ path: 'body.active', message: 'Informe verdadeiro ou falso.' });
      } else {
        changes.active = patch.active;
      }
    }
    if (errors.length > 0) throw validationFailed(errors);
    if (patch.icon !== undefined || patch.color !== undefined) {
      badgeLook(patch.icon ?? current.icon, patch.color ?? current.color);
      if (patch.icon !== undefined) changes.icon = patch.icon;
      if (patch.color !== undefined) changes.color = patch.color;
    }
    if (Object.keys(changes).length === 0) return current;
    await trx.updateTable('badges').set(changes).where('id', '=', current.id).execute();
    const badge = await readBadge(trx, current.id);
    const view = ({ name, description, icon, color, ruleParams, active }: AdminBadge) => ({
      name,
      description,
      icon,
      color,
      ruleParams,
      active,
    });
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.badge_updated',
      targetType: 'badge',
      targetId: badge.id,
      details: { before: view(current), after: view(badge) },
    });
    return badge;
  });
}

/**
 * `DELETE /gamification/badges/{id}`: só medalha que ninguém tem; com concessões, `409
 * badge_in_use` (desative em vez de apagar). Inexistente: `404`. Auditoria:
 * `gamification.badge_deleted`.
 */
export async function deleteGamificationBadge(
  db: Database,
  actorId: string,
  id: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const badge = await readBadge(trx, id, true);
    if (badge.awardedCount > 0) {
      throw conflict(
        'badge_in_use',
        'A medalha já foi concedida e não pode ser apagada. Desative-a.',
      );
    }
    await trx.deleteFrom('badges').where('id', '=', badge.id).execute();
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.badge_deleted',
      targetType: 'badge',
      targetId: badge.id,
      details: { name: badge.name, ruleType: badge.ruleType },
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Medalhas de um usuário e ajuste de pontos

/** Medalha de um usuário, como a equipe a vê. */
export interface StaffUserBadge extends UserBadgeView {
  /** Quem concedeu a manual; `null` na automática. */
  awardedBy: string | null;
  note: string | null;
}

interface TargetUser {
  id: string;
  role: string;
  pointsTotal: number;
  levelPosition: number;
}

/**
 * O usuário alvo, com a linha de `profiles` travada quando `lock`. Inexistente ou removido:
 * `404`. Para o instrutor (`badge.award` com alcance `own`), também `404` quando o alvo não tem
 * direito ativo a um curso dele.
 */
async function requireTarget(
  db: Database,
  staff: GamificationStaff,
  userId: unknown,
  options: { lock?: boolean; scoped?: boolean } = {},
): Promise<TargetUser> {
  if (!isGamificationId(userId)) throw notFound('Usuário não encontrado.');
  const own = options.scoped === true && permissionScope(staff, 'badge.award') === 'own';
  const result = await sql<TargetUser>`
    SELECT u.id, u.role, p.points_total, p.level_position
      FROM users u JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ${userId}::uuid AND u.deleted_at IS NULL
       ${
         own
           ? sql`AND EXISTS (
               SELECT 1 FROM entitlements e JOIN courses c ON c.id = e.product_id
                WHERE e.user_id = u.id AND e.product_type = 'course'
                  AND c.owner_id = ${staff.id}::uuid
                  AND e.revoked_at IS NULL AND e.starts_at <= now()
                  AND (e.expires_at IS NULL OR e.expires_at > now()))`
           : sql``
       }
     ${options.lock ? sql`FOR UPDATE OF p` : sql``}`.execute(db);
  const target = result.rows[0];
  if (!target) throw notFound('Usuário não encontrado.');
  return target;
}

async function staffUserBadges(db: Database, userId: string): Promise<StaffUserBadge[]> {
  const result = await sql<StaffUserBadge>`
    SELECT b.id AS badge_id, b.name, b.description, b.icon, b.color, b.rule_type,
           ub.awarded_at, ub.featured, ub.awarded_by, ub.note
      FROM user_badges ub JOIN badges b ON b.id = ub.badge_id
     WHERE ub.user_id = ${userId}::uuid
     ORDER BY ub.awarded_at DESC, b.id`.execute(db);
  return result.rows;
}

/**
 * `GET /users/{id}/badges`: as medalhas do usuário, com quem concedeu e a nota. `badge.award`;
 * usuário inexistente, removido ou fora do alcance do instrutor: `404`.
 */
export async function listUserBadges(
  db: Database,
  actorId: string,
  userId: unknown,
): Promise<StaffUserBadge[]> {
  const staff = await getStaff(db, actorId, AWARD);
  const target = await requireTarget(db, staff, userId, { scoped: true });
  return staffUserBadges(db, target.id);
}

export interface AwardUserBadgeResult {
  badge: StaffUserBadge;
  /** `false` quando o usuário já tinha a medalha (nada muda, nada é notificado). */
  created: boolean;
}

/**
 * `POST /users/{id}/badges/{badgeId}` (e a ferramenta MCP `badges_award`): concede uma medalha
 * manual. `badge.award`; o instrutor só alcança aluno com direito ativo a curso dele (fora
 * disso, `404`). Usuário ou medalha inexistente: `404`. Alvo que não é `student`: `422
 * gamification_target_not_student`. Medalha de regra automática: `422 badge_not_manual`;
 * desativada: `422 badge_inactive`. Nota opcional de até 500 caracteres (`400` acima disso).
 * Idempotente: quem já tem a medalha a recebe de volta com `created = false`. Na primeira vez
 * notifica `badge.awarded` e grava `gamification.badge_awarded` na auditoria.
 */
export async function awardUserBadge(
  db: Database,
  actorId: string,
  userId: unknown,
  badgeId: unknown,
  input: { note?: string | null } = {},
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<AwardUserBadgeResult> {
  const rawNote = input.note ?? null;
  if (
    rawNote !== null &&
    (typeof rawNote !== 'string' || rawNote.trim().length > BADGE_NOTE_MAX_LENGTH)
  ) {
    throw validationFailed([
      { path: 'body.note', message: `Use até ${BADGE_NOTE_MAX_LENGTH} caracteres.` },
    ]);
  }
  const note = rawNote === null || rawNote.trim() === '' ? null : rawNote.trim();
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, AWARD);
    const target = await requireTarget(trx, staff, userId, { lock: true, scoped: true });
    const badge = await readBadge(trx, badgeId);
    if (target.role !== 'student') throw gamificationTargetNotStudent();
    if (badge.ruleType !== 'manual') throw badgeNotManual();
    const inserted = await sql`
      INSERT INTO user_badges (user_id, badge_id, awarded_by, note)
      SELECT ${target.id}::uuid, ${badge.id}::uuid, ${staff.id}::uuid, ${note}
       WHERE ${badge.active}
      ON CONFLICT (user_id, badge_id) DO NOTHING
      RETURNING badge_id`.execute(trx);
    const created = inserted.rows.length > 0;
    const mine = (await staffUserBadges(trx, target.id)).find((item) => item.badgeId === badge.id);
    if (!mine) throw badgeInactive();
    if (created) {
      await notify(trx, 'badge.awarded', target.id, {
        actorId: staff.id,
        targetType: 'badge',
        targetId: badge.id,
        data: { badgeName: badge.name, badgeIcon: badge.icon, badgeColor: badge.color },
      });
      await recordAudit(trx, {
        context: audit(context, staff),
        action: 'gamification.badge_awarded',
        targetType: AUDIT_TARGET_USER,
        targetId: target.id,
        details: { badgeId: badge.id, badgeName: badge.name, note },
      });
    }
    return { badge: mine, created };
  });
}

/**
 * `DELETE /users/{id}/badges/{badgeId}`: retira uma medalha manual. `badge.award`, com o mesmo
 * alcance do instrutor. Usuário inexistente, medalha inexistente ou que o usuário não tem:
 * `404`. Medalha automática não é retirada: `422 badge_not_manual`. Auditoria:
 * `gamification.badge_revoked`.
 */
export async function revokeUserBadge(
  db: Database,
  actorId: string,
  userId: unknown,
  badgeId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, AWARD);
    const target = await requireTarget(trx, staff, userId, { lock: true, scoped: true });
    const badge = await readBadge(trx, badgeId);
    const held = await trx
      .selectFrom('userBadges')
      .select('badgeId')
      .where('userId', '=', target.id)
      .where('badgeId', '=', badge.id)
      .forUpdate()
      .executeTakeFirst();
    if (!held) throw notFound('O usuário não tem esta medalha.');
    if (badge.ruleType !== 'manual') throw badgeNotManual();
    await trx
      .deleteFrom('userBadges')
      .where('userId', '=', target.id)
      .where('badgeId', '=', badge.id)
      .execute();
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.badge_revoked',
      targetType: AUDIT_TARGET_USER,
      targetId: target.id,
      details: { badgeId: badge.id, badgeName: badge.name },
    });
  });
}

/** Teto, em valor absoluto, de um ajuste manual. */
export const POINTS_ADJUST_MAX = 1_000_000;
export const POINTS_ADJUST_REASON_MIN_LENGTH = 5;
export const POINTS_ADJUST_REASON_MAX_LENGTH = 500;

export interface AdjustUserPointsInput {
  /** Inteiro diferente de zero; negativo tira pontos. */
  points: number;
  /** Justificativa obrigatória, de 5 a 500 caracteres. */
  reason: string;
}

export interface AdjustUserPointsResult {
  /** O lançamento `manual.adjust` gravado no extrato. */
  entryId: string;
  points: number;
  pointsTotal: number;
  pointsWeek: number;
  level: GamificationLevel;
}

/**
 * `POST /users/{id}/points/adjust` (e a ferramenta MCP `points_adjust`): ajuste manual de
 * pontos. `gamification.configure` (só `admin`; `manager` recebe `403 permission_denied`).
 * `points` fora de ±1.000.000 ou zero e justificativa fora de 5 a 500 caracteres: `400
 * validation_failed`. Usuário inexistente ou removido: `404`. Alvo que não é `student`: `422
 * gamification_target_not_student`. Ajuste que deixaria o total abaixo de zero: `422
 * points_total_negative`. Grava o lançamento `manual.adjust` direto no extrato, com `created_by`
 * e a justificativa, atualiza total, semana, nível e medalhas por pontos na mesma transação e
 * registra `gamification.points_adjusted` na auditoria. Subir de nível notifica `level.up`;
 * rebaixar não notifica. Não é idempotente: a rota usa `Idempotency-Key`.
 */
export async function adjustUserPoints(
  db: Database,
  actorId: string,
  userId: unknown,
  input: AdjustUserPointsInput,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<AdjustUserPointsResult> {
  return db.transaction().execute(async (trx) => {
    const staff = await getStaff(trx, actorId, CONFIGURE);
    const errors: FieldError[] = [];
    const points = input?.points;
    if (
      typeof points !== 'number' ||
      !Number.isSafeInteger(points) ||
      points === 0 ||
      Math.abs(points) > POINTS_ADJUST_MAX
    ) {
      errors.push({
        path: 'body.points',
        message: `Informe um inteiro diferente de zero, de -${POINTS_ADJUST_MAX} a ${POINTS_ADJUST_MAX}.`,
      });
    }
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    if (
      reason.length < POINTS_ADJUST_REASON_MIN_LENGTH ||
      reason.length > POINTS_ADJUST_REASON_MAX_LENGTH
    ) {
      errors.push({
        path: 'body.reason',
        message: `Justifique o ajuste em ${POINTS_ADJUST_REASON_MIN_LENGTH} a ${POINTS_ADJUST_REASON_MAX_LENGTH} caracteres.`,
      });
    }
    if (errors.length > 0) throw validationFailed(errors);
    const delta = points as number;

    const target = await requireTarget(trx, staff, userId, { lock: true });
    if (target.role !== 'student') throw gamificationTargetNotStudent();
    if (target.pointsTotal + delta < 0) throw pointsTotalNegative(target.pointsTotal);

    const entry = await sql<{ id: string; createdAt: Date }>`
      INSERT INTO points_ledger (user_id, action, points, idempotency_key, note, created_by)
      VALUES (${target.id}::uuid, 'manual.adjust', ${delta},
              ${`manual.adjust:${target.id}:${randomUUID()}`}, ${reason}, ${staff.id}::uuid)
      RETURNING id, created_at`.execute(trx);
    const row = entry.rows[0];
    if (!row) throw new Error('points_ledger: o ajuste não devolveu a linha');
    const settled = await settleUserPoints(trx, {
      userId: target.id,
      delta,
      at: row.createdAt,
      levelBefore: target.levelPosition,
      evaluateBadges: delta > 0,
      actorId: staff.id,
    });
    await recordAudit(trx, {
      context: audit(context, staff),
      action: 'gamification.points_adjusted',
      targetType: AUDIT_TARGET_USER,
      targetId: target.id,
      details: {
        points: delta,
        reason,
        pointsBefore: target.pointsTotal,
        pointsAfter: settled.pointsTotal,
        entryId: row.id,
      },
    });
    return {
      entryId: row.id,
      points: delta,
      pointsTotal: settled.pointsTotal,
      pointsWeek: settled.pointsWeek,
      level: settled.level,
    };
  });
}
