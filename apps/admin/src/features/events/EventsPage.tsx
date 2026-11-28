import {
  AdminButton,
  AdminEmpty,
  AdminPageHeader,
  AdminTable,
  EventStatusBadge,
  EventTime,
  LoadingState,
  TextLink,
} from '@nuva-edu/ui';
import { CalendarDays, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { QueryErrorState } from '../../api/problems';
import {
  type AdminEvent,
  type EventsQuery,
  eventPath,
  localDayStart,
  NEW_EVENT_PATH,
  useCourseOptions,
  useEventsList,
} from './queries';
import '../../i18n/bundles/events';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: string | null) => (value && DAY.test(value) ? value : '');

/**
 * Calendário de eventos (spec 006, `/eventos`; spec 018, RF-01): lista do início mais recente
 * para o mais antigo, com filtros por período do início e por curso guardados no endereço. Os
 * dias do filtro são os do navegador; a API recebe os instantes (`from` inclusive, `to`
 * exclusivo). O instrutor recebe da API só os eventos dos próprios cursos.
 */
export function EventsPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const from = day(params.get('from'));
  const to = day(params.get('to'));
  const courseId = params.get('course') ?? '';
  const filtered = Boolean(from || to || courseId);

  const fromInstant = from ? localDayStart(from) : undefined;
  // "até" inclui o dia escolhido: o limite exclusivo é o começo do dia seguinte.
  const toInstant = to ? localDayStart(to, 1) : undefined;
  const query: Omit<EventsQuery, 'cursor' | 'limit'> = {
    ...(fromInstant ? { from: fromInstant } : {}),
    ...(toInstant ? { to: toInstant } : {}),
    ...(courseId ? { courseId } : {}),
  };
  const list = useEventsList(query);
  const pages = list.data?.pages ?? [];
  const events: AdminEvent[] = pages.flatMap((page) => page.items);
  const now = Date.now() + (pages[pages.length - 1]?.clockOffset ?? 0);

  const courses = useCourseOptions();
  const courseTitle = new Map(courses.map((course) => [course.id, course.title]));

  const update = (key: string, value: string) => {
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

  const statuses = {
    upcoming: t('events.status.upcoming'),
    live: t('events.status.live'),
    past: t('events.status.past'),
    canceled: t('events.status.canceled'),
  };
  const columns = [
    {
      id: 'title',
      label: t('events.columns.title'),
      render: (event: AdminEvent) => (
        <span className="flex flex-col gap-1">
          <TextLink href={eventPath(event.id)}>{event.title}</TextLink>
          <span className="text-sm font-normal text-ink-2">
            {[t(`events.kind.${event.kind}`), event.seriesId ? t('events.series') : null]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </span>
      ),
    },
    {
      id: 'when',
      label: t('events.columns.when'),
      render: (event: AdminEvent) => (
        <EventTime startsAt={event.startsAt} endsAt={event.endsAt} locale={i18n.language} />
      ),
    },
    {
      id: 'status',
      label: t('events.columns.status'),
      render: (event: AdminEvent) => (
        <EventStatusBadge event={event} now={now} labels={{ statuses }} />
      ),
    },
    {
      id: 'audience',
      label: t('events.columns.audience'),
      render: (event: AdminEvent) =>
        event.audience === 'product'
          ? t('events.audienceProducts', { count: event.products.length })
          : t(`events.audience.${event.audience}`),
    },
    {
      id: 'course',
      label: t('events.columns.course'),
      render: (event: AdminEvent) =>
        event.courseId
          ? (courseTitle.get(event.courseId) ?? t('events.courseUnknown'))
          : t('events.noCourse'),
    },
  ];

  return (
    <>
      <AdminPageHeader
        title={t('menu.items.events')}
        subtitle={t('events.subtitle')}
        actions={
          <AdminButton variant="primary" href={NEW_EVENT_PATH}>
            <Plus aria-hidden="true" size={16} />
            {t('events.create')}
          </AdminButton>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('events.filters.from')}
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(event) => update('from', event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('events.filters.to')}
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(event) => update('to', event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('events.filters.course')}
          <select value={courseId} onChange={(event) => update('course', event.target.value)}>
            <option value="">{t('events.filters.allCourses')}</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </label>
        {filtered ? <AdminButton onClick={clear}>{t('events.filters.clear')}</AdminButton> : null}
      </div>
      {list.isPending ? (
        <LoadingState label={t('events.loading')} />
      ) : list.isError && events.length === 0 ? (
        <QueryErrorState
          error={list.error}
          title={t('events.errorTitle')}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : (
        <section aria-label={t('events.region')}>
          <AdminTable
            columns={columns}
            rows={events}
            empty={
              <AdminEmpty
                icon={<CalendarDays aria-hidden="true" />}
                title={filtered ? t('events.emptyFiltered') : t('events.empty')}
                text={filtered ? t('events.emptyFilteredText') : t('events.emptyText')}
              >
                {filtered ? (
                  <AdminButton onClick={clear}>{t('events.filters.clear')}</AdminButton>
                ) : (
                  <AdminButton href={NEW_EVENT_PATH}>{t('events.create')}</AdminButton>
                )}
              </AdminEmpty>
            }
          />
        </section>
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
          {t('events.loadMoreError')}
        </p>
      ) : null}
    </>
  );
}
