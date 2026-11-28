import {
  AdminButton,
  AdminCard,
  AdminEmpty,
  ErrorState,
  EventCard,
  formatCivilDate,
  formatMonthLabel,
  LoadingState,
  MonthCalendar,
  PageTitle,
  Tabs,
  TextLink,
  zonedDateKey,
  zonedMonthKey,
} from '@nuva-edu/ui';
import { CalendarX, Video } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { describeError } from '../api/errors';
import { safeHref } from '../lib/markdown';
import { usePageMeta } from '../lib/usePageMeta';
import { RequireSession } from '../session/RequireSession';
import { JoinButton } from './JoinButton';
import { useEventCardLabels } from './labels';
import {
  eventPath,
  isDayKey,
  isMonthKey,
  toCalendarEvent,
  useAgenda,
  useRecordings,
  useServerNow,
} from './queries';
import { browserTimeZone } from './timeZone';

/** Agenda mensal com filtro por dia; mês e dia ficam no endereço (`?mes=`, `?dia=`). */
function Agenda() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const zone = browserTimeZone();
  const labels = useEventCardLabels();
  const [params, setParams] = useSearchParams();
  // Só o mês de partida vem do relógio do navegador; "hoje" e os status usam a hora do servidor.
  const [currentMonth] = useState(() => zonedMonthKey(Date.now(), zone));
  const requestedDay = params.get('dia');
  const requestedMonth = params.get('mes');
  const day = isDayKey(requestedDay) ? requestedDay : null;
  const month = day ? day.slice(0, 7) : isMonthKey(requestedMonth) ? requestedMonth : currentMonth;

  const agenda = useAgenda(month);
  const now = useServerNow(agenda.data?.clockOffset);

  const show = (nextMonth: string, nextDay: string | null) => {
    const next = new URLSearchParams(params);
    next.set('mes', nextMonth);
    if (nextDay) next.set('dia', nextDay);
    else next.delete('dia');
    setParams(next, { replace: true });
  };

  const inMonth = (agenda.data?.items ?? []).filter(
    (event) => zonedMonthKey(event.startsAt, zone) === month,
  );
  const shown = day
    ? inMonth.filter((event) => zonedDateKey(event.startsAt, zone) === day)
    : inMonth;
  const monthLabel = formatMonthLabel(month, locale);
  const failure = agenda.isError ? describeError(t, agenda.error) : null;

  return (
    <div className="flex flex-col gap-6">
      <p className="m-0 text-sm text-ink-3">{t('events.timeZone', { zone })}</p>
      <MonthCalendar
        month={month}
        events={inMonth.map(toCalendarEvent)}
        now={now}
        timeZone={zone}
        locale={locale}
        selectedDay={day}
        onSelectDay={(date) => show(date.slice(0, 7), date === day ? null : date)}
        onMonthChange={(next) => show(next, null)}
        labels={{
          region: t('events.agenda.region', { month: monthLabel }),
          previousMonth: t('events.agenda.previousMonth'),
          nextMonth: t('events.agenda.nextMonth'),
          day: (date, count) => t('events.agenda.day', { date, count }),
          dayEvent: (title) => t('events.agenda.dayEvent', { title }),
        }}
      />

      <section aria-labelledby="events-list-title" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="events-list-title" className="m-0 text-lg font-semibold">
            {day
              ? t('events.agenda.dayTitle', { date: formatCivilDate(day, locale) })
              : t('events.agenda.monthTitle', { month: monthLabel })}
          </h2>
          {day ? (
            <AdminButton variant="ghost" size="sm" onClick={() => show(month, null)}>
              {t('events.agenda.showMonth')}
            </AdminButton>
          ) : null}
        </div>

        {agenda.isPending ? (
          <AdminCard pad aria-busy="true">
            <LoadingState label={t('events.agenda.loading')} />
          </AdminCard>
        ) : failure ? (
          <AdminCard pad>
            <ErrorState
              title={t('events.agenda.errorTitle')}
              text={failure.message}
              detail={failure.detail}
              retryLabel={t('common.retry')}
              onRetry={() => void agenda.refetch()}
              retrying={agenda.isFetching}
            />
          </AdminCard>
        ) : shown.length === 0 ? (
          <AdminCard>
            <AdminEmpty
              icon={<CalendarX aria-hidden="true" />}
              title={day ? t('events.agenda.emptyDayTitle') : t('events.agenda.emptyMonthTitle')}
              text={day ? undefined : t('events.agenda.emptyMonthText')}
            />
          </AdminCard>
        ) : (
          <ul
            aria-label={t('events.agenda.list')}
            aria-busy={agenda.isPlaceholderData}
            className="m-0 flex list-none flex-col gap-3 p-0"
          >
            {shown.map((event) => (
              <li key={event.id}>
                <EventCard
                  event={toCalendarEvent(event)}
                  now={now}
                  labels={labels}
                  locale={locale}
                  timeZone={zone}
                  joinAction={
                    event.canJoin ? <JoinButton eventId={event.id} title={event.title} /> : null
                  }
                  blockedAction={
                    <TextLink href={eventPath(event.id)}>{t('events.blocked.how')}</TextLink>
                  }
                />
              </li>
            ))}
          </ul>
        )}
        <p className="sr-only" aria-live="polite">
          {agenda.isSuccess && !agenda.isPlaceholderData
            ? t('events.agenda.count', { count: shown.length })
            : ''}
        </p>
      </section>
    </div>
  );
}

