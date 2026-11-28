import { AdminEmpty, ErrorState, LoadingState, Markdown, PageTitle, TextLink } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { describeError } from '../api/errors';
import { usePageMeta } from '../lib/usePageMeta';
import { RequireSession } from '../session/RequireSession';
import { NEWS_PATH } from '../shell/navigation';
import { AnnouncementCover, AnnouncementLink, PublishedAt } from './parts';
import { isAnnouncementMissing, useAnnouncement } from './queries';

function AnnouncementLoader({ id }: { id: string }) {
  const { t } = useTranslation();
  const query = useAnnouncement(id);
  if (query.isPending) return <LoadingState label={t('announcements.detail.loading')} />;
  // Inexistente, não publicada ou fora do público: a API responde igual, e a tela também.
  if (query.isError && isAnnouncementMissing(query.error)) {
    return (
      <AdminEmpty
        icon={null}
        title={t('announcements.detail.missingTitle')}
        text={t('announcements.detail.missingText')}
      />
    );
  }
  if (query.isError) {
    const failure = describeError(t, query.error);
    return (
      <ErrorState
        title={t('announcements.detail.errorTitle')}
        text={failure.message}
        detail={failure.detail}
        retryLabel={t('common.retry')}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  const announcement = query.data;
  return (
    <article className="flex flex-col gap-5">
      <PageTitle subtitle={<PublishedAt iso={announcement.publishedAt} />}>
        {announcement.title}
      </PageTitle>
      {announcement.coverImageId ? <AnnouncementCover imageId={announcement.coverImageId} /> : null}
      {/* HTML já saneado no servidor (ADR 0027); o componente o refaz em elementos React. */}
      <Markdown html={announcement.bodyHtml} newTabLabel={t('common.newTab')} />
      <AnnouncementLink announcement={announcement} />
    </article>
  );
}

/** `/novidades/:id`: uma novidade do público de quem lê; abrir não a marca como lida (spec 025). */
export function AnnouncementPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  usePageMeta(t('announcements.detail.title'), t('announcements.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
          <p className="m-0 text-sm">
            <TextLink href={NEWS_PATH}>{t('announcements.back')}</TextLink>
          </p>
          <AnnouncementLoader id={id} />
        </div>
      )}
    </RequireSession>
  );
}
