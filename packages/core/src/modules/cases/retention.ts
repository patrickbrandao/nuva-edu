// Expurgo de `case_views` (spec 033; worker, `retention.purge`): as linhas servem só para não
// contar a mesma visualização duas vezes no dia. O contador fica em `cases.views_count`.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { CASE_VIEWS_RETENTION_DAYS } from './common.ts';

export interface PurgeCaseViewsOptions {
  /** Idade mínima, em dias. Padrão: 90. */
  olderThanDays?: number;
  /** Máximo de linhas por chamada. Padrão: 5.000. */
  limit?: number;
}

/**
 * Apaga até `limit` linhas de `case_views` com mais de 90 dias, as mais antigas antes, sem
 * tocar `cases.views_count`. Devolve quantas apagou: o worker repete enquanto vier o lote cheio.
 */
export async function purgeCaseViews(
  db: Database,
  options: PurgeCaseViewsOptions = {},
): Promise<number> {
  const days = options.olderThanDays ?? CASE_VIEWS_RETENTION_DAYS;
  const limit = options.limit ?? 5000;
  if (!Number.isInteger(days) || days < 1 || !Number.isInteger(limit) || limit < 1) {
    throw new TypeError('purgeCaseViews: olderThanDays e limit são inteiros a partir de 1.');
  }
  const result = await sql`
    DELETE FROM case_views v
     WHERE v.ctid IN (
       SELECT o.ctid FROM case_views o
        WHERE o.day < (now() AT TIME ZONE 'UTC')::date - ${days}::int
        ORDER BY o.day
        LIMIT ${limit})`.execute(db);
  return Number(result.numAffectedRows ?? 0);
}
