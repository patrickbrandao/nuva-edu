// Interações de quem está logado (spec 022, RF-04, "Interações" e "Decisões da Fase 6";
// classroom-api): curtir, salvar, visualização e comentários. Contadores do case são mantidos
// aqui, na mesma transação do fato, com a linha do case travada.
//
// - Curtir e salvar: qualquer usuário logado, em case publicado. O autor não curte o próprio.
// - Comentar: e-mail confirmado e sem suspensão `posting`; 30 por hora; um nível de resposta.
// - Visualização: uma por usuário por dia e uma por chave anônima por dia; o autor não conta.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, notFound } from '../../errors/domain-error.ts';
import { emailNotVerified } from '../accounts/errors.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { recordCommunityAction } from '../learning/community.ts';
import { assertMarkdownWithinLimit, renderMarkdownToHtml } from '../markdown/render.ts';
import { notify } from '../notifications/central/notify.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  profileBadge,
  timestampCursorColumn,
} from '../profiles/common.ts';
import {
  assertCaseNotSuspended,
  CASE_COMMENT_MAX_LENGTH,
  CASE_COMMENTS_PAGE_MAX_SIZE,
  CASE_COMMENTS_PAGE_SIZE,
  CASE_COMMENTS_PER_HOUR,
  CASE_LIKED_NOTIFY_INTERVAL_MINUTES,
  CASE_NOTIFICATION_TARGET_TYPE,
  type CaseActor,
  type CaseAuthor,
  type CasePage,
  type CaseRow,
  caseCommentHidden,
  caseCommentInvalidParent,
  caseOwnLike,
  caseRateLimited,
  enqueueCaseLikedPoints,
  findCaseRow,
  isCaseId,
  isCaseSlug,
  loadCaseActor,
  lockCaseUser,
  readCasePageLimit,
} from './common.ts';

const REMOVED_BODY = 'Comentário removido pelo autor.';
const ANONYMOUS_KEY_PATTERN = /^[A-Za-z0-9_-]{16,120}$/;

/** O case publicado, travado para a escrita do contador; senão `404`. */
async function requirePublishedCase(trx: Database, caseId: unknown): Promise<CaseRow> {
  const row = await findCaseRow(trx, caseId, { lock: true });
  if (row?.status !== 'published') throw notFound();
  return row;
}

// ---------------------------------------------------------------------------------------------
// Curtida

export interface CaseLikeState {
  liked: boolean;
  likesCount: number;
}

/**
 * `case.liked` agrupada por case: no máximo uma notificação a cada 60 minutos, com a contagem
 * das curtidas desde a anterior. O instante da última sai da própria fila (`notify` pendente)
 * e da central (`notifications`), porque o case não guarda essa data.
 */
async function notifyCaseLiked(trx: Database, row: CaseRow, liker: CaseActor): Promise<void> {
  const last = await sql<{ at: Date | null; pending: boolean }>`
    SELECT (SELECT max(n.created_at) FROM notifications n
             WHERE n.user_id = ${row.authorId}::uuid AND n.type = 'case.liked'
               AND n.target_type = ${CASE_NOTIFICATION_TARGET_TYPE}
               AND n.target_id = ${row.id}::uuid) AS at,
           (EXISTS (SELECT 1 FROM jobs j
                     WHERE j.status = 'queued' AND j.type = 'notify'
                       AND j.payload->>'type' = 'case.liked'
                       AND j.payload->>'targetId' = ${row.id})
            OR EXISTS (SELECT 1 FROM jobs j
                        WHERE j.status = 'running' AND j.type = 'notify'
                          AND j.payload->>'type' = 'case.liked'
                          AND j.payload->>'targetId' = ${row.id})) AS pending`.execute(trx);
  const state = last.rows[0];
  if (state?.pending) return;
  const due = await sql<{ due: boolean; count: number }>`
    SELECT (${state?.at ?? null}::timestamptz IS NULL
            OR ${state?.at ?? null}::timestamptz <= clock_timestamp()
               - make_interval(mins => ${sql.lit(CASE_LIKED_NOTIFY_INTERVAL_MINUTES)})) AS due,
           (SELECT count(*)::int FROM case_likes k
             WHERE k.case_id = ${row.id}::uuid
               AND (${state?.at ?? null}::timestamptz IS NULL
                    OR k.created_at > ${state?.at ?? null}::timestamptz)) AS count`.execute(trx);
  if (!due.rows[0]?.due) return;
  await notify(trx, 'case.liked', row.authorId, {
    actorId: liker.id,
    targetType: CASE_NOTIFICATION_TARGET_TYPE,
    targetId: row.id,
    data: {
      caseId: row.id,
      caseSlug: row.slug,
      caseTitle: row.title,
      actorName: liker.name,
      count: Math.max(1, due.rows[0]?.count ?? 1),
    },
  });
}

