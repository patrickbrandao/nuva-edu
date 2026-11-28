import type { ToolDescriptor } from '../catalog.ts';

// Ferramentas de eventos, novidades, operação e configuração (spec 027; specs 018, 025, 028 e
// 033). Capa de evento e de novidade só pelo `id` de imagem já enviada pelo painel. As de
// operação fixam o estado de falha da lista espelhada; `settings_get` e `settings_update`
// reúnem as operações de configuração por grupo, e nenhuma delas alcança segredo: integrações
// (pagamento, login social, SMTP) não têm ferramenta.

const EVENT = { type: 'event' } as const;
const ANNOUNCEMENT = { type: 'announcement' } as const;

export const OPERATIONS_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'events_list',
    title: 'Listar eventos',
    description:
      'Lista os eventos do calendário, com filtros por período (from, to) e curso e paginação por cursor (limit de 1 a 100).',
    operation: 'listEvents',
    kind: 'read',
  },
  {
    name: 'events_create',
    title: 'Criar evento',
    description:
      'Cria um evento: título, descrição em Markdown, tipo, início e fim em UTC, link da transmissão e público (all, active ou product, com products). repeatWeeks cria um por semana. A capa é o id de uma imagem já enviada pelo painel (coverImageId). Devolve a lista dos eventos criados em items.',
    operation: 'createEvent',
  },
  {
    name: 'events_update',
    title: 'Editar evento',
    description:
      'Altera um evento; envie só os campos que mudam. Mudança de horário ou de link avisa o público. recordingLessonId aponta a aula com a gravação.',
    operation: 'updateEvent',
    target: EVENT,
  },
  {
    name: 'announcements_list',
    title: 'Listar novidades',
    description:
      'Lista as novidades do mural, em qualquer situação (draft, scheduled, published, archived), com filtro por situação e paginação por cursor (limit de 1 a 100).',
    operation: 'listAnnouncements',
    kind: 'read',
  },
  {
    name: 'announcements_create',
    title: 'Criar novidade',
    description:
      'Cria uma novidade em rascunho: título, corpo em Markdown, público (all, active ou product, com products), link opcional, fixar (pinned) e avisar ao publicar (notify). A capa é o id de uma imagem já enviada pelo painel (coverImageId). Para publicar, use announcements_publish.',
    operation: 'createAnnouncement',
  },
  {
    name: 'announcements_update',
    title: 'Editar novidade',
    description:
      'Altera uma novidade; envie só os campos que mudam. notifyAgain true torna uma novidade publicada não lida de novo e reenvia o aviso.',
    operation: 'updateAnnouncement',
    target: ANNOUNCEMENT,
  },
  {
    name: 'announcements_publish',
    title: 'Publicar novidade',
    description:
      'Publica uma novidade na hora ou, com publishAt no futuro, agenda a publicação. O público é avisado se a novidade tem notify.',
    operation: 'publishAnnouncement',
    target: ANNOUNCEMENT,
  },
  {
    name: 'jobs_failed_list',
    title: 'Listar tarefas com falha',
    description:
      'Lista as tarefas em segundo plano que falharam em definitivo, com filtro por tipo (type) e paginação por cursor (limit de 1 a 100). Só o papel admin.',
    operation: 'listOpsJobs',
    // Spec 027: "`listOpsJobs`, só as tarefas com falha".
    fixed: { status: 'failed' },
    kind: 'read',
  },
  {
    name: 'webhooks_failed_list',
    title: 'Listar avisos de pagamento com falha',
    description:
      'Lista os avisos (webhooks) do provedor de pagamento cujo processamento falhou, com paginação por cursor (limit de 1 a 100). Só metadados: o corpo do aviso não é devolvido. Só o papel admin.',
    operation: 'listWebhookEvents',
    // Spec 027: "`listWebhookEvents`, só os avisos com falha".
    fixed: { status: 'failed' },
    kind: 'read',
  },
  {
    name: 'audit_search',
    title: 'Buscar na auditoria',
    description:
      'Busca no registro de auditoria por período (from, to), autor, ação (aceita prefixo com .*), alvo, origem, chave MCP e resultado, com paginação por cursor (limit de 1 a 100). A consulta fica registrada. Só o papel admin.',
    operation: 'listAuditEntries',
    kind: 'read',
  },
  {
    name: 'settings_get',
    title: 'Ver configurações da escola',
    description:
      'Devolve as configurações da escola em dois grupos: branding (nome, logotipo, cor e rodapé dos e-mails) e certificates (quem assina o certificado). Não devolve segredo nem integração. Só o papel admin.',
    operation: {
      mode: 'all',
      groups: { branding: 'getBranding', certificates: 'getCertificateSettings' },
    },
    kind: 'read',
  },
  {
    name: 'settings_update',
    title: 'Alterar configurações da escola',
    description:
      'Grava o grupo de configurações enviado. certificates: signerName e signerRole (quem assina o certificado), os dois sempre juntos; nulo limpa o campo. A identidade da escola (branding) só muda pelo painel. Só o papel admin.',
    operation: {
      mode: 'sent',
      // O grupo `branding` (`saveBranding`) fica fora até a operação permitir manter o
      // logotipo: ela exige `logoImageId`, e pela spec 027 o logotipo só muda pelo painel.
      groups: { certificates: 'saveCertificateSettings' },
      descriptions: { certificates: 'Quem assina o certificado: nome e cargo.' },
    },
  },
];
