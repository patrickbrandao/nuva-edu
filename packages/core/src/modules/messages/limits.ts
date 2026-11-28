// Limites por remetente (spec 021, RNF-02 e "Decisões da Fase 6"): mensagens por minuto e
// conversas novas por dia, lidos de `settings`. A contagem sai das próprias mensagens.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import type { DmLimits } from '../settings/community.ts';
import { dmRateLimited } from './common.ts';

/**
 * Serializa os envios de um remetente até o fim da transação: sem isso, dois envios simultâneos
 * contariam a mesma janela e passariam os dois do limite.
 */
export async function lockDmSender(trx: Database, senderId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`dm:${senderId}`}, 0))`.execute(trx);
}

/** `429` quando o remetente já enviou `ratePerMin` mensagens nos últimos 60 segundos. */
export async function assertDmRateAllowed(
  trx: Database,
  senderId: string,
  limits: DmLimits,
): Promise<void> {
  const result = await sql<{ count: number; retry: number | null }>`
    SELECT count(*)::int AS count,
           extract(epoch FROM (min(created_at) + interval '60 seconds' - clock_timestamp()))::float8
             AS retry
      FROM messages
     WHERE sender_id = ${senderId}::uuid
       AND created_at > clock_timestamp() - interval '60 seconds'`.execute(trx);
  const row = result.rows[0];
  if ((row?.count ?? 0) >= limits.ratePerMin) {
    throw dmRateLimited(
      row?.retry ?? 60,
      `O limite é de ${limits.ratePerMin} mensagens por minuto. Aguarde para enviar de novo.`,
    );
  }
}

/**
 * `429` quando o remetente já começou `newConversationsPerDay` conversas nas últimas 24 horas.
 * "Conversa nova" é a que ainda não tinha mensagem do remetente. A equipe não passa por aqui.
 */
export async function assertDmNewConversationAllowed(
  trx: Database,
  senderId: string,
  limits: DmLimits,
): Promise<void> {
  const result = await sql<{ count: number; retry: number | null }>`
    SELECT count(*)::int AS count,
           extract(epoch FROM (min(t.first_at) + interval '24 hours' - clock_timestamp()))::float8
             AS retry
      FROM (
        SELECT min(x.created_at) AS first_at
          FROM messages x
         WHERE x.sender_id = ${senderId}::uuid
           AND x.created_at > clock_timestamp() - interval '24 hours'
           AND NOT EXISTS (
             SELECT 1 FROM messages y
              WHERE y.conversation_id = x.conversation_id AND y.sender_id = x.sender_id
                AND y.created_at <= clock_timestamp() - interval '24 hours')
         GROUP BY x.conversation_id) t`.execute(trx);
  const row = result.rows[0];
  if ((row?.count ?? 0) >= limits.newConversationsPerDay) {
    throw dmRateLimited(
      row?.retry ?? 86_400,
      `O limite é de ${limits.newConversationsPerDay} conversas novas por dia.`,
    );
  }
}
