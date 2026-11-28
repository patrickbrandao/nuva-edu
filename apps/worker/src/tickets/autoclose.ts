import {
  autocloseResolvedTickets,
  type Database,
  type JobHandler,
  type Logger,
  TICKET_AUTOCLOSE_HOUR,
} from '@nuva-edu/core';
import type { RecurringJob } from '../scheduler.ts';

/** Recorrente dos chamados (spec 005, "Tarefas recorrentes"): diária às 04:00 da escola. */
export const TICKET_RECURRING_JOBS: readonly RecurringJob[] = [
  {
    type: 'ticket.autoclose',
    schedule: { kind: 'daily', hour: TICKET_AUTOCLOSE_HOUR, minute: 0 },
    payload: {},
  },
];

/**
 * `ticket.autoclose` (spec 023, RNF-03): fecha os chamados `resolved` há mais dias que o prazo
 * (`tickets.autoclose_days`, padrão 7). A transição, a auditoria e o aviso `ticket.status_changed`
 * a quem abriu e a quem acompanha saem do núcleo, na mesma transação de cada lote; a entrega
 * (sino e e-mail) segue pelo `notify`. Idempotente: o chamado já fechado deixa de ser `resolved`
 * e não é fechado nem avisado de novo. Encerramento no meio deixa lotes inteiros prontos e
 * devolve a tarefa à fila, que retoma do ponto em que parou.
 */
export function createTicketAutocloseHandler(
  db: Database,
  logger: Logger,
): JobHandler<'ticket.autoclose'> {
  return async (job, { signal }) => {
    signal.throwIfAborted();
    const result = await autocloseResolvedTickets(db, { signal });
    logger.info(
      { job_id: job.id, unique_key: job.uniqueKey, closed: result.closed, days: result.days },
      'Chamados resolvidos fechados automaticamente',
    );
    // O núcleo para entre os lotes sem erro: sem isto, o resto ficaria para a janela seguinte.
    signal.throwIfAborted();
  };
}
