// Listas fechadas das medalhas (spec 020, "Medalhas" e "Decisões da Fase 6"): tipo de regra,
// ícone e cor. Valor fora da lista é `422` na escrita (tarefa 911).

/** `badges.rule_type` (restrição da migration da gamificação). */
export const BADGE_RULE_TYPES = [
  'manual',
  'points',
  'course_completed',
  'action_count',
  'streak',
] as const;
export type BadgeRuleType = (typeof BADGE_RULE_TYPES)[number];

export function isBadgeRuleType(value: unknown): value is BadgeRuleType {
  return typeof value === 'string' && (BADGE_RULE_TYPES as readonly string[]).includes(value);
}

/**
 * Ícones de medalha: subconjunto da biblioteca de ícones da interface (`lucide-react`, spec
 * 006), pelo nome do ícone em kebab-case. A lista é fixada aqui, na base da Fase 6; a medalha de
 * `packages/ui` (tarefa 905) desenha exatamente estes nomes, e mudar a lista exige mudar os dois
 * lados.
 */
export const BADGE_ICONS = [
  'award',
  'medal',
  'trophy',
  'star',
  'crown',
  'flame',
  'rocket',
  'zap',
  'target',
  'heart',
  'gem',
  'sparkles',
  'graduation-cap',
  'book-open',
  'lightbulb',
  'message-circle',
  'users',
  'thumbs-up',
  'shield-check',
  'calendar-check',
  'briefcase',
  'compass',
  'flag',
  'leaf',
  'sprout',
  'tree-pine',
] as const;
export type BadgeIcon = (typeof BADGE_ICONS)[number];

export function isBadgeIcon(value: unknown): value is BadgeIcon {
  return typeof value === 'string' && (BADGE_ICONS as readonly string[]).includes(value);
}

/**
 * Cores de medalha: as cores nomeadas dos tokens da interface
 * (`packages/ui/src/styles/tokens.css`, "Acentos": `--minui-blue`, `--minui-green`,
 * `--minui-mint`, `--minui-red`) e `accent`, a cor de destaque da escola (`--minui-accent`).
 */
export const BADGE_COLORS = ['accent', 'blue', 'green', 'mint', 'red'] as const;
export type BadgeColor = (typeof BADGE_COLORS)[number];

export function isBadgeColor(value: unknown): value is BadgeColor {
  return typeof value === 'string' && (BADGE_COLORS as readonly string[]).includes(value);
}

/** Medalhas que o aluno escolhe para aparecer ao lado do nome (spec 020). */
export const FEATURED_BADGES_MAX = 3;
