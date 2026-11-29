import {
  CASE_NOTIFICATION_TARGET_TYPE,
  canAccess,
  canReadForumTopic,
  type Database,
  DM_NOTIFICATION_TARGET_TYPE,
  isBlockedBetween,
  isDomainError,
} from '@nuva-edu/core';

interface NotificationTarget {
  type: string;
  userId: string;
  targetType: string | null;
  targetId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Tipos cujo alvo é conferido de novo no envio do e-mail (`email.send`), além da entrega: o
 * e-mail pode esperar o SMTP, e nesse meio o alvo pode ter saído do alcance de quem recebe.
 */
export const EMAIL_TARGET_RECHECK_TYPES: ReadonlySet<string> = new Set([
  'lesson.published',
  'dm.received',
  'follow.created',
  'case.liked',
  'case.commented',
  'badge.awarded',
]);

/** Avisos da comunidade (specs 019 a 022): `null` quando o tipo não é um deles. */
async function canReceiveCommunityTarget(
  db: Database,
  input: NotificationTarget,
): Promise<boolean | null> {
  const expected = {
    'dm.received': DM_NOTIFICATION_TARGET_TYPE,
    'follow.created': 'profile',
    'case.liked': CASE_NOTIFICATION_TARGET_TYPE,
    'case.commented': CASE_NOTIFICATION_TARGET_TYPE,
    'badge.awarded': 'badge',
  }[input.type];
  if (expected === undefined) return null;
  const targetId = input.targetId;
  if (input.targetType !== expected || targetId === null || !UUID.test(targetId)) return false;
  switch (input.type) {
    // Só quem ainda participa da conversa, e sem bloqueio entre os dois (spec 021).
    case 'dm.received': {
      const members = await db
        .selectFrom('conversationMembers')
        .select('userId')
        .where('conversationId', '=', targetId)
        .execute();
      if (!members.some((member) => member.userId === input.userId)) return false;
      const other = members.find((member) => member.userId !== input.userId);
      return other === undefined || !(await isBlockedBetween(db, input.userId, other.userId));
    }
    // O alvo é quem seguiu: conta removida ou bloqueio depois do fato descartam o aviso.
    case 'follow.created': {
      const follower = await db
        .selectFrom('users')
        .select('id')
        .where('id', '=', targetId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst();
      return follower !== undefined && !(await isBlockedBetween(db, input.userId, targetId));
    }
    // Case despublicado, oculto pela moderação ou apagado não é anunciado (spec 022).
    case 'case.liked':
    case 'case.commented': {
      const found = await db
        .selectFrom('cases')
        .select('id')
        .where('id', '=', targetId)
        .where('status', '=', 'published')
        .executeTakeFirst();
      return found !== undefined;
    }
    // Medalha retirada antes da entrega (spec 020).
    default: {
      const held = await db
        .selectFrom('userBadges')
        .select('badgeId')
        .where('userId', '=', input.userId)
        .where('badgeId', '=', targetId)
        .executeTakeFirst();
      return held !== undefined;
    }
  }
}

/** Uma aula de amostra não dá direito de receber os avisos do curso inteiro. */
export async function canReceiveTarget(db: Database, input: NotificationTarget): Promise<boolean> {
  if (
    input.type === 'forum.reply' ||
    input.type === 'forum.mention' ||
    input.type === 'forum.solution'
  ) {
    return (
      input.targetType === 'forum_topic' &&
      input.targetId !== null &&
      canReadForumTopic(db, input.userId, input.targetId)
    );
  }
  const community = await canReceiveCommunityTarget(db, input);
  if (community !== null) return community;
  if (input.type !== 'lesson.published') return true;
  if (input.targetId === null) return false;
  let courseId = input.targetId;
  if (input.targetType === 'lesson') {
    const lesson = await db
      .selectFrom('lessons')
      .innerJoin('modules', 'modules.id', 'lessons.moduleId')
      .select('modules.courseId')
      .where('lessons.id', '=', input.targetId)
      .executeTakeFirst();
    if (!lesson) return false;
    courseId = lesson.courseId;
  } else if (input.targetType !== 'course') {
    return false;
  }
  try {
    return (await canAccess(db, { id: input.userId }, { type: 'course', id: courseId })).allowed;
  } catch (error) {
    if (isDomainError(error) && error.code === 'not_found') return false;
    throw error;
  }
}
