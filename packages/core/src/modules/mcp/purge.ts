import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { AUDIT_RETENTION_MIN_DAYS } from '../audit/purge.ts';

// Expurgo das chaves MCP (spec 027, "Dados"; spec 033, "Retenção"). Roda no worker, depois do
// expurgo da auditoria do mesmo dia.

export const MCP_KEY_PURGE_BATCH = 500;

export interface PurgeMcpKeysInput {
  /** O prazo da auditoria (`config.retention.auditDays`); inteiro de pelo menos 365. */
  olderThanDays: number;
  /** Chaves por lote. Padrão: 500. */
  batchSize?: number;
}

/**
 * Apaga, em lotes, as chaves revogadas ou expiradas há mais que o prazo e que nenhum registro
 * de auditoria cita em `mcp_key_id` (a chave estrangeira recusaria a exclusão). A chave ainda
 * citada fica para o dia em que `audit_log_purge` tiver apagado os registros. Devolve quantas
 * apagou. Prazo ou lote inválido lança `RangeError` antes de ir ao banco.
 */
export async function purgeMcpKeys(db: Database, input: PurgeMcpKeysInput): Promise<number> {
  const { olderThanDays } = input;
  const batchSize = input.batchSize ?? MCP_KEY_PURGE_BATCH;
  if (!Number.isInteger(olderThanDays) || olderThanDays < AUDIT_RETENTION_MIN_DAYS) {
    throw new RangeError(
      `Retenção das chaves MCP precisa ser um inteiro de pelo menos ${AUDIT_RETENTION_MIN_DAYS} dias.`,
    );
  }
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('O lote do expurgo das chaves MCP precisa ser um inteiro positivo.');
  }
  let total = 0;
  for (;;) {
    const result = await sql`
      DELETE FROM mcp_keys
       WHERE id IN (
         SELECT k.id
           FROM mcp_keys k
          WHERE (k.revoked_at < now() - make_interval(days => ${olderThanDays}::integer)
                 OR k.expires_at < now() - make_interval(days => ${olderThanDays}::integer))
            AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.mcp_key_id = k.id)
          ORDER BY k.id
          LIMIT ${batchSize}
          FOR UPDATE OF k SKIP LOCKED
       )`.execute(db);
    const deleted = Number(result.numAffectedRows ?? 0);
    total += deleted;
    if (deleted < batchSize) {
      return total;
    }
  }
}