/**
 * `PUT /cases/{id}/like`: curte (idempotente: curtir duas vezes conta uma). Case não publicado
 * ou inexistente: `404`; o próprio case: `422 case_own_like`. Na primeira vez soma o contador,
 * enfileira `case.liked` (pontos) para o autor aluno e a notificação agrupada.
 */
export async function likeCase(
  db: Database,
  userId: string,
  caseId: unknown,
): Promise<CaseLikeState> {
  const actor = await loadCaseActor(db, userId);
  return db.transaction().execute(async (trx) => {
    const row = await requirePublishedCase(trx, caseId);
    if (row.authorId === actor.id) throw caseOwnLike();
    let inserted: { caseId: string } | undefined;
    try {
      await sql`SAVEPOINT case_like`.execute(trx);
      inserted = await trx
        .insertInto('caseLikes')
        .values({ caseId: row.id, userId: actor.id })
        .onConflict((oc) => oc.columns(['caseId', 'userId']).doNothing())
        .returning('caseId')
        .executeTakeFirst();
    } catch (error) {
      // O gatilho do banco repete a regra (23514, case_likes_not_author).
      const pg = error as { code?: unknown; constraint?: unknown } | null;
      if (pg?.code !== '23514' || pg.constraint !== 'case_likes_not_author') throw error;
      await sql`ROLLBACK TO SAVEPOINT case_like`.execute(trx);
      throw caseOwnLike();
    }
    if (!inserted) return { liked: true, likesCount: row.likesCount };
    const updated = await trx
      .updateTable('cases')
      .set({ likesCount: sql<number>`likes_count + 1` })
      .where('id', '=', row.id)
      .returning('likesCount')
      .executeTakeFirstOrThrow();
    await enqueueCaseLikedPoints(trx, {
      authorId: row.authorId,
      authorRole: row.authorRole,
      caseId: row.id,
      likerId: actor.id,
    });
    await notifyCaseLiked(trx, row, actor);
    return { liked: true, likesCount: updated.likesCount };
  });
}

/**
 * `DELETE /cases/{id}/like`: retira a curtida (idempotente) e estorna os pontos. Vale também
 * para case que deixou de estar publicado; inexistente: `404`.
 */
export async function unlikeCase(
  db: Database,
  userId: string,
  caseId: unknown,
): Promise<CaseLikeState> {
  const actor = await loadCaseActor(db, userId);
  return db.transaction().execute(async (trx) => {
    const row = await findCaseRow(trx, caseId, { lock: true });
    if (!row) throw notFound();
    const removed = await trx
      .deleteFrom('caseLikes')
      .where('caseId', '=', row.id)
      .where('userId', '=', actor.id)
      .returning('caseId')
      .executeTakeFirst();
    if (!removed) {
      if (row.status !== 'published') throw notFound();
      return { liked: false, likesCount: row.likesCount };
    }
    const updated = await trx
      .updateTable('cases')
      .set({ likesCount: sql<number>`greatest(likes_count - 1, 0)` })
      .where('id', '=', row.id)
      .returning('likesCount')
      .executeTakeFirstOrThrow();
    await enqueueCaseLikedPoints(trx, {
      authorId: row.authorId,
      authorRole: row.authorRole,
      caseId: row.id,
      likerId: actor.id,
      reverse: true,
    });
    return { liked: false, likesCount: updated.likesCount };
  });
}

// ---------------------------------------------------------------------------------------------
// Salvos

/** `PUT /cases/{id}/save`: salva na lista privada (idempotente). Não publicado: `404`. */
export async function saveCase(
  db: Database,
  userId: string,
  caseId: unknown,
): Promise<{ saved: boolean }> {
  const actor = await loadCaseActor(db, userId);
  const row = await findCaseRow(db, caseId);
  if (row?.status !== 'published') throw notFound();
  await db
    .insertInto('caseSaves')
    .values({ caseId: row.id, userId: actor.id })
    .onConflict((oc) => oc.columns(['caseId', 'userId']).doNothing())
    .execute();
  return { saved: true };
}

