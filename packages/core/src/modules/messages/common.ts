// Base das mensagens diretas (spec 021; ADR 0032): limites, erros, quem fala com quem e a
// conversa vista por um participante. Dono de `conversations`, `conversation_members` e
// `messages`: classroom-api (a admin-api só oculta mensagem, pela moderação).
//
// O corpo da mensagem é conteúdo privado: não entra em log, erro, auditoria nem evento. Nenhum
// erro daqui cita o texto, e as consultas não trazem o corpo que quem lê não pode ver.

import { type RawBuilder, type SqlBool, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, DomainError, notFound, rateLimited } from '../../errors/domain-error.ts';
import { type AudienceSource, audienceMember } from '../entitlements/audience.ts';
import { isStaffRole, type Role } from '../permissions/roles.ts';
import { isProfileUserId } from '../profiles/common.ts';

/** Tamanho máximo do corpo, em pontos de código (um emoji conta 1), como o contador da tela. */
export const DM_BODY_MAX_LENGTH = 5000;
/** Mensagens por página do histórico (RNF-03). */
export const DM_HISTORY_PAGE_SIZE = 50;
/** Minutos em que o autor ainda apaga a própria mensagem. */
export const DM_DELETE_WINDOW_MINUTES = 15;
/** Intervalo mínimo entre duas notificações `dm.received` da mesma conversa. */
export const DM_NOTIFY_INTERVAL_MINUTES = 15;
/** Minutos sem atividade até o destinatário contar como desconectado (presença da spec 019). */
export const DM_OFFLINE_MINUTES = 2;
/** Tamanho da prévia na lista de conversas, em pontos de código. */
export const DM_PREVIEW_MAX_LENGTH = 140;
/** `targetType` da notificação `dm.received`; o `targetId` é a conversa. */
export const DM_NOTIFICATION_TARGET_TYPE = 'conversation';

/** `403 dm_requires_access`: aluno sem acesso ativo, fora de conversa iniciada pela equipe. */
export function dmRequiresAccess(): DomainError {
  return new DomainError({
    code: 'dm_requires_access',
    status: 403,
    title: 'Mensagens exigem acesso ativo',
    detail:
      'As mensagens diretas são para quem tem acesso ativo a um curso. Para falar com a escola, abra um chamado.',
  });
}

/**
 * `403 dm_unavailable`: a mesma resposta para bloqueio (em qualquer sentido), destinatário que
 * não aceita mensagens e destinatário indisponível (removido, suspenso ou sem acesso ativo).
 */
export function dmUnavailable(): DomainError {
  return new DomainError({
    code: 'dm_unavailable',
    status: 403,
    title: 'Mensagens indisponíveis',
    detail: 'Não é possível enviar mensagens para este membro.',
  });
}

/** `403 dm_suspended`: o próprio remetente está suspenso (`posting`). */
export function dmSuspended(): DomainError {
  return new DomainError({
    code: 'dm_suspended',
    status: 403,
    title: 'Envio suspenso',
    detail: 'Sua conta está suspensa para publicar e enviar mensagens.',
  });
}

/** `422 dm_self`: conversa consigo mesmo. */
export function dmSelf(): DomainError {
  return businessRule('dm_self', 'Não é possível conversar consigo mesmo.');
}

/** `422 dm_delete_window_expired`: passou o prazo de 15 minutos para apagar. */
export function dmDeleteWindowExpired(): DomainError {
  return businessRule(
    'dm_delete_window_expired',
    `A mensagem só pode ser apagada em até ${DM_DELETE_WINDOW_MINUTES} minutos.`,
  );
}

/** `429 rate_limited` com `retryAfterSeconds` (a rota devolve o `Retry-After`). */
export function dmRateLimited(retryAfterSeconds: number, detail: string): DomainError {
  return rateLimited(Math.max(1, Math.ceil(retryAfterSeconds)), detail);
}

const ACTIVE_AUDIENCE: AudienceSource = {
  audience: sql<string>`'active'::text`,
  productsTable: 'event_products',
  ownerColumn: 'event_id',
  ownerId: sql<string>`NULL::uuid`,
};

/**
 * "Acesso ativo": a decisão do público `active` de eventos e novidades
 * (`entitlements/audience.ts`), ao menos um direito vigente a produto não `open`.
 */
export function dmActiveAccess(userId: RawBuilder<string>): RawBuilder<SqlBool> {
  return audienceMember(ACTIVE_AUDIENCE, userId);
}

/** Há bloqueio entre os dois, em qualquer sentido. */
export function dmBlockBetween(a: RawBuilder<string>, b: RawBuilder<string>): RawBuilder<SqlBool> {
  return sql<SqlBool>`EXISTS (
    SELECT 1 FROM user_blocks ub
     WHERE (ub.blocker_id = ${a} AND ub.blocked_id = ${b})
        OR (ub.blocker_id = ${b} AND ub.blocked_id = ${a}))`;
}

