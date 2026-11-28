import {
  AdminButton,
  AdminEmpty,
  AdminPageHeader,
  AdminTable,
  AdminTag,
  LoadingState,
  TextLink,
} from '@nuva-edu/ui';
import { Megaphone, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { QueryErrorState } from '../../api/problems';
import { formatDateTime } from '../../format';
import {
  ANNOUNCEMENT_STATUSES,
  type Announcement,
  announcementPath,
  isAnnouncementStatus,
  NEW_ANNOUNCEMENT_PATH,
  useAnnouncementsList,
} from './queries';
import '../../i18n/bundles/announcements';

/**
 * Novidades da escola (spec 006, `/novidades`; spec 025, RF-01): todas as que quem gere alcança,
 * em qualquer estado, da mais nova para a mais antiga, com o filtro por estado guardado no
 * endereço. O instrutor recebe da API só as restritas aos próprios cursos.
 */
export function AnnouncementsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const status = isAnnouncementStatus(raw) ? raw : undefined;

  const list = useAnnouncementsList(status);
  const announcements: Announcement[] = list.data?.pages.flatMap((page) => page.items) ?? [];

  const setStatus = (value: string) =>
    setParams(value ? new URLSearchParams({ status: value }) : new URLSearchParams(), {
      replace: true,
    });

  const when = (item: Announcement): string => {
    switch (item.status) {
      case 'scheduled':
        return t('announcements.when.scheduled', { date: formatDateTime(item.publishAt) });
      case 'published':
        return t('announcements.when.published', { date: formatDateTime(item.publishedAt) });
      case 'archived':
        return t('announcements.when.archived', { date: formatDateTime(item.archivedAt) });
      default:
        return t('announcements.when.draft', { date: formatDateTime(item.createdAt) });
    }
  };

  const columns = [
    {
      id: 'title',
      label: t('announcements.columns.title'),
      render: (item: Announcement) => (
        <span className="flex flex-wrap items-center gap-2">
          <TextLink href={announcementPath(item.id)}>{item.title}</TextLink>
          {item.pinned ? <AdminTag>{t('announcements.pinned')}</AdminTag> : null}
        </span>
      ),
    },
    {
      id: 'status',
      label: t('announcements.columns.status'),
      render: (item: Announcement) => t(`announcements.status.${item.status}`),
    },
    {
      id: 'audience',
      label: t('announcements.columns.audience'),
      render: (item: Announcement) =>
        item.audience === 'product'
          ? t('announcements.audienceProducts', { count: item.products.length })
          : t(`announcements.audience.${item.audience}`),
    },
    {
      id: 'when',
      label: t('announcements.columns.when'),
      render: when,
    },
  ];

  return (
    <>
      <AdminPageHeader
        title={t('menu.items.news')}
        subtitle={t('announcements.subtitle')}
        actions={
          <AdminButton variant="primary" href={NEW_ANNOUNCEMENT_PATH}>
            <Plus aria-hidden="true" size={16} />
            {t('announcements.create')}
          </AdminButton>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('announcements.filters.status')}
          <select value={status ?? ''} onChange={(event) => setStatus(event.target.value)}>
            <option value="">{t('announcements.filters.allStatuses')}</option>
            {ANNOUNCEMENT_STATUSES.map((option) => (
              <option key={option} value={option}>
                {t(`announcements.status.${option}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {list.isPending ? (
        <LoadingState label={t('announcements.loading')} />
      ) : list.isError && announcements.length === 0 ? (
        <QueryErrorState
          error={list.error}
          title={t('announcements.errorTitle')}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : (
        <section aria-label={t('announcements.region')}>
          <AdminTable
            columns={columns}
            rows={announcements}
            empty={
              <AdminEmpty
                icon={<Megaphone aria-hidden="true" />}
                title={status ? t('announcements.emptyFiltered') : t('announcements.empty')}
                text={status ? t('announcements.emptyFilteredText') : t('announcements.emptyText')}
              >
                {status ? (
                  <AdminButton onClick={() => setStatus('')}>
                    {t('announcements.filters.clear')}
                  </AdminButton>
                ) : (
                  <AdminButton href={NEW_ANNOUNCEMENT_PATH}>
                    {t('announcements.create')}
                  </AdminButton>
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
          {t('announcements.loadMoreError')}
        </p>
      ) : null}
    </>
  );
}
