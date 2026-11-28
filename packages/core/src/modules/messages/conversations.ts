// Conversas (spec 021): abrir por handle, listar, contador de não lidas, silenciar, arquivar e
// a busca de destinatário. Leituras e escritas da classroom-api.

import { type RawBuilder, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { type FieldError, notFound, validationFailed } from '../../errors/domain-error.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  loadProfileViewer,
  MEMBER_EXISTS,
  PRESENCE_COLUMNS,
  type ProfileBadge,
  type ProfilePage,
  type ProfilePresence,
  type ProfileViewer,
  profileBadge,
  readProfilePageLimit,
  timestampCursorColumn,
  toPresence,
} from '../profiles/common.ts';
import { PROFILE_HANDLE_PATTERN } from '../profiles/handle.ts';
import { getDmLimits } from '../settings/community.ts';
import {
  type DmSendBlock,
  dmActiveAccess,
  dmBlockBetween,
  dmPreview,
  dmSelf,
  dmSendBlock,
  dmSendError,
  loadDmParties,
  requireDmConversation,
} from './common.ts';
import { assertDmNewConversationAllowed } from './limits.ts';

/** O outro participante da conversa. */
export interface DmPeer {
  userId: string;
  /** Nulo para conta removida. */
  handle: string | null;
  /** "Usuário removido" para conta removida. */
  name: string;
  avatarUrl: string | null;
  badge: ProfileBadge;
  /** Conta removida: a conversa fica somente leitura. */
  removed: boolean;
  /** Presença lida do banco (ADR 0032: não há evento); a tela renova a cada 60 s. */
  presence: ProfilePresence | null;
}

/** Uma conversa na lista de quem olha. */
export interface DmConversation {
  id: string;
  peer: DmPeer;
  /** Trecho da última mensagem; nulo sem mensagem, ou quando apagada ou ocultada para quem lê. */
  preview: string | null;
  /** Por que não há trecho a mostrar. */
  previewState: 'deleted' | 'hidden' | null;
  /** A última mensagem é de quem olha; nulo sem mensagem. */
  previewMine: boolean | null;
  lastMessageAt: Date | null;
  /** Mensagens do outro ainda não lidas. */
  unread: number;
  muted: boolean;
  archived: boolean;
  startedByMe: boolean;
}

/** A conversa aberta, com a decisão de envio de agora. */
export interface DmConversationDetail extends DmConversation {
  canSend: boolean;
  /** Motivo de não poder enviar; `unavailable` não distingue bloqueio, recusa ou indisponível. */
  sendBlock: DmSendBlock | null;
}

interface ConversationRow {
  id: string;
  startedBy: string;
  lastMessageAt: Date | null;
  muted: boolean;
  archivedAt: Date | null;
  peerId: string;
  peerName: string;
  peerRole: string;
  peerDeletedAt: Date | null;
  peerHandle: string | null;
  peerAvatarImageId: string | null;
  peerBlockedMe: boolean;
  seenAt: Date | null;
  online: boolean;
  lastSenderId: string | null;
  lastBody: string | null;
  lastDeleted: boolean | null;
  lastHidden: boolean | null;
  unread: number;
  cursorAt: string | null;
}

