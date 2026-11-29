import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import {
  businessRule,
  conflict,
  notFound,
  permissionDenied,
  validationFailed,
} from '../../errors/domain-error.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { type AuditContext, recordAudit } from '../audit/record.ts';
import {
  type CatalogPageInput,
  readCatalogPageParams,
  toCatalogPage,
} from '../catalog/read-common.ts';
import { type ForumUser, getForumUser } from '../entitlements/forum-access.ts';
import { forumAuthor } from '../forum/read.ts';
import { notify } from '../notifications/central/notify.ts';
import { isForumStaff } from '../permissions/forum.ts';
import { mayModerateAuthor, mayModerateCommunity } from '../permissions/moderation.ts';
import { profileCover } from '../profiles/common.ts';
import { refreshProfileCompleteness } from '../profiles/completeness.ts';
import {
  type CommunityReportTarget,
  type CommunityTarget,
  hiddenNoticeData,
  hideCommunityContent,
  isCommunityReportTarget,
  isForumReportTarget,
  loadCommunityTarget,
  type ReportMessageContext,
  type ReportTargetType,
  unhideCommunityContent,
} from './community-reports.ts';
import {
  actionReason,
  actionRecord,
  applyForumModerationAction,
  type ForumActionInput,
  forumModerationRecord,
  readForumModerationTarget,
} from './forum-actions.ts';

// Ações de moderação e detalhe da fila para os alvos da Fase 6 (spec 026, "Alvos da Fase 6";
// tarefa 915). As funções sem "Forum" no nome atendem os seis alvos e delegam os do fórum a
// `forum-actions.ts`, cujo comportamento não muda.

/** Campos que "limpar perfil" esvazia (spec 026). */
export const PROFILE_CLEAR_FIELDS = [
  'avatar',
  'cover',
  'headline',
  'about',
  'city',
  'links',
  'skills',
] as const;
export type ProfileClearField = (typeof PROFILE_CLEAR_FIELDS)[number];

