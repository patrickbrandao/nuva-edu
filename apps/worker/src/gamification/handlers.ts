import { setTimeout as sleep } from 'node:timers/promises';
import {
  applyGamificationAward,
  closeGamificationWeek,
  type Database,
  GAMIFICATION_WEEKLY_HOUR,
  GAMIFICATION_WEEKLY_WEEKDAY,
  type JobHandler,
  type JobOf,
  type Logger,
  relevelAllUsers,
} from '@nuva-edu/core';
import type { RecurringJob } from '../scheduler.ts';

/**
 * Recorrente da gamificação (spec 005, "Tarefas recorrentes"): a virada da semana, segunda-feira
 * 00:00 no fuso da escola. A janela é a data local da segunda (`gamification.weekly:AAAA-MM-DD`):
 * com vários workers, só o primeiro enfileira.
 */
export const GAMIFICATION_RECURRING_JOBS: readonly RecurringJob[] = [
  {
    type: 'gamification.weekly',
    schedule: {
      kind: 'weekly',
      weekday: GAMIFICATION_WEEKLY_WEEKDAY,
      hour: GAMIFICATION_WEEKLY_HOUR,
      minute: 0,
    },
    payload: {},
  },
];

/** Quanto um lançamento espera a tarefa anterior do mesmo objeto antes de devolver a vez. */
export const AWARD_ORDER_WAIT_MS = 3000;
const AWARD_ORDER_POLL_MS = 50;

export interface GamificationHandlerOptions {
  /** Padrão: `AWARD_ORDER_WAIT_MS`. */
  orderWaitMs?: number;
}

export interface GamificationHandlers {
  'gamification.award': JobHandler<'gamification.award'>;
  'gamification.weekly': JobHandler<'gamification.weekly'>;
  'gamification.relevel': JobHandler<'gamification.relevel'>;
}

/**
 * Há tarefa `gamification.award` mais antiga, ainda por terminar, do mesmo usuário, ação e
 * objeto? A fila entrega por `run_at`, mas com várias tarefas em paralelo (ou dois workers) a
 * mais nova pode chegar ao banco antes: o estorno antes do lançamento terminaria em
 * `nothing_to_reverse` e o lançamento entraria depois, sem ninguém para estorná-lo. A ordem é a
 * de criação, lida do `id` (`uuidv7`, crescente no tempo).
 */
async function hasEarlierPending(db: Database, job: JobOf<'gamification.award'>): Promise<boolean> {
  const { userId, action, refType, refId } = job.payload;
  if ([userId, action, refType, refId].some((value) => typeof value !== 'string')) {
    // Payload fora do formato: o núcleo termina em `invalid_payload`, sem ordem a guardar.
    return false;
  }
  const earlier = await db
    .selectFrom('jobs')
    .select('id')
    .where('type', '=', 'gamification.award')
    .where('id', '<', job.id)
    .where((eb) =>
      eb.or([
        eb('status', '=', 'running'),
        eb.and([eb('status', '=', 'queued'), eb('attempts', '<', eb.ref('maxAttempts'))]),
      ]),
    )
    .where('payload', '@>', JSON.stringify({ userId, action, refType, refId }))
    .limit(1)
    .executeTakeFirst();
  return earlier !== undefined;
}

/**
 * Manipuladores da gamificação (spec 020, "Processamento"; spec 005). As regras são do núcleo;
 * aqui fica a ordem de execução e o registro em log.
 *
 * - `gamification.award`: aplica o lançamento ou o estorno. O núcleo não lança erro de regra:
 *   conta que não pontua, limite atingido, repetição e payload inválido terminam em `skipped`,
 *   e a tarefa conclui sem nova tentativa. Só erro transitório (banco) segue as tentativas.
 *   Idempotente pela chave do extrato. `level.up` e `badge.awarded` saem pelo `notify`, na
 *   mesma transação do lançamento.
 * - `gamification.weekly`: zera o acumulado da semana (recalculado pelo extrato, então a tarefa
 *   atrasada ou repetida não apaga o que já foi ganho na semana nova).
 * - `gamification.relevel`: recalcula o nível de todos pela tabela em vigor, sem notificar.
 */
export function createGamificationHandlers(
  db: Database,
  logger: Logger,
  options: GamificationHandlerOptions = {},
): GamificationHandlers {
  const orderWaitMs = options.orderWaitMs ?? AWARD_ORDER_WAIT_MS;
  return {
    'gamification.award': async (job, { signal }) => {
      signal.throwIfAborted();
      // Espera curta: a anterior costuma terminar em milissegundos. Se ela está em nova
      // tentativa, esta falha como erro comum e volta depois, pelas tentativas do tipo.
      const deadline = Date.now() + orderWaitMs;
      while (await hasEarlierPending(db, job)) {
        if (Date.now() >= deadline) {
          throw new Error('gamification.award: tarefa anterior do mesmo objeto ainda pendente');
        }
        await sleep(AWARD_ORDER_POLL_MS, undefined, { signal });
      }
      const result = await applyGamificationAward(db, job.payload);
      logger.info(
        {
          job_id: job.id,
          action: job.payload.action,
          reverse: job.payload.reverse === true,
          status: result.status,
          reason: result.reason,
          points: result.points,
          level_up: result.levelUp?.position ?? null,
          badges: result.badgeIds.length,
        },
        'Pontos da gamificação processados',
      );
    },
    'gamification.weekly': async (job, { signal }) => {
      signal.throwIfAborted();
      const result = await closeGamificationWeek(db);
      logger.info(
        { job_id: job.id, unique_key: job.uniqueKey, updated: result.updated },
        'Semana da gamificação virada',
      );
    },
    'gamification.relevel': async (job, { signal }) => {
      signal.throwIfAborted();
      const result = await relevelAllUsers(db);
      logger.info(
        { job_id: job.id, scanned: result.scanned, changed: result.changed },
        'Níveis da gamificação recalculados',
      );
    },
  };
}
