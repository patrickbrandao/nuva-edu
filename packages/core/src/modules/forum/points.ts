// Emissores de pontos do fórum (spec 020, "Processamento"; tarefa 912): criar tópico, responder,
// solução marcada e desmarcada, reação recebida e retirada, e o estorno de publicação apagada ou
// ocultada. Cada fato enfileira uma tarefa `gamification.award` na transação que o grava; os
// limites e a idempotência são do motor.

import type { Database } from '../../db/database.ts';
import type { GamificationAwardAction } from '../gamification/actions.ts';
import { enqueueGamificationAward } from '../jobs/gamification.ts';
import type { Role } from '../permissions/roles.ts';

/** `points_ledger.ref_type` dos fatos do fórum. */
export const FORUM_POINTS_TOPIC_REF = 'forum_topic';
export const FORUM_POINTS_POST_REF = 'forum_post';
export const FORUM_POINTS_REACTION_REF = 'forum_reaction';

export interface ForumPointsInput {
  /** Quem pontua: o autor da publicação. `null` (tópico de aula, sem autor): nada. */
  userId: string | null;
  /** Papel de quem pontua, quando está à mão: papel diferente de `student` não enfileira. */
  role?: Role | string | null;
  action: GamificationAwardAction;
  refType: string;
  refId: string;
  reverse?: boolean;
}

/** Enfileira o lançamento (ou o estorno). Devolve `false` quando não havia quem pontuar. */
export async function enqueueForumPoints(trx: Database, input: ForumPointsInput): Promise<boolean> {
  if (input.userId === null) return false;
  if (input.role != null && input.role !== 'student') return false;
  await enqueueGamificationAward(trx, {
    userId: input.userId,
    action: input.action,
    refType: input.refType,
    refId: input.refId,
    reverse: input.reverse === true,
  });
  return true;
}

/** Objeto do lançamento de uma reação: a mesma pessoa, no mesmo alvo, com o mesmo emoji. */
export function forumReactionRef(
  targetType: string,
  targetId: string,
  reactorId: string,
  emoji: string,
): string {
  return `${targetType}:${targetId}:${reactorId}:${emoji}`;
}

/**
 * Estorno de uma publicação que saiu do ar (apagada pelo autor ou ocultada pela moderação): os
 * pontos de criá-la e, se era a solução do tópico, os da solução. Reexibir não devolve.
 */
export async function reverseForumPublicationPoints(
  trx: Database,
  input: {
    targetType: 'forum_topic' | 'forum_post';
    targetId: string;
    authorId: string | null;
    authorRole?: Role | string | null;
    /** A resposta era a solução do tópico. */
    wasSolution?: boolean;
  },
): Promise<void> {
  const topic = input.targetType === 'forum_topic';
  await enqueueForumPoints(trx, {
    userId: input.authorId,
    role: input.authorRole ?? null,
    action: topic ? 'forum.topic.created' : 'forum.post.created',
    refType: topic ? FORUM_POINTS_TOPIC_REF : FORUM_POINTS_POST_REF,
    refId: input.targetId,
    reverse: true,
  });
  if (!topic && input.wasSolution) {
    await enqueueForumPoints(trx, {
      userId: input.authorId,
      role: input.authorRole ?? null,
      action: 'forum.solution.accepted',
      refType: FORUM_POINTS_POST_REF,
      refId: input.targetId,
      reverse: true,
    });
  }
}

/**
 * Troca da solução de um tópico: estorna os pontos de quem escreveu a solução anterior e lança
 * os de quem escreveu a nova. Resposta do próprio autor do tópico não pontua como solução
 * (ninguém se premia). Chame só quando a solução muda de fato.
 */
export async function changeForumSolutionPoints(
  trx: Database,
  input: {
    topicAuthorId: string | null;
    previousPostId: string | null;
    next: { postId: string; authorId: string } | null;
  },
): Promise<void> {
  if (input.previousPostId !== null) {
    const previous = await trx
      .selectFrom('forumPosts')
      .select('authorId')
      .where('id', '=', input.previousPostId)
      .executeTakeFirst();
    await enqueueForumPoints(trx, {
      userId: previous?.authorId ?? null,
      action: 'forum.solution.accepted',
      refType: FORUM_POINTS_POST_REF,
      refId: input.previousPostId,
      reverse: true,
    });
  }
  if (input.next !== null && input.next.authorId !== input.topicAuthorId) {
    await enqueueForumPoints(trx, {
      userId: input.next.authorId,
      action: 'forum.solution.accepted',
      refType: FORUM_POINTS_POST_REF,
      refId: input.next.postId,
    });
  }
}
