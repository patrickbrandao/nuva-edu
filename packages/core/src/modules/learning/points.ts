// Emissores de pontos do aprendizado (spec 020, "Processamento"; tarefa 912): os fatos daqui
// enfileiram `gamification.award` na transação que os grava. O motor (`gamification/engine.ts`)
// aplica limites e idempotência; aqui só se evita enfileirar para quem não é `student`.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import type { GamificationAwardJobPayload } from '../jobs/gamification.ts';
import { JOB_DEFINITIONS } from '../jobs/registry.ts';

/** `points_ledger.ref_type` dos fatos do aprendizado. */
export const LEARNING_POINTS_LESSON_REF = 'lesson';
export const LEARNING_POINTS_COURSE_REF = 'course';

/** Insere várias tarefas `gamification.award` de uma vez (a fila não tem `unique_key` nelas). */
export async function enqueueGamificationAwards(
  db: Database,
  payloads: readonly GamificationAwardJobPayload[],
): Promise<number> {
  if (payloads.length === 0) return 0;
  const definition = JOB_DEFINITIONS['gamification.award'];
  const inserted = await db
    .insertInto('jobs')
    .values(
      payloads.map((payload) => ({
        type: 'gamification.award',
        payload: JSON.stringify(payload),
        priority: definition.priority,
        maxAttempts: definition.maxAttempts,
      })),
    )
    .returning('id')
    .execute();
  return inserted.length;
}

/**
 * Reembolso de curso (spec 020, "Regras"): enfileira o estorno dos pontos das aulas concluídas e
 * da conclusão de cada curso que o aluno deixou de acessar. Chame na transação da revogação,
 * depois dela: curso em que ainda resta um direito ativo (outra compra, assinatura, concessão)
 * não é estornado. Conta que não é `student` não gera tarefa. Devolve quantas enfileirou; o
 * motor só estorna o que foi lançado.
 */
export async function enqueueCourseRefundReversals(
  trx: Database,
  userId: string,
  courseIds: readonly string[],
): Promise<number> {
  if (!trx.isTransaction) {
    throw new TypeError('enqueueCourseRefundReversals exige uma transação aberta.');
  }
  const ids = [...new Set(courseIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return 0;
  const result = await sql<{ courseId: string; lessonId: string | null }>`
    WITH lost AS (
      SELECT c.id
        FROM courses c
        JOIN users u ON u.id = ${userId}::uuid AND u.role = 'student'
       WHERE c.id = ANY(${ids}::uuid[])
         AND NOT EXISTS (
           SELECT 1 FROM entitlements e
            WHERE e.user_id = u.id AND e.product_type = 'course' AND e.product_id = c.id
              AND e.revoked_at IS NULL AND e.starts_at <= now()
              AND (e.expires_at IS NULL OR e.expires_at > now())))
    SELECT lost.id AS course_id, NULL::uuid AS lesson_id FROM lost
    UNION ALL
    SELECT lp.course_id, lp.lesson_id
      FROM lesson_progress lp JOIN lost ON lost.id = lp.course_id
     WHERE lp.user_id = ${userId}::uuid AND lp.completed_at IS NOT NULL`.execute(trx);
  const occurredAt = new Date().toISOString();
  return enqueueGamificationAwards(
    trx,
    result.rows.map((row) =>
      row.lessonId === null
        ? {
            userId,
            action: 'course.completed' as const,
            refType: LEARNING_POINTS_COURSE_REF,
            refId: row.courseId,
            occurredAt,
            reverse: true as const,
          }
        : {
            userId,
            action: 'lesson.completed' as const,
            refType: LEARNING_POINTS_LESSON_REF,
            refId: row.lessonId,
            occurredAt,
            reverse: true as const,
          },
    ),
  );
}
