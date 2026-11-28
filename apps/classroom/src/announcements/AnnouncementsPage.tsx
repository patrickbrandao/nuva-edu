import {
  AdminBadge,
  AdminButton,
  AdminCard,
  AdminEmpty,
  ErrorState,
  LoadingState,
  PageTitle,
  TextLink,
} from '@nuva-edu/ui';
import { Megaphone, Pin } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { describeError } from '../api/errors';
import { usePageMeta } from '../lib/usePageMeta';
import { RequireSession } from '../session/RequireSession';
import { AnnouncementCover, AnnouncementLink, PublishedAt } from './parts';
import {
  type Announcement,
  announcementPath,
  useAnnouncements,
  useMarkAnnouncementsSeen,
} from './queries';

function AnnouncementCard({ announcement }: { announcement: Announcement }) {
  const { t } = useTranslation();
  const titleId = `announcement-${announcement.id}`;
  return (
    <AdminCard pad>
      <article aria-labelledby={titleId} className="flex flex-col gap-3">
        {announcement.coverImageId ? (
          <AnnouncementCover imageId={announcement.coverImageId} lazy />
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {announcement.pinned ? (
            <AdminBadge muted>
              <Pin size={12} aria-hidden="true" /> {t('announcements.pinned')}
            </AdminBadge>
          ) : null}
          {announcement.unread ? <AdminBadge>{t('announcements.unread')}</AdminBadge> : null}
          <span className="text-sm text-ink-3">
            <PublishedAt iso={announcement.publishedAt} />
          </span>
        </div>
        <h2 id={titleId} className="m-0 text-lg font-semibold">
          <TextLink href={announcementPath(announcement.id)}>{announcement.title}</TextLink>
        </h2>
        <AnnouncementLink announcement={announcement} />
      </article>
    </AdminCard>
  );
}

function Mural() {
  const { t } = useTranslation();
  const query = useAnnouncements();
  const { mutate: markSeen } = useMarkAnnouncementsSeen();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const loaded = query.isSuccess;

  /*
   * Abrir o mural marca tudo como visto (spec 025, RF-04). O pedido sai depois da lista, para o
   * `unread` de cada item ainda dizer o que é novo nesta abertura; e de novo quando a lista
   * relida traz um não lido que ainda não estava na tela (novidade que chegou por SSE com o mural
   * aberto).
   */
  const opened = useRef(false);
  const counted = useRef(new Set<string>());
  const unreadIds = items
    .filter((item) => item.unread)
    .map((item) => item.id)
    .join(' ');
  useEffect(() => {
    if (!loaded) return;
    const fresh = unreadIds.split(' ').filter((id) => id !== '' && !counted.current.has(id));
    if (opened.current && fresh.length === 0) return;
    opened.current = true;
    for (const id of fresh) counted.current.add(id);
    markSeen();
  }, [loaded, unreadIds, markSeen]);

  if (query.isPending) {
    return (
      <AdminCard pad aria-busy="true">
        <LoadingState label={t('announcements.loading')} />
      </AdminCard>
    );
  }
  if (query.isError) {
    const failure = describeError(t, query.error);
    return (
      <AdminCard pad>
        <ErrorState
          title={t('announcements.errorTitle')}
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
          icon={<Megaphone aria-hidden="true" />}
          title={t('announcements.emptyTitle')}
          text={t('announcements.emptyText')}
        />
      </AdminCard>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ul aria-label={t('announcements.list')} className="m-0 flex list-none flex-col gap-4 p-0">
        {items.map((announcement) => (
          <li key={announcement.id}>
            <AnnouncementCard announcement={announcement} />
          </li>
        ))}
      </ul>
      {query.hasNextPage ? (
        <span className="flex">
          <AdminButton
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            aria-busy={query.isFetchingNextPage || undefined}
          >
            {query.isFetchingNextPage ? t('common.loading') : t('announcements.more')}
          </AdminButton>
        </span>
      ) : null}
    </div>
  );
}

/**
 * `/novidades`: mural de mão única da escola (spec 025). Fixadas no topo, depois da mais recente
 * para a mais antiga; abrir a tela zera o contador do menu.
 */
export function AnnouncementsPage() {
  const { t } = useTranslation();
  usePageMeta(t('announcements.title'), t('announcements.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
          <PageTitle subtitle={t('announcements.lead')}>{t('announcements.title')}</PageTitle>
          <Mural />
        </div>
      )}
    </RequireSession>
  );
}