export const MODERATION_ACTIONS = [
  'dismiss',
  'hide',
  'unhide',
  'edit',
  'close',
  'clear_profile',
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** Ações da equipe por alvo da Fase 6; advertir e suspender agem sobre a conta, à parte. */
const COMMUNITY_ACTIONS: Record<CommunityReportTarget, readonly ModerationAction[]> = {
  case: ['dismiss', 'hide', 'unhide'],
  case_comment: ['dismiss', 'hide', 'unhide'],
  message: ['dismiss', 'hide', 'unhide'],
  profile: ['dismiss', 'clear_profile'],
};

const AUDIT_PREFIX: Record<CommunityReportTarget, string> = {
  case: 'case.',
  case_comment: 'case.comment_',
  message: 'message.',
  profile: 'profile.',
};

export interface ModerationActionInput {
  action: ModerationAction;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  /** Só na ação `edit` (fórum). */
  bodyMd?: string | undefined;
  /** Só na ação `clear_profile`: ao menos um de `PROFILE_CLEAR_FIELDS`. */
  fields?: readonly ProfileClearField[] | undefined;
}

function actionInvalid() {
  return businessRule(
    'moderation_action_invalid',
    'Esta ação não se aplica a este tipo de conteúdo.',
  );
}

/** O alvo, no alcance de quem modera: `403` para instrutor, aluno e conta da equipe sem admin. */
async function requireCommunityTarget(
  db: Database,
  actor: ForumUser,
  targetType: CommunityReportTarget,
  targetId: unknown,
  lock = false,
): Promise<CommunityTarget> {
  if (!mayModerateCommunity(actor)) throw permissionDenied();
  const target = await loadCommunityTarget(db, targetType, targetId, lock);
  if (!target) throw notFound();
  if (!mayModerateAuthor(actor.role, target.author.role)) throw permissionDenied();
  return target;
}

function readClearFields(fields: unknown): ProfileClearField[] {
  const valid =
    Array.isArray(fields) &&
    fields.length > 0 &&
    fields.every((field) => (PROFILE_CLEAR_FIELDS as readonly unknown[]).includes(field));
  if (!valid) {
    throw validationFailed([
      {
        path: 'body.fields',
        message: `Informe ao menos um de: ${PROFILE_CLEAR_FIELDS.join(', ')}.`,
      },
    ]);
  }
  return [...new Set(fields as ProfileClearField[])];
}

/**
 * Esvazia os campos pedidos do perfil. Devolve o que havia, para a auditoria: os textos
 * anteriores e os identificadores da foto e da capa (que só perdem a referência; o expurgo de
 * imagens cuida do arquivo).
 */
async function clearProfile(trx: Database, userId: string, fields: readonly ProfileClearField[]) {
  const before = await trx
    .selectFrom('profiles')
    .select(['headline', 'city', 'aboutMd', 'links', 'skills', 'avatarImageId', 'coverImageId'])
    .where('userId', '=', userId)
    .executeTakeFirst();
  if (!before) throw notFound();
  const has = (field: ProfileClearField) => fields.includes(field);
  await trx
    .updateTable('profiles')
    .set({
      ...(has('avatar') ? { avatarImageId: null } : {}),
      ...(has('cover') ? { coverImageId: null } : {}),
      ...(has('headline') ? { headline: null } : {}),
      ...(has('city') ? { city: null } : {}),
      ...(has('about') ? { aboutMd: null, aboutHtml: null } : {}),
      ...(has('links') ? { links: JSON.stringify([]) } : {}),
      ...(has('skills') ? { skills: [] } : {}),
    })
    .where('userId', '=', userId)
    .execute();
  await refreshProfileCompleteness(trx, userId);
  // O "sobre" por último: é o texto longo, e o limite de 8 KB da auditoria corta o que sobra.
  return {
    ...(has('avatar') ? { avatarImageId: before.avatarImageId } : {}),
    ...(has('cover') ? { coverImageId: before.coverImageId } : {}),
    ...(has('headline') ? { headline: before.headline } : {}),
    ...(has('city') ? { city: before.city } : {}),
    ...(has('links') ? { links: before.links } : {}),
    ...(has('skills') ? { skills: before.skills } : {}),
    ...(has('about') ? { aboutMd: before.aboutMd } : {}),
  };
}

async function applyCommunityAction(
  trx: Database,
  actor: ForumUser,
  input: ModerationActionInput & { targetType: CommunityReportTarget },
  context: AuditContext,
) {
  const reason = actionReason(input.reason);
  const { action, targetType } = input;
  if (!COMMUNITY_ACTIONS[targetType].includes(action)) throw actionInvalid();
  const fields = action === 'clear_profile' ? readClearFields(input.fields) : [];
  const target = await requireCommunityTarget(trx, actor, targetType, input.targetId, true);
  let auditDetails: Record<string, unknown> = {};
  switch (action) {
    case 'hide': {
      if (target.deletedAt !== null) throw notFound();
      if (targetType === 'case' && target.caseStatus === 'draft') {
        throw conflict('case_not_published', 'O case não está publicado.');
      }
      const wasVisible = await hideCommunityContent(trx, target, actor.id);
      if (wasVisible) {
        await notify(trx, 'moderation.content_hidden', target.author.id, {
          actorId: actor.id,
          targetType,
          targetId: target.targetId,
          data: hiddenNoticeData(target, reason),
        });
      }
      break;
    }
    case 'unhide':
      if (target.deletedAt !== null) throw notFound();
      await unhideCommunityContent(trx, target);
      break;
    case 'clear_profile':
      auditDetails = { fields, before: await clearProfile(trx, target.targetId, fields) };
      await notify(trx, 'moderation.content_hidden', target.author.id, {
        actorId: actor.id,
        targetType,
        targetId: target.targetId,
        data: { reason, fields },
      });
      break;
    default:
      break;
  }
  await trx
    .updateTable('reports')
    .set({
      status: action === 'dismiss' ? 'dismissed' : 'resolved',
      resolvedBy: actor.id,
      resolvedAt: sql<Date>`now()`,
      resolution: reason,
    })
    .where('targetType', '=', targetType)
    .where('targetId', '=', target.targetId)
    .where('status', '=', 'open')
    .execute();
  const code =
    action === 'dismiss'
      ? 'report.resolve'
      : `${AUDIT_PREFIX[targetType]}${action === 'clear_profile' ? 'clear' : action}`;
  return actionRecord(
    trx,
    actor,
    { action, targetType, targetId: target.targetId, userId: target.author.id, reason },
    { code, details: auditDetails },
    context,
  );
}

/**
 * `POST /moderation/actions` para os seis alvos. Resolve todas as denúncias abertas do conteúdo,
 * grava `moderation_actions` e a auditoria, e devolve o registro da ação.
 *
 * - Fórum: `applyForumModerationAction`, sem mudança (`dismiss`, `hide`, `unhide`, `edit`,
 *   `close`).
 * - `case`, `case_comment`, `message`: `dismiss`, `hide`, `unhide`. Ocultar avisa o autor
 *   (`moderation.content_hidden`); no case, estorna `case.published` e tira o destaque; no
 *   comentário, desconta o contador (reexibir devolve o contador, não os pontos).
 * - `profile`: `dismiss` e `clear_profile` com `fields`; o que havia vai para a auditoria.
 *
 * Erros: `403` para instrutor, aluno, moderador suspenso e conta da equipe sem ser admin; `404`
 * alvo inexistente (ou comentário e mensagem já apagados, ao ocultar ou reexibir); `409
 * case_not_published` ao ocultar rascunho; `422 moderation_action_invalid` para ação que o alvo
 * não aceita; `422 moderation_reason_required`; `400 validation_failed` em `body.fields`.
 */
export async function applyModerationAction(
  db: Database,
  userId: string,
  input: ModerationActionInput,
  context: AuditContext = { origin: 'admin_panel' },
) {
  if (isForumReportTarget(input.targetType)) {
    if (input.action === 'clear_profile') throw actionInvalid();
    return applyForumModerationAction(db, userId, input as ForumActionInput, context);
  }
  if (!isCommunityReportTarget(input.targetType)) {
    throw businessRule('report_target_invalid', 'Tipo de conteúdo desconhecido.');
  }
  const targetType = input.targetType;
  return db
    .transaction()
    .execute(async (trx) =>
      applyCommunityAction(trx, await getForumUser(trx, userId), { ...input, targetType }, context),
    );
}

// ---------------------------------------------------------------------------------------------
// Histórico

function moderationHistoryQuery(db: Database, targetUserId: string) {
  return db
    .selectFrom('moderationActions')
    .innerJoin('users', 'users.id', 'moderationActions.moderatorId')
    .selectAll('moderationActions')
    .select(['users.name as moderatorName', 'users.deletedAt as moderatorDeletedAt'])
    .where('targetUserId', '=', targetUserId);
}

/**
 * `GET /users/{id}/moderation-history` com as ações sobre todos os alvos (fórum, case,
 * comentário, perfil, mensagem e a própria conta). Só `manager` e `admin`; histórico de conta da
 * equipe, só o `admin`.
 */
export async function listUserModerationHistory(
  db: Database,
  actorId: string,
  targetUserId: string,
  input: CatalogPageInput = {},
) {
  const actor = await getForumUser(db, actorId);
  if (!isForumStaff(actor)) throw permissionDenied();
  const target = await db
    .selectFrom('users')
    .select(['id', 'role'])
    .where('id', '=', targetUserId)
    .executeTakeFirst();
  if (!target) throw notFound();
  if (!mayModerateAuthor(actor.role, target.role)) throw permissionDenied();
  const scope = `moderation-history/${targetUserId}`;
  const params = readCatalogPageParams(input, scope, ['recent'], 'recent');
  let query = moderationHistoryQuery(db, targetUserId);
  if (params.afterId) query = query.where('moderationActions.id', '<', params.afterId);
  const rows = await query
    .orderBy('moderationActions.id', 'desc')
    .limit(params.limit + 1)
    .execute();
  return toCatalogPage(rows, params, scope, forumModerationRecord);
}

// ---------------------------------------------------------------------------------------------
// Detalhe de um item da fila

/** O que acompanha o conteúdo denunciado, por tipo de alvo. */
export type ModerationTargetContext =
  | {
      kind: 'case';
      case: { id: string; slug: string | null; title: string; summary: string; status: string };
    }
  | {
      kind: 'case_comment';
      case: { id: string; slug: string | null; title: string; status: string };
      parentCommentId: string | null;
    }
  | {
      kind: 'profile';
      profile: {
        userId: string;
        handle: string;
        name: string;
        headline: string | null;
        city: string | null;
        aboutHtml: string | null;
        links: { label: string; url: string }[];
        skills: string[];
        avatarUrl: string | null;
        coverUrl: string | null;
      };
    }
  | {
      kind: 'message';
      conversationId: string;
      /** O trecho copiado na denúncia, na ordem da conversa. Texto simples: a tela escapa. */
      messages: {
        id: string;
        sender: ReturnType<typeof forumAuthor>;
        /** Quem enviou é o autor da mensagem denunciada. */
        fromAuthor: boolean;
        body: string;
        createdAt: string;
        hidden: boolean;
        reported: boolean;
      }[];
    };

function readMessageContext(value: unknown): ReportMessageContext | null {
  if (typeof value !== 'object' || value === null) return null;
  const context = value as Partial<ReportMessageContext>;
  return typeof context.conversationId === 'string' && Array.isArray(context.messages)
    ? (context as ReportMessageContext)
    : null;
}

async function targetContext(
  db: Database,
  target: CommunityTarget,
  stored: ReportMessageContext | null,
): Promise<ModerationTargetContext | null> {
  switch (target.targetType) {
    case 'case':
    case 'case_comment': {
      const row = await db
        .selectFrom('cases')
        .select(['id', 'slug', 'title', 'summary', 'status'])
        .where('id', '=', target.caseId as string)
        .executeTakeFirstOrThrow();
      if (target.targetType === 'case') return { kind: 'case', case: row };
      const { summary: _summary, ...ref } = row;
      return { kind: 'case_comment', case: ref, parentCommentId: target.parentCommentId };
    }
    case 'profile': {
      const row = await db
        .selectFrom('profiles')
        .select([
          'handle',
          'headline',
          'city',
          'aboutHtml',
          'links',
          'skills',
          'avatarImageId',
          'coverImageId',
        ])
        .where('userId', '=', target.targetId)
        .executeTakeFirstOrThrow();
      const links = Array.isArray(row.links) ? row.links : [];
      return {
        kind: 'profile',
        profile: {
          userId: target.targetId,
          handle: row.handle,
          name: target.author.name,
          headline: row.headline,
          city: row.city,
          aboutHtml: row.aboutHtml,
          links: links.flatMap((link) => {
            const { label, url } = (link ?? {}) as { label?: unknown; url?: unknown };
            return typeof label === 'string' && typeof url === 'string' ? [{ label, url }] : [];
          }),
          skills: row.skills,
          avatarUrl: avatarUrlFor(row.avatarImageId),
          coverUrl: profileCover(row.coverImageId)?.url ?? null,
        },
      };
    }
    case 'message': {
      if (stored === null) return null;
      const ids = [...new Set(stored.messages.map((message) => message.senderId))];
      const senders =
        ids.length === 0
          ? []
          : await db
              .selectFrom('users')
              .select(['id', 'name', 'deletedAt'])
              .where('id', 'in', ids)
              .execute();
      const byId = new Map(senders.map((sender) => [sender.id, sender]));
      return {
        kind: 'message',
        conversationId: stored.conversationId,
        messages: stored.messages.map((message) => {
          const sender = byId.get(message.senderId);
          return {
            id: message.id,
            sender: forumAuthor(message.senderId, sender?.name ?? null, sender?.deletedAt ?? null),
            fromAuthor: message.senderId === target.author.id,
            body: message.body,
            createdAt: message.createdAt,
            hidden: message.hidden,
            reported: message.reported,
          };
        }),
      };
    }
  }
}

async function readCommunityModerationTarget(
  db: Database,
  actorId: string,
  targetType: CommunityReportTarget,
  targetId: string,
  context: AuditContext,
) {
  const actor = await getForumUser(db, actorId);
  const target = await requireCommunityTarget(db, actor, targetType, targetId);
  const rows = await db
    .selectFrom('reports')
    .leftJoin('users', 'users.id', 'reports.reporterId')
    .selectAll('reports')
    .select(['users.name as reporterName', 'users.deletedAt as reporterDeletedAt'])
    .where('reports.targetType', '=', targetType)
    .where('reports.targetId', '=', target.targetId)
    .orderBy('reports.createdAt')
    .execute();
  const first = rows[0];
  if (!first) throw notFound();
  const withContext = rows.find((row) => readMessageContext(row.context) !== null);
  const stored = readMessageContext(withContext?.context);
  if (targetType === 'message') {
    // Único caso em que a equipe lê mensagens diretas (spec 021): a leitura fica registrada,
    // com o moderador e a denúncia, sem o texto.
    await recordAudit(db, {
      context: { ...context, actorUserId: actor.id, actorRole: actor.role },
      action: 'moderation.dm_context_viewed',
      targetType: 'report',
      targetId: (withContext ?? first).id,
      details: { messageId: target.targetId, conversationId: target.conversationId },
    });
  }
  const history = await moderationHistoryQuery(db, target.author.id)
    .orderBy('moderationActions.id', 'desc')
    .limit(25)
    .execute();
  return {
    item: {
      targetType,
      targetId: target.targetId,
      topicId: null,
      categoryId: null,
      caseId: target.caseId,
      author: forumAuthor(target.author.id, target.author.name, target.author.deletedAt),
      title: target.title,
      hidden: target.hiddenAt !== null,
      reporterCount: new Set(rows.map(({ reporterId }) => reporterId).filter(Boolean)).size || 1,
      firstReportedAt: first.createdAt,
    },
    bodyHtml: target.bodyHtml,
    context: await targetContext(db, target, stored),
    reports: rows.map((row) => ({
      id: row.id,
      reporter:
        row.reporterId === null
          ? null
          : forumAuthor(row.reporterId, row.reporterName, row.reporterDeletedAt),
      reason: row.reason,
      details: row.details,
      status: row.status,
      createdAt: row.createdAt,
    })),
    history: history.map(forumModerationRecord),
  };
}

/**
 * `GET /moderation/queue/{targetType}/{targetId}` para os seis alvos: o item, o conteúdo
 * (`bodyHtml`), o `context` do alvo, as denúncias e o histórico do autor. No fórum é
 * `readForumModerationTarget` com `context: null` e `caseId: null`.
 *
 * `bodyHtml` é o HTML saneado do case, do comentário ou do "sobre" do perfil; nulo para
 * mensagem, cujo texto vem em `context.messages` (a cópia feita na denúncia, nunca a conversa).
 * Abrir o item de uma mensagem grava `moderation.dm_context_viewed` na auditoria.
 *
 * Erros: `403` fora do alcance (instrutor nos alvos da Fase 6; conta da equipe sem ser admin);
 * `404` alvo inexistente ou sem denúncia.
 */
export async function readModerationTarget(
  db: Database,
  actorId: string,
  targetType: ReportTargetType,
  targetId: string,
  context: AuditContext = { origin: 'admin_panel' },
) {
  if (isForumReportTarget(targetType)) {
    const view = await readForumModerationTarget(db, actorId, targetType, targetId);
    return { ...view, item: { ...view.item, caseId: null }, context: null };
  }
  if (!isCommunityReportTarget(targetType)) throw notFound();
  return readCommunityModerationTarget(db, actorId, targetType, targetId, context);
}
