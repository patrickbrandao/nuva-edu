import type { AdminSchemas } from '@nuva-edu/api-client/admin';
import { ADMIN_ID } from './api';

export const EVENT_ID = '0193a5b2-0000-7000-8000-0000000000f1';
export const EVENT_COURSE_ID = '0193a5b2-0000-7000-8000-0000000000f2';
export const EVENT_LESSON_ID = '0193a5b2-0000-7000-8000-0000000000f3';
export const EVENT_SERIES_ID = '0193a5b2-0000-7000-8000-0000000000f4';
export const EVENT_COVER_ID = '0193a5b2-0000-7000-8000-0000000000f5';

/** Evento `Event` futuro, para todos os cadastrados, ligado a um curso, sem capa nem gravação. */
export function adminEvent(overrides: Partial<AdminSchemas['Event']> = {}): AdminSchemas['Event'] {
  return {
    id: EVENT_ID,
    title: 'Live de abertura',
    descriptionMd: 'Vamos **começar** o curso.',
    descriptionHtml: '<p>Vamos <strong>começar</strong> o curso.</p>',
    kind: 'live',
    startsAt: '2026-12-01T22:00:00Z',
    endsAt: '2026-12-01T23:30:00Z',
    status: 'upcoming',
    streamUrl: 'https://meet.example/abertura',
    audience: 'all',
    products: [],
    courseId: EVENT_COURSE_ID,
    recordingLessonId: null,
    seriesId: null,
    coverImageId: null,
    canceledAt: null,
    createdBy: ADMIN_ID,
    createdAt: '2026-11-20T12:00:00Z',
    updatedAt: '2026-11-20T12:00:00Z',
    ...overrides,
  };
}

/** Página `EventPage`, com a hora do servidor. */
export function eventPage(
  items: AdminSchemas['Event'][] = [adminEvent()],
  serverTime = '2026-11-27T13:00:00Z',
  nextCursor: string | null = null,
): AdminSchemas['EventPage'] {
  return { items, nextCursor, serverTime };
}

/** Resposta `Image` de `POST /api/v1/images` para uma capa de evento. */
export const EVENT_COVER_IMAGE: AdminSchemas['Image'] = {
  id: EVENT_COVER_ID,
  purpose: 'event_cover',
  width: 1920,
  height: 1080,
  variants: [
    { width: 480, height: 270, url: `/api/v1/images/${EVENT_COVER_ID}/480.webp` },
    { width: 1280, height: 720, url: `/api/v1/images/${EVENT_COVER_ID}/1280.webp` },
  ],
};
