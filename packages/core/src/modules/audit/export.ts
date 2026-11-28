import type { Database } from '../../db/database.ts';
import {
  type ManagementRequest,
  managementAuditContext,
  requirePermission,
} from '../accounts/management/common.ts';
import {
  AUDIT_DELETED_USER_NAME,
  type AuditFilters,
  buildAuditListQuery,
  describeAuditFilters,
  loadAuditUserNames,
  resolveAuditQuery,
} from './query.ts';
import { AUDIT_TARGET_USER, recordAudit } from './record.ts';

// Exportação da auditoria em CSV (spec 028, `GET /audit/export.csv`). Mesmo formato do CSV de
// pedidos (spec 011): UTF-8 com BOM, separador `;`, linhas em CRLF, aspas dobradas.

/** Limite de linhas de uma exportação (spec 028). */
export const AUDIT_EXPORT_MAX_ROWS = 100_000;
/** Registros lidos do banco por consulta. */
export const AUDIT_EXPORT_BATCH_SIZE = 500;
export const AUDIT_EXPORT_ACTION = 'audit.export';

export const AUDIT_CSV_COLUMNS = [
  'id',
  'created_at',
  'actor_id',
  'actor_name',
  'actor_role',
  'origin',
  'mcp_key_id',
  'action',
  'target_type',
  'target_id',
  'target_name',
  'outcome',
  'ip',
  'user_agent',
  'request_id',
  'details',
] as const;

const CSV_HEADER_LINE = `﻿${AUDIT_CSV_COLUMNS.join(';')}\r\n`;
/** Linhas por bloco cedido ao consumidor. */
const CSV_FLUSH_LINES = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuditExportFilters extends AuditFilters {
  /** Relógio dos testes. */
  now?: Date | undefined;
}

export interface AuditExportOptions {
  /** Padrão: 100.000. */
  maxRows?: number;
  /** Padrão: 500. */
  batchSize?: number;
}

export interface AuditCsvExport {
  /** `auditoria-AAAA-MM-DD.csv`. */
  filename: string;
  /**
   * O CSV em blocos de texto, lidos do banco à medida que são consumidos. Consuma até o fim
   * (ou encerre com `return()`): é no fim que `audit.export` é gravado, com o número de linhas.
   */
  content: AsyncGenerator<string, void, undefined>;
}

/**
 * Célula do CSV: aspas quando há `;`, `"` ou quebra de linha. Texto que uma planilha leria como
 * fórmula (começa com `=`, `+`, `-`, `@`, tabulação ou retorno de carro) ganha um apóstrofo na
 * frente.
 */
export function auditCsvCell(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * `GET /audit/export.csv` (`audit.view`, só `admin`; a negação vai para a auditoria). Os mesmos
 * filtros da lista, sem `limit` nem `cursor`; filtro inválido: `400 validation_failed`. Permissão
 * e filtros são conferidos antes de devolver: a API só começa a resposta se der certo.
 *
 * As linhas saem das mais novas para as mais antigas, em lotes por cursor sobre
 * `(created_at, id)`: o conjunto nunca fica inteiro em memória. Para em `maxRows` (100.000).
 * `details` vai como JSON numa coluna. Ao fim do fluxo (completo, limitado ou interrompido por
 * quem consome) grava `audit.export` com os filtros, o número de linhas e se foi truncado.
 */
export async function exportAuditCsv(
  db: Database,
  request: ManagementRequest,
  filters: AuditExportFilters = {},
  options: AuditExportOptions = {},
): Promise<AuditCsvExport> {
  await requirePermission(db, request, 'audit.view', { action: AUDIT_EXPORT_ACTION });
  const maxRows = options.maxRows ?? AUDIT_EXPORT_MAX_ROWS;
  const batchSize = options.batchSize ?? AUDIT_EXPORT_BATCH_SIZE;
  if (!Number.isInteger(maxRows) || maxRows < 1 || !Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('maxRows e batchSize da exportação precisam ser inteiros positivos.');
  }
  // `limit` é o da página da lista e não vale aqui: o lote é o `batchSize`.
  const query = { ...resolveAuditQuery({ ...filters, limit: 1 }), limit: batchSize };
  const context = managementAuditContext(request);

  async function* content(): AsyncGenerator<string, void, undefined> {
    let rows = 0;
    let truncated = false;
    let completed = false;
    try {
      yield CSV_HEADER_LINE;
      let afterId: string | undefined;
      for (;;) {
        const take = Math.min(batchSize, maxRows - rows);
        const batch = await buildAuditListQuery(db, { ...query, limit: take, afterId })
          .select('details')
          .execute();
        const hasMore = batch.length > take;
        const page = hasMore ? batch.slice(0, take) : batch;
        const names = await loadAuditUserNames(db, page);
        let block = '';
        let pending = 0;
        for (const row of page) {
          const targetName =
            row.targetType === AUDIT_TARGET_USER && row.targetId && UUID.test(row.targetId)
              ? (names.get(row.targetId.toLowerCase()) ?? null)
              : null;
          block += `${[
            row.id,
            row.createdAt.toISOString(),
            row.actorUserId,
            row.actorUserId ? (names.get(row.actorUserId) ?? AUDIT_DELETED_USER_NAME) : null,
            row.actorRole,
            row.origin,
            row.mcpKeyId,
            row.action,
            row.targetType,
            row.targetId,
            targetName,
            row.outcome,
            row.ip,
            row.userAgent,
            row.requestId,
            JSON.stringify(row.details ?? {}),
          ]
            .map(auditCsvCell)
            .join(';')}\r\n`;
          rows += 1;
          pending += 1;
          if (pending >= CSV_FLUSH_LINES) {
            yield block;
            block = '';
            pending = 0;
          }
        }
        if (block !== '') {
          yield block;
        }
        if (!hasMore) {
          break;
        }
        if (rows >= maxRows) {
          truncated = true;
          break;
        }
        afterId = page.at(-1)?.id;
      }
      completed = true;
    } finally {
      await recordAudit(db, {
        context,
        action: AUDIT_EXPORT_ACTION,
        details: {
          filters: describeAuditFilters(query, { withLimit: false }),
          rows,
          truncated,
          completed,
        },
      });
    }
  }

  return {
    filename: `auditoria-${(filters.now ?? new Date()).toISOString().slice(0, 10)}.csv`,
    content: content(),
  };
}
