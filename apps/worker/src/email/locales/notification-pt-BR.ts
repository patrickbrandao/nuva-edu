import type { NotificationType } from '@nuva-edu/core';

export const notificationSubjects = {
  'order.approved': 'Pagamento confirmado',
  'order.refunded': 'Pedido reembolsado',
  'subscription.renewed': 'Assinatura renovada',
  'subscription.payment_failed': 'Pagamento da assinatura recusado',
  'subscription.canceled': 'Assinatura cancelada',
  'subscription.expired': 'Acesso por assinatura encerrado',
  'access.revoked': 'Alteração no seu acesso',
  'lesson.published': 'Nova aula publicada',
  'course.published': 'Novo curso publicado',
  'forum.reply': 'Nova resposta no fórum',
  'forum.mention': 'Você recebeu uma menção',
  'forum.solution': 'Uma resposta foi marcada como solução',
  'dm.received': 'Nova mensagem direta',
  'follow.created': 'Novo seguidor',
  'case.liked': 'Curtiram seu case',
  'case.commented': 'Novo comentário no seu case',
  'badge.awarded': 'Você ganhou uma medalha',
  'level.up': 'Você subiu de nível',
  'event.created': 'Novo evento da escola',
  'event.reminder': 'Lembrete de evento',
  'event.canceled': 'Evento cancelado',
  'ticket.reply': 'Resposta ao seu chamado',
  'ticket.status_changed': 'Seu chamado mudou de status',
  'announcement.published': 'Novidade da escola',
  'moderation.content_hidden': 'Publicação ocultada pela moderação',
  'moderation.warning': 'Você recebeu um aviso da moderação',
  'ticket.opened': 'Novo chamado de suporte',
  'ticket.user_reply': 'Nova resposta do aluno no chamado',
  'report.created': 'Nova denúncia para moderar',
  'ops.job_failed': 'Tarefa em segundo plano precisa de atenção',
} satisfies Partial<Record<NotificationType, string>>;

export type NotificationTemplateType = keyof typeof notificationSubjects;

/** Conteúdo próprio de um aviso: assunto (se muda), parágrafo e botão para o alvo no classroom. */
export interface NotificationModel {
  subject?: string;
  text: string;
  action: { label: string; path: string } | null;
}

type ModelInput = { data: Record<string, unknown>; targetId: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Segmento de rota: o valor vem de `data`, então nunca entra cru no endereço. */
function path(prefix: string, segment: unknown, label: string): NotificationModel['action'] {
  const value = text(segment);
  return value === null ? null : { label, path: `${prefix}/${encodeURIComponent(value)}` };
}

/**
 * Modelos dos grupos `messages` e `community` (spec 024). Devolvem `null` quando falta o dado
 * do texto: o e-mail sai então só com o assunto e o link da central. `dm.received` nunca leva o
 * corpo da mensagem (spec 021): só o nome de quem enviou.
 */
export const notificationModels = {
  'dm.received': ({ data, targetId }) => {
    const sender = text(data.senderName);
    if (sender === null) return null;
    return {
      text: `${sender} enviou uma mensagem direta para você.`,
      action:
        targetId !== null && UUID.test(targetId)
          ? { label: 'Abrir a conversa', path: `/mensagens/${targetId}` }
          : { label: 'Abrir minhas mensagens', path: '/mensagens' },
    };
  },
  'follow.created': ({ data }) => {
    const follower = text(data.followerName);
    if (follower === null) return null;
    return {
      text: `${follower} começou a seguir você.`,
      action: path('/membros', data.followerHandle, 'Ver o perfil'),
    };
  },
  'case.liked': ({ data }) => {
    const actor = text(data.actorName);
    const title = text(data.caseTitle);
    if (actor === null || title === null) return null;
    const others = typeof data.count === 'number' && data.count > 1 ? data.count - 1 : 0;
    const who =
      others === 0
        ? `${actor} curtiu`
        : others === 1
          ? `${actor} e mais 1 pessoa curtiram`
          : `${actor} e mais ${others} pessoas curtiram`;
    return {
      text: `${who} o seu case "${title}".`,
      action: path('/cases', data.caseSlug, 'Ver o case'),
    };
  },
  'case.commented': ({ data }) => {
    const actor = text(data.actorName);
    const title = text(data.caseTitle);
    if (actor === null || title === null) return null;
    const action = path('/cases', data.caseSlug, 'Ver o comentário');
    return data.reply === true
      ? {
          subject: 'Responderam ao seu comentário',
          text: `${actor} respondeu ao seu comentário no case "${title}".`,
          action,
        }
      : { text: `${actor} comentou no seu case "${title}".`, action };
  },
  'badge.awarded': ({ data }) => {
    const badge = text(data.badgeName);
    if (badge === null) return null;
    return { text: `Você ganhou a medalha "${badge}".`, action: null };
  },
  'level.up': ({ data }) => {
    const level = text(data.levelName);
    if (level === null) return null;
    const position = typeof data.levelPosition === 'number' ? `${data.levelPosition}: ` : '';
    return {
      text: `Você chegou ao nível ${position}${level}.`,
      action: { label: 'Ver o ranking', path: '/ranking' },
    };
  },
} satisfies Partial<
  Record<NotificationTemplateType, (input: ModelInput) => NotificationModel | null>
>;

export const notificationCopy = {
  open: 'Abrir minhas notificações',
  unsubscribe: 'Desativar e-mails deste grupo',
  inSchool: (subject: string, school: string) => `${subject} · ${school}`,
};
