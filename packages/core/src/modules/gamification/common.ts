// Base da gamificação com banco (spec 020; tarefa 911): níveis, forma das medalhas e os erros de
// regra do módulo.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, type DomainError } from '../../errors/domain-error.ts';
import type { BadgeRuleType } from './badges.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isGamificationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Um nível da tabela (`levels`). */
export interface GamificationLevel {
  position: number;
  name: string;
  minPoints: number;
}

/** Nível de quem não tem linha em `levels` (tabela vazia): o primeiro, sem nome. */
const FALLBACK_LEVEL: GamificationLevel = { position: 1, name: '', minPoints: 0 };

/** A tabela de níveis em vigor, da menor posição à maior. Leitura livre; aceita transação. */
export async function listGamificationLevels(db: Database): Promise<GamificationLevel[]> {
  return db
    .selectFrom('levels')
    .select(['position', 'name', 'minPoints'])
    .orderBy('position')
    .execute();
}

/** O nível de um total de pontos: o de maior mínimo que o total alcança. Função pura. */
export function gamificationLevelFor(
  levels: readonly GamificationLevel[],
  points: number,
): GamificationLevel {
  let current: GamificationLevel | undefined;
  for (const level of levels) {
    if (level.minPoints <= points && (!current || level.minPoints > current.minPoints)) {
      current = level;
    }
  }
  return current ?? levels[0] ?? FALLBACK_LEVEL;
}

/** O nível seguinte ao de `points`, com o que falta para chegar lá; `null` no último. */
export interface GamificationNextLevel extends GamificationLevel {
  pointsToGo: number;
}

export function gamificationNextLevel(
  levels: readonly GamificationLevel[],
  points: number,
): GamificationNextLevel | null {
  let next: GamificationLevel | undefined;
  for (const level of levels) {
    if (level.minPoints > points && (!next || level.minPoints < next.minPoints)) next = level;
  }
  return next ? { ...next, pointsToGo: next.minPoints - points } : null;
}

/** O nível pela posição guardada em `profiles.level_position` (para as leituras). */
export function gamificationLevelAt(
  levels: readonly GamificationLevel[],
  position: number,
): GamificationLevel {
  return levels.find((level) => level.position === position) ?? levels.at(-1) ?? FALLBACK_LEVEL;
}

/** Medalha de um usuário, como aparece para ele e para os outros. */
export interface UserBadgeView {
  badgeId: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  ruleType: BadgeRuleType;
  awardedAt: Date;
  /** Aparece ao lado do nome (até 3, escolhidas pelo dono). */
  featured: boolean;
}

/** Medalha em destaque ao lado do nome (fórum, perfil). */
export interface FeaturedBadge {
  badgeId: string;
  name: string;
  icon: string;
  color: string;
}

/** As medalhas de um usuário, da mais recente à mais antiga. Aceita transação. */
export async function loadUserBadges(db: Database, userId: string): Promise<UserBadgeView[]> {
  const result = await sql<UserBadgeView>`
    SELECT b.id AS badge_id, b.name, b.description, b.icon, b.color, b.rule_type,
           ub.awarded_at, ub.featured
      FROM user_badges ub JOIN badges b ON b.id = ub.badge_id
     WHERE ub.user_id = ${userId}::uuid
     ORDER BY ub.awarded_at DESC, b.id`.execute(db);
  return result.rows;
}

/**
 * As medalhas em destaque de vários usuários, para mostrar ao lado do nome (spec 020; autor das
 * publicações do fórum, spec 017). Usuário sem destaque não aparece no mapa.
 */
export async function loadFeaturedBadges(
  db: Database,
  userIds: readonly string[],
): Promise<Map<string, FeaturedBadge[]>> {
  const map = new Map<string, FeaturedBadge[]>();
  const ids = [...new Set(userIds.filter(isGamificationId))];
  if (ids.length === 0) return map;
  const result = await sql<FeaturedBadge & { userId: string }>`
    SELECT ub.user_id, b.id AS badge_id, b.name, b.icon, b.color
      FROM user_badges ub JOIN badges b ON b.id = ub.badge_id
     WHERE ub.user_id = ANY(${ids}::uuid[]) AND ub.featured
     ORDER BY ub.user_id, ub.awarded_at, b.id`.execute(db);
  for (const { userId, ...badge } of result.rows) {
    const list = map.get(userId);
    if (list) list.push(badge);
    else map.set(userId, [badge]);
  }
  return map;
}

/** `422 badge_not_manual`: só medalha de regra `manual` é concedida e retirada pela equipe. */
export function badgeNotManual(): DomainError {
  return businessRule(
    'badge_not_manual',
    'Só medalhas manuais são concedidas e retiradas pela equipe.',
  );
}

/** `422 badge_inactive`: medalha desativada não é mais concedida. */
export function badgeInactive(): DomainError {
  return businessRule('badge_inactive', 'A medalha está desativada.');
}

/** `422 gamification_target_not_student`: só alunos pontuam e recebem medalhas (RF-07). */
export function gamificationTargetNotStudent(): DomainError {
  return businessRule(
    'gamification_target_not_student',
    'Só contas de aluno pontuam e recebem medalhas.',
  );
}

/** `422 points_total_negative`: o ajuste deixaria o total abaixo de zero. */
export function pointsTotalNegative(total: number): DomainError {
  return businessRule(
    'points_total_negative',
    `O aluno tem ${total} pontos: o ajuste não pode deixar o total abaixo de zero.`,
  );
}

/** `422 badge_not_owned`: a medalha escolhida para destaque não é do usuário. */
export function badgeNotOwned(): DomainError {
  return businessRule('badge_not_owned', 'Só as próprias medalhas podem ficar em destaque.');
}
