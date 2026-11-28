// Mensagens (spec 021; ADR 0032): histórico, envio, leitura e exclusão pelo autor. Escritas da
// classroom-api. Cada escrita publica o evento SSE na própria transação, só com identificadores.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound, validationFailed } from '../../errors/domain-error.ts';
import { notify } from '../notifications/central/notify.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  isProfileUserId,
  loadProfileViewer,
  type ProfilePage,
  timestampCursorColumn,
} from '../profiles/common.ts';
import { getDmLimits } from '../settings/community.ts';
import { publishUserEvent } from '../stream/user-events.ts';
import {
  countDmCharacters,
  DM_BODY_MAX_LENGTH,
  DM_DELETE_WINDOW_MINUTES,
  DM_HISTORY_PAGE_SIZE,
  DM_NOTIFICATION_TARGET_TYPE,
  DM_NOTIFY_INTERVAL_MINUTES,
  DM_OFFLINE_MINUTES,
  dmBlockBetween,
  dmDeleteWindowExpired,
  dmSendBlock,
  dmSendError,
  loadDmParties,
  requireDmConversation,
} from './common.ts';
import { countDmUnread } from './conversations.ts';
import { assertDmNewConversationAllowed, assertDmRateAllowed, lockDmSender } from './limits.ts';

/**
 * `sent`: enviada; `read`: lida pelo destinatário; `deleted`: apagada pelo autor; `hidden`:
 * ocultada pela moderação.
 */
export type DirectMessageState = 'sent' | 'read' | 'deleted' | 'hidden';

/** Uma mensagem, vista por um participante. */
export interface DirectMessage {
  id: string;
  conversationId: string;
  senderId: string;
  /** A mensagem é de quem olha. */
  mine: boolean;
  /**
   * Texto simples (a tela escapa). Nulo quando apagada, e quando ocultada pela moderação para
   * quem a recebeu; o autor continua vendo o próprio texto, com `state: 'hidden'`.
   */
  body: string | null;
  state: DirectMessageState;
  createdAt: Date;
  readAt: Date | null;
  /** O autor ainda pode apagar (até 15 minutos do envio). */
  canDelete: boolean;
}

interface MessageRow {
  id: string;
  conversationId: string;
  senderId: string;
  body: string | null;
  createdAt: Date;
  readAt: Date | null;
  deleted: boolean;
  hidden: boolean;
  deletable: boolean;
  cursorAt: string;
}

/** Colunas da mensagem para quem olha; o corpo que ele não pode ver não sai do banco. */
function messageColumns(viewerId: string) {
  return sql`
    x.id, x.conversation_id, x.sender_id, x.created_at, x.read_at,
    x.deleted_at IS NOT NULL AS deleted, x.hidden_at IS NOT NULL AS hidden,
    CASE WHEN x.deleted_at IS NOT NULL
           OR (x.hidden_at IS NOT NULL AND x.sender_id <> ${viewerId}::uuid)
         THEN NULL ELSE x.body END AS body,
    (x.sender_id = ${viewerId}::uuid AND x.deleted_at IS NULL
     AND x.created_at > clock_timestamp()
         - make_interval(mins => ${sql.lit(DM_DELETE_WINDOW_MINUTES)})) AS deletable,
    ${timestampCursorColumn(sql.ref('x.created_at'))} AS cursor_at`;
}

function toMessage(row: MessageRow, viewerId: string): DirectMessage {
  let state: DirectMessageState = row.readAt === null ? 'sent' : 'read';
  if (row.hidden) state = 'hidden';
  if (row.deleted) state = 'deleted';
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    mine: row.senderId === viewerId,
    body: row.body,
    state,
    createdAt: row.createdAt,
    readAt: row.readAt,
    canDelete: row.deletable,
  };
}

async function readMessage(db: Database, viewerId: string, messageId: string) {
  const result = await sql<MessageRow>`
    SELECT ${messageColumns(viewerId)} FROM messages x WHERE x.id = ${messageId}::uuid`.execute(db);
  return toMessage(result.rows[0] as MessageRow, viewerId);
}

