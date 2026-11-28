import type { AdminClient, AdminOperations, AdminSchemas } from '@nuva-edu/api-client/admin';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApi } from './client';

export type AuditEntry = AdminSchemas['AuditEntry'];
export type AuditEntryDetail = AdminSchemas['AuditEntryDetail'];
export type AuditOrigin = AdminSchemas['AuditOrigin'];
export type AuditOutcome = AdminSchemas['AuditOutcome'];
export type AuditQuery = NonNullable<AdminOperations['listAuditEntries']['parameters']['query']>;
/** Os filtros da lista, sem `limit` nem `cursor`. */
export type AuditExportQuery = NonNullable<
  AdminOperations['exportAuditCsv']['parameters']['query']
>;

export const AUDIT_ORIGINS: readonly AuditOrigin[] = [
  'admin_panel',
  'mcp',
  'classroom',
  'worker',
  'cli',
];
export const AUDIT_OUTCOMES: readonly AuditOutcome[] = ['ok', 'denied', 'error'];
export const AUDIT_PAGE_SIZE = 50;
/** Ação exata ou prefixo com `.*`, como no contrato. */
export const AUDIT_ACTION_PATTERN = /^[a-z][a-z_]*(\.[a-z][a-z_]*)*(\.\*)?$/;

/** Registros do mais novo ao mais antigo (`GET /api/v1/audit`; `audit.view`). */
export function useAuditList(query: Omit<AuditQuery, 'cursor' | 'limit'>) {
  const api = useApi();
  const full = { ...query, limit: AUDIT_PAGE_SIZE };
  return useInfiniteQuery({
    queryKey: ['audit', 'list', full],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET('/api/v1/audit', {
        params: { query: pageParam ? { ...full, cursor: pageParam } : full },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/audit respondeu sem corpo');
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // Cada consulta grava `audit.search` na própria auditoria: nada de refazer sozinha.
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Um registro com `details` (`GET /api/v1/audit/{id}`). */
export function useAuditEntry(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['audit', 'entry', id],
    queryFn: async ({ signal }): Promise<AuditEntryDetail> => {
      const { data } = await api.GET('/api/v1/audit/{id}', { params: { path: { id } }, signal });
      if (!data) throw new Error('GET /api/v1/audit/{id} respondeu sem corpo');
      return data;
    },
  });
}

/** Nome de arquivo de um `Content-Disposition` (`filename*=UTF-8''…` ou `filename="…"`), sem caminho. */
export function fileNameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  let name = /filename\s*=\s*"?([^";]+)"?/i.exec(header)?.[1];
  if (encoded) {
    try {
      name = decodeURIComponent(encoded.trim());
    } catch {
      // nome mal codificado: fica o `filename` simples, se houver
    }
  }
  const clean = name?.trim().replace(/[\\/]/g, '_');
  return clean || undefined;
}

/** Nome usado quando a resposta não traz `Content-Disposition`; a data é a do dia do download. */
export function auditCsvFileName(now: Date = new Date()): string {
  return `auditoria-${now.toISOString().slice(0, 10)}.csv`;
}

/**
 * CSV da auditoria com o filtro dado (`GET /api/v1/audit/export.csv`; `audit.view`, só admin).
 * A resposta chega em fluxo contínuo: `parseAs: 'text'` é obrigatório, senão o cliente tentaria
 * interpretar o arquivo como JSON. Cada arquivo grava um `audit.export` na auditoria.
 */
export async function fetchAuditCsv(
  api: AdminClient,
  query: AuditExportQuery,
): Promise<{ text: string; fileName: string }> {
  const { data, response } = await api.GET('/api/v1/audit/export.csv', {
    params: { query },
    parseAs: 'text',
  });
  if (data === undefined) throw new Error('GET /api/v1/audit/export.csv respondeu sem corpo');
  return {
    text: data,
    fileName:
      fileNameFromDisposition(response.headers.get('Content-Disposition')) ?? auditCsvFileName(),
  };
}