/** `DELETE /cases/{id}/save`: tira da lista (idempotente), em qualquer estado do case. */
export async function unsaveCase(
  db: Database,
  userId: string,
  caseId: unknown,
): Promise<{ saved: boolean }> {
  const actor = await loadCaseActor(db, userId);
  if (!isCaseId(caseId)) throw notFound();
  await db
    .deleteFrom('caseSaves')
    .where('caseId', '=', caseId.toLowerCase())
    .where('userId', '=', actor.id)
    .execute();
  return { saved: false };
}

// ---------------------------------------------------------------------------------------------
// Visualização

export interface CaseViewInput {
  /** O endereço público do case. */
  slug: unknown;
  /** Usuário logado; tem precedência sobre a chave anônima. */
  viewerId?: string | null;
  /**
   * Chave da sessão anônima (cookie técnico sem identificação, um dia): 16 a 120 caracteres de
   * `A-Z a-z 0-9 _ -`.
   */
  anonymousKey?: string | null;
}

/**
 * Conta a visualização de um case publicado: uma por usuário logado por dia e uma por chave
 * anônima por dia; a do autor não conta. Devolve `true` quando contou. Sem usuário e sem chave
 * válida, case não publicado ou inexistente: `false`, sem erro (a leitura não depende disso).
 */
export async function recordCaseView(db: Database, input: CaseViewInput): Promise<boolean> {
  if (!isCaseSlug(input.slug)) return false;
  const viewerId = isCaseId(input.viewerId) ? input.viewerId.toLowerCase() : null;
  let key: string;
  if (viewerId !== null) key = viewerId;
  else if (
    typeof input.anonymousKey === 'string' &&
    ANONYMOUS_KEY_PATTERN.test(input.anonymousKey)
  ) {
    key = `anon:${input.anonymousKey}`;
  } else return false;
  const result = await sql<{ id: string }>`
    WITH seen AS (
      INSERT INTO case_views (case_id, viewer_key, day)
      SELECT c.id, ${key}, (now() AT TIME ZONE 'UTC')::date
        FROM cases c
       WHERE c.slug = ${input.slug} AND c.status = 'published'
         AND (${viewerId}::uuid IS NULL OR c.author_id <> ${viewerId}::uuid)
      ON CONFLICT DO NOTHING
      RETURNING case_id)
    UPDATE cases SET views_count = views_count + 1
     WHERE id IN (SELECT case_id FROM seen)
    RETURNING id`.execute(db);
  return result.rows.length > 0;
}

// ---------------------------------------------------------------------------------------------
// Comentários

/** `visible`; `deleted`: apagado, mantido por ter respostas; `hidden`: ocultado pela moderação. */
export type CaseCommentState = 'visible' | 'deleted' | 'hidden';

export interface CaseComment {
  id: string;
  caseId: string;
  parentCommentId: string | null;
  author: CaseAuthor;
  /**
   * HTML saneado. Nulo quando apagado e, quando ocultado, para todos menos o autor do
   * comentário e a equipe.
   */
  bodyHtml: string | null;
  /** Markdown, só para o próprio autor editar. */
  bodyMd: string | null;
  state: CaseCommentState;
  createdAt: Date;
  editedAt: Date | null;
  /** O comentário é de quem olha. */
  mine: boolean;
  canEdit: boolean;
  /** O autor do comentário e o dono do case apagam. */
  canDelete: boolean;
  /** Respostas, da mais antiga para a mais nova; sempre vazio numa resposta. */
  replies: CaseComment[];
}

interface CommentRow {
  id: string;
  caseId: string;
  parentCommentId: string | null;
  authorId: string;
  bodyMd: string;
  bodyHtml: string;
  editedAt: Date | null;
  deletedAt: Date | null;
  hiddenAt: Date | null;
  createdAt: Date;
  cursorAt: string;
  authorName: string;
  authorRole: string;
  authorHandle: string | null;
  authorAvatarImageId: string | null;
  caseAuthorId: string;
  caseStatus: string;
}

