import {
  type Database,
  EVENT_TARGET_TYPE,
  type JobHandler,
  type Logger,
  sendEventReminder,
} from '@nuva-edu/core';

/**
 * Lembrete deste evento e horário já entregue à central? O núcleo enfileira todos os avisos
 * `notify` numa só transação, então um único já basta para saber que a execução anterior
 * terminou (nova tentativa depois de o worker morrer entre o envio e a conclusão da tarefa).
 */
async function alreadySent(
  db: Database,
  payload: { eventId: string; startsAt: string },
): Promise<boolean> {
  const startsAt = new Date(payload.startsAt);
  if (Number.isNaN(startsAt.getTime())) return false;
  const row = await db
    .selectFrom('jobs')
    .select('id')
    .where('type', '=', 'notify')
    .where(
      'payload',
      '@>',
      JSON.stringify({
        type: 'event.reminder',
        targetType: EVENT_TARGET_TYPE,
        targetId: payload.eventId,
        data: { startsAt: startsAt.toISOString() },
      }),
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * `event.reminder` (spec 018, RF-07; spec 005, "Tarefas sob demanda"): 30 minutos antes do
 * início, avisa quem pertence ao público do evento naquele momento. A fila é mantida pelo
 * núcleo (uma tarefa por evento e horário, refeita ao reagendar, retirada ao cancelar ou
 * apagar); aqui só se executa. O núcleo descarta, sem erro, o lembrete de evento apagado ou
 * cancelado, de horário que mudou e o que chegou depois do início. A entrega (sino e e-mail,
 * conforme as preferências) segue pelo `notify`. Idempotente: repetir a tarefa de um lembrete
 * já enfileirado não avisa de novo.
 */
export function createEventReminderHandler(
  db: Database,
  logger: Logger,
): JobHandler<'event.reminder'> {
  return async (job, { signal }) => {
    signal.throwIfAborted();
    const { eventId, startsAt } = job.payload;
    const result = (await alreadySent(db, job.payload))
      ? { notified: 0, skipped: 'already_sent' as const }
      : await sendEventReminder(db, { eventId, startsAt });
    logger.info(
      {
        job_id: job.id,
        unique_key: job.uniqueKey,
        event_id: eventId,
        notified: result.notified,
        skipped: result.skipped,
      },
      'Lembrete de evento processado',
    );
  };
}
