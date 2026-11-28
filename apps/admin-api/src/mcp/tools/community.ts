import type { ToolDescriptor } from '../catalog.ts';

// Ferramentas de fórum, moderação e chamados (spec 027, domínios "Fórum", "Moderação" e
// "Chamados"; specs 017, 023 e 026). As especializações só restringem a operação espelhada:
// `forum_topic_close` e `forum_topic_pin` enviam um único campo de `moderateForumTopic`,
// `forum_post_hide` fixa a ação e o tipo do alvo de `createForumModerationAction`, e
// `tickets_set_status` envia só `status`. Nenhuma regra mora aqui.

const TOPIC = { type: 'forum_topic' } as const;
const TICKET = { type: 'ticket' } as const;

export const COMMUNITY_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'forum_topics_list',
    title: 'Listar tópicos do fórum',
    description:
      'Lista os tópicos do fórum para moderação, inclusive os ocultos, com filtros por categoria e situação, busca (q) e paginação por cursor (limit de 1 a 100).',
    operation: 'listForumTopicsForModeration',
    kind: 'read',
  },
  {
    name: 'forum_posts_list',
    title: 'Listar respostas de um tópico',
    description:
      'Lista as respostas de um tópico (id é o do tópico), inclusive as ocultas, com paginação por cursor (limit de 1 a 100).',
    operation: 'listForumPostsForModeration',
    kind: 'read',
    target: TOPIC,
  },
  {
    name: 'forum_topic_close',
    title: 'Fechar ou reabrir tópico',
    description:
      'Fecha um tópico para novas respostas (closed true) ou o reabre (closed false). O motivo (reason) vai para a auditoria.',
    operation: 'moderateForumTopic',
    // Spec 027: "`moderateForumTopic`, com o campo correspondente".
    body: ['closed', 'reason'],
    required: ['closed'],
    target: TOPIC,
  },
  {
    name: 'forum_topic_pin',
    title: 'Fixar ou desafixar tópico',
    description:
      'Fixa um tópico no topo da categoria (pinned true) ou o desafixa (pinned false). O motivo (reason) vai para a auditoria.',
    operation: 'moderateForumTopic',
    body: ['pinned', 'reason'],
    required: ['pinned'],
    target: TOPIC,
  },
  {
    name: 'forum_post_hide',
    title: 'Ocultar resposta do fórum',
    description:
      'Oculta uma resposta do fórum (targetId é o da resposta), com motivo obrigatório. As denúncias abertas sobre ela ficam resolvidas e o autor é avisado.',
    operation: 'createForumModerationAction',
    // Spec 027: "`createForumModerationAction`, com a ação de ocultar".
    fixed: { action: 'hide', targetType: 'forum_post' },
    body: ['targetId', 'reason'],
    target: { type: 'forum_post', argument: 'targetId' },
  },
  {
    name: 'forum_categories_create',
    title: 'Criar categoria do fórum',
    description:
      'Cria uma categoria geral do fórum: nome, descrição e público (all para qualquer aluno, active para quem tem acesso ativo a algum produto).',
    operation: 'createForumCategory',
  },
  {
    name: 'reports_list',
    title: 'Listar a fila de denúncias',
    description:
      'Lista a fila de moderação: os conteúdos denunciados, com o número de denunciantes, filtros por tipo do alvo, situação e motivo e paginação por cursor (limit de 1 a 100).',
    operation: 'listForumModerationQueue',
    kind: 'read',
  },
  {
    name: 'reports_resolve',
    title: 'Resolver denúncia',
    description:
      'Aplica uma ação de moderação ao conteúdo denunciado (targetType e targetId), com motivo obrigatório: dismiss descarta as denúncias, hide oculta, unhide volta a exibir, edit troca o texto (bodyMd) e close fecha o tópico. As denúncias abertas do alvo saem da fila.',
    operation: 'createForumModerationAction',
    target: { typeFrom: 'targetType', argument: 'targetId' },
  },
  {
    name: 'tickets_list',
    title: 'Listar chamados',
    description:
      'Lista os chamados de suporte, com filtros por situação, tipo, responsável e curso e paginação por cursor (limit de 1 a 100).',
    operation: 'listTickets',
    kind: 'read',
  },
  {
    name: 'tickets_get',
    title: 'Ver chamado',
    description:
      'Devolve um chamado com as mensagens, inclusive as notas internas da equipe, que o aluno não vê.',
    operation: 'getTicket',
    kind: 'read',
    target: TICKET,
  },
  {
    name: 'tickets_reply',
    title: 'Responder chamado',
    description:
      'Responde um chamado em Markdown (bodyMd); o aluno é avisado. Com internal true grava uma nota interna, invisível ao aluno e sem aviso.',
    operation: 'replyToTicket',
    target: TICKET,
  },
  {
    name: 'tickets_set_status',
    title: 'Mudar a situação de um chamado',
    description:
      'Muda a situação de um chamado: open (aguarda a equipe), pending (aguarda o aluno), resolved ou closed (não aceita mais respostas).',
    operation: 'updateTicket',
    // Spec 027: "`updateTicket` (só `status`)".
    body: ['status'],
    required: ['status'],
    target: TICKET,
  },
];
