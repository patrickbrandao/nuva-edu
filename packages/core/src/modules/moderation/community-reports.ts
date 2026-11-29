import { type RawBuilder, sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, notFound, permissionDenied } from '../../errors/domain-error.ts';
import { recordAudit } from '../audit/record.ts';
import { enqueueCasePublishedPoints } from '../cases/common.ts';
import {
  type CatalogPageInput,
  readCatalogPageParams,
  toCatalogPage,
} from '../catalog/read-common.ts';
import { type ForumUser, getForumUser } from '../entitlements/forum-access.ts';
import { type ForumTarget, forumAuthor } from '../forum/read.ts';
import { forumLimit, lockForumAuthor } from '../forum/write.ts';
import { requireDmConversation } from '../messages/common.ts';
import { notify } from '../notifications/central/notify.ts';
import { mayModerateCommunity } from '../permissions/moderation.ts';
import { isStaffRole, type Role } from '../permissions/roles.ts';
import {
  isProfileUserId,
  loadProfileViewer,
  MEMBER_EXISTS,
  notBlockedBy,
} from '../profiles/common.ts';
import {
  assertReportQuota,
  type CreateForumReportInput,
  createForumReport,
  type ForumQueueInput,
  forumQueueRows,
  type ReportReason,
  reportDetails,
  reportView,
} from './forum-reports.ts';

// Denúncias dos alvos da Fase 6 (spec 026, "Alvos da Fase 6"; tarefa 915): case, comentário de
// case, perfil e mensagem direta. As funções `create|listMy|list...` sem "Forum" no nome atendem
// os seis alvos e delegam os do fórum a `forum-reports.ts`, cujo comportamento não muda.

export const FORUM_REPORT_TARGETS = ['forum_topic', 'forum_post'] as const;
export const COMMUNITY_REPORT_TARGETS = ['case', 'case_comment', 'profile', 'message'] as const;
export const REPORT_TARGET_TYPES = [...FORUM_REPORT_TARGETS, ...COMMUNITY_REPORT_TARGETS] as const;

export type CommunityReportTarget = (typeof COMMUNITY_REPORT_TARGETS)[number];
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

/** Mensagens copiadas de cada lado da denunciada (spec 021, "Bloqueio e denúncia"). */
export const REPORT_MESSAGE_CONTEXT_SIZE = 10;

export function isForumReportTarget(value: unknown): value is ForumTarget {
  return (FORUM_REPORT_TARGETS as readonly unknown[]).includes(value);
}

export function isCommunityReportTarget(value: unknown): value is CommunityReportTarget {
  return (COMMUNITY_REPORT_TARGETS as readonly unknown[]).includes(value);
}

function targetTypeInvalid() {
  return businessRule('report_target_invalid', 'Tipo de conteúdo desconhecido.');
}

// ---------------------------------------------------------------------------------------------
// O alvo

/** O conteúdo denunciado ou moderado, com o autor. O texto de mensagem nunca é lido aqui. */
export interface CommunityTarget {
  targetType: CommunityReportTarget;
  targetId: string;
  author: { id: string; name: string; role: Role; deletedAt: Date | null };
  hiddenAt: Date | null;
  /** Comentário ou mensagem apagados pelo autor. */
  deletedAt: Date | null;
  /** Título do case (case e comentário) ou `@handle` (perfil); vazio para mensagem. */
  title: string;
  /** HTML saneado do case, do comentário ou do "sobre" do perfil; nulo para mensagem. */
  bodyHtml: string | null;
  caseId: string | null;
  caseSlug: string | null;
  /** Estado do case (do próprio case ou do case do comentário). */
  caseStatus: string | null;
  parentCommentId: string | null;
  conversationId: string | null;
}

interface TargetRow {
  authorId: string;
  hiddenAt: Date | null;
  deletedAt: Date | null;
  title: string;
  bodyHtml: string | null;
  caseId: string | null;
  caseSlug: string | null;
  caseStatus: string | null;
  parentCommentId: string | null;
  conversationId: string | null;
}

