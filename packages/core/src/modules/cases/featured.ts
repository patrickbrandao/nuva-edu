// Destaque manual dos cases (spec 022, RF-07 e "Decisões da Fase 6"; escrita da admin-api, com
// `case.moderate`). Há um destaque por vez: marcar outro desmarca o anterior na mesma
// transação (o banco tem índice único parcial). A leitura do destaque está em `read.ts`.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { notFound } from '../../errors/domain-error.ts';
import { type AuditContext, recordAudit } from '../audit/record.ts';
import {
  caseNotPublished,
  findCaseRow,
  loadCaseParts,
  type StaffCase,
  toStaffCase,
} from './common.ts';
import { caseAuditContext, loadCaseStaff } from './taxonomy.ts';

const DEFAULT_CONTEXT: AuditContext = { origin: 'admin_panel' };
const MODERATE = ['case.moderate'] as const;

async function readStaffCase(db: Database, caseId: string): Promise<StaffCase> {
  const row = await findCaseRow(db, caseId);
  if (!row) throw notFound();
  return toStaffCase(row, await loadCaseParts(db, [row.id]));
}

/**
 * `PUT /cases/{id}/featured`: marca o case como o destaque, desmarcando o anterior. Só case
 * publicado (`409 case_not_published`); inexistente: `404`. Já é o destaque: sem efeito.
 */
export async function setCaseFeatured(
  db: Database,
  actorId: string,
  caseId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCase> {
  const staff = await loadCaseStaff(db, actorId, MODERATE);
  const id = await db.transaction().execute(async (trx) => {
    // Serializa as trocas de destaque: duas ao mesmo tempo bateriam no índice único.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('cases:featured', 0))`.execute(trx);
    const row = await findCaseRow(trx, caseId, { lock: true });
    if (!row) throw notFound();
    if (row.status !== 'published') throw caseNotPublished();
    if (row.featuredAt !== null) return row.id;
    const previous = await trx
      .updateTable('cases')
      .set({ featuredAt: null })
      .where('featuredAt', 'is not', null)
      .returning('id')
      .execute();
    await trx
      .updateTable('cases')
      .set({ featuredAt: sql<Date>`now()` })
      .where('id', '=', row.id)
      .execute();
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.featured',
      targetType: 'case',
      targetId: row.id,
      details: { previousCaseId: previous[0]?.id ?? null },
    });
    return row.id;
  });
  return readStaffCase(db, id);
}

/** `DELETE /cases/{id}/featured`: tira o destaque manual (idempotente). Inexistente: `404`. */
export async function clearCaseFeatured(
  db: Database,
  actorId: string,
  caseId: unknown,
  context: AuditContext = DEFAULT_CONTEXT,
): Promise<StaffCase> {
  const staff = await loadCaseStaff(db, actorId, MODERATE);
  const id = await db.transaction().execute(async (trx) => {
    const row = await findCaseRow(trx, caseId, { lock: true });
    if (!row) throw notFound();
    if (row.featuredAt === null) return row.id;
    await trx.updateTable('cases').set({ featuredAt: null }).where('id', '=', row.id).execute();
    await recordAudit(trx, {
      context: caseAuditContext(context, staff),
      action: 'case.unfeatured',
      targetType: 'case',
      targetId: row.id,
    });
    return row.id;
  });
  return readStaffCase(db, id);
}