/** Um dos dois lados de uma conversa, com o que a regra de envio precisa. */
export interface DmParty {
  id: string;
  role: Role;
  staff: boolean;
  name: string;
  handle: string | null;
  deleted: boolean;
  suspendedKind: string | null;
  acceptsDm: boolean;
  activeAccess: boolean;
}

interface DmPartyRow {
  id: string;
  role: string;
  name: string;
  handle: string | null;
  deletedAt: Date | null;
  suspendedKind: string | null;
  acceptsDm: boolean | null;
  activeAccess: boolean;
}

/** Carrega os dois lados numa consulta; `undefined` para quem não existe. */
export async function loadDmParties(
  db: Database,
  ids: readonly string[],
): Promise<Map<string, DmParty>> {
  const valid = ids.filter(isProfileUserId);
  if (valid.length === 0) return new Map();
  const result = await sql<DmPartyRow>`
    SELECT u.id, u.role, u.name, p.handle, u.deleted_at, u.suspended_kind, p.accepts_dm,
           ${dmActiveAccess(sql.ref('u.id'))} AS active_access
      FROM users u LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id IN (${sql.join(valid.map((id) => sql`${id}::uuid`))})`.execute(db);
  return new Map(
    result.rows.map((row) => {
      const role = row.role as Role;
      return [
        row.id,
        {
          id: row.id,
          role,
          staff: isStaffRole(role),
          name: row.name,
          handle: row.handle,
          deleted: row.deletedAt !== null,
          suspendedKind: row.suspendedKind,
          acceptsDm: row.acceptsDm ?? true,
          activeAccess: Boolean(row.activeAccess),
        },
      ];
    }),
  );
}

/** Por que o remetente não pode enviar; `null` quando pode. */
export type DmSendBlock = 'suspended' | 'requires_access' | 'unavailable';

export interface DmSendContext {
  /** Bloqueio entre os dois, em qualquer sentido. */
  blocked: boolean;
  /** A conversa já existe e foi iniciada pelo outro lado. */
  startedByPeer: boolean;
}

/**
 * A tabela "Quem fala com quem" da spec 021, uma única vez; serve para iniciar e para enviar.
 *
 * - Suspenso (`posting`) não envia.
 * - Aluno sem acesso ativo só responde em conversa iniciada por alguém da equipe.
 * - Destinatário removido ou com suspensão `full`: somente leitura.
 * - A equipe escreve para qualquer usuário; bloqueio não alcança a equipe, em nenhum sentido.
 * - Entre alunos: sem bloqueio nos dois sentidos, destinatário aceita mensagens e tem acesso
 *   ativo. Quem desligou "aceito mensagens de alunos" não recebe de aluno, salvo a resposta à
 *   conversa que ele mesmo, sendo da equipe, iniciou.
 */
export function dmSendBlock(
  sender: DmParty,
  peer: DmParty | undefined,
  context: DmSendContext,
): DmSendBlock | null {
  if (sender.suspendedKind !== null) return 'suspended';
  const invited = context.startedByPeer && peer?.staff === true;
  if (!sender.staff && !sender.activeAccess && !invited) return 'requires_access';
  if (!peer || peer.deleted || peer.suspendedKind === 'full') return 'unavailable';
  if (sender.staff) return null;
  if (context.blocked && !peer.staff) return 'unavailable';
  if (invited) return null;
  if (!peer.acceptsDm) return 'unavailable';
  if (!peer.staff && !peer.activeAccess) return 'unavailable';
  return null;
}

export function dmSendError(block: DmSendBlock): DomainError {
  if (block === 'suspended') return dmSuspended();
  return block === 'requires_access' ? dmRequiresAccess() : dmUnavailable();
}

/** A conversa e o lugar de quem olha nela. */
export interface DmConversationRef {
  id: string;
  peerId: string;
  startedBy: string;
  muted: boolean;
  archivedAt: Date | null;
}

/**
 * A conversa, só para participante. Identificador fora do formato, conversa inexistente e
 * conversa de terceiros dão o mesmo `404`.
 */
export async function requireDmConversation(
  db: Database,
  viewerId: string,
  conversationId: unknown,
): Promise<DmConversationRef> {
  if (!isProfileUserId(conversationId)) throw notFound();
  const result = await sql<DmConversationRef>`
    SELECT c.id, c.started_by, m.muted, m.archived_at,
           CASE WHEN c.user_a_id = ${viewerId}::uuid THEN c.user_b_id ELSE c.user_a_id END
             AS peer_id
      FROM conversations c
      JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ${viewerId}::uuid
     WHERE c.id = ${conversationId}::uuid`.execute(db);
  const row = result.rows[0];
  if (!row) throw notFound();
  return row;
}

/** Conta como a tela conta: por ponto de código. */
export function countDmCharacters(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** Prévia de uma linha: espaços e quebras viram um espaço, corte em pontos de código. */
export function dmPreview(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  const points = Array.from(flat);
  return points.length <= DM_PREVIEW_MAX_LENGTH
    ? flat
    : `${points.slice(0, DM_PREVIEW_MAX_LENGTH - 1).join('')}…`;
}
