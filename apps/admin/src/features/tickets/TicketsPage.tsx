import { AdminButton, AdminPageHeader, TicketList, type TicketSummary } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useCoursesList } from '../../api/courses';
import { isPermissionDenied, QueryErrorState } from '../../api/problems';
import { useSession } from '../../session/session';
import { useRelativeTime } from '../notifications/entries';
import {
  CONTENT_KINDS,
  TICKET_KINDS,
  TICKET_STATUSES,
  type Ticket,
  type TicketKind,
  type TicketStatus,
  type TicketsQuery,
  ticketPath,
  useStaffOptions,
  useTicketsList,
} from './queries';
import '../../i18n/bundles/tickets';

const ALL = 'all';
const NONE = 'none';

const isStatus = (value: string | null): value is TicketStatus =>
  TICKET_STATUSES.includes(value as TicketStatus);
const isKind = (value: string | null): value is TicketKind =>
  TICKET_KINDS.includes(value as TicketKind);

/**
 * Fila de chamados (spec 006, `/chamados`; spec 023, RF-07): filtros por estado, tipo,
 * responsável (inclusive "sem responsável") e curso, guardados no endereço, e o tempo desde a
 * última resposta do aluno. Sem filtro de estado no endereço, a fila mostra o que aguarda a
 * equipe. O instrutor recebe da API só os chamados de conteúdo dos seus cursos.
 */
export function TicketsPage() {
  const { t } = useTranslation();
  const session = useSession();
  const relative = useRelativeTime();
  const instructor = session.user.role === 'instructor';
  const [params, setParams] = useSearchParams();

  const statusParam = params.get('status');
  const status: TicketStatus | typeof ALL =
    statusParam === ALL ? ALL : isStatus(statusParam) ? statusParam : 'open';
  const kindParam = params.get('kind');
  const kind = isKind(kindParam) ? kindParam : undefined;
  const assignee = params.get('assignee') ?? undefined;
  const courseId = params.get('course') ?? undefined;
  const filtered = Boolean(statusParam || kind || assignee || courseId);

  const query: Omit<TicketsQuery, 'cursor' | 'limit'> = {
    ...(status === ALL ? {} : { status }),
    ...(kind ? { kind } : {}),
    ...(assignee ? { assigneeId: assignee } : {}),
    ...(courseId ? { courseId } : {}),
  };
  const list = useTicketsList(query);
  const tickets: Ticket[] = list.data?.pages.flatMap((page) => page.items) ?? [];

  const staff = useStaffOptions(!instructor);
  const courses = useCoursesList({ sort: 'title' });
  const courseOptions = courses.data?.pages.flatMap((page) => page.items) ?? [];
  const kinds = instructor ? CONTENT_KINDS : TICKET_KINDS;
  const me = session.user.id;

  const update = (key: string, value: string | undefined) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };
  const clear = () => setParams(new URLSearchParams(), { replace: true });

  const rows: TicketSummary[] = tickets.map((ticket) => ({
    id: ticket.id,
    number: ticket.number,
    subject: ticket.subject,
    href: ticketPath(ticket.id),
    status: ticket.status,
    kindLabel: [
      t(`tickets.kind.${ticket.kind}`),
      ticket.user.id ? ticket.user.displayName : t('tickets.removedUser'),
      ticket.course?.title,
    ]
      .filter(Boolean)
      .join(' · '),
    assignee: ticket.assignee ? { name: ticket.assignee.displayName } : undefined,
    lastUserMessageAt: ticket.lastUserMessageAt,
    reportsCount: ticket.reportsCount > 1 ? ticket.reportsCount : undefined,
  }));

  return (
    <>
      <AdminPageHeader title={t('menu.items.tickets')} subtitle={t('tickets.subtitle')} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.filters.status')}
          <select
            value={status}
            onChange={(event) =>
              update('status', event.target.value === 'open' ? undefined : event.target.value)
            }
          >
            {TICKET_STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(`tickets.status.${value}`)}
              </option>
            ))}
            <option value={ALL}>{t('tickets.filters.allStatuses')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.filters.kind')}
          <select
            value={kind ?? ''}
            onChange={(event) => update('kind', event.target.value || undefined)}
          >
            <option value="">{t('tickets.filters.allKinds')}</option>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {t(`tickets.kind.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.filters.assignee')}
          <select
            value={assignee ?? ''}
            onChange={(event) => update('assignee', event.target.value || undefined)}
          >
            <option value="">{t('tickets.filters.anyAssignee')}</option>
            <option value={NONE}>{t('tickets.filters.unassigned')}</option>
            <option value={me}>{t('tickets.filters.me')}</option>
            {staff
              .filter((member) => member.id !== me)
              .map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.filters.course')}
          <select
            value={courseId ?? ''}
            onChange={(event) => update('course', event.target.value || undefined)}
          >
            <option value="">{t('tickets.filters.allCourses')}</option>
            {courseOptions.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </label>
        {filtered ? <AdminButton onClick={clear}>{t('tickets.filters.clear')}</AdminButton> : null}
      </div>
      {list.isError && tickets.length === 0 && isPermissionDenied(list.error) ? (
        <QueryErrorState
          error={list.error}
          title={t('tickets.errorTitle')}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <TicketList
          tickets={rows}
          loading={list.isPending}
          error={list.isError && tickets.length === 0}
          onRetry={() => void list.refetch()}
          labels={{
            region: t('tickets.region'),
            statuses: {
              open: t('tickets.status.open'),
              pending: t('tickets.status.pending'),
              resolved: t('tickets.status.resolved'),
              closed: t('tickets.status.closed'),
            },
            emptyTitle: filtered ? t('tickets.emptyFiltered') : t('tickets.empty'),
            emptyText: filtered ? t('tickets.emptyFilteredText') : t('tickets.emptyText'),
            loading: t('tickets.loading'),
            errorTitle: t('tickets.errorTitle'),
            retry: t('common.retry'),
            number: (number) => t('tickets.number', { number }),
            lastUserReply: (at) => t('tickets.waiting', { time: relative(at) }),
            reports: (count) => t('tickets.reports', { count }),
            assignee: (name) => t('tickets.assignedTo', { name }),
          }}
        />
      )}
      {list.hasNextPage ? (
        <div className="mt-4 flex justify-center">
          <AdminButton
            disabled={list.isFetchingNextPage}
            aria-busy={list.isFetchingNextPage || undefined}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
          </AdminButton>
        </div>
      ) : null}
      {list.isFetchNextPageError ? (
        <p role="alert" className="mt-2 text-center text-sm text-ink-2">
          {t('tickets.loadMoreError')}
        </p>
      ) : null}
    </>
  );
}
