// Gamificação (spec 020). Base (tarefa 906): ações, tabela de fábrica e as listas fechadas das
// medalhas. Tarefa 911: o motor que o worker chama (`engine.ts`), as leituras do aluno
// (`classroom.ts`) e a configuração, as medalhas e o ajuste de pontos pela equipe (`admin.ts`).

export * from './actions.ts';
export * from './admin.ts';
export * from './badges.ts';
export * from './classroom.ts';
export {
  type FeaturedBadge,
  type GamificationLevel,
  type GamificationNextLevel,
  gamificationLevelAt,
  gamificationLevelFor,
  gamificationNextLevel,
  listGamificationLevels,
  loadFeaturedBadges,
  type UserBadgeView,
} from './common.ts';
export {
  applyGamificationAward,
  closeGamificationWeek,
  GAMIFICATION_RELEVEL_BATCH_SIZE,
  GAMIFICATION_SKIP_REASONS,
  type GamificationAwardResult,
  type GamificationSkipReason,
  relevelAllUsers,
} from './engine.ts';