async function loadTargetRow(
  db: Database,
  targetType: CommunityReportTarget,
  id: string,
  lock: boolean,
): Promise<TargetRow | undefined> {
  switch (targetType) {
    case 'case': {
      const result = await sql<TargetRow>`
        SELECT c.author_id, c.hidden_at, NULL::timestamptz AS deleted_at, c.title, c.body_html,
               c.id AS case_id, c.slug AS case_slug, c.status AS case_status,
               NULL::uuid AS parent_comment_id, NULL::uuid AS conversation_id
          FROM cases c WHERE c.id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(db);
      return result.rows[0];
    }
    case 'case_comment': {
      if (lock) {
        // O case primeiro, na mesma ordem de travas das escritas dos comentários.
        await sql`
          SELECT 1 FROM cases c
           WHERE c.id = (SELECT m.case_id FROM case_comments m WHERE m.id = ${id}::uuid)
             FOR UPDATE`.execute(db);
      }
      const result = await sql<TargetRow>`
        SELECT m.author_id, m.hidden_at, m.deleted_at, c.title, m.body_html,
               c.id AS case_id, c.slug AS case_slug, c.status AS case_status,
               m.parent_comment_id, NULL::uuid AS conversation_id
          FROM case_comments m JOIN cases c ON c.id = m.case_id
         WHERE m.id = ${id}::uuid ${lock ? sql`FOR UPDATE OF m` : sql``}`.execute(db);
      return result.rows[0];
    }
    case 'message': {
      const result = await sql<TargetRow>`
        SELECT x.sender_id AS author_id, x.hidden_at, x.deleted_at, '' AS title,
               NULL::text AS body_html, NULL::uuid AS case_id, NULL::text AS case_slug,
               NULL::text AS case_status, NULL::uuid AS parent_comment_id, x.conversation_id
          FROM messages x WHERE x.id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(db);
      return result.rows[0];
    }
    case 'profile': {
      if (lock) {
        // A mesma trava da edição do perfil pelo dono (`FOR NO KEY UPDATE`, tarefa 783).
        await sql`SELECT 1 FROM users u WHERE u.id = ${id}::uuid FOR NO KEY UPDATE`.execute(db);
      }
      const result = await sql<TargetRow>`
        SELECT u.id AS author_id, NULL::timestamptz AS hidden_at,
               NULL::timestamptz AS deleted_at, '@' || p.handle AS title, p.about_html AS body_html,
               NULL::uuid AS case_id, NULL::text AS case_slug, NULL::text AS case_status,
               NULL::uuid AS parent_comment_id, NULL::uuid AS conversation_id
          FROM users u JOIN profiles p ON p.user_id = u.id
         WHERE u.id = ${id}::uuid AND u.deleted_at IS NULL`.execute(db);
      return result.rows[0];
    }
  }
}

/**
 * Carrega o alvo; `undefined` se não existe (ou o identificador está fora do formato). `lock`
 * trava o conteúdo até o fim da transação (no perfil, a linha de `users` do dono).
 */
export async function loadCommunityTarget(
  db: Database,
  targetType: CommunityReportTarget,
  targetId: unknown,
  lock = false,
): Promise<CommunityTarget | undefined> {
  if (!isProfileUserId(targetId)) return undefined;
  const id = targetId.toLowerCase();
  const row = await loadTargetRow(db, targetType, id, lock);
  if (!row) return undefined;
  const author = await db
    .selectFrom('users')
    .select(['id', 'name', 'role', 'deletedAt'])
    .where('id', '=', row.authorId)
    .executeTakeFirst();
  if (!author) return undefined;
  const { authorId: _authorId, ...rest } = row;
  return { ...rest, targetType, targetId: id, author: { ...author, role: author.role as Role } };
}

