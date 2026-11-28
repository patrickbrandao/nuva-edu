// Leituras do perfil (spec 019): o próprio, o de um terceiro pelo handle e o da ficha do admin.
// Nenhuma devolve e-mail, CPF/CNPJ nem dado de compra.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound } from '../../errors/domain-error.ts';
import { avatarUrlFor } from '../accounts/session-view.ts';
import { type CatalogCover, catalogCover } from '../catalog/read-common.ts';
import {
  countsOfStats,
  lastActivityOf,
  loadCourseStats,
  type ProgressCounts,
} from '../learning/common.ts';
import { type ActivityMap, getMyActivity } from '../learning/shelf.ts';
import { assertCan, type PermissionUser } from '../permissions/matrix.ts';
import type { Role } from '../permissions/roles.ts';
import {
  isProfileUserId,
  loadProfileViewer,
  MEMBER_EXISTS,
  PRESENCE_COLUMNS,
  type ProfileBadge,
  type ProfileCover,
  type ProfilePresence,
  profileBadge,
  profileCover,
  requireProfileTarget,
  toPresence,
} from './common.ts';
import { type ProfileCompleteness, profileCompleteness } from './completeness.ts';
import type { ProfileLink } from './edit.ts';
import { nextProfileHandleChangeAt } from './handle.ts';

/** Um curso da "Jornada": publicado e com progresso do dono do perfil. */
export interface ProfileJourneyCourse {
  course: { id: string; slug: string; title: string; cover: CatalogCover | null };
  progress: ProgressCounts;
}

/** O que qualquer membro logado vê de um perfil. */
export interface ProfileView {
  userId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  cover: ProfileCover | null;
  badge: ProfileBadge;
  headline: string | null;
  city: string | null;
  /** HTML saneado do "sobre" (ADR 0027). */
  aboutHtml: string | null;
  links: ProfileLink[];
  skills: string[];
  available: boolean;
  /** "Aceito mensagens de alunos"; a regra de quem pode enviar é da spec 021. */
  acceptsDm: boolean;
  presence: ProfilePresence | null;
  followers: number;
  following: number;
  pointsTotal: number;
  pointsWeek: number;
  levelPosition: number;
  memberSince: Date;
  /** `null` quando o dono ocultou a jornada. */
  journey: ProfileJourneyCourse[] | null;
  /** Mapa de atividade dos últimos 12 meses, no fuso do dono. */
  activity: ActivityMap;
}

/** `GET /members/{handle}`: o perfil e a relação de quem olha com ele. */
export interface MemberProfile extends ProfileView {
  viewer: {
    isSelf: boolean;
    /** Quem olha segue o dono. */
    following: boolean;
    /** O dono segue quem olha. */
    followsYou: boolean;
    /** Quem olha bloqueou o dono. */
    blocked: boolean;
  };
}

/** As opções do perfil, vistas pelo dono e pela equipe. */
export interface ProfileSettings {
  directoryVisible: boolean;
  presenceHidden: boolean;
  journeyHidden: boolean;
  /** `null`: vale o fuso da escola. */
  timezone: string | null;
}

/** `GET /me/profile`: o perfil do dono, com o Markdown, as opções e o quadro de completude. */
export interface MyProfile extends ProfileView {
  aboutMd: string | null;
  settings: ProfileSettings;
  completeness: ProfileCompleteness;
  handleChange: {
    /** `null`: nunca trocou (o handle é o do cadastro ou o provisório). */
    changedAt: Date | null;
    /** Quando a próxima troca passa a ser aceita; `null` = já pode. */
    nextChangeAt: Date | null;
  };
}

/** `GET /users/{id}/profile` (admin): o perfil na ficha do usuário. */
export interface StaffProfileView extends ProfileView {
  aboutMd: string | null;
  settings: ProfileSettings;
  /** Percentual de completude (o quadro com o próximo passo é só do dono). */
  completenessPercent: number;
  handleChangedAt: Date | null;
}

interface ProfileRow {
  userId: string;
  handle: string;
  handleChangedAt: Date | null;
  name: string;
  role: string;
  memberSince: Date;
  avatarImageId: string | null;
  coverImageId: string | null;
  headline: string | null;
  city: string | null;
  aboutMd: string | null;
  aboutHtml: string | null;
  links: unknown;
  skills: string[];
  available: boolean;
  acceptsDm: boolean;
  directoryVisible: boolean;
  presenceHidden: boolean;
  journeyHidden: boolean;
  timezone: string | null;
  pointsTotal: number;
  pointsWeek: number;
  levelPosition: number;
  seenAt: Date | null;
  online: boolean;
  followers: number;
  following: number;
  viewerFollows: boolean;
  followsViewer: boolean;
  viewerBlocked: boolean;
  now: Date;
}

