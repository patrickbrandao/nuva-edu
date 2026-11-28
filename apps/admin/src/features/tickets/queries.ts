import { type AdminOperations, type AdminSchemas, isApiError } from '@nuva-edu/api-client/admin';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useApi } from '../../api/client';
import { isPermissionDenied } from '../../api/problems';

/*
 * Chamados de suporte no admin (spec 023; `ticket.handle`). O alcance é da API: `manager` e
 * `admin` recebem todos; o `instructor`, só os de conteúdo dos próprios cursos. O que a tela
 * esconde por papel é conveniência — a recusa (`403`, `404`) é tratada onde aparece.
 */
export type Ticket = AdminSchemas['Ticket'];
export type TicketDetail = AdminSchemas['TicketDetail'];
export type TicketKind = AdminSchemas['TicketKind'];
export type TicketStatus = AdminSchemas['TicketStatus'];
export type UpdateTicket = AdminSchemas['UpdateTicket'];
export type TicketsQuery = NonNullable<AdminOperations['listTickets']['parameters']['query']>;

export const TICKETS_PATH = '/chamados';
export const ticketPath = (id: string) => `${TICKETS_PATH}/${encodeURIComponent(id)}`;

export const TICKET_STATUSES: readonly TicketStatus[] = ['open', 'pending', 'resolved', 'closed'];
export const TICKET_KINDS: readonly TicketKind[] = [
  'question',
  'access',
  'payment',
  'refund',
  'broken_link',
  'bug',
  'suggestion',
  'privacy',
];
/** Tipos de conteúdo: os únicos ao alcance do instrutor (spec 023, RF-03). */
export const CONTENT_KINDS: readonly TicketKind[] = [
  'question',
  'broken_link',
  'bug',
  'suggestion',
];

/** Resolver, fechar e reclassificar estes tipos é só do `admin` (spec 023, "Estados"). */
export const isAdminOnlyKind = (kind: TicketKind) => kind === 'refund' || kind === 'privacy';

/** Transições que a equipe pode pedir (spec 023, "Estados"); `closed` não muda. */
export const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['pending', 'resolved', 'closed'],
  pending: ['open', 'resolved', 'closed'],
  resolved: ['open', 'closed'],
  closed: [],
};

export const TICKETS_PAGE_SIZE = 25;

export const ticketsKeys = {
  all: ['tickets'] as const,
  list: (query: Omit<TicketsQuery, 'cursor'>) => ['tickets', 'list', query] as const,
  detail: (id: string) => ['tickets', 'detail', id] as const,
  staff: ['tickets', 'staff'] as const,
};

/** Fila por cursor (`GET /api/v1/tickets`), na ordem da resposta mais antiga do aluno. */
export function useTicketsList(query: Omit<TicketsQuery, 'cursor' | 'limit'>) {
  const api = useApi();
  const full = { ...query, limit: TICKETS_PAGE_SIZE };
  return useInfiniteQuery({
    queryKey: ticketsKeys.list(full),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET('/api/v1/tickets', {
        params: { query: pageParam ? { ...full, cursor: pageParam } : full },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/tickets respondeu sem corpo');
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** O chamado com a conversa e o contexto do aluno (`GET /api/v1/tickets/{id}`). */
export function useTicket(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: ticketsKeys.detail(id),
    queryFn: async ({ signal }): Promise<TicketDetail> => {
      const { data } = await api.GET('/api/v1/tickets/{id}', {
        params: { path: { id } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/tickets/{id} respondeu sem corpo');
      return data;
    },
  });
}

export interface StaffOption {
  id: string;
  name: string;
}

const STAFF_ROLES = ['admin', 'manager', 'instructor'] as const;

/**
 * Equipe ativa, para o filtro e a atribuição. A lista de usuários é de `manager` e `admin`
 * (`users.list` com alcance total); o instrutor só se atribui a si, então nem consulta. Falha
 * aqui não derruba a tela: as opções ficam só com quem já aparece no chamado.
 */
export function useStaffOptions(enabled: boolean): StaffOption[] {
  const api = useApi();
  const staff = useQuery({
    queryKey: ticketsKeys.staff,
    queryFn: async ({ signal }): Promise<StaffOption[]> => {
      const pages = await Promise.all(
        STAFF_ROLES.map((role) =>
          api.GET('/api/v1/users', {
            params: { query: { role, status: 'active', sort: 'name', limit: 100 } },
            signal,
          }),
        ),
      );
      return pages
        .flatMap((page) => page.data?.items ?? [])
        .map((user) => ({ id: user.id, name: user.name }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  });
  return staff.data ?? [];
}

/** Erro de uma escrita do chamado, em frase; `undefined` quando a tela usa o texto genérico. */
export function ticketErrorText(t: TFunction, error: unknown): string | undefined {
  if (isPermissionDenied(error)) return t('tickets.errors.forbidden');
  if (!isApiError(error)) return undefined;
  switch (error.code) {
    case 'ticket_closed':
      return t('tickets.errors.closed');
    case 'ticket_transition_invalid':
      return t('tickets.errors.transition');
    case 'ticket_assignee_invalid':
      return t('tickets.errors.assignee');
    case 'markdown_invalid':
      return t('tickets.errors.markdown');
    case 'markdown_too_long':
      return t('tickets.errors.tooLong');
    default:
      return error.status === 404 ? t('tickets.errors.gone') : undefined;
  }
}
