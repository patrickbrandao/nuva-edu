import { AdminButton, PageTitle, TicketList } from '@nuva-edu/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageMeta } from '../lib/usePageMeta';
import { useRelativeTime } from '../notifications/format';
import { RequireSession } from '../session/RequireSession';
import {
  NEW_TICKET_PATH,
  type StatusFilter,
  TICKET_STATUSES,
  ticketPath,
  useMyTickets,
} from './queries';

function TicketsView() {
  const { t } = useTranslation();
  const relative = useRelativeTime();
  const [status, setStatus] = useState<StatusFilter>('all');
  const query = useMyTickets(status);
  const tickets = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.filter')}
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
            className="rounded border border-line bg-surface p-2"
          >
            <option value="all">{t('tickets.allStatuses')}</option>
            {TICKET_STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(`tickets.statuses.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <AdminButton href={NEW_TICKET_PATH} variant="primary">
          {t('tickets.open')}
        </AdminButton>
      </div>
      <TicketList
        tickets={tickets.map((ticket) => ({
          id: ticket.id,
          number: ticket.number,
          subject: ticket.subject,
          href: ticketPath(ticket.id),
          status: ticket.status,
          kindLabel:
            ticket.relation === 'follower'
              ? `${t(`tickets.kinds.${ticket.kind}`)} · ${t('tickets.following')}`
              : t(`tickets.kinds.${ticket.kind}`),
          lastUserMessageAt: ticket.relation === 'owner' ? ticket.lastUserMessageAt : null,
          reportsCount: ticket.kind === 'broken_link' ? ticket.reportsCount : undefined,
        }))}
        loading={query.isPending}
        error={query.isError}
        onRetry={() => void query.refetch()}
        labels={{
          region: t('tickets.list'),
          statuses: {
            open: t('tickets.statuses.open'),
            pending: t('tickets.statuses.pending'),
            resolved: t('tickets.statuses.resolved'),
            closed: t('tickets.statuses.closed'),
          },
          emptyTitle: status === 'all' ? t('tickets.emptyTitle') : t('tickets.emptyFiltered'),
          emptyText: status === 'all' ? t('tickets.emptyText') : undefined,
          loading: t('tickets.loading'),
          errorTitle: t('tickets.errorTitle'),
          retry: t('common.retry'),
          number: (number) => t('tickets.shortNumber', { number }),
          lastUserReply: (at) => t('tickets.lastMessage', { time: relative(at) }),
          reports: (count) => t('tickets.reports', { count }),
        }}
      />
      {query.hasNextPage ? (
        <span className="flex">
          <AdminButton
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            aria-busy={query.isFetchingNextPage || undefined}
          >
            {query.isFetchingNextPage ? t('common.loading') : t('tickets.more')}
          </AdminButton>
        </span>
      ) : null}
    </>
  );
}

/**
 * `/suporte`: os chamados que o aluno abriu ou acompanha, com filtro por estado (spec 023). Sem
 * sessão (inclusive por suspensão `full`) a tela leva ao login; não há link especial de suporte.
 */
export function TicketsPage() {
  const { t } = useTranslation();
  usePageMeta(t('tickets.title'), t('tickets.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-8 sm:px-6">
          <PageTitle subtitle={t('tickets.lead')}>{t('tickets.title')}</PageTitle>
          <TicketsView />
        </div>
      )}
    </RequireSession>
  );
}