async function loadProfileRow(
  db: Database,
  userId: string,
  viewerId: string | null,
): Promise<ProfileRow | undefined> {
  const viewer = viewerId === null ? sql`NULL::uuid` : sql`${viewerId}::uuid`;
  const result = await sql<ProfileRow>`
    SELECT p.user_id, p.handle, p.handle_changed_at, u.name, u.role, u.created_at AS member_since,
           p.avatar_image_id, p.cover_image_id, p.headline, p.city, p.about_md, p.about_html,
           p.links, p.skills, p.available, p.accepts_dm, p.directory_visible, p.presence_hidden,
           p.journey_hidden, p.timezone, p.points_total, p.points_week, p.level_position,
           ${PRESENCE_COLUMNS},
           (SELECT count(*)::int FROM follows f JOIN users u ON u.id = f.follower_id
             WHERE f.followed_id = p.user_id AND ${MEMBER_EXISTS}) AS followers,
           (SELECT count(*)::int FROM follows f JOIN users u ON u.id = f.followed_id
             WHERE f.follower_id = p.user_id AND ${MEMBER_EXISTS}) AS following,
           EXISTS (SELECT 1 FROM follows f
                    WHERE f.follower_id = ${viewer} AND f.followed_id = p.user_id)
             AS viewer_follows,
           EXISTS (SELECT 1 FROM follows f
                    WHERE f.follower_id = p.user_id AND f.followed_id = ${viewer})
             AS follows_viewer,
           EXISTS (SELECT 1 FROM user_blocks b
                    WHERE b.blocker_id = ${viewer} AND b.blocked_id = p.user_id)
             AS viewer_blocked,
           now() AS now
      FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ${userId}::uuid AND u.deleted_at IS NULL`.execute(db);
  return result.rows[0];
}

function toLinks(value: unknown): ProfileLink[] {
  if (!Array.isArray(value)) return [];
  const links: ProfileLink[] = [];
  for (const item of value as unknown[]) {
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    if (typeof record.label === 'string' && typeof record.url === 'string') {
      links.push({ label: record.label, url: record.url });
    }
  }
  return links;
}

/** Cursos mostrados na jornada, no máximo. */
export const PROFILE_JOURNEY_LIMIT = 50;

/**
 * A jornada (spec 019, "Decisões da Fase 6"): cursos publicados e não arquivados em que o dono
 * tem progresso, com o percentual da 014; em andamento antes dos concluídos, do mais recente ao
 * mais antigo.
 */
async function loadJourney(db: Database, userId: string): Promise<ProfileJourneyCourse[]> {
  const courses = await sql<{
    id: string;
    slug: string;
    title: string;
    coverImageId: string | null;
  }>`
    SELECT c.id, c.slug, c.title, c.cover_image_id
      FROM courses c
     WHERE c.status = 'published' AND c.archived_at IS NULL
       AND EXISTS (
         SELECT 1 FROM lesson_progress lp
          WHERE lp.user_id = ${userId}::uuid AND lp.course_id = c.id)
     LIMIT ${sql.lit(PROFILE_JOURNEY_LIMIT)}`.execute(db);
  const stats = await loadCourseStats(
    db,
    userId,
    courses.rows.map((course) => course.id),
  );
  const items: (ProfileJourneyCourse & { at: number })[] = [];
  for (const course of courses.rows) {
    const courseStats = stats.get(course.id);
    if (!courseStats) continue;
    const progress = countsOfStats(courseStats);
    if (progress.state === 'not_started') continue;
    items.push({
      course: {
        id: course.id,
        slug: course.slug,
        title: course.title,
        cover: catalogCover(course.coverImageId),
      },
      progress,
      at: lastActivityOf(courseStats)?.getTime() ?? 0,
    });
  }
  items.sort(
    (a, b) =>
      Number(a.progress.state === 'completed') - Number(b.progress.state === 'completed') ||
      b.at - a.at,
  );
  return items.map(({ at: _at, ...item }) => item);
}

