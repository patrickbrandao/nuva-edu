// Completude do perfil (spec 019, "Completude"): pesos, próximo passo e o cache em
// `profiles.completeness`, recalculado a cada escrita do perfil.

import type { Database } from '../../db/database.ts';
import { enqueueGamificationAward } from '../jobs/gamification.ts';

export const PROFILE_COMPLETENESS_ITEMS = [
  'name',
  'avatar',
  'headline',
  'about',
  'city',
  'link',
  'skill',
  'handle',
] as const;
/** Um item da tabela de completude; `handle` é "handle sem sufixo numérico". */
export type ProfileCompletenessItem = (typeof PROFILE_COMPLETENESS_ITEMS)[number];

/** Pesos da spec 019; somam 100. */
export const PROFILE_COMPLETENESS_WEIGHTS: Readonly<Record<ProfileCompletenessItem, number>> = {
  name: 15,
  avatar: 15,
  headline: 25,
  about: 15,
  city: 10,
  link: 10,
  skill: 5,
  handle: 5,
};

/** Ordem em que os itens que faltam são sugeridos: do maior peso ao menor. */
const NEXT_STEP_ORDER: readonly ProfileCompletenessItem[] = [
  'headline',
  'avatar',
  'about',
  'name',
  'city',
  'link',
  'skill',
  'handle',
];

export interface ProfileCompletenessFields {
  name: string;
  avatarImageId: string | null;
  headline: string | null;
  aboutMd: string | null;
  city: string | null;
  links: unknown;
  skills: readonly string[];
  handle: string;
}

/** O quadro de completude, visto só pelo dono do perfil. */
export interface ProfileCompleteness {
  /** Inteiro de 0 a 100. */
  percent: number;
  /** O item sugerido a seguir; `null` com 100%. */
  nextStep: ProfileCompletenessItem | null;
  items: { item: ProfileCompletenessItem; weight: number; done: boolean }[];
}

const PROVISIONAL_HANDLE = /^membro-[0-9a-f]{12}$/;

function filled(value: string | null): boolean {
  return value !== null && value.trim() !== '';
}

/** A completude pelos campos do perfil. Função pura. */
export function profileCompleteness(fields: ProfileCompletenessFields): ProfileCompleteness {
  const done: Record<ProfileCompletenessItem, boolean> = {
    name: filled(fields.name),
    avatar: fields.avatarImageId !== null,
    headline: filled(fields.headline),
    about: filled(fields.aboutMd),
    city: filled(fields.city),
    link: Array.isArray(fields.links) && fields.links.length > 0,
    skill: fields.skills.length > 0,
    // Provisório conta como "com sufixo" (spec 019, "Decisões da Fase 6").
    handle: !PROVISIONAL_HANDLE.test(fields.handle) && !/-\d+$/.test(fields.handle),
  };
  let percent = 0;
  for (const item of PROFILE_COMPLETENESS_ITEMS) {
    if (done[item]) percent += PROFILE_COMPLETENESS_WEIGHTS[item];
  }
  return {
    percent,
    nextStep: NEXT_STEP_ORDER.find((item) => !done[item]) ?? null,
    items: PROFILE_COMPLETENESS_ITEMS.map((item) => ({
      item,
      weight: PROFILE_COMPLETENESS_WEIGHTS[item],
      done: done[item],
    })),
  };
}

/**
 * Recalcula `profiles.completeness` da conta e, quando o valor chega a 100 vindo de menos,
 * enfileira `gamification.award` com `profile.completed` na mesma transação (spec 020; o limite
 * "uma vez" é do extrato, no worker, então voltar a 100 depois de cair não pontua de novo).
 * Toda escrita que muda um item da completude chama esta função. Exige transação; conta sem
 * linha de perfil devolve `null`.
 */
export async function refreshProfileCompleteness(
  trx: Database,
  userId: string,
): Promise<ProfileCompleteness | null> {
  if (!trx.isTransaction) {
    throw new TypeError('refreshProfileCompleteness exige uma transação aberta.');
  }
  const row = await trx
    .selectFrom('profiles')
    .innerJoin('users', 'users.id', 'profiles.userId')
    .select([
      'users.name',
      'profiles.avatarImageId',
      'profiles.headline',
      'profiles.aboutMd',
      'profiles.city',
      'profiles.links',
      'profiles.skills',
      'profiles.handle',
      'profiles.completeness',
    ])
    .where('profiles.userId', '=', userId)
    .forUpdate('profiles')
    .executeTakeFirst();
  if (!row) return null;
  const result = profileCompleteness(row);
  if (result.percent !== row.completeness) {
    await trx
      .updateTable('profiles')
      .set({ completeness: result.percent })
      .where('userId', '=', userId)
      .execute();
    if (result.percent === 100) {
      await enqueueGamificationAward(trx, {
        userId,
        action: 'profile.completed',
        refType: 'profile',
        refId: userId,
      });
    }
  }
  return result;
}
