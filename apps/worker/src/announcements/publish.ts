import {
  type Database,
  type JobHandler,
  type Logger,
  publishDueAnnouncements,
  publishScheduledAnnouncement,
} from '@nuva-edu/core';
import type { Sweep } from '../scheduler.ts';

/**
 * `announcement.publish` (spec 025, "Estados"; spec 005, "Tarefas sob demanda"): publica a
 * novidade agendada no horário marcado. A fila é mantida pelo núcleo (uma tarefa por novidade e
 * horário, com `run_at` no horário; refeita ao reagendar, retirada ao cancelar ou apagar); aqui
 * só se executa. O núcleo trava a novidade e descarta, sem erro, a apagada, a que saiu de
 * `scheduled` e a de um agendamento que mudou. Publicação, auditoria (`origin = worker`), aviso
 * `announcement.published` ao público (quando quem publicou escolheu avisar) e SSE do contador
 * saem na mesma transação; a entrega (sino e e-mail) segue pelo `notify`. Idempotente: a
 * novidade publicada deixa de ser `scheduled`, e repetir a tarefa não publica nem avisa de novo.
 */
export function createAnnouncementPublishHandler(
  db: Database,
  logger: Logger,
): JobHandler<'announcement.publish'> {
  return async (job, { signal }) => {
    signal.throwIfAborted();
    const { announcementId, publishAt } = job.payload;
    const result = await publishScheduledAnnouncement(db, { announcementId, publishAt });
    logger.info(
      {
        job_id: job.id,
        unique_key: job.uniqueKey,
        announcement_id: announcementId,
        published: result.published,
        skipped: result.skipped,
      },
      'Publicação agendada de novidade processada',
    );
  };
}

/**
 * Varredura das agendadas vencidas, a cada conferência do agendador (1 minuto): rede de
 * segurança do atraso máximo de 1 minuto da spec 025 para a tarefa perdida, retirada da fila ou
 * que esgotou as tentativas. O catálogo da spec 005 não tem tipo de tarefa para ela, por isso
 * roda direto no agendador, sem passar pela fila. Com vários workers, a trava da novidade no
 * núcleo deixa só um publicar.
 */
export const ANNOUNCEMENT_SWEEPS: readonly Sweep[] = [
  {
    name: 'announcement.publish_due',
    run: async ({ db, logger, signal }) => {
      const published = await publishDueAnnouncements(db, { signal });
      if (published > 0) {
        logger.info({ published }, 'Novidades agendadas vencidas publicadas pela varredura');
      }
    },
  },
];
