import { describe, expect, it } from 'vitest';
import {
  BADGE_COLORS,
  BADGE_ICONS,
  BADGE_RULE_TYPES,
  FEATURED_BADGES_MAX,
  GAMIFICATION_ACTIONS,
  GAMIFICATION_AWARD_ACTIONS,
  GAMIFICATION_CONFIGURABLE_ACTIONS,
  GAMIFICATION_DEFAULT_ACTIONS,
  gamificationWeekStart,
  isBadgeColor,
  isBadgeIcon,
  isBadgeRuleType,
  isGamificationAction,
  isGamificationAwardAction,
  isGamificationConfigurableAction,
  isTimeZone,
  parseGamificationActionOverrides,
  resolveGamificationActions,
} from '../../src/index.ts';

// Base da gamificação (tarefa 906): funções puras, sem banco.

describe('ações e tabela de fábrica (spec 020)', () => {
  it('a lista fechada de ações é a da spec, na ordem da tabela', () => {
    expect(GAMIFICATION_ACTIONS).toEqual([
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
    ]);
    expect(isGamificationAction('case.liked')).toBe(true);
    expect(isGamificationAction('case.shared')).toBe(false);
    expect(isGamificationAction(7)).toBe(false);
  });

  it('a tabela de fábrica confere com a spec 020, valor a valor', () => {
    const table = Object.fromEntries(
      GAMIFICATION_ACTIONS.map((action) => {
        const { points, period, max } = GAMIFICATION_DEFAULT_ACTIONS[action];
        return [action, [points, period, max]];
      }),
    );
    expect(table).toEqual({
      'lesson.completed': [10, 'ref', 1], // 1 vez por aula
      'course.completed': [100, 'ref', 1], // 1 vez por curso
      'profile.completed': [30, 'ever', 1], // 1 vez
      'forum.topic.created': [5, 'day', 3],
      'forum.post.created': [3, 'day', 10],
      'forum.solution.accepted': [25, 'none', null], // sem limite
      'reaction.received': [1, 'day', 20],
      'case.published': [50, 'week', 1],
      'case.liked': [2, 'day', 30],
      'daily.streak': [5, 'day', 1],
      'manual.adjust': [null, 'none', null], // variável
    });
    expect(
      GAMIFICATION_ACTIONS.filter((action) => GAMIFICATION_DEFAULT_ACTIONS[action].limitEditable),
    ).toEqual([
      'forum.topic.created',
      'forum.post.created',
      'reaction.received',
      'case.published',
      'case.liked',
    ]);
  });

  it('a fila aceita só os fatos; a tabela do admin, tudo menos o ajuste manual', () => {
    expect(GAMIFICATION_AWARD_ACTIONS).toEqual(
      GAMIFICATION_ACTIONS.filter(
        (action) => action !== 'daily.streak' && action !== 'manual.adjust',
      ),
    );
    expect([...GAMIFICATION_CONFIGURABLE_ACTIONS].sort()).toEqual(
      GAMIFICATION_ACTIONS.filter((action) => action !== 'manual.adjust').sort(),
    );
    expect(isGamificationAwardAction('daily.streak')).toBe(false);
    expect(isGamificationAwardAction('lesson.completed')).toBe(true);
    expect(isGamificationConfigurableAction('daily.streak')).toBe(true);
    expect(isGamificationConfigurableAction('manual.adjust')).toBe(false);
    expect(isGamificationConfigurableAction(null)).toBe(false);
  });

  it('sem diferenças, a tabela em vigor é a de fábrica', () => {
    const table = resolveGamificationActions();
    expect(Object.keys(table)).toEqual([...GAMIFICATION_CONFIGURABLE_ACTIONS]);
    for (const action of GAMIFICATION_CONFIGURABLE_ACTIONS) {
      expect(table[action]).toEqual(GAMIFICATION_DEFAULT_ACTIONS[action]);
    }
  });

  it('guarda só o que difere da fábrica e aplica por cima dela', () => {
    const { overrides, issues } = parseGamificationActionOverrides({
      'lesson.completed': { points: 10, max: 1 }, // igual à fábrica: não entra
      'forum.post.created': { points: 4, max: 10 }, // só os pontos mudam
      'case.liked': { max: 50 },
      'daily.streak': { points: 0 },
    });
    expect(issues).toEqual([]);
    expect(overrides).toEqual({
      'forum.post.created': { points: 4 },
      'case.liked': { max: 50 },
      'daily.streak': { points: 0 },
    });
    const table = resolveGamificationActions(overrides);
    expect(table['forum.post.created']).toMatchObject({ points: 4, period: 'day', max: 10 });
    expect(table['case.liked']).toMatchObject({ points: 2, max: 50 });
    expect(table['daily.streak']).toMatchObject({ points: 0, max: 1 });
    expect(table['lesson.completed']).toMatchObject({ points: 10, period: 'ref', max: 1 });
  });

  it('aponta ação desconhecida, valor fora da faixa e limite que não é editável', () => {
    const { overrides, issues } = parseGamificationActionOverrides({
      'manual.adjust': { points: 5 },
      'case.shared': { points: 5 },
      'lesson.completed': { points: -1, max: 2 },
      'forum.topic.created': { points: 1.5, max: 0 },
      'reaction.received': 3,
      'case.published': { points: 10_001, max: 1_001 },
      'case.liked': { points: 3 },
    });
    expect(issues.map((issue) => issue.path).sort()).toEqual(
      [
        'manual.adjust',
        'case.shared',
        'lesson.completed.points',
        'lesson.completed.max',
        'forum.topic.created.points',
        'forum.topic.created.max',
        'reaction.received',
        'case.published.points',
        'case.published.max',
      ].sort(),
    );
    // O que é válido segue valendo para quem lê.
    expect(overrides).toEqual({ 'case.liked': { points: 3 } });
    for (const value of [null, 'x', 3, []]) {
      expect(parseGamificationActionOverrides(value)).toEqual({
        overrides: {},
        issues: [{ path: '', message: expect.any(String) }],
      });
    }
    // Limite não editável ignorado mesmo que chegue por fora da validação.
    expect(
      resolveGamificationActions({ 'lesson.completed': { max: 9 } })['lesson.completed'].max,
    ).toBe(1);
  });
});