const COMMENT_COLUMNS = sql`
  m.id, m.case_id, m.parent_comment_id, m.author_id, m.body_md, m.body_html, m.edited_at,
  m.deleted_at, m.hidden_at, m.created_at, ${timestampCursorColumn(sql`m.created_at`)} AS cursor_at,
  u.name AS author_name, u.role AS author_role, p.handle AS author_handle,
  p.avatar_image_id AS author_avatar_image_id, c.author_id AS case_author_id,
  c.status AS case_status`;

const COMMENT_FROM = sql`
  case_comments m
  JOIN cases c ON c.id = m.case_id
  JOIN users u ON u.id = m.author_id
  LEFT JOIN profiles p ON p.user_id = m.author_id`;

function toComment(row: CommentRow, viewer: CaseActor): CaseComment {
  const mine = row.authorId === viewer.id;
  const state: CaseCommentState =
    row.deletedAt !== null ? 'deleted' : row.hiddenAt !== null ? 'hidden' : 'visible';
  const readable = state === 'visible' || (state === 'hidden' && (mine || viewer.staff));
  return {
    id: row.id,
    caseId: row.caseId,
    parentCommentId: row.parentCommentId,
    author: {
      userId: row.authorId,
      handle: row.authorHandle ?? '',
      name: row.authorName,
      avatarUrl: avatarUrlFor(row.authorAvatarImageId),
      badge: profileBadge(row.authorRole),
    },
    bodyHtml: readable ? row.bodyHtml : null,
    bodyMd: readable && mine ? row.bodyMd : null,
    state,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    mine,
    canEdit: mine && state === 'visible' && !viewer.postingSuspended,
    canDelete: state !== 'deleted' && (mine || row.caseAuthorId === viewer.id),
    replies: [],
  };
}

/** Quem olha lê os comentários do case: publicado, ou oculto para o autor e a equipe. */
function canReadComments(row: { status: string; authorId: string }, viewer: CaseActor): boolean {
  if (row.status === 'published') return true;
  if (row.status === 'hidden') return viewer.staff || row.authorId === viewer.id;
  // Rascunho (case despublicado): só o autor.
  return row.authorId === viewer.id;
}

async function readComment(db: Database, viewer: CaseActor, id: string): Promise<CaseComment> {
  const result = await sql<CommentRow>`
    SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_FROM} WHERE m.id = ${id}::uuid`.execute(db);
  const row = result.rows[0];
  if (!row) throw notFound();
  return toComment(row, viewer);
}

/**
 * `GET /cases/{id}/comments` (exige login: o visitante não lê comentários): comentários
 * principais do mais antigo ao mais novo, por cursor, cada um com as respostas. Case que quem
 * olha não vê: `404`.
 */
export async function listCaseComments(
  db: Database,
  viewerId: string,
  caseId: unknown,
  query: { cursor?: unknown; limit?: unknown } = {},
): Promise<CasePage<CaseComment>> {
  const viewer = await loadCaseActor(db, viewerId);
  const row = await findCaseRow(db, caseId);
  if (!row || !canReadComments(row, viewer)) throw notFound();
  const limit = readCasePageLimit(
    query.limit,
    CASE_COMMENTS_PAGE_SIZE,
    CASE_COMMENTS_PAGE_MAX_SIZE,
  );
  let after = sql`TRUE`;
  if (query.cursor !== undefined && query.cursor !== null) {
    const [at, id] = decodeProfileCursor(query.cursor, 'cases:comments', 2);
    after = sql`(m.created_at, m.id) > (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`;
  }
  const top = await sql<CommentRow>`
    SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_FROM}
     WHERE m.case_id = ${row.id}::uuid AND m.parent_comment_id IS NULL AND ${after}
     ORDER BY m.created_at, m.id
     LIMIT ${limit + 1}`.execute(db);
  const page = top.rows.slice(0, limit);
  const items = page.map((comment) => toComment(comment, viewer));
  if (page.length > 0) {
    const replies = await sql<CommentRow>`
      SELECT ${COMMENT_COLUMNS} FROM ${COMMENT_FROM}
       WHERE m.parent_comment_id IN (${sql.join(page.map((comment) => sql`${comment.id}::uuid`))})
       ORDER BY m.created_at, m.id`.execute(db);
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const reply of replies.rows) {
      if (reply.parentCommentId !== null) {
        byId.get(reply.parentCommentId)?.replies.push(toComment(reply, viewer));
      }
    }
  }
  const last = page.at(-1);
  return {
    items,
    nextCursor:
      top.rows.length > limit && last
        ? encodeProfileCursor('cases:comments', [last.cursorAt, last.id])
        : null,
  };
}