/** O denunciante só denuncia o que ele mesmo pode ver; fora disso, `404`. */
async function assertReportable(trx: Database, user: ForumUser, target: CommunityTarget) {
  switch (target.targetType) {
    case 'case':
      if (target.caseStatus !== 'published') throw notFound();
      return;
    case 'case_comment':
      if (
        target.caseStatus !== 'published' ||
        target.deletedAt !== null ||
        target.hiddenAt !== null
      ) {
        throw notFound();
      }
      return;
    case 'message':
      // Só participante da conversa (spec 021); mensagem apagada ou já ocultada não se denuncia.
      await requireDmConversation(trx, user.id, target.conversationId);
      if (target.deletedAt !== null || target.hiddenAt !== null) throw notFound();
      return;
    case 'profile': {
      // "Quem pode ver o perfil" (spec 019): e-mail confirmado, conta que existe para os outros
      // e sem bloqueio do dono.
      const viewer = await loadProfileViewer(trx, user.id);
      const visible = await sql`
        SELECT 1 FROM users u
         WHERE u.id = ${target.targetId}::uuid AND ${MEMBER_EXISTS}
           AND ${notBlockedBy(viewer, sql.ref('u.id'))}`.execute(trx);
      if (visible.rows.length === 0) throw notFound();
      return;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Contexto da denúncia de mensagem

/** Uma mensagem do trecho copiado para `reports.context`. */
export interface ReportContextMessage {
  id: string;
  senderId: string;
  body: string;
  createdAt: string;
  /** Já estava ocultada pela moderação quando a denúncia foi feita. */
  hidden: boolean;
  /** É a mensagem denunciada. */
  reported: boolean;
}

/** `reports.context` de uma denúncia de mensagem. */
export interface ReportMessageContext {
  conversationId: string;
  messageId: string;
  messages: ReportContextMessage[];
}

/**
 * Copia a mensagem denunciada e até 10 antes e 10 depois, na ordem da conversa. Mensagem que o
 * autor apagou antes da denúncia não entra; a cópia não muda se ele apagar depois.
 */
async function copyMessageContext(
  trx: Database,
  target: CommunityTarget,
): Promise<ReportMessageContext> {
  const size = sql.lit(REPORT_MESSAGE_CONTEXT_SIZE);
  const result = await sql<{
    id: string;
    senderId: string;
    body: string;
    createdAt: Date;
    hidden: boolean;
  }>`
    WITH pivot AS (
      SELECT x.id, x.created_at, x.conversation_id FROM messages x
       WHERE x.id = ${target.targetId}::uuid),
    earlier AS (
      SELECT x.id, x.sender_id, x.body, x.created_at, x.hidden_at FROM messages x, pivot p
       WHERE x.conversation_id = p.conversation_id AND x.deleted_at IS NULL
         AND (x.created_at, x.id) < (p.created_at, p.id)
       ORDER BY x.created_at DESC, x.id DESC LIMIT ${size}),
    later AS (
      SELECT x.id, x.sender_id, x.body, x.created_at, x.hidden_at FROM messages x, pivot p
       WHERE x.conversation_id = p.conversation_id AND x.deleted_at IS NULL
         AND (x.created_at, x.id) > (p.created_at, p.id)
       ORDER BY x.created_at, x.id LIMIT ${size})
    SELECT s.id, s.sender_id, s.body, s.created_at, s.hidden_at IS NOT NULL AS hidden
      FROM (
        SELECT * FROM earlier
        UNION ALL
        SELECT x.id, x.sender_id, x.body, x.created_at, x.hidden_at
          FROM messages x JOIN pivot p ON p.id = x.id
        UNION ALL
        SELECT * FROM later) s
     ORDER BY s.created_at, s.id`.execute(trx);
  return {
    conversationId: target.conversationId as string,
    messageId: target.targetId,
    messages: result.rows.map((row) => ({
      id: row.id,
      senderId: row.senderId,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      hidden: row.hidden,
      reported: row.id === target.targetId,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Ocultar e reexibir (usados pela ocultação automática e pelas ações da equipe)

/**
 * Oculta case, comentário de case ou mensagem. `hiddenBy` nulo é a ocultação automática. Devolve
 * `true` quando o conteúdo estava visível: só então desconta o contador de comentários, estorna
 * os pontos de `case.published` e cabe avisar o autor. Case oculto perde o destaque.
 */
export async function hideCommunityContent(
  trx: Database,
  target: CommunityTarget,
  hiddenBy: string | null,
): Promise<boolean> {
  const wasVisible = target.hiddenAt === null;
  const hidden = { hiddenAt: sql<Date>`now()`, hiddenBy };
  switch (target.targetType) {
    case 'case':
      await trx
        .updateTable('cases')
        .set({ ...hidden, status: 'hidden', featuredAt: null })
        .where('id', '=', target.targetId)
        .execute();
      if (wasVisible) {
        await enqueueCasePublishedPoints(trx, {
          authorId: target.author.id,
          authorRole: target.author.role,
          caseId: target.targetId,
          reverse: true,
        });
      }
      break;
    case 'case_comment':
      await trx.updateTable('caseComments').set(hidden).where('id', '=', target.targetId).execute();
      if (wasVisible && target.caseId !== null) {
        await trx
          .updateTable('cases')
          .set({ commentsCount: sql<number>`greatest(comments_count - 1, 0)` })
          .where('id', '=', target.caseId)
          .execute();
      }
      break;
    case 'message':
      await trx.updateTable('messages').set(hidden).where('id', '=', target.targetId).execute();
      break;
    case 'profile':
      throw new TypeError('Perfil não se oculta (spec 026).');
  }
  return wasVisible;
}

/**
 * Reexibe. O case volta a `published`; o comentário volta a contar. Não devolve os pontos
 * estornados (spec 020) nem o destaque. Conteúdo que não estava oculto: sem efeito.
 */
export async function unhideCommunityContent(
  trx: Database,
  target: CommunityTarget,
): Promise<void> {
  if (target.hiddenAt === null) return;
  const shown = { hiddenAt: null, hiddenBy: null };
  switch (target.targetType) {
    case 'case':
      await trx
        .updateTable('cases')
        .set({ ...shown, status: 'published' })
        .where('id', '=', target.targetId)
        .execute();
      break;
    case 'case_comment':
      await trx.updateTable('caseComments').set(shown).where('id', '=', target.targetId).execute();
      if (target.caseId !== null) {
        await trx
          .updateTable('cases')
          .set({ commentsCount: sql<number>`comments_count + 1` })
          .where('id', '=', target.caseId)
          .execute();
      }
      break;
    case 'message':
      await trx.updateTable('messages').set(shown).where('id', '=', target.targetId).execute();
      break;
    case 'profile':
      throw new TypeError('Perfil não se oculta (spec 026).');
  }
}

/** `data` do aviso `moderation.content_hidden` ao autor: nunca leva o texto do conteúdo. */
export function hiddenNoticeData(target: CommunityTarget, reason: string) {
  return {
    reason,
    ...(target.caseId === null ? {} : { caseId: target.caseId, caseSlug: target.caseSlug }),
    ...(target.conversationId === null ? {} : { conversationId: target.conversationId }),
  };
}

/** RNF-02: case e comentário de case com 5 denunciantes distintos são ocultados. */
async function hideAutomatically(trx: Database, target: CommunityTarget): Promise<boolean> {
  if (target.targetType !== 'case' && target.targetType !== 'case_comment') return false;
  if (target.hiddenAt !== null) return false;
  const threshold = await forumLimit(trx, 'moderation.auto_hide_threshold', 5);
  const row = await trx
    .selectFrom('reports')
    .select(sql<number>`count(distinct reporter_id)::int`.as('count'))
    .where('targetType', '=', target.targetType)
    .where('targetId', '=', target.targetId)
    .where('status', '=', 'open')
    .executeTakeFirstOrThrow();
  if (row.count < threshold) return false;
  await hideCommunityContent(trx, target, null);
  await recordAudit(trx, {
    context: { origin: 'worker' },
    action: target.targetType === 'case' ? 'case.auto_hide' : 'case.comment_auto_hide',
    targetType: target.targetType,
    targetId: target.targetId,
    details: { reporters: row.count },
  });
  await notify(trx, 'moderation.content_hidden', target.author.id, {
    targetType: target.targetType,
    targetId: target.targetId,
    data: hiddenNoticeData(target, 'Ocultação automática por denúncias.'),
  });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Denunciar

export interface CreateReportInput {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details?: string | undefined;
}

async function createCommunityReport(
  db: Database,
  userId: string,
  input: CreateReportInput & { targetType: CommunityReportTarget },
) {
  const details = reportDetails(input);
  return db.transaction().execute(async (trx) => {
    const user = await lockForumAuthor(trx, userId);
    const target = await loadCommunityTarget(trx, input.targetType, input.targetId, true);
    if (!target) throw notFound();
    const existing = await trx
      .selectFrom('reports')
      .selectAll()
      .where('reporterId', '=', user.id)
      .where('targetType', '=', target.targetType)
      .where('targetId', '=', target.targetId)
      .executeTakeFirst();
    if (existing) return { created: false, report: reportView(existing) };
    await assertReportable(trx, user, target);
    if (target.author.id === user.id) {
      throw businessRule('report_own_content', 'Você não pode denunciar o próprio conteúdo.');
    }
    await assertReportQuota(trx, user.id);
    const context = target.targetType === 'message' ? await copyMessageContext(trx, target) : null;
    const row = await trx
      .insertInto('reports')
      .values({
        reporterId: user.id,
        targetType: target.targetType,
        targetId: target.targetId,
        reason: input.reason,
        details,
        context: context === null ? null : JSON.stringify(context),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const priority = await hideAutomatically(trx, target);
    // Denúncia contra a equipe é só do admin; o instrutor não recebe os alvos da Fase 6.
    const staff = await trx
      .selectFrom('users')
      .select('id')
      .where('deletedAt', 'is', null)
      .where('role', 'in', isStaffRole(target.author.role) ? ['admin'] : ['admin', 'manager'])
      .execute();
    await notify(
      trx,
      'report.created',
      staff.map(({ id }) => id),
      {
        actorId: user.id,
        targetType: 'report',
        targetId: row.id,
        data: {
          contentType: target.targetType,
          contentId: target.targetId,
          ...(target.caseId === null ? {} : { caseId: target.caseId }),
          priority,
        },
      },
    );
    return { created: true, report: reportView(row) };
  });
}

/**
 * `POST /reports` para os seis alvos (spec 026, RF-01). Devolve `{ created, report }`; denúncia
 * repetida do mesmo conteúdo devolve a existente com `created: false`.
 *
 * - `forum_topic` e `forum_post`: `createForumReport`, sem mudança.
 * - `case` e `case_comment`: conteúdo publicado e visível; com 5 denunciantes distintos é
 *   ocultado na hora (`report.created` com `priority: true`).
 * - `profile` (`targetId` é o usuário): quem pode ver o perfil (`403 email_not_verified` sem
 *   e-mail confirmado).
 * - `message`: só o outro participante; o servidor copia a mensagem e até 10 antes e 10 depois
 *   para `reports.context`.
 *
 * Erros: `404` conteúdo inexistente, que o denunciante não vê, ou conversa alheia; `422
 * report_own_content`; `422 report_reason_invalid`; `422 report_target_invalid`; `429` no limite
 * de 20 por dia.
 */
export async function createReport(db: Database, userId: string, input: CreateReportInput) {
  if (isForumReportTarget(input.targetType)) {
    return createForumReport(db, userId, input as CreateForumReportInput);
  }
  if (!isCommunityReportTarget(input.targetType)) throw targetTypeInvalid();
  return createCommunityReport(db, userId, { ...input, targetType: input.targetType });
}

/** `GET /me/reports`: as denúncias de quem pede, de todos os alvos, da mais nova à mais antiga. */
export async function listMyReports(db: Database, userId: string, input: CatalogPageInput = {}) {
  await getForumUser(db, userId);
  const scope = `my-reports/${userId}`;
  const params = readCatalogPageParams(input, scope, ['recent'], 'recent');
  let query = db.selectFrom('reports').selectAll().where('reporterId', '=', userId);
  if (params.afterId) query = query.where('id', '<', params.afterId);
  const rows = await query
    .orderBy('id', 'desc')
    .limit(params.limit + 1)
    .execute();
  return toCatalogPage(rows, params, scope, reportView);
}

// ---------------------------------------------------------------------------------------------
// Fila

export interface ModerationQueueInput extends CatalogPageInput {
  targetType?: ReportTargetType;
  status?: 'open' | 'resolved' | 'dismissed';
  reason?: ReportReason;
}

interface QueueRow {
  id: string;
  targetId: string;
  targetType: string;
  topicId: string | null;
  categoryId: string | null;
  caseId: string | null;
  authorId: string | null;
  authorName: string | null;
  authorDeletedAt: Date | null;
  title: string;
  hidden: boolean;
  reporterCount: number;
  firstReportedAt: Date;
}

/** Item da fila: o formato do fórum, com `topicId` e `categoryId` nulos fora dele, e `caseId`. */
function queueItem(row: QueueRow) {
  return {
    targetId: row.targetId,
    targetType: row.targetType as ReportTargetType,
    topicId: row.topicId,
    categoryId: row.categoryId,
    caseId: row.caseId,
    author: forumAuthor(row.authorId, row.authorName, row.authorDeletedAt),
    title: row.title,
    hidden: row.hidden,
    reporterCount: Math.max(row.reporterCount, 1),
    firstReportedAt: row.firstReportedAt,
  };
}

function communityQueueRows(user: ForumUser, input: ModerationQueueInput) {
  const types = isCommunityReportTarget(input.targetType)
    ? [input.targetType]
    : COMMUNITY_REPORT_TARGETS;
  return sql`
    SELECT g.target_id AS id, g.target_id, g.target_type, NULL::uuid AS topic_id,
           NULL::uuid AS category_id, coalesce(c.id, kc.id) AS case_id, u.id AS author_id,
           u.name AS author_name, u.deleted_at AS author_deleted_at,
           CASE g.target_type WHEN 'case' THEN c.title WHEN 'case_comment' THEN kc.title
                WHEN 'profile' THEN '@' || p.handle ELSE '' END AS title,
           g.reporter_count, g.first_reported_at,
           coalesce(c.hidden_at, m.hidden_at, x.hidden_at) IS NOT NULL AS hidden
      FROM (
        SELECT r.target_type, r.target_id, count(DISTINCT r.reporter_id)::int AS reporter_count,
               min(r.created_at) AS first_reported_at
          FROM reports r
         WHERE r.target_type IN (${sql.join(types)})
           AND r.status = ${input.status ?? 'open'}
           ${input.reason === undefined ? sql`` : sql`AND r.reason = ${input.reason}`}
         GROUP BY r.target_type, r.target_id) g
      LEFT JOIN cases c ON g.target_type = 'case' AND c.id = g.target_id
      LEFT JOIN case_comments m ON g.target_type = 'case_comment' AND m.id = g.target_id
      LEFT JOIN cases kc ON kc.id = m.case_id
      LEFT JOIN messages x ON g.target_type = 'message' AND x.id = g.target_id
      JOIN users u ON u.id = CASE g.target_type WHEN 'case' THEN c.author_id
             WHEN 'case_comment' THEN m.author_id WHEN 'message' THEN x.sender_id
             ELSE g.target_id END
      LEFT JOIN profiles p ON p.user_id = u.id
     WHERE (g.target_type <> 'profile' OR (u.deleted_at IS NULL AND p.user_id IS NOT NULL))
       ${user.role === 'admin' ? sql`` : sql`AND u.role = 'student'`}`;
}

/**
 * `GET /moderation/queue` com os seis alvos, agrupada por conteúdo e ordenada por denunciantes e
 * data. O instrutor só recebe o fórum dos próprios cursos; `case`, `case_comment`, `profile` e
 * `message` são de `manager` e `admin`; denúncia contra a equipe, só do `admin`. Aluno: `403`.
 */
export async function listModerationQueue(
  db: Database,
  userId: string,
  input: ModerationQueueInput = {},
) {
  const user = await getForumUser(db, userId);
  if (user.role === 'student') throw permissionDenied();
  if (input.targetType !== undefined && !REPORT_TARGET_TYPES.includes(input.targetType)) {
    throw targetTypeInvalid();
  }
  const scope = ['moderation-queue', input.status, input.targetType, input.reason]
    .map((part) => part ?? '')
    .join('/');
  const params = readCatalogPageParams(input, scope, ['priority'], 'priority');
  const parts: RawBuilder<unknown>[] = [];
  if (input.targetType === undefined || isForumReportTarget(input.targetType)) {
    const forum = forumQueueRows(db, user, input as ForumQueueInput);
    parts.push(sql`
      SELECT f.id, f.target_id, f.target_type, f.topic_id, f.category_id, NULL::uuid AS case_id,
             f.author_id, f.author_name, f.author_deleted_at, f.title, f.reporter_count,
             f.first_reported_at, f.hidden
        FROM (${forum}) AS f`);
  }
  if (
    mayModerateCommunity(user) &&
    (input.targetType === undefined || isCommunityReportTarget(input.targetType))
  ) {
    parts.push(communityQueueRows(user, input));
  }
  if (parts.length === 0) return { items: [], nextCursor: null };
  const items = () => sql<QueueRow>`(${sql.join(parts, sql` UNION ALL `)})`.as('items');
  let query = db.selectFrom(items()).selectAll();
  if (params.afterId) {
    const previous = await db
      .selectFrom(items())
      .selectAll()
      .where('targetId', '=', params.afterId)
      .executeTakeFirst();
    if (!previous) return { items: [], nextCursor: null };
    query = query.where((eb) =>
      eb.or([
        eb('reporterCount', '<', previous.reporterCount),
        eb.and([
          eb('reporterCount', '=', previous.reporterCount),
          eb('firstReportedAt', '>', previous.firstReportedAt),
        ]),
        eb.and([
          eb('reporterCount', '=', previous.reporterCount),
          eb('firstReportedAt', '=', previous.firstReportedAt),
          eb('targetId', '>', previous.targetId),
        ]),
      ]),
    );
  }
  const rows = await query
    .orderBy('reporterCount', 'desc')
    .orderBy('firstReportedAt')
    .orderBy('targetId')
    .limit(params.limit + 1)
    .execute();
  return toCatalogPage(rows, params, scope, queueItem);
}
