import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  JOB_DEFINITIONS,
  type JobHandler,
  type JobHandlers,
  type JobType,
  PENDING_HANDLER_JOB_TYPES,
  type PendingHandlerJobType,
} from '../../src/modules/jobs/registry.ts';

// Tarefa 622: os tipos da Fase 4 deixam de ser pendentes de manipulador. O worker (tarefas 586,
// 605, 612 e 619) tem o manipulador de todos, então `JobHandlers` os exige.
// Tarefa 916: os três tipos da gamificação (Fase 6), pendentes desde a 906, saem da lista com os
// manipuladores da 917 no worker; `JobHandlers` os exige e não resta tipo pendente.

const PHASE4_TYPES = [
  'notify',
  'ticket.autoclose',
  'event.reminder',
  'announcement.publish',
] as const satisfies readonly JobType[];

const noop = async (): Promise<void> => {};

function handlersForEveryType(): JobHandlers {
  return Object.fromEntries(
    Object.keys(JOB_DEFINITIONS).map((type) => [type, noop]),
  ) as unknown as JobHandlers;
}

describe('registro da fila sem tipos pendentes: Fase 4 (tarefa 622) e gamificação (tarefa 916)', () => {
  it('a lista de pendentes está vazia, no tipo e em tempo de execução', () => {
    expectTypeOf<PendingHandlerJobType>().toBeNever();
    expect(PENDING_HANDLER_JOB_TYPES).toHaveLength(0);
  });

  it('o manipulador de cada tipo da gamificação é obrigatório em JobHandlers', () => {
    expectTypeOf<JobHandlers['gamification.award']>().toEqualTypeOf<
      JobHandler<'gamification.award'>
    >();
    expectTypeOf<JobHandlers['gamification.weekly']>().toEqualTypeOf<
      JobHandler<'gamification.weekly'>
    >();
    expectTypeOf<JobHandlers['gamification.relevel']>().toEqualTypeOf<
      JobHandler<'gamification.relevel'>
    >();

    const complete = handlersForEveryType();
    const { 'gamification.award': _award, ...withoutAward } = complete;
    // @ts-expect-error falta o manipulador de `gamification.award`.
    const missingAward: JobHandlers = withoutAward;
    const { 'gamification.weekly': _weekly, ...withoutWeekly } = complete;
    // @ts-expect-error falta o manipulador de `gamification.weekly`.
    const missingWeekly: JobHandlers = withoutWeekly;
    const { 'gamification.relevel': _relevel, ...withoutRelevel } = complete;
    // @ts-expect-error falta o manipulador de `gamification.relevel`.
    const missingRelevel: JobHandlers = withoutRelevel;

    expect(Object.keys(missingAward)).not.toContain('gamification.award');
    expect(Object.keys(missingWeekly)).not.toContain('gamification.weekly');
    expect(Object.keys(missingRelevel)).not.toContain('gamification.relevel');
  });

  it('o manipulador de cada tipo da Fase 4 é obrigatório em JobHandlers', () => {
    expectTypeOf<JobHandlers['notify']>().toEqualTypeOf<JobHandler<'notify'>>();
    expectTypeOf<JobHandlers['ticket.autoclose']>().toEqualTypeOf<JobHandler<'ticket.autoclose'>>();
    expectTypeOf<JobHandlers['event.reminder']>().toEqualTypeOf<JobHandler<'event.reminder'>>();
    expectTypeOf<JobHandlers['announcement.publish']>().toEqualTypeOf<
      JobHandler<'announcement.publish'>
    >();

    const complete = handlersForEveryType();
    const { notify: _notify, ...withoutNotify } = complete;
    // @ts-expect-error falta o manipulador de `notify`.
    const missingNotify: JobHandlers = withoutNotify;
    const { 'ticket.autoclose': _autoclose, ...withoutAutoclose } = complete;
    // @ts-expect-error falta o manipulador de `ticket.autoclose`.
    const missingAutoclose: JobHandlers = withoutAutoclose;
    const { 'event.reminder': _reminder, ...withoutReminder } = complete;
    // @ts-expect-error falta o manipulador de `event.reminder`.
    const missingReminder: JobHandlers = withoutReminder;
    const { 'announcement.publish': _publish, ...withoutPublish } = complete;
    // @ts-expect-error falta o manipulador de `announcement.publish`.
    const missingPublish: JobHandlers = withoutPublish;

    expect(Object.keys(missingNotify)).not.toContain('notify');
    expect(Object.keys(missingAutoclose)).not.toContain('ticket.autoclose');
    expect(Object.keys(missingReminder)).not.toContain('event.reminder');
    expect(Object.keys(missingPublish)).not.toContain('announcement.publish');
  });

  it('JobHandlers cobre o catálogo inteiro', () => {
    expectTypeOf<keyof JobHandlers>().toEqualTypeOf<JobType>();
    expect(Object.keys(handlersForEveryType()).sort()).toEqual(Object.keys(JOB_DEFINITIONS).sort());
  });

  it('os tipos da Fase 4 seguem as tentativas da spec 005', () => {
    expect(Object.fromEntries(PHASE4_TYPES.map((type) => [type, JOB_DEFINITIONS[type]]))).toEqual({
      notify: { maxAttempts: 5, priority: 0 },
      'ticket.autoclose': { maxAttempts: 5, priority: 0 },
      'event.reminder': { maxAttempts: 3, priority: 0 },
      'announcement.publish': { maxAttempts: 3, priority: 0 },
    });
  });
});
