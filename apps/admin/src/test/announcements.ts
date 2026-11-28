import type { AdminSchemas } from '@nuva-edu/api-client/admin';
import { ADMIN_ID } from './api';

export const ANNOUNCEMENT_ID = '0193a5b2-0000-7000-8000-0000000000e1';
export const ANNOUNCEMENT_COURSE_ID = '0193a5b2-0000-7000-8000-0000000000e2';
export const ANNOUNCEMENT_COVER_ID = '0193a5b2-0000-7000-8000-0000000000e5';

type Announcement = AdminSchemas['Announcement'];

/** Novidade `Announcement` em rascunho, para todos os cadastrados, sem capa, link nem fixação. */
export function adminAnnouncement(overrides: Partial<Announcement> = {}): Announcement {
  return {
    id: ANNOUNCEMENT_ID,
    title: 'Curso novo de violão',
    bodyMd: 'As matrículas **abriram**.',
    bodyHtml: '<p>As matrículas <strong>abriram</strong>.</p>',
    coverImageId: null,
    audience: 'all',
    products: [],
    linkUrl: null,
    linkLabel: null,
    status: 'draft',
    pinned: false,
    publishAt: null,
    publishedAt: null,
    archivedAt: null,
    notify: false,
    authorId: ADMIN_ID,
    createdAt: '2026-11-20T12:00:00Z',
    updatedAt: '2026-11-20T12:00:00Z',
    ...overrides,
  };
}

/** A mesma novidade já publicada. */
export const publishedAnnouncement = (overrides: Partial<Announcement> = {}): Announcement =>
  adminAnnouncement({
    status: 'published',
    publishedAt: '2026-11-21T12:00:00Z',
    updatedAt: '2026-11-21T12:00:00Z',
    ...overrides,
  });

/** Página `AnnouncementPage`. */
export function announcementPage(
  items: Announcement[] = [adminAnnouncement()],
  nextCursor: string | null = null,
): AdminSchemas['AnnouncementPage'] {
  return { items, nextCursor };
}

/** Resposta `Image` de `POST /api/v1/images` para a capa de uma novidade. */
export const ANNOUNCEMENT_COVER_IMAGE: AdminSchemas['Image'] = {
  id: ANNOUNCEMENT_COVER_ID,
  purpose: 'content_image',
  width: 1600,
  height: 900,
  variants: [
    { width: 1600, height: 900, url: `/api/v1/images/${ANNOUNCEMENT_COVER_ID}/1600.webp` },
  ],
};