export interface DmHistoryInput {
  /** De 1 a 50; padrão 50. */
  limit?: unknown;
  cursor?: unknown;
}

/**
 * `GET /conversations/{id}/messages`: o histórico, da mensagem mais nova à mais antiga, 50 por
 * página, por cursor. Conversa de terceiros ou inexistente: `404`. Ler o histórico não marca a
 * leitura (`markDmConversationRead`).
 */
export async function listDmMessages(
  db: Database,
  viewerId: string,
  conversationId: unknown,
  input: DmHistoryInput = {},
): Promise<ProfilePage<DirectMessage>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const conversation = await requireDmConversation(db, viewer.id, conversationId);
  const limit = input.limit ?? DM_HISTORY_PAGE_SIZE;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > DM_HISTORY_PAGE_SIZE
  ) {
    throw validationFailed([
      { path: 'query.limit', message: `Use de 1 a ${DM_HISTORY_PAGE_SIZE}.` },
    ]);
  }
  const scope = `dm:messages:${conversation.id}`;
  let after = sql`TRUE`;
  if (input.cursor !== undefined) {
    const [at, id] = decodeProfileCursor(input.cursor, scope, 2);
    after = sql`(x.created_at, x.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const result = await sql<MessageRow>`
    SELECT ${messageColumns(viewer.id)}
      FROM messages x
     WHERE x.conversation_id = ${conversation.id}::uuid AND ${after}
     ORDER BY x.created_at DESC, x.id DESC
     LIMIT ${limit + 1}`.execute(db);
  const page = result.rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => toMessage(row, viewer.id)),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor(scope, [last.cursorAt, last.id])
        : null,
  };
}

/** Confere o corpo sem nunca citá-lo no erro. */
function readDmBody(body: unknown): string {
  const invalid = (message: string) => validationFailed([{ path: 'body.body', message }]);
  if (typeof body !== 'string') throw invalid('Informe o texto da mensagem.');
  if (body.includes('\u0000')) throw invalid('O texto tem um caractere inválido.');
  if (!/\S/u.test(body)) throw invalid('A mensagem não pode ser vazia.');
  if (countDmCharacters(body) > DM_BODY_MAX_LENGTH) {
    throw invalid(`A mensagem tem no máximo ${DM_BODY_MAX_LENGTH} caracteres.`);
  }
  return body;
}

export interface SendDirectMessageInput {
  /** Texto simples, de 1 a 5.000 caracteres (pontos de código), com ao menos um não-espaço. */
  body: unknown;
}

/**
 * `POST /conversations/{id}/messages`: envia. Na mesma transação grava a mensagem, atualiza
 * `last_message_at`, desarquiva a conversa para os dois, publica `dm.message.created` para o
 * destinatário e para o remetente (as outras abas dele) e, se o destinatário está desconectado
 * (`last_seen_at` há mais de 2 minutos), enfileira a notificação `dm.received`: no máximo uma
 * por conversa a cada 15 minutos, nunca em conversa silenciada.
 *
 * Erros: `404` conversa de terceiros; `400 validation_failed` (`body.body`); `403 dm_suspended`;
 * `403 dm_requires_access`; `403 dm_unavailable`; `429 rate_limited` com `retryAfterSeconds`
 * (mensagens por minuto, ou conversas novas por dia para quem não é da equipe).
 */
export async function sendDirectMessage(
  db: Database,
  senderId: string,
  conversationId: unknown,
  input: SendDirectMessageInput,
): Promise<DirectMessage> {
  const viewer = await loadProfileViewer(db, senderId);
  const body = readDmBody(input?.body);
  return db.transaction().execute(async (trx) => {
    const conversation = await requireDmConversation(trx, viewer.id, conversationId);
    await lockDmSender(trx, viewer.id);

    const parties = await loadDmParties(trx, [viewer.id, conversation.peerId]);
    const sender = parties.get(viewer.id);
    if (!sender) throw notFound();
    const state = await sql<{ blocked: boolean; first: boolean }>`
      SELECT ${dmBlockBetween(sql`${viewer.id}::uuid`, sql`${conversation.peerId}::uuid`)}
               AS blocked,
             NOT EXISTS (SELECT 1 FROM messages x
                          WHERE x.conversation_id = ${conversation.id}::uuid
                            AND x.sender_id = ${viewer.id}::uuid) AS first`.execute(trx);
    const block = dmSendBlock(sender, parties.get(conversation.peerId), {
      blocked: Boolean(state.rows[0]?.blocked),
      startedByPeer: conversation.startedBy === conversation.peerId,
    });
    if (block !== null) throw dmSendError(block);

    const limits = await getDmLimits(trx);
    await assertDmRateAllowed(trx, viewer.id, limits);
    if (!sender.staff && state.rows[0]?.first) {
      await assertDmNewConversationAllowed(trx, viewer.id, limits);
    }

    // `clock_timestamp()`: a hora da gravação, não a do início da transação (que pode ter
    // esperado a trava do remetente); mantém a ordem do histórico e a janela dos limites.
    const inserted = await sql<{ id: string }>`
      INSERT INTO messages (conversation_id, sender_id, body, created_at)
      VALUES (${conversation.id}::uuid, ${viewer.id}::uuid, ${body}, clock_timestamp())
      RETURNING id`.execute(trx);
    const messageId = (inserted.rows[0] as { id: string }).id;
    await sql`
      UPDATE conversations c
         SET last_message_at = greatest(c.last_message_at, x.created_at)
        FROM messages x
       WHERE c.id = ${conversation.id}::uuid AND x.id = ${messageId}::uuid`.execute(trx);
    await sql`
      UPDATE conversation_members SET archived_at = NULL
       WHERE conversation_id = ${conversation.id}::uuid AND archived_at IS NOT NULL`.execute(trx);

    const data = { conversationId: conversation.id, messageId };
    await publishUserEvent(trx, { userId: conversation.peerId, kind: 'dm.message.created', data });
    await publishUserEvent(trx, { userId: viewer.id, kind: 'dm.message.created', data });

    await notifyDmReceived(trx, conversation.id, conversation.peerId, {
      id: viewer.id,
      name: sender.name,
      handle: sender.handle,
    });
    return readMessage(trx, viewer.id, messageId);
  });
}

/**
 * Notificação `dm.received` (spec 024, grupo `messages`): só para destinatário desconectado, em
 * conversa não silenciada, e no máximo uma por conversa a cada 15 minutos. O `data` leva quem
 * enviou, nunca o texto.
 */
async function notifyDmReceived(
  trx: Database,
  conversationId: string,
  recipientId: string,
  sender: { id: string; name: string; handle: string | null },
): Promise<void> {
  const due = await sql<{ due: boolean }>`
    SELECT (NOT m.muted
            AND (m.last_notified_at IS NULL OR m.last_notified_at <= clock_timestamp()
                 - make_interval(mins => ${sql.lit(DM_NOTIFY_INTERVAL_MINUTES)}))
            AND NOT EXISTS (
              SELECT 1 FROM profiles p
               WHERE p.user_id = m.user_id
                 AND p.last_seen_at > clock_timestamp()
                     - make_interval(mins => ${sql.lit(DM_OFFLINE_MINUTES)}))) AS due
      FROM conversation_members m
     WHERE m.conversation_id = ${conversationId}::uuid AND m.user_id = ${recipientId}::uuid
       FOR UPDATE OF m`.execute(trx);
  if (!due.rows[0]?.due) return;
  const result = await notify(trx, 'dm.received', recipientId, {
    actorId: sender.id,
    targetType: DM_NOTIFICATION_TARGET_TYPE,
    targetId: conversationId,
    data: { senderName: sender.name, senderHandle: sender.handle },
  });
  if (result.queued.length === 0) return;
  await sql`
    UPDATE conversation_members SET last_notified_at = clock_timestamp()
     WHERE conversation_id = ${conversationId}::uuid AND user_id = ${recipientId}::uuid`.execute(
    trx,
  );
}

/** O que mudou ao abrir a conversa. */
export interface DmReadResult {
  conversationId: string;
  /** Mensagens marcadas agora. */
  marked: number;
  /** A mais recente das marcadas; nulo se não havia não lidas. */
  lastReadMessageId: string | null;
  /** O contador do menu depois da leitura. */
  unreadCount: number;
}

/**
 * `POST /conversations/{id}/read`: quem abre a conversa marca como lidas as mensagens do outro.
 * Havendo alguma, publica na mesma transação um `dm.message.read` ao remetente, com a mais
 * recente das marcadas (a confirmação de leitura cobre as anteriores). Idempotente; conversa de
 * terceiros: `404`.
 */
export async function markDmConversationRead(
  db: Database,
  viewerId: string,
  conversationId: unknown,
): Promise<DmReadResult> {
  const viewer = await loadProfileViewer(db, viewerId);
  return db.transaction().execute(async (trx) => {
    const conversation = await requireDmConversation(trx, viewer.id, conversationId);
    // `greatest`: a leitura nunca fica antes do envio (CHECK messages_read_after_created).
    const marked = await sql<{ id: string }>`
      WITH done AS (
        UPDATE messages x SET read_at = greatest(clock_timestamp(), x.created_at)
         WHERE x.conversation_id = ${conversation.id}::uuid
           AND x.sender_id <> ${viewer.id}::uuid AND x.read_at IS NULL
        RETURNING x.id, x.created_at)
      SELECT id FROM done ORDER BY created_at DESC, id DESC`.execute(trx);
    await sql`
      UPDATE conversation_members SET last_read_at = clock_timestamp()
       WHERE conversation_id = ${conversation.id}::uuid AND user_id = ${viewer.id}::uuid`.execute(
      trx,
    );
    const lastReadMessageId = marked.rows[0]?.id ?? null;
    if (lastReadMessageId !== null) {
      await publishUserEvent(trx, {
        userId: conversation.peerId,
        kind: 'dm.message.read',
        data: { conversationId: conversation.id, messageId: lastReadMessageId },
      });
    }
    return {
      conversationId: conversation.id,
      marked: marked.rows.length,
      lastReadMessageId,
      unreadCount: await countDmUnread(trx, viewer.id),
    };
  });
}

/**
 * `DELETE /messages/{id}`: o autor apaga a própria mensagem em até 15 minutos; ela vira
 * "mensagem apagada" para os dois e nenhuma leitura devolve mais o texto. Publica
 * `dm.message.deleted` aos dois na mesma transação. Idempotente para mensagem já apagada.
 * `404` para mensagem inexistente, de conversa de terceiros ou do outro participante;
 * `422 dm_delete_window_expired` fora do prazo.
 */
export async function deleteDirectMessage(
  db: Database,
  viewerId: string,
  messageId: unknown,
): Promise<DirectMessage> {
  const viewer = await loadProfileViewer(db, viewerId);
  if (!isProfileUserId(messageId)) throw notFound();
  return db.transaction().execute(async (trx) => {
    const found = await sql<{
      conversationId: string;
      peerId: string;
      deleted: boolean;
      expired: boolean;
    }>`
      SELECT x.conversation_id, x.deleted_at IS NOT NULL AS deleted,
             x.created_at <= clock_timestamp()
               - make_interval(mins => ${sql.lit(DM_DELETE_WINDOW_MINUTES)}) AS expired,
             CASE WHEN c.user_a_id = x.sender_id THEN c.user_b_id ELSE c.user_a_id END AS peer_id
        FROM messages x JOIN conversations c ON c.id = x.conversation_id
       WHERE x.id = ${messageId}::uuid AND x.sender_id = ${viewer.id}::uuid
         FOR UPDATE OF x`.execute(trx);
    const row = found.rows[0];
    if (!row) throw notFound();
    if (!row.deleted) {
      if (row.expired) throw dmDeleteWindowExpired();
      await sql`
        UPDATE messages SET deleted_at = greatest(clock_timestamp(), created_at)
         WHERE id = ${messageId}::uuid`.execute(trx);
      const data = { conversationId: row.conversationId, messageId: messageId.toLowerCase() };
      await publishUserEvent(trx, { userId: row.peerId, kind: 'dm.message.deleted', data });
      await publishUserEvent(trx, { userId: viewer.id, kind: 'dm.message.deleted', data });
    }
    return readMessage(trx, viewer.id, messageId);
  });
}
