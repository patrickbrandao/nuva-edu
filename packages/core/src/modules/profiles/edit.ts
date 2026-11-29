// Edição do próprio perfil (spec 019, "Decisões da Fase 6"). Dono de `profiles`: classroom-api.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import {
  businessRule,
  type FieldError,
  notFound,
  validationFailed,
} from '../../errors/domain-error.ts';
import { NAME_MAX_LENGTH, normalizeName } from '../accounts/registration.ts';
import { isImageId } from '../images/image-url.ts';
import { assertMarkdownWithinLimit, renderMarkdownToHtml } from '../markdown/render.ts';
import { isTimeZone } from '../settings/settings.ts';
import { type ProfileCover, profileCover } from './common.ts';
import { refreshProfileCompleteness } from './completeness.ts';
import { profilePostingSuspended } from './handle.ts';

export const PROFILE_HEADLINE_MAX_LENGTH = 200;
export const PROFILE_CITY_MAX_LENGTH = 200;
export const PROFILE_ABOUT_MAX_LENGTH = 20_000;
export const PROFILE_LINKS_MAX = 5;
export const PROFILE_LINK_LABEL_MAX_LENGTH = 60;
export const PROFILE_LINK_URL_MAX_LENGTH = 500;
export const PROFILE_SKILLS_MAX = 10;
export const PROFILE_SKILL_MAX_LENGTH = 40;

/** Um link do perfil: só `https`. */
export interface ProfileLink {
  label: string;
  url: string;
}

/**
 * Campos de `PATCH /me/profile`; ausente = não muda. Nos textos opcionais, `null` ou texto
 * vazio limpa o campo.
 */
export interface UpdateMyProfileInput {
  name?: unknown;
  headline?: unknown;
  city?: unknown;
  aboutMd?: unknown;
  links?: unknown;
  skills?: unknown;
  available?: unknown;
  acceptsDm?: unknown;
  directoryVisible?: unknown;
  presenceHidden?: unknown;
  journeyHidden?: unknown;
  /** Identificador IANA; `null` volta ao fuso da escola. */
  timezone?: unknown;
}

/** Campos que são conteúdo publicado: a suspensão `posting` impede alterá-los. */
const TEXT_FIELDS = ['name', 'headline', 'city', 'aboutMd', 'links', 'skills'] as const;
const FLAG_FIELDS = [
  'available',
  'acceptsDm',
  'directoryVisible',
  'presenceHidden',
  'journeyHidden',
] as const;

function optionalText(
  value: unknown,
  path: string,
  max: number,
  errors: FieldError[],
): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    errors.push({ path, message: 'Informe um texto.' });
    return null;
  }
  const text = value.trim();
  if ([...text].length > max) {
    errors.push({ path, message: `Use até ${max} caracteres.` });
    return null;
  }
  return text === '' ? null : text;
}

