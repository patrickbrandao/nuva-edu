// Aba "Atividade" do perfil (spec 019): tópicos e respostas do membro no fórum, só os de
// categorias que quem olha pode ler. A decisão de leitura é a do fórum (`readableForumTopics`),
// nunca refeita aqui.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { getForumUser } from '../entitlements/forum-access.ts';
import { readableForumTopics } from '../forum/read.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  loadProfileViewer,
  type ProfilePage,
  readProfilePageLimit,
  requireProfileTarget,
  timestampCursorColumn,
} from './common.ts';
import type { ProfileListInput } from './social.ts';

/** Uma publicação do membro no fórum. */
export interface ProfileActivityItem {
  kind: 'topic' | 'post';
  /** Id do tópico (`topic`) ou da resposta (`post`). */
  id: string;
  topicId: string;
  topicTitle: string;
  categoryId: string;
  createdAt: Date;
}

/**
 * `GET /members/{handle}/activity`: tópicos e respostas do membro, do mais recente ao mais
 * antigo. Só entra o que está em tópico que quem olha pode ler agora; publicação oculta pela
 * moderação ou removida não aparece, nem para o próprio dono (ele as vê no fórum). `404` como em
 * `getMemberProfile`.
 */
export async function listMemberActivity(
  db: Database,
  viewerId: string,
  handle: unknown,
  input: ProfileListInput = {},
): Promise<ProfilePage<ProfileActivityItem>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  const limit = readProfilePageLimit(input.limit);
  const scope = `activity:${target.userId}`;
  const forumUser = await getForumUser(db, viewer.id);
  const readable = () =>
    readableForumTopics(db, forumUser)
      .clearSelect()
      .select('forumTopics.id')
      .where('forumTopics.deletedAt', 'is', null)
      .where('forumTopics.hiddenAt', 'is', null);

  const topics = db
    .selectFrom('forumTopics as t')
    .select([
      sql<'topic' | 'post'>`'topic'`.as('kind'),
      't.id',
      't.id as topicId',
      't.title as topicTitle',
      't.categoryId',
      't.createdAt',
    ])
    .where('t.authorId', '=', target.userId)
    .where('t.id', 'in', readable());
  const posts = db
    .selectFrom('forumPosts as fp')
    .innerJoin('forumTopics as t', 't.id', 'fp.topicId')
    .select([
      sql<'topic' | 'post'>`'post'`.as('kind'),
      'fp.id',
      'fp.topicId',
      't.title as topicTitle',
      't.categoryId',
      'fp.createdAt',
    ])
    .where('fp.authorId', '=', target.userId)
    .where('fp.deletedAt', 'is', null)
    .where('fp.hiddenAt', 'is', null)
    .where('fp.topicId', 'in', readable());

  let query = db
    .selectFrom(topics.unionAll(posts).as('a'))
    .selectAll('a')
    .select(timestampCursorColumn(sql.ref('a.createdAt')).as('cursorAt'));
  if (input.cursor !== undefined) {
    const [at, id] = decodeProfileCursor(input.cursor, scope, 2);
    query = query.where(
      sql<boolean>`(${sql.ref('a.createdAt')}, ${sql.ref('a.id')})
        < (${cursorTimestamp(at)}::timestamptz, ${cursorUuid(id)}::uuid)`,
    );
  }
  const rows = await query
    .orderBy('a.createdAt', 'desc')
    .orderBy('a.id', 'desc')
    .limit(limit + 1)
    .execute();
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ cursorAt: _cursorAt, ...item }) => item),
    nextCursor:
      rows.length > limit && last ? encodeProfileCursor(scope, [last.cursorAt, last.id]) : null,
  };
}