async function conversationRows(
  db: Database,
  viewer: ProfileViewer,
  condition: RawBuilder<unknown>,
  limit: number,
): Promise<ConversationRow[]> {
  const me = sql`${viewer.id}::uuid`;
  const result = await sql<ConversationRow>`
    SELECT c.id, c.started_by, c.last_message_at, m.muted, m.archived_at,
           u.id AS peer_id, u.name AS peer_name, u.role AS peer_role,
           u.deleted_at AS peer_deleted_at, p.handle AS peer_handle,
           p.avatar_image_id AS peer_avatar_image_id,
           EXISTS (SELECT 1 FROM user_blocks pb
                    WHERE pb.blocker_id = u.id AND pb.blocked_id = ${me}) AS peer_blocked_me,
           ${PRESENCE_COLUMNS},
           lm.sender_id AS last_sender_id, lm.body AS last_body,
           lm.deleted AS last_deleted, lm.hidden AS last_hidden,
           (SELECT count(*)::int FROM messages x
             WHERE x.conversation_id = c.id AND x.sender_id <> ${me}
               AND x.read_at IS NULL AND x.deleted_at IS NULL) AS unread,
           ${timestampCursorColumn(sql.ref('c.last_message_at'))} AS cursor_at
      FROM conversation_members m
      JOIN conversations c ON c.id = m.conversation_id
      JOIN users u
        ON u.id = CASE WHEN c.user_a_id = ${me} THEN c.user_b_id ELSE c.user_a_id END
      LEFT JOIN profiles p ON p.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT x.sender_id, x.deleted_at IS NOT NULL AS deleted, x.hidden_at IS NOT NULL AS hidden,
               -- O corpo que quem lê não pode ver nem sai do banco.
               CASE WHEN x.deleted_at IS NOT NULL
                      OR (x.hidden_at IS NOT NULL AND x.sender_id <> ${me})
                    THEN NULL ELSE left(x.body, 600) END AS body
          FROM messages x
         WHERE x.conversation_id = c.id
         ORDER BY x.created_at DESC, x.id DESC
         LIMIT 1) lm ON TRUE
     WHERE m.user_id = ${me} AND ${condition}
     ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
     LIMIT ${limit}`.execute(db);
  return result.rows;
}

function toConversation(row: ConversationRow, viewer: ProfileViewer): DmConversation {
  const removed = row.peerDeletedAt !== null;
  const hasMessage = row.lastSenderId !== null;
  const mine = hasMessage ? row.lastSenderId === viewer.id : null;
  let previewState: DmConversation['previewState'] = null;
  if (row.lastDeleted) previewState = 'deleted';
  else if (row.lastHidden && mine === false) previewState = 'hidden';
  return {
    id: row.id,
    peer: {
      userId: row.peerId,
      handle: removed ? null : row.peerHandle,
      name: removed ? 'Usuário removido' : row.peerName,
      avatarUrl: removed ? null : avatarUrlFor(row.peerAvatarImageId),
      badge: profileBadge(row.peerRole),
      removed,
      // Quem bloqueou quem olha não mostra presença (como no diretório); a equipe sempre vê.
      presence: removed || (row.peerBlockedMe && !viewer.staff) ? null : toPresence(row),
    },
    preview: row.lastBody === null ? null : dmPreview(row.lastBody),
    previewState,
    previewMine: mine,
    lastMessageAt: row.lastMessageAt,
    unread: row.unread,
    muted: row.muted,
    archived: row.archivedAt !== null,
    startedByMe: row.startedBy === viewer.id,
  };
}

async function conversationDetail(
  db: Database,
  viewer: ProfileViewer,
  conversationId: string,
): Promise<DmConversationDetail> {
  const rows = await conversationRows(db, viewer, sql`c.id = ${conversationId}::uuid`, 1);
  const row = rows[0];
  if (!row) throw notFound();
  const block = await currentSendBlock(db, viewer.id, row.peerId, row.startedBy === row.peerId);
  return { ...toConversation(row, viewer), canSend: block === null, sendBlock: block };
}

async function currentSendBlock(
  db: Database,
  senderId: string,
  peerId: string,
  startedByPeer: boolean,
): Promise<DmSendBlock | null> {
  const parties = await loadDmParties(db, [senderId, peerId]);
  const sender = parties.get(senderId);
  if (!sender) throw notFound();
  const blocked = await sql<{ blocked: boolean }>`
    SELECT ${dmBlockBetween(sql`${senderId}::uuid`, sql`${peerId}::uuid`)} AS blocked`.execute(db);
  return dmSendBlock(sender, parties.get(peerId), {
    blocked: Boolean(blocked.rows[0]?.blocked),
    startedByPeer,
  });
}

/**
 * `POST /conversations` com `{ handle }`: abre a conversa com o dono do handle, ou devolve a
 * que já existe (mesmo somente leitura: o histórico continua de quem participou).
 *
 * Sem conversa anterior: `404` para handle inexistente, conta removida, suspensão `full` e para
 * quem foi bloqueado pelo dono (a mesma resposta do perfil, que não revela o bloqueio);
 * `422 dm_self`; `403 dm_suspended`; `403 dm_requires_access`; `403 dm_unavailable` (quem olha
 * bloqueou o dono, o dono não aceita mensagens ou não tem acesso ativo); `429 rate_limited`
 * quando o remetente já esgotou as conversas novas do dia. A conversa nasce com as duas
 * participações, na mesma transação; `created` diz se nasceu agora.
 */
