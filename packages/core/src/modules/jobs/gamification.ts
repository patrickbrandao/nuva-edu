import type { Database } from '../../db/database.ts';
import type { GamificationAwardAction } from '../gamification/actions.ts';
import { enqueue, enqueueRecurring, recurringKey } from './queue.ts';
import type { JobOf } from './registry.ts';

// Tarefas da gamificação (spec 005; spec 020, "Processamento" e "Decisões da Fase 6"):
// `gamification.award` (um fato pontuável, ou o estorno), `gamification.weekly` (virada da
// semana, recorrente) e `gamification.relevel` (tabela de níveis salva). Os manipuladores do
// worker chamam `applyGamificationAward`, `closeGamificationWeek` e `relevelAllUsers`.

/**
 * Payload de `gamification.award`: só identificadores. O worker lê a tabela de pontos em vigor,
 * aplica o limite e grava o lançamento com a chave de idempotência do extrato.
 */
export interface GamificationAwardJobPayload {
  /** Quem pontua (o autor da ação; em `reaction.received` e `case.liked`, quem recebeu). */
  userId: string;
  action: GamificationAwardAction;
  /** Tipo do objeto da ação (`points_ledger.ref_type`), como `lesson` ou `forum_post`. */
  refType: string;
  /** Identificador do objeto (`points_ledger.ref_id`). */
  refId: string;
  /** Quando o fato aconteceu (ISO 8601): decide o dia e a semana dos limites. */
  occurredAt: string;
  /** Estorno do lançamento original (ação desfeita). Ausente no lançamento. */
  reverse?: true;
}

export interface GamificationAwardInput {
  userId: string;
  action: GamificationAwardAction;
  refType: string;
  refId: string;
  /** Padrão: agora. */
  occurredAt?: Date;
  /** `true` para o desfazer da ação. */
  reverse?: boolean;
}

/**
 * Enfileira o lançamento (ou o estorno) de um fato. Passe a transação que grava o fato: a
 * tarefa só existe se ele for gravado (spec 020, "Processamento"). Não usa `unique_key`: quem
 * impede a pontuação em dobro é a chave de idempotência do extrato, no worker (RNF-03).
 */
export async function enqueueGamificationAward(
  db: Database,
  input: GamificationAwardInput,
): Promise<JobOf<'gamification.award'>> {
  const job = await enqueue(db, 'gamification.award', {
    userId: input.userId,
    action: input.action,
    refType: input.refType,
    refId: input.refId,
    occurredAt: (input.occurredAt ?? new Date()).toISOString(),
    ...(input.reverse ? { reverse: true as const } : {}),
  });
  // Sem `uniqueKey`, `enqueue` sempre insere.
  return job as JobOf<'gamification.award'>;
}

/** Dia da semana da virada, no fuso da escola: segunda-feira (0 = domingo). */
export const GAMIFICATION_WEEKLY_WEEKDAY = 1;
/** Hora local da virada (spec 005: segunda-feira 00:00). */
export const GAMIFICATION_WEEKLY_HOUR = 0;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Data local (`AAAA-MM-DD`) da segunda-feira da semana de `at` no fuso informado: a janela de
 * `gamification.weekly` e o início da semana do ranking e dos limites semanais (segunda 00:00 a
 * domingo 23:59, spec 020). Fuso inválido lança `RangeError`.
 */
export function gamificationWeekStart(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  const weekday = WEEKDAYS.indexOf(part('weekday'));
  const sinceMonday = (weekday - GAMIFICATION_WEEKLY_WEEKDAY + 7) % 7;
  // Conta de calendário em UTC sobre a data local: não passa por horário de verão.
  const local = new Date(
    Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day')) - sinceMonday),
  );
  return local.toISOString().slice(0, 10);
}

/** `unique_key` da virada da semana: `gamification.weekly:<data local da segunda>`. */
export function gamificationWeeklyKey(window: string): string {
  return recurringKey('gamification.weekly', window);
}

/**
 * Enfileira a virada da semana. `window` é a data local da segunda-feira
 * (`gamificationWeekStart`): chamar de novo na mesma semana não cria a segunda tarefa.
 */
export function enqueueGamificationWeekly(
  db: Database,
  window: string,
  runAt?: Date,
): Promise<JobOf<'gamification.weekly'> | null> {
  return enqueueRecurring(db, 'gamification.weekly', {}, { window, ...(runAt ? { runAt } : {}) });
}

/**
 * Enfileira o recálculo do nível de todos. Passe a transação que salva a tabela de níveis. Sem
 * `unique_key`: salvar de novo com um recálculo em execução precisa de outra passada, que lê a
 * tabela nova; o manipulador é idempotente.
 */
export async function enqueueGamificationRelevel(
  db: Database,
): Promise<JobOf<'gamification.relevel'>> {
  return (await enqueue(db, 'gamification.relevel', {})) as JobOf<'gamification.relevel'>;
}