function commentMarkdown(input: unknown): { bodyMd: string; bodyHtml: string } {
  const bodyMd = assertMarkdownWithinLimit(input, CASE_COMMENT_MAX_LENGTH).trim();
  const bodyHtml = renderMarkdownToHtml(bodyMd);
  if (bodyMd === '' || bodyHtml.trim() === '') {
    throw businessRule('markdown_invalid', 'Escreva o comentário.');
  }
  return { bodyMd, bodyHtml };
}

function assertCanComment(actor: CaseActor): void {
  assertCaseNotSuspended(actor);
  if (!actor.staff && !actor.emailVerified) throw emailNotVerified();
}

async function assertCommentRate(trx: Database, authorId: string): Promise<void> {
  const result = await sql<{ count: number; retry: number | null }>`
    SELECT count(*)::int AS count,
           extract(epoch FROM (min(created_at) + interval '1 hour' - clock_timestamp()))::float8
             AS retry
      FROM case_comments
     WHERE author_id = ${authorId}::uuid
       AND created_at > clock_timestamp() - interval '1 hour'`.execute(trx);
  const row = result.rows[0];
  if ((row?.count ?? 0) >= CASE_COMMENTS_PER_HOUR) {
    throw caseRateLimited(
      row?.retry ?? null,
      `O limite é de ${CASE_COMMENTS_PER_HOUR} comentários por hora.`,
    );
  }
}

/**
 * `POST /cases/{id}/comments`: comenta em case publicado, em Markdown saneado (até 5.000
 * caracteres), opcionalmente em resposta a um comentário principal visível do mesmo case (um
 * nível; senão `422 case_comment_invalid_parent`). Case não publicado: `404`. Suspensão
 * `posting`: `403 case_suspended`; e-mail não confirmado: `403 email_not_verified`; 31º na
 * hora: `429`. Soma o contador e uma ação de comunidade, e notifica `case.commented` ao autor
 * do case e, na resposta, também ao autor do comentário respondido (nunca a quem comentou).
 */
