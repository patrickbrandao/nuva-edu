import {
  AdminCard,
  AdminEmpty,
  Alert,
  ErrorState,
  EventStatusBadge,
  EventTime,
  eventStatus,
  LoadingState,
  Markdown,
  PageTitle,
  TextLink,
} from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { describeError } from '../api/errors';
import { productPath } from '../catalog/format';
import { safeHref } from '../lib/markdown';
import { usePageMeta } from '../lib/usePageMeta';
import { RequireSession } from '../session/RequireSession';
import { HOME_PATH } from '../shell/navigation';
import { JoinButton, useEventDateTime } from './JoinButton';
import { useEventCardLabels } from './labels';
import { CALENDAR_PATH, type EventView, isEventMissing, useEvent, useServerNow } from './queries';
import { browserTimeZone } from './timeZone';

/** Quem está fora do público vê o caminho para obter acesso, nunca o link (spec 018, "Público"). */
function Blocked({ event }: { event: EventView }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <strong>{t('events.blocked.title')}</strong>
      <p className="m-0 text-sm">{t('events.blocked.text')}</p>
      {event.products.length > 0 ? (
        <>
          <p className="m-0 text-sm">{t('events.blocked.productsText')}</p>
          <ul aria-label={t('events.blocked.products')} className="m-0 flex flex-col gap-1 pl-5">
            {event.products.map((product) => (
              <li key={`${product.productType}-${product.productId}`}>
                <TextLink href={productPath(product.productType, product.slug)}>
                  {product.title}
                </TextLink>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="m-0 text-sm">
          {t('events.blocked.showcaseText')}{' '}
          <TextLink href={HOME_PATH}>{t('events.blocked.showcase')}</TextLink>
        </p>
      )}
    </div>
  );
}

function EventDetail({ event, clockOffset }: { event: EventView; clockOffset: number }) {
  const { t, i18n } = useTranslation();
  const zone = browserTimeZone();
  const labels = useEventCardLabels();
  const formatTime = useEventDateTime();
  const now = useServerNow(clockOffset);
  const canceledAt = event.status === 'canceled' ? event.startsAt : null;
  const status = eventStatus(event.startsAt, event.endsAt, now, canceledAt);
  // A janela é a do servidor: `joinOpensAt` comparado com a hora do servidor, não a do navegador.
  const open = now >= Date.parse(event.joinOpensAt) && now < Date.parse(event.endsAt);
  const recordingUrl = event.recording ? safeHref(event.recording.url) : null;

  return (
    <article className="flex flex-col gap-5">
      <PageTitle subtitle={labels.kinds?.[event.kind]}>{event.title}</PageTitle>
      <dl className="m-0 flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <dt className="font-semibold">{t('events.detail.when')}:</dt>
          <dd className="m-0 flex flex-wrap items-center gap-2">
            <EventTime
              startsAt={event.startsAt}
              endsAt={event.endsAt}
              locale={i18n.language}
              timeZone={zone}
            />
            <EventStatusBadge
              event={{ startsAt: event.startsAt, endsAt: event.endsAt, canceledAt }}
              now={now}
              labels={labels}
            />
          </dd>
        </div>
        <div className="flex flex-wrap gap-2">
          <dt className="font-semibold">{t('events.detail.audience')}:</dt>
          <dd className="m-0">{t(`events.audiences.${event.audience}`)}</dd>
        </div>
      </dl>
      <p className="m-0 text-sm text-ink-3">{t('events.timeZone', { zone })}</p>

      {event.coverImageId ? (
        <img
          src={`/api/v1/images/${encodeURIComponent(event.coverImageId)}/1280.webp`}
          srcSet={`/api/v1/images/${encodeURIComponent(event.coverImageId)}/480.webp 480w, /api/v1/images/${encodeURIComponent(event.coverImageId)}/1280.webp 1280w`}
          sizes="(min-width: 56rem) 54rem, 100vw"
          alt=""
          className="h-auto w-full rounded"
        />
      ) : null}

      {event.descriptionHtml ? (
        <section aria-labelledby="event-about" className="flex flex-col gap-2">
          <h2 id="event-about" className="m-0 text-lg font-semibold">
            {t('events.detail.about')}
          </h2>
          <Markdown html={event.descriptionHtml} newTabLabel={t('common.newTab')} />
        </section>
      ) : null}

      <section aria-labelledby="event-access" className="flex flex-col gap-2">
        <h2 id="event-access" className="m-0 text-lg font-semibold">
          {t('events.detail.access')}
        </h2>
        <AdminCard pad>
          {status === 'canceled' ? (
            <Alert tone="warning">{t('events.join.canceled')}</Alert>
          ) : !event.canJoin ? (
            <Blocked event={event} />
          ) : open ? (
            <JoinButton eventId={event.id} title={event.title} />
          ) : status === 'past' ? (
            <p className="m-0 text-sm">{t('events.join.ended')}</p>
          ) : (
            <p className="m-0 text-sm">
              {t('events.join.opensAt', { time: formatTime(event.joinOpensAt) })}
            </p>
          )}
        </AdminCard>
      </section>

      {status === 'past' && event.recording && recordingUrl?.startsWith('/') ? (
        <section aria-labelledby="event-recording" className="flex flex-col gap-2">
          <h2 id="event-recording" className="m-0 text-lg font-semibold">
            {t('events.detail.recordingTitle')}
          </h2>
          <p className="m-0">
            <TextLink href={recordingUrl}>
              {t('events.detail.recording', {
                lesson: event.recording.lessonTitle,
                course: event.recording.courseTitle,
              })}
            </TextLink>
          </p>
        </section>
      ) : null}
    </article>
  );
}

function EventLoader({ id }: { id: string }) {
  const { t } = useTranslation();
  const query = useEvent(id);
  if (query.isPending) return <LoadingState label={t('events.detail.loading')} />;
  if (query.isError && isEventMissing(query.error)) {
    return (
      <AdminEmpty
        icon={null}
        title={t('events.detail.missingTitle')}
        text={t('events.detail.missingText')}
      />
    );
  }
  if (query.isError) {
    const failure = describeError(t, query.error);
    return (
      <ErrorState
        title={t('events.detail.errorTitle')}
        text={failure.message}
        detail={failure.detail}
        retryLabel={t('common.retry')}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  return <EventDetail event={query.data} clockOffset={query.data.clockOffset} />;
}

/**
 * `/calendario/:id`: detalhe do evento. Dentro do público, o botão de entrar aparece só na janela
 * (15 minutos antes do início até o fim, pela hora do servidor); fora dele, o bloqueio com os
 * produtos que dão acesso (spec 018, RF-04).
 */
export function EventPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  usePageMeta(t('events.detail.title'), t('events.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-8 sm:px-6">
          <p className="m-0 text-sm">
            <TextLink href={CALENDAR_PATH}>{t('events.back')}</TextLink>
          </p>
          <EventLoader id={id} />
        </div>
      )}
    </RequireSession>
  );
}