function isHttpsUrl(value: string): boolean {
  if (!/^https:\/\/\S+$/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname !== '' && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Confere os links: até 5, cada um `{ label, url }`, `url` em `https`. */
export function normalizeProfileLinks(value: unknown, errors: FieldError[] = []): ProfileLink[] {
  if (!Array.isArray(value) || value.length > PROFILE_LINKS_MAX) {
    errors.push({ path: 'body.links', message: `Informe até ${PROFILE_LINKS_MAX} links.` });
    return [];
  }
  const links: ProfileLink[] = [];
  value.forEach((item: unknown, index) => {
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    const label = typeof record.label === 'string' ? record.label.trim() : '';
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    if (!label || [...label].length > PROFILE_LINK_LABEL_MAX_LENGTH) {
      errors.push({
        path: `body.links[${index}].label`,
        message: `Informe o nome do link, até ${PROFILE_LINK_LABEL_MAX_LENGTH} caracteres.`,
      });
    }
    if (url.length > PROFILE_LINK_URL_MAX_LENGTH || !isHttpsUrl(url)) {
      errors.push({
        path: `body.links[${index}].url`,
        message: 'Informe um endereço https válido.',
      });
    }
    links.push({ label, url });
  });
  return links;
}

/** Confere as habilidades: até 10, texto de 1 a 40 caracteres, sem repetição. */
export function normalizeProfileSkills(value: unknown, errors: FieldError[] = []): string[] {
  if (!Array.isArray(value) || value.length > PROFILE_SKILLS_MAX) {
    errors.push({
      path: 'body.skills',
      message: `Informe até ${PROFILE_SKILLS_MAX} habilidades.`,
    });
    return [];
  }
  const skills: string[] = [];
  const seen = new Set<string>();
  value.forEach((item: unknown, index) => {
    const skill = typeof item === 'string' ? item.trim().replace(/\s+/g, ' ') : '';
    if (!skill || [...skill].length > PROFILE_SKILL_MAX_LENGTH) {
      errors.push({
        path: `body.skills[${index}]`,
        message: `Use de 1 a ${PROFILE_SKILL_MAX_LENGTH} caracteres.`,
      });
      return;
    }
    const key = skill.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) return;
    seen.add(key);
    skills.push(skill);
  });
  return skills;
}

/**
 * `PATCH /me/profile`: altera os campos enviados e recalcula a completude na mesma transação
 * (chegar a 100% enfileira `profile.completed`). O nome é `users.name`, pela regra da 007 (1 a
 * 80 caracteres); `aboutMd` é Markdown saneado pelo módulo `markdown`, gravado junto do HTML.
 * Campo fora do formato: `400 validation_failed`; `aboutMd` longo demais: o erro do módulo
 * `markdown`; conta com suspensão `posting` alterando nome, título, cidade, sobre, links ou
 * habilidades: `403 posting_suspended` (as opções e o fuso continuam editáveis). Recria a linha
 * de `profiles` se faltar.
 */
export async function updateMyProfile(
  db: Database,
  userId: string,
  input: UpdateMyProfileInput,
): Promise<void> {
  const errors: FieldError[] = [];
  const profile: Record<string, unknown> = {};
  let name: string | undefined;
  if (input.name !== undefined) {
    const normalized = normalizeName(input.name);
    if (normalized === null) {
      errors.push({
        path: 'body.name',
        message: `Informe o nome, até ${NAME_MAX_LENGTH} caracteres.`,
      });
    } else {
      name = normalized;
    }
  }
  if (input.headline !== undefined) {
    profile.headline = optionalText(
      input.headline,
      'body.headline',
      PROFILE_HEADLINE_MAX_LENGTH,
      errors,
    );
  }
  if (input.city !== undefined) {
    profile.city = optionalText(input.city, 'body.city', PROFILE_CITY_MAX_LENGTH, errors);
  }
  if (input.aboutMd !== undefined) {
    const aboutMd =
      input.aboutMd === null
        ? ''
        : assertMarkdownWithinLimit(input.aboutMd, PROFILE_ABOUT_MAX_LENGTH).trim();
    const aboutHtml = aboutMd === '' ? '' : renderMarkdownToHtml(aboutMd);
    // Markdown que não gera HTML (só espaços, só comentário) conta como vazio.
    const empty = aboutMd === '' || aboutHtml.trim() === '';
    profile.aboutMd = empty ? null : aboutMd;
    profile.aboutHtml = empty ? null : aboutHtml;
  }
  if (input.links !== undefined) {
    profile.links = JSON.stringify(normalizeProfileLinks(input.links, errors));
  }
  if (input.skills !== undefined) {
    profile.skills = normalizeProfileSkills(input.skills, errors);
  }
  for (const field of FLAG_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      errors.push({ path: `body.${field}`, message: 'Use verdadeiro ou falso.' });
    } else {
      profile[field] = value;
    }
  }
  if (input.timezone !== undefined) {
    if (input.timezone === null) {
      profile.timezone = null;
    } else if (
      typeof input.timezone === 'string' &&
      input.timezone.trim() !== '' &&
      isTimeZone(input.timezone.trim())
    ) {
      profile.timezone = input.timezone.trim();
    } else {
      errors.push({ path: 'body.timezone', message: 'Informe um fuso horário IANA válido.' });
    }
  }
  if (errors.length > 0) throw validationFailed(errors);
  const touchesText = TEXT_FIELDS.some((field) => input[field] !== undefined);

  await db.transaction().execute(async (trx) => {
    const user = await trx
      .selectFrom('users')
      .select(['id', 'suspendedKind'])
      .where('id', '=', userId)
      .where('deletedAt', 'is', null)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!user) throw notFound();
    if (touchesText && user.suspendedKind !== null) throw profilePostingSuspended();
    if (name !== undefined) {
      await trx
        .updateTable('users')
        .set({ name, version: sql<number>`version + 1`, updatedAt: sql<Date>`now()` })
        .where('id', '=', userId)
        .where('name', '<>', name)
        .execute();
    }
    await trx
      .insertInto('profiles')
      .values({ userId })
      .onConflict((oc) => oc.column('userId').doNothing())
      .execute();
    if (Object.keys(profile).length > 0) {
      await trx.updateTable('profiles').set(profile).where('userId', '=', userId).execute();
    }
    await refreshProfileCompleteness(trx, userId);
  });
}

/**
 * `PUT /me/profile/cover` com `{ imageId }`: associa (ou, com `null`, remove) a capa, no molde
 * do avatar. Imagem inexistente, oculta ou de outro usuário: `404`; de outra finalidade que não
 * `profile_cover`: `422 image_purpose_mismatch`. Não é campo de texto: a suspensão `posting`
 * não impede. Recria a linha de `profiles` se faltar.
 */
export async function setProfileCover(
  db: Database,
  input: { userId: string; imageId: string | null },
): Promise<{ cover: ProfileCover | null }> {
  let imageId: string | null = null;
  if (input.imageId !== null) {
    if (!isImageId(input.imageId)) throw notFound('Imagem não encontrada.');
    const image = await db
      .selectFrom('images')
      .select(['id', 'purpose'])
      .where('id', '=', input.imageId.toLowerCase())
      .where('ownerUserId', '=', input.userId)
      .where('hiddenAt', 'is', null)
      .executeTakeFirst();
    if (!image) throw notFound('Imagem não encontrada.');
    if (image.purpose !== 'profile_cover')
      throw businessRule('image_purpose_mismatch', 'A imagem não foi enviada como capa do perfil.');
    imageId = image.id;
  }
  await db
    .insertInto('profiles')
    .values({ userId: input.userId, coverImageId: imageId })
    .onConflict((oc) => oc.column('userId').doUpdateSet({ coverImageId: imageId }))
    .execute();
  return { cover: profileCover(imageId) };
}