export async function openDmConversation(
  db: Database,
  viewerId: string,
  handle: unknown,
): Promise<{ conversation: DmConversationDetail; created: boolean }> {
  const viewer = await loadProfileViewer(db, viewerId);
  const clean = typeof handle === 'string' ? handle.trim().replace(/^@/, '').toLowerCase() : '';
  if (!PROFILE_HANDLE_PATTERN.test(clean)) throw notFound();
  return db.transaction().execute(async (trx) => {
    const target = await sql<{ userId: string; exists: boolean; blockedMe: boolean }>`
      SELECT p.user_id, ${MEMBER_EXISTS} AS exists,
             EXISTS (SELECT 1 FROM user_blocks ub
                      WHERE ub.blocker_id = p.user_id AND ub.blocked_id = ${viewer.id}::uuid)
               AS blocked_me
        FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE p.handle = ${clean}`.execute(trx);
    const peer = target.rows[0];
    if (!peer) throw notFound();
    if (peer.userId === viewer.id) throw dmSelf();

    const existing = await sql<{ id: string }>`
      SELECT c.id FROM conversations c
       WHERE c.user_a_id = least(${viewer.id}::uuid, ${peer.userId}::uuid)
         AND c.user_b_id = greatest(${viewer.id}::uuid, ${peer.userId}::uuid)`.execute(trx);
    const found = existing.rows[0];
    if (found) {
      return { conversation: await conversationDetail(trx, viewer, found.id), created: false };
    }

    if (!peer.exists || (peer.blockedMe && !viewer.staff)) throw notFound();
    const block = await currentSendBlock(trx, viewer.id, peer.userId, false);
    if (block !== null) throw dmSendError(block);
    if (!viewer.staff) {
      await assertDmNewConversationAllowed(trx, viewer.id, await getDmLimits(trx));
    }

    // Par ordenado (CHECK conversations_pair_ordered); corrida entre os dois lados cai no único.
    const inserted = await sql<{ id: string }>`
      INSERT INTO conversations (user_a_id, user_b_id, started_by)
      VALUES (least(${viewer.id}::uuid, ${peer.userId}::uuid),
              greatest(${viewer.id}::uuid, ${peer.userId}::uuid), ${viewer.id}::uuid)
      ON CONFLICT (user_a_id, user_b_id) DO NOTHING
      RETURNING id`.execute(trx);
    let conversationId = inserted.rows[0]?.id;
    const created = conversationId !== undefined;
    if (conversationId === undefined) {
      const again = await sql<{ id: string }>`
        SELECT c.id FROM conversations c
         WHERE c.user_a_id = least(${viewer.id}::uuid, ${peer.userId}::uuid)
           AND c.user_b_id = greatest(${viewer.id}::uuid, ${peer.userId}::uuid)`.execute(trx);
      conversationId = again.rows[0]?.id;
      if (conversationId === undefined) throw notFound();
    } else {
      await sql`
        INSERT INTO conversation_members (conversation_id, user_id)
        VALUES (${conversationId}::uuid, ${viewer.id}::uuid),
               (${conversationId}::uuid, ${peer.userId}::uuid)
        ON CONFLICT DO NOTHING`.execute(trx);
    }
    return { conversation: await conversationDetail(trx, viewer, conversationId), created };
  });
}

/** A conversa aberta, para o cabeçalho da tela. Conversa de terceiros: `404`. */
export async function getDmConversation(
  db: Database,
  viewerId: string,
  conversationId: unknown,
): Promise<DmConversationDetail> {
  const viewer = await loadProfileViewer(db, viewerId);
  const ref = await requireDmConversation(db, viewer.id, conversationId);
  return conversationDetail(db, viewer, ref.id);
}

export interface DmConversationListInput {
  limit?: unknown;
  cursor?: unknown;
  /** `true`: só as arquivadas. Padrão: só as não arquivadas. */
  archived?: unknown;
}

