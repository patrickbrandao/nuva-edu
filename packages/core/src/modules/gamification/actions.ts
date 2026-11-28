// Ações de pontuação e a tabela de fábrica (spec 020, "Tabela padrão de pontos"). Funções puras,
// sem banco: o motor (tarefa 911) aplica os limites; `settings` (`gamification.actions`) guarda
// só o que o admin alterou em relação a esta tabela (`settings/community.ts`).

/** Lista fechada de `action` do extrato de pontos (`points_ledger.action`). */
export const GAMIFICATION_ACTIONS = [
  'lesson.completed',
  'course.completed',
  'profile.completed',
  'forum.topic.created',
  'forum.post.created',
  'forum.solution.accepted',
  'reaction.received',
  'case.published',
  'case.liked',
  'daily.streak',
  'manual.adjust',
] as const;
export type GamificationAction = (typeof GAMIFICATION_ACTIONS)[number];

export function isGamificationAction(value: unknown): value is GamificationAction {
  return typeof value === 'string' && (GAMIFICATION_ACTIONS as readonly string[]).includes(value);
}

/**
 * Ações que as APIs enfileiram em `gamification.award`, uma por fato. Ficam fora `daily.streak`
 * (o motor a lança junto de `lesson.completed`) e `manual.adjust` (gravado direto pela
 * `admin-api`, com justificativa).
 */
export const GAMIFICATION_AWARD_ACTIONS = [
  'lesson.completed',
  'course.completed',
  'profile.completed',
  'forum.topic.created',
  'forum.post.created',
  'forum.solution.accepted',
  'reaction.received',
  'case.published',
  'case.liked',
] as const satisfies readonly GamificationAction[];
export type GamificationAwardAction = (typeof GAMIFICATION_AWARD_ACTIONS)[number];

