import type { ClassroomClient, ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { isApiError } from '@nuva-edu/api-client/classroom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useApi } from '../api/client';
import { describeError, formatWait } from '../api/errors';
import { useSession } from '../session/session';

export type Ticket = ClassroomSchemas['MyTicket'];
export type TicketDetail = ClassroomSchemas['MyTicketDetail'];
export type TicketKind = ClassroomSchemas['TicketKind'];
export type TicketStatus = ClassroomSchemas['TicketStatus'];
export type OpenTicketInput = ClassroomSchemas['OpenTicket'];
export type BrokenLinkReport = ClassroomSchemas['BrokenLinkReport'];
export type StatusFilter = TicketStatus | 'all';

/** Tipos na ordem da spec 023 ("Tipos"). */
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
export const TICKET_STATUSES: readonly TicketStatus[] = ['open', 'pending', 'resolved', 'closed'];
/** Limites da spec 023 (RNF-02). */
export const SUBJECT_MIN = 5;
export const SUBJECT_MAX = 150;
export const MESSAGE_MAX = 10_000;

export const SUPPORT_PATH = '/suporte';
export const NEW_TICKET_PATH = '/suporte/novo';
export const ticketPath = (id: string) => `${SUPPORT_PATH}/${encodeURIComponent(id)}`;

export const ticketsKey = (userId: string | null) => ['tickets', userId] as const;
export const ticketKey = (userId: string | null, id: string) =>
  [...ticketsKey(userId), 'detail', id] as const;

/**
 * Mensagem dos erros próprios dos chamados (spec 023, "Casos de erro"). O `429` (5 chamados por
 * dia, 30 mensagens por hora) diz quanto esperar, pelo `Retry-After`.
 */
export function ticketError(t: TFunction, error: unknown): string {
  if (isApiError(error) && error.status === 429) {
    return error.retryAfter !== undefined
      ? t('tickets.errors.rateLimitedFor', { time: formatWait(t, error.retryAfter) })
      : t('tickets.errors.rateLimited');
  }
  return describeError(t, error, {
    ticket_closed: t('tickets.errors.closed'),
    permission_denied: t('tickets.errors.follower'),
    access_denied: t('tickets.errors.accessDenied'),
    ticket_subject_invalid: t('tickets.errors.subject'),
    ticket_kind_invalid: t('tickets.errors.kind'),
    ticket_link_invalid: t('tickets.errors.link'),
    markdown_invalid: t('tickets.errors.markdown'),
    markdown_too_long: t('tickets.errors.tooLong', { max: MESSAGE_MAX }),
  }).message;
}

/** `true` no `404` de chamado inexistente ou de outra pessoa. */
export function isTicketMissing(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

function useTicketContext() {
  return { api: useApi(), userId: useSession().session?.user.id ?? null };
}

function required<T>(data: T | undefined): T {
  if (data === undefined) throw new Error('Resposta de chamados sem corpo.');
  return data;
}

/** Meus chamados (`GET /api/v1/tickets`), do mais recente ao mais antigo; filtro por estado. */
export function useMyTickets(status: StatusFilter) {
  const { api, userId } = useTicketContext();
  return useInfiniteQuery({
    queryKey: [...ticketsKey(userId), 'list', status],
    enabled: userId !== null,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<ClassroomSchemas['MyTicketPage']> =>
      required(
        (
          await api.GET('/api/v1/tickets', {
            params: {
              query: {
                limit: 25,
                ...(status === 'all' ? {} : { status }),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
            signal,
          })
        ).data,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Um chamado com a conversa visível ao aluno (`GET /api/v1/tickets/{id}`). */
export function useTicket(id: string) {
  const { api, userId } = useTicketContext();
  return useQuery({
    queryKey: ticketKey(userId, id),
    enabled: userId !== null && id !== '',
    queryFn: async ({ signal }) =>
      required((await api.GET('/api/v1/tickets/{id}', { params: { path: { id } }, signal })).data),
  });
}

/**
 * Escrita em chamados: ao terminar, com sucesso ou erro, as listas e o detalhe são consultados
 * de novo (um `409 ticket_closed` significa que o estado na tela está velho).
 */
export function useTicketMutation<T = unknown>() {
  const { api, userId } = useTicketContext();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (action: (client: ClassroomClient) => Promise<T>) => action(api),
    onSettled: () => cache.invalidateQueries({ queryKey: ticketsKey(userId) }),
  });
}

export type ReportTarget = { kind: 'lesson' | 'ebook'; id: string };

/** "Reportar problema" da aula ou do ebook: `201` abre o chamado, `200` soma o relato. */
export async function reportBrokenLink(
  api: ClassroomClient,
  target: ReportTarget,
  note: string,
): Promise<BrokenLinkReport> {
  const options = { params: { path: { id: target.id } }, body: note ? { note } : {} };
  const { data } =
    target.kind === 'lesson'
      ? await api.POST('/api/v1/lessons/{id}/report-link', options)
      : await api.POST('/api/v1/ebooks/{id}/report-link', options);
  return required(data);
}