/** Aba "Gravações": eventos passados que viraram aula; o acesso é decidido ao abrir a aula. */
function Recordings() {
  const { t, i18n } = useTranslation();
  const zone = browserTimeZone();
  const labels = useEventCardLabels();
  const query = useRecordings();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (query.isPending) {
    return (
      <AdminCard pad aria-busy="true">
        <LoadingState label={t('events.recordings.loading')} />
      </AdminCard>
    );
  }
  if (query.isError) {
    const failure = describeError(t, query.error);
    return (
      <AdminCard pad>
        <ErrorState
          title={t('events.recordings.errorTitle')}
          text={failure.message}
          detail={failure.detail}
          retryLabel={t('common.retry')}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      </AdminCard>
    );
  }
  if (items.length === 0) {
    return (
      <AdminCard>
        <AdminEmpty
          icon={<Video aria-hidden="true" />}
          title={t('events.recordings.emptyTitle')}
          text={t('events.recordings.emptyText')}
        />
      </AdminCard>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ul
        aria-label={t('events.recordings.list')}
        className="m-0 flex list-none flex-col gap-3 p-0"
      >
        {items.map((event) => {
          const url = safeHref(event.recording.url);
          return (
            <li key={event.id}>
              <EventCard
                event={{
                  ...toCalendarEvent(event),
                  canceledAt: null,
                  blocked: false,
                  recordingHref: url?.startsWith('/') ? url : undefined,
                }}
                // A lista só traz eventos encerrados (a resposta não tem `serverTime`).
                now={event.endsAt}
                labels={{
                  ...labels,
                  recording: t('events.recordings.watch', { lesson: event.recording.lessonTitle }),
                }}
                locale={i18n.language}
                timeZone={zone}
              />
            </li>
          );
        })}
      </ul>
      {query.hasNextPage ? (
        <span className="flex">
          <AdminButton
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            aria-busy={query.isFetchingNextPage || undefined}
          >
            {query.isFetchingNextPage ? t('common.loading') : t('events.recordings.more')}
          </AdminButton>
        </span>
      ) : null}
    </div>
  );
}

const RECORDINGS_TAB = 'gravacoes';

function CalendarTabs() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab = params.get('aba') === RECORDINGS_TAB ? 'recordings' : 'agenda';
  return (
    <Tabs
      label={t('events.tabs.label')}
      value={tab}
      onChange={(id) => {
        const next = new URLSearchParams(params);
        if (id === 'recordings') next.set('aba', RECORDINGS_TAB);
        else next.delete('aba');
        setParams(next, { replace: true });
      }}
      tabs={[
        { id: 'agenda', label: t('events.tabs.agenda'), content: <Agenda /> },
        { id: 'recordings', label: t('events.tabs.recordings'), content: <Recordings /> },
      ]}
    />
  );
}

/**
 * `/calendario`: agenda mensal, lista com filtro por dia e aba de gravações (spec 018, RF-06).
 * Os horários aparecem no fuso do navegador; os status seguem a hora do servidor (RNF-02).
 */
export function CalendarPage() {
  const { t } = useTranslation();
  usePageMeta(t('events.title'), t('events.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-8 sm:px-6">
          <PageTitle subtitle={t('events.lead')}>{t('events.title')}</PageTitle>
          <CalendarTabs />
        </div>
      )}
    </RequireSession>
  );
}