export function isGamificationAwardAction(value: unknown): value is GamificationAwardAction {
  return (
    typeof value === 'string' && (GAMIFICATION_AWARD_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * Ações da tabela que o admin edita: todas menos `manual.adjust`, que não tem pontos fixos.
 */
export const GAMIFICATION_CONFIGURABLE_ACTIONS = [
  ...GAMIFICATION_AWARD_ACTIONS,
  'daily.streak',
] as const satisfies readonly GamificationAction[];
export type GamificationConfigurableAction = (typeof GAMIFICATION_CONFIGURABLE_ACTIONS)[number];

export function isGamificationConfigurableAction(
  value: unknown,
): value is GamificationConfigurableAction {
  return (
    typeof value === 'string' &&
    (GAMIFICATION_CONFIGURABLE_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * Sobre o que o limite conta:
 * - `ref`: por objeto (1 vez por aula, 1 vez por curso);
 * - `ever`: na vida da conta (perfil 100%);
 * - `day` e `week`: por dia e por semana (segunda a domingo), no fuso do usuário;
 * - `none`: sem limite.
 */
export const GAMIFICATION_LIMIT_PERIODS = ['ref', 'ever', 'day', 'week', 'none'] as const;
export type GamificationLimitPeriod = (typeof GAMIFICATION_LIMIT_PERIODS)[number];

export interface GamificationActionRule {
  /** Pontos de um lançamento. `null` só em `manual.adjust` (variável, positivo ou negativo). */
  points: number | null;
  period: GamificationLimitPeriod;
  /** Quantos lançamentos cabem no período. `null` com `period = 'none'`. */
  max: number | null;
  /**
   * O admin altera `max`: só os limites de contagem por dia ou por semana. "1 vez por aula",
   * "1 vez" e "1 por dia" da sequência de estudo são da regra, não da configuração.
   */
  limitEditable: boolean;
}

/** Tabela de fábrica, valor a valor a da spec 020. */
export const GAMIFICATION_DEFAULT_ACTIONS: Readonly<
  Record<GamificationAction, Readonly<GamificationActionRule>>
> = {
  'lesson.completed': { points: 10, period: 'ref', max: 1, limitEditable: false },
  'course.completed': { points: 100, period: 'ref', max: 1, limitEditable: false },
  'profile.completed': { points: 30, period: 'ever', max: 1, limitEditable: false },
  'forum.topic.created': { points: 5, period: 'day', max: 3, limitEditable: true },
  'forum.post.created': { points: 3, period: 'day', max: 10, limitEditable: true },
  'forum.solution.accepted': { points: 25, period: 'none', max: null, limitEditable: false },
  'reaction.received': { points: 1, period: 'day', max: 20, limitEditable: true },
  'case.published': { points: 50, period: 'week', max: 1, limitEditable: true },
  'case.liked': { points: 2, period: 'day', max: 30, limitEditable: true },
  'daily.streak': { points: 5, period: 'day', max: 1, limitEditable: false },
  'manual.adjust': { points: null, period: 'none', max: null, limitEditable: false },
};

/** Teto dos pontos de uma ação na tabela do admin. */
export const GAMIFICATION_ACTION_MAX_POINTS = 10_000;
/** Teto de um limite por dia ou por semana na tabela do admin. */
export const GAMIFICATION_ACTION_MAX_LIMIT = 1_000;

/** O que o admin alterou numa ação; campo ausente vale o de fábrica. */
export interface GamificationActionOverride {
  points?: number;
  /** Novo `max`; só nas ações com `limitEditable`. */
  max?: number;
}

/** Valor de `settings` `gamification.actions`: só as diferenças em relação à fábrica. */
export type GamificationActionOverrides = Partial<
  Record<GamificationConfigurableAction, GamificationActionOverride>
>;

/** Uma ação da tabela em vigor: pontos e limite já com o que o admin alterou. */
export interface GamificationConfiguredAction {
  points: number;
  period: GamificationLimitPeriod;
  max: number | null;
  limitEditable: boolean;
}

export type GamificationActionTable = Record<
  GamificationConfigurableAction,
  GamificationConfiguredAction
>;

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export interface GamificationOverrideIssue {
  /** Caminho a partir do valor: `forum.post.created.max`. */
  path: string;
  message: string;
}

/**
 * Lê um valor de `gamification.actions` (do banco ou da requisição). Devolve as diferenças
 * aceitas, já sem o que é igual à fábrica, e os problemas encontrados: ação fora da lista,
 * pontos fora de 0 a `GAMIFICATION_ACTION_MAX_POINTS`, limite fora de 1 a
 * `GAMIFICATION_ACTION_MAX_LIMIT` ou limite numa ação que não o aceita. Quem grava recusa com
 * os `issues`; quem lê usa `overrides` e ignora o resto.
 */
export function parseGamificationActionOverrides(value: unknown): {
  overrides: GamificationActionOverrides;
  issues: GamificationOverrideIssue[];
} {
  const overrides: GamificationActionOverrides = {};
  const issues: GamificationOverrideIssue[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ path: '', message: 'Informe um objeto com as ações alteradas.' });
    return { overrides, issues };
  }
  for (const [action, raw] of Object.entries(value)) {
    if (!isGamificationConfigurableAction(action)) {
      issues.push({ path: action, message: 'Ação fora da tabela de pontos.' });
      continue;
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push({ path: action, message: 'Informe os pontos e o limite da ação.' });
      continue;
    }
    const factory = GAMIFICATION_DEFAULT_ACTIONS[action];
    const { points, max } = raw as { points?: unknown; max?: unknown };
    const accepted: GamificationActionOverride = {};
    if (points !== undefined) {
      if (!isIntegerIn(points, 0, GAMIFICATION_ACTION_MAX_POINTS)) {
        issues.push({
          path: `${action}.points`,
          message: `Informe um inteiro de 0 a ${GAMIFICATION_ACTION_MAX_POINTS}.`,
        });
      } else if (points !== factory.points) {
        accepted.points = points;
      }
    }
    if (max !== undefined) {
      if (!factory.limitEditable) {
        if (max !== factory.max) {
          issues.push({ path: `${action}.max`, message: 'O limite desta ação não é editável.' });
        }
      } else if (!isIntegerIn(max, 1, GAMIFICATION_ACTION_MAX_LIMIT)) {
        issues.push({
          path: `${action}.max`,
          message: `Informe um inteiro de 1 a ${GAMIFICATION_ACTION_MAX_LIMIT}.`,
        });
      } else if (max !== factory.max) {
        accepted.max = max;
      }
    }
    if (accepted.points !== undefined || accepted.max !== undefined) {
      overrides[action] = accepted;
    }
  }
  return { overrides, issues };
}

/** A tabela em vigor: a de fábrica com as diferenças do admin por cima. */
export function resolveGamificationActions(
  overrides: GamificationActionOverrides = {},
): GamificationActionTable {
  const table = {} as GamificationActionTable;
  for (const action of GAMIFICATION_CONFIGURABLE_ACTIONS) {
    const factory = GAMIFICATION_DEFAULT_ACTIONS[action];
    const override = overrides[action];
    table[action] = {
      points: override?.points ?? (factory.points as number),
      period: factory.period,
      max: factory.limitEditable ? (override?.max ?? factory.max) : factory.max,
      limitEditable: factory.limitEditable,
    };
  }
  return table;
}
