// Ações de comunidade no mapa de atividade (spec 014, `activity_days.community_actions`;
// Fase 6): publicar um case e comentar somam 1 no dia de hoje, no fuso do usuário.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { resolveUserTimezone } from './common.ts';

/**
 * Soma uma ação de comunidade ao dia de hoje do usuário. Passe a transação da ação: a contagem
 * só existe se o fato for gravado (spec 014, "incrementada na mesma transação da ação").
 */
export async function recordCommunityAction(trx: Database, userId: string): Promise<void> {
  const timezone = await resolveUserTimezone(trx, userId);
  await sql`
    INSERT INTO activity_days (user_id, day, community_actions)
    VALUES (${userId}::uuid, (now() AT TIME ZONE ${timezone})::date, 1)
    ON CONFLICT (user_id, day) DO UPDATE
      SET community_actions = activity_days.community_actions + 1`.execute(trx);
}