/**
 * `GET /conversations`: as conversas de quem olha que já têm mensagem, da mais recente à mais
 * antiga, com prévia, hora e não lidas. As arquivadas ficam fora até chegar mensagem nova
 * (`archived: true` lista só elas).
 */
export async function listDmConversations(
  db: Database,
  viewerId: string,
  input: DmConversationListInput = {},
): Promise<ProfilePage<DmConversation>> {
  const viewer = await loadProfileViewer(db, viewerId);
  if (input.archived !== undefined && typeof input.archived !== 'boolean') {
    throw validationFailed([{ path: 'query.archived', message: 'Use true ou false.' }]);
  }
  const archived = input.archived === true;
  const limit = readProfilePageLimit(input.limit);
  const scope = `dm:conversations:${archived ? 'archived' : 'inbox'}`;
  let after = sql`TRUE`;
  if (input.cursor !== undefined) {
    const [at, id] = decodeProfileCursor(input.cursor, scope, 2);
    after = sql`(c.last_message_at, c.id) < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const rows = await conversationRows(
    db,
    viewer,
    sql`c.last_message_at IS NOT NULL
        AND m.archived_at IS ${archived ? sql`NOT NULL` : sql`NULL`} AND ${after}`,
    limit + 1,
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => toConversation(row, viewer)),
    nextCursor:
      rows.length > limit && last ? encodeProfileCursor(scope, [last.cursorAt, last.id]) : null,
  };
}

/** Soma das não lidas das conversas não arquivadas e não silenciadas, numa transação ou não. */
export async function countDmUnread(db: Database, userId: string): Promise<number> {
  const result = await sql<{ count: number }>`
    SELECT count(*)::int AS count
      FROM conversation_members m
      JOIN messages x ON x.conversation_id = m.conversation_id
     WHERE m.user_id = ${userId}::uuid AND m.archived_at IS NULL AND NOT m.muted
       AND x.sender_id <> ${userId}::uuid AND x.read_at IS NULL AND x.deleted_at IS NULL`.execute(
    db,
  );
  return result.rows[0]?.count ?? 0;
}

/** `GET /conversations/unread-count`: o contador do menu. */
export async function getDmUnreadCount(db: Database, viewerId: string): Promise<number> {
  const viewer = await loadProfileViewer(db, viewerId);
  return countDmUnread(db, viewer.id);
}

export interface UpdateDmConversationInput {
  muted?: unknown;
  archived?: unknown;
}

/**
 * `PATCH /conversations/{id}`: silenciar (corta só a notificação `dm.received`) e arquivar
 * (vale só para quem arquivou, até a próxima mensagem). Conversa de terceiros: `404`; corpo
 * sem `muted` nem `archived`, ou com valor que não é booleano: `400 validation_failed`.
 */
export async function updateDmConversation(
  db: Database,
  viewerId: string,
  conversationId: unknown,
  input: UpdateDmConversationInput,
): Promise<DmConversationDetail> {
  const viewer = await loadProfileViewer(db, viewerId);
  const ref = await requireDmConversation(db, viewer.id, conversationId);
  const errors: FieldError[] = [];
  for (const field of ['muted', 'archived'] as const) {
    if (input[field] !== undefined && typeof input[field] !== 'boolean') {
      errors.push({ path: `body.${field}`, message: 'Use true ou false.' });
    }
  }
  if (errors.length === 0 && input.muted === undefined && input.archived === undefined) {
    errors.push({ path: 'body', message: 'Informe muted ou archived.' });
  }
  if (errors.length > 0) throw validationFailed(errors);
  const muted = input.muted === undefined ? sql`muted` : sql`${input.muted}::boolean`;
  let archivedAt = sql`archived_at`;
  if (input.archived === true) archivedAt = sql`coalesce(archived_at, clock_timestamp())`;
  if (input.archived === false) archivedAt = sql`NULL`;
  await sql`
    UPDATE conversation_members SET muted = ${muted}, archived_at = ${archivedAt}
     WHERE conversation_id = ${ref.id}::uuid AND user_id = ${viewer.id}::uuid`.execute(db);
  return conversationDetail(db, viewer, ref.id);
}

/** Um destinatário possível (`GET /dm/recipients`). */
export interface DmRecipient {
  userId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  badge: ProfileBadge;
  presence: ProfilePresence | null;
  /** Conversa que já existe com este membro, se houver. */
  conversationId: string | null;
}

export const DM_RECIPIENTS_DEFAULT_LIMIT = 10;
export const DM_RECIPIENTS_MAX_LIMIT = 20;
export const DM_RECIPIENTS_QUERY_MAX_LENGTH = 100;

export interface DmRecipientQuery {
  /** Trecho do nome (sem acento nem caixa) ou do handle, com ou sem `@`. */
  q?: unknown;
  limit?: unknown;
}

/**
 * `GET /dm/recipients?q=`: busca de destinatário por nome ou `@handle`, "online agora" primeiro.
 * Devolve só quem o remetente pode iniciar conversa, pela mesma regra de `dmSendBlock`: aluno
 * sem acesso ativo ou suspenso não vê ninguém; aluno com acesso vê a equipe e os alunos com
 * acesso ativo, sem bloqueio em nenhum sentido e que aceitam mensagens; a equipe vê todos.
 * Quem saiu do diretório só aparece para aluno pelo handle exato.
 */
export async function searchDmRecipients(
  db: Database,
  viewerId: string,
  input: DmRecipientQuery = {},
): Promise<DmRecipient[]> {
  const viewer = await loadProfileViewer(db, viewerId);
  const errors: FieldError[] = [];
  const q = typeof input.q === 'string' ? input.q.trim().replace(/^@/, '') : '';
  if (!q || q.length > DM_RECIPIENTS_QUERY_MAX_LENGTH) {
    errors.push({
      path: 'query.q',
      message: `Use de 1 a ${DM_RECIPIENTS_QUERY_MAX_LENGTH} caracteres.`,
    });
  }
  const limit = input.limit ?? DM_RECIPIENTS_DEFAULT_LIMIT;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > DM_RECIPIENTS_MAX_LIMIT
  ) {
    errors.push({ path: 'query.limit', message: `Use de 1 a ${DM_RECIPIENTS_MAX_LIMIT}.` });
  }
  if (errors.length > 0) throw validationFailed(errors);

  const me = sql<string>`${viewer.id}::uuid`;
  let allowed = sql`TRUE`;
  if (!viewer.staff) {
    const self = (await loadDmParties(db, [viewer.id])).get(viewer.id);
    if (!self || self.suspendedKind !== null || !self.activeAccess) return [];
    const lower = q.toLowerCase();
    allowed = sql`p.accepts_dm
      AND (u.role <> 'student'
           OR (NOT ${dmBlockBetween(me, sql.ref('u.id'))} AND ${dmActiveAccess(sql.ref('u.id'))}))
      AND (p.directory_visible OR p.handle = ${lower})`;
  }
  const escaped = q.replace(/[\\%_]/g, (char) => `\\${char}`);
  const result = await sql<{
    userId: string;
    handle: string;
    name: string;
    role: string;
    avatarImageId: string | null;
    seenAt: Date | null;
    online: boolean;
    conversationId: string | null;
  }>`
    SELECT p.user_id, p.handle, u.name, u.role, p.avatar_image_id, ${PRESENCE_COLUMNS},
           (SELECT c.id FROM conversations c
             WHERE c.user_a_id = least(${me}, u.id) AND c.user_b_id = greatest(${me}, u.id))
             AS conversation_id
      FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE u.id <> ${me} AND ${MEMBER_EXISTS} AND ${allowed}
       AND (search_normalize(u.name) LIKE '%' || search_normalize(${escaped}) || '%'
            OR p.handle LIKE '%' || ${escaped.toLowerCase()} || '%')
     ORDER BY online DESC, u.name, p.user_id
     LIMIT ${limit as number}`.execute(db);
  return result.rows.map((row) => ({
    userId: row.userId,
    handle: row.handle,
    name: row.name,
    avatarUrl: avatarUrlFor(row.avatarImageId),
    badge: profileBadge(row.role),
    presence: toPresence(row),
    conversationId: row.conversationId,
  }));
}