export async function createCaseComment(
  db: Database,
  userId: string,
  caseId: unknown,
  input: { bodyMd: unknown; parentCommentId?: unknown },
): Promise<CaseComment> {
  const actor = await loadCaseActor(db, userId);
  assertCanComment(actor);
  const body = commentMarkdown(input.bodyMd);
  const parentId = input.parentCommentId ?? null;
  if (parentId !== null && !isCaseId(parentId)) throw caseCommentInvalidParent();
  const id = await db.transaction().execute(async (trx) => {
    await lockCaseUser(trx, actor.id);
    const row = await requirePublishedCase(trx, caseId);
    await assertCommentRate(trx, actor.id);
    let parentAuthorId: string | null = null;
    if (parentId !== null) {
      const parent = await trx
        .selectFrom('caseComments')
        .select(['authorId', 'caseId', 'parentCommentId', 'deletedAt', 'hiddenAt'])
        .where('id', '=', parentId.toLowerCase())
        .forShare()
        .executeTakeFirst();
      if (
        !parent ||
        parent.caseId !== row.id ||
        parent.parentCommentId !== null ||
        parent.deletedAt !== null ||
        parent.hiddenAt !== null
      ) {
        throw caseCommentInvalidParent();
      }
      parentAuthorId = parent.authorId;
    }
    const created = await trx
      .insertInto('caseComments')
      .values({
        ...body,
        caseId: row.id,
        authorId: actor.id,
        parentCommentId: parentId === null ? null : parentId.toLowerCase(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('cases')
      .set({ commentsCount: sql<number>`comments_count + 1` })
      .where('id', '=', row.id)
      .execute();
    await recordCommunityAction(trx, actor.id);
    const recipients = [...new Set([row.authorId, parentAuthorId])].filter(
      (recipient): recipient is string => recipient !== null && recipient !== actor.id,
    );
    for (const recipient of recipients) {
      await notify(trx, 'case.commented', recipient, {
        actorId: actor.id,
        targetType: CASE_NOTIFICATION_TARGET_TYPE,
        targetId: row.id,
        data: {
          caseId: row.id,
          caseSlug: row.slug,
          caseTitle: row.title,
          commentId: created.id,
          actorName: actor.name,
          // `true` para o autor do comentário respondido que não é o dono do case.
          reply: recipient !== row.authorId,
        },
      });
    }
    return created.id;
  });
  return readComment(db, actor, id);
}

interface OwnedComment {
  id: string;
  caseId: string;
  authorId: string;
  parentCommentId: string | null;
  deletedAt: Date | null;
  hiddenAt: Date | null;
}

async function lockComment(trx: Database, commentId: unknown): Promise<OwnedComment> {
  if (!isCaseId(commentId)) throw notFound();
  // O case primeiro, para a ordem das travas ser a mesma das outras escritas.
  const ref = await trx
    .selectFrom('caseComments')
    .select('caseId')
    .where('id', '=', commentId.toLowerCase())
    .executeTakeFirst();
  if (!ref) throw notFound();
  await findCaseRow(trx, ref.caseId, { lock: true });
  const row = await trx
    .selectFrom('caseComments')
    .select(['id', 'caseId', 'authorId', 'parentCommentId', 'deletedAt', 'hiddenAt'])
    .where('id', '=', commentId.toLowerCase())
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

/**
 * `PATCH /cases/comments/{id}`: o autor edita o próprio comentário (marca `editedAt`). De outro
 * autor, apagado, inexistente ou em case que não está publicado: `404`; ocultado pela
 * moderação: `409 case_comment_hidden`; suspensão `posting`: `403 case_suspended`.
 */
export async function updateCaseComment(
  db: Database,
  userId: string,
  commentId: unknown,
  input: { bodyMd: unknown },
): Promise<CaseComment> {
  const actor = await loadCaseActor(db, userId);
  assertCanComment(actor);
  const body = commentMarkdown(input.bodyMd);
  const id = await db.transaction().execute(async (trx) => {
    const comment = await lockComment(trx, commentId);
    const row = await findCaseRow(trx, comment.caseId);
    if (comment.authorId !== actor.id || comment.deletedAt !== null) throw notFound();
    if (row?.status !== 'published') throw notFound();
    if (comment.hiddenAt !== null) throw caseCommentHidden();
    await trx
      .updateTable('caseComments')
      .set({ ...body, editedAt: sql<Date>`now()` })
      .where('id', '=', comment.id)
      .execute();
    return comment.id;
  });
  return readComment(db, actor, id);
}

/**
 * `DELETE /cases/comments/{id}`: o autor do comentário ou o dono do case apagam (permitido na
 * suspensão `posting`). Com respostas, a linha fica marcada (`deleted_at`) e o texto é trocado;
 * sem respostas, é apagada, e o comentário pai já apagado que ficou sem respostas vai junto.
 * Desconta o contador. De terceiros ou inexistente: `404`; já apagado: sem efeito.
 */
export async function deleteCaseComment(
  db: Database,
  userId: string,
  commentId: unknown,
): Promise<void> {
  const actor = await loadCaseActor(db, userId);
  await db.transaction().execute(async (trx) => {
    const comment = await lockComment(trx, commentId);
    const row = await findCaseRow(trx, comment.caseId);
    if (!row) throw notFound();
    if (comment.authorId !== actor.id && row.authorId !== actor.id) throw notFound();
    if (comment.deletedAt !== null) return;
    const reply = await trx
      .selectFrom('caseComments')
      .select('id')
      .where('parentCommentId', '=', comment.id)
      .limit(1)
      .executeTakeFirst();
    if (reply) {
      await trx
        .updateTable('caseComments')
        .set({
          bodyMd: REMOVED_BODY,
          bodyHtml: renderMarkdownToHtml(REMOVED_BODY),
          deletedAt: sql<Date>`now()`,
        })
        .where('id', '=', comment.id)
        .execute();
    } else {
      await trx.deleteFrom('caseComments').where('id', '=', comment.id).execute();
      if (comment.parentCommentId !== null) {
        await sql`
          DELETE FROM case_comments m
           WHERE m.id = ${comment.parentCommentId}::uuid AND m.deleted_at IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM case_comments r
                              WHERE r.parent_comment_id = m.id)`.execute(trx);
      }
    }
    // Comentário ocultado pela moderação já saiu do contador ao ser ocultado (tarefa 915).
    if (comment.hiddenAt !== null) return;
    await trx
      .updateTable('cases')
      .set({ commentsCount: sql<number>`greatest(comments_count - 1, 0)` })
      .where('id', '=', row.id)
      .execute();
  });
}