describe('listas fechadas das medalhas', () => {
  it('tipos de regra da spec 020', () => {
    expect(BADGE_RULE_TYPES).toEqual([
      'manual',
      'points',
      'course_completed',
      'action_count',
      'streak',
    ]);
    expect(isBadgeRuleType('streak')).toBe(true);
    expect(isBadgeRuleType('level')).toBe(false);
    expect(FEATURED_BADGES_MAX).toBe(3);
  });

  it('ícones em kebab-case, sem repetição; cores nomeadas dos tokens', () => {
    expect(BADGE_ICONS.length).toBe(26);
    expect(new Set(BADGE_ICONS).size).toBe(BADGE_ICONS.length);
    for (const icon of BADGE_ICONS) expect(icon).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(isBadgeIcon('trophy')).toBe(true);
    expect(isBadgeIcon('Trophy')).toBe(false);
    expect(isBadgeIcon(undefined)).toBe(false);
    expect(BADGE_COLORS).toEqual(['accent', 'blue', 'green', 'mint', 'red']);
    expect(isBadgeColor('mint')).toBe(true);
    expect(isBadgeColor('#ff0000')).toBe(false);
  });
});

describe('semana do ranking', () => {
  it('devolve a data local da segunda-feira, no fuso informado', () => {
    // 2026-11-23 é segunda-feira.
    const tz = 'America/Sao_Paulo';
    expect(gamificationWeekStart(new Date('2026-11-23T03:00:00Z'), tz)).toBe('2026-11-23');
    expect(gamificationWeekStart(new Date('2026-11-23T02:59:59Z'), tz)).toBe('2026-11-16');
    expect(gamificationWeekStart(new Date('2026-11-28T15:00:00Z'), tz)).toBe('2026-11-23');
    expect(gamificationWeekStart(new Date('2026-11-30T02:59:59Z'), tz)).toBe('2026-11-23');
    // O mesmo instante cai em semanas diferentes conforme o fuso.
    const instant = new Date('2026-11-22T20:00:00Z');
    expect(gamificationWeekStart(instant, 'Pacific/Kiritimati')).toBe('2026-11-23');
    expect(gamificationWeekStart(instant, 'UTC')).toBe('2026-11-16');
    // Segunda que cai no mês e no ano anteriores.
    expect(gamificationWeekStart(new Date('2027-01-02T12:00:00Z'), 'UTC')).toBe('2026-12-28');
    expect(() => gamificationWeekStart(new Date(), 'Marte/Olympus')).toThrow(RangeError);
  });

  it('isTimeZone reconhece fuso IANA', () => {
    expect(isTimeZone('America/Sao_Paulo')).toBe(true);
    expect(isTimeZone('Marte/Olympus')).toBe(false);
  });
});
