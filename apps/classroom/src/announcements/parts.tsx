import { AdminButton } from '@nuva-edu/ui';
import { useTranslation } from 'react-i18next';
import { type Announcement, announcementCoverUrl, announcementLinkTarget } from './queries';

/** Capa da novidade, recortada em 1,91:1 (spec 025, "Conteúdo"). Decorativa: o título já a nomeia. */
export function AnnouncementCover({ imageId, lazy }: { imageId: string; lazy?: boolean }) {
  return (
    <img
      src={announcementCoverUrl(imageId)}
      alt=""
      width={1200}
      height={630}
      loading={lazy ? 'lazy' : undefined}
      className="aspect-[1.91/1] h-auto w-full rounded object-cover"
    />
  );
}

/** Data de publicação, por extenso, no idioma da página. */
export function PublishedAt({ iso }: { iso: string }) {
  const { t, i18n } = useTranslation();
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const text = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(date);
  return <time dateTime={iso}>{t('announcements.publishedAt', { date: text })}</time>;
}

/**
 * Botão do link de destino: rota interna pelo roteador, URL `https` em outra aba. O nome do botão
 * leva o título da novidade, para não haver dois botões iguais no mural.
 */
export function AnnouncementLink({ announcement }: { announcement: Announcement }) {
  const { t } = useTranslation();
  const target = announcementLinkTarget(announcement.linkUrl);
  if (!target) return null;
  const label = announcement.linkLabel?.trim() || t('announcements.link');
  return (
    <span className="flex">
      <AdminButton
        href={target.href}
        variant="primary"
        {...(target.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      >
        {label}
        <span className="sr-only">
          {' '}
          {t('announcements.linkOf', { title: announcement.title })}
          {target.external ? ` ${t('common.newTab')}` : ''}
        </span>
      </AdminButton>
    </span>
  );
}
