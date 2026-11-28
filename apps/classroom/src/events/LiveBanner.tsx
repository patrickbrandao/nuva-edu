import { EventBanner, eventStatus, TextLink } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { JoinButton } from './JoinButton';
import { eventPath, toCalendarEvent, useLiveEvents, useServerNow } from './queries';
import { browserTimeZone } from './timeZone';

/**
 * Faixa "acontecendo agora" da página inicial (spec 018, "Regras"). A lista vem só com eventos
 * que a pessoa pode acompanhar; a faixa some quando o evento termina pela hora do servidor, sem
 * recarregar, e a consulta se repete a cada minuto para pegar o que começou depois.
 */
export function LiveBanner() {
  const { t, i18n } = useTranslation();
  const live = useLiveEvents();
  const now = useServerNow(live.data?.clockOffset);
  const event = live.data?.items.find(
    (item) => item.status !== 'canceled' && eventStatus(item.startsAt, item.endsAt, now) === 'live',
  );
  if (!event) return null;
  return (
    <EventBanner
      event={toCalendarEvent(event)}
      now={now}
      locale={i18n.language}
      timeZone={browserTimeZone()}
      labels={{
        region: t('events.banner.region'),
        liveTitle: t('events.banner.liveTitle'),
        join: t('events.join.button'),
        statuses: {
          upcoming: t('events.statuses.upcoming'),
          live: t('events.statuses.live'),
          past: t('events.statuses.past'),
          canceled: t('events.statuses.canceled'),
        },
      }}
      joinAction={
        <span className="flex flex-wrap items-start gap-3">
          <JoinButton eventId={event.id} title={event.title} />
          <TextLink href={eventPath(event.id)}>{t('events.banner.view')}</TextLink>
        </span>
      }
    />
  );
}

export default LiveBanner;