async function toView(db: Database, row: ProfileRow, showJourney: boolean): Promise<ProfileView> {
  return {
    userId: row.userId,
    handle: row.handle,
    name: row.name,
    avatarUrl: avatarUrlFor(row.avatarImageId),
    cover: profileCover(row.coverImageId),
    badge: profileBadge(row.role),
    headline: row.headline,
    city: row.city,
    aboutHtml: row.aboutHtml,
    links: toLinks(row.links),
    skills: row.skills,
    available: row.available,
    acceptsDm: row.acceptsDm,
    presence: toPresence(row),
    followers: row.followers,
    following: row.following,
    pointsTotal: row.pointsTotal,
    pointsWeek: row.pointsWeek,
    levelPosition: row.levelPosition,
    memberSince: row.memberSince,
    journey: showJourney ? await loadJourney(db, row.userId) : null,
    activity: await getMyActivity(db, { id: row.userId, role: row.role as Role }),
  };
}

function settingsOf(row: ProfileRow): ProfileSettings {
  return {
    directoryVisible: row.directoryVisible,
    presenceHidden: row.presenceHidden,
    journeyHidden: row.journeyHidden,
    timezone: row.timezone,
  };
}

/**
 * `GET /me/profile`: o próprio perfil. O dono vê a própria jornada mesmo oculta
 * (`settings.journeyHidden` diz o que os outros veem) e o quadro de completude com o próximo
 * passo. Não exige e-mail confirmado: é a tela de edição da própria conta. Recria a linha de
 * `profiles` se faltar.
 */
export async function getMyProfile(db: Database, userId: string): Promise<MyProfile> {
  if (!isProfileUserId(userId)) throw notFound();
  let row = await loadProfileRow(db, userId, userId);
  if (!row) {
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', userId)
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!user) throw notFound();
    await db
      .insertInto('profiles')
      .values({ userId })
      .onConflict((oc) => oc.column('userId').doNothing())
      .execute();
    row = await loadProfileRow(db, userId, userId);
    if (!row) throw notFound();
  }
  const nextChangeAt = nextProfileHandleChangeAt(row.handleChangedAt);
  return {
    ...(await toView(db, row, true)),
    aboutMd: row.aboutMd,
    settings: settingsOf(row),
    completeness: profileCompleteness(row),
    handleChange: {
      changedAt: row.handleChangedAt,
      nextChangeAt:
        nextChangeAt !== null && nextChangeAt.getTime() > row.now.getTime() ? nextChangeAt : null,
    },
  };
}

/**
 * `GET /members/{handle}`: o perfil de um membro, para quem está logado com e-mail confirmado
 * (`403 email_not_verified` sem confirmação). `404` para handle inexistente, conta removida,
 * suspensão `full` e para quem foi bloqueado pelo dono; a suspensão `posting` não esconde o
 * perfil, e `directory_visible = false` também não (o perfil abre pelo link). Sem o quadro de
 * completude, sem as opções e sem o Markdown: são só do dono.
 */
export async function getMemberProfile(
  db: Database,
  viewerId: string,
  handle: unknown,
): Promise<MemberProfile> {
  const viewer = await loadProfileViewer(db, viewerId);
  const target = await requireProfileTarget(db, viewer, handle);
  const row = await loadProfileRow(db, target.userId, viewer.id);
  if (!row) throw notFound();
  const isSelf = row.userId === viewer.id;
  return {
    ...(await toView(db, row, isSelf || !row.journeyHidden)),
    viewer: {
      isSelf,
      following: row.viewerFollows,
      followsYou: row.followsViewer,
      blocked: row.viewerBlocked,
    },
  };
}

/**
 * `GET /users/{id}/profile` (admin-api): o perfil na ficha do usuário, para quem tem
 * `users.view_private` (`403 permission_denied` sem ela). Mostra também conta suspensa e a
 * jornada oculta; conta removida ou inexistente: `404`. Não há edição do perfil alheio: limpar
 * campos é a ação `clear_profile` da moderação (spec 026).
 */
export async function getUserProfileForStaff(
  db: Database,
  actor: PermissionUser,
  userId: unknown,
): Promise<StaffProfileView> {
  assertCan(actor, 'users.view_private');
  if (!isProfileUserId(userId)) throw notFound();
  const row = await loadProfileRow(db, userId.toLowerCase(), null);
  if (!row) throw notFound();
  return {
    ...(await toView(db, row, true)),
    aboutMd: row.aboutMd,
    settings: settingsOf(row),
    completenessPercent: profileCompleteness(row).percent,
    handleChangedAt: row.handleChangedAt,
  };
}
