import { type AdminSchemas, isApiError } from '@nuva-edu/api-client/admin';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useApi } from '../../api/client';
import { isPermissionDenied } from '../../api/problems';
import '../../i18n/bundles/announcements';

/*
 * Novidades no admin (spec 025; `announcement.publish`). O alcance é da API: `manager` e `admin`
 * gerem todas; o `instructor`, só as de público `product` com cursos dele, e não fixa. O que a
 * tela esconde por papel é conveniência — a recusa (`403`, `404`, `409`, `422`) é tratada onde
 * aparece.
 */
export type Announcement = AdminSchemas['Announcement'];
export type AnnouncementStatus = AdminSchemas['AnnouncementStatus'];
export type CreateAnnouncement = AdminSchemas['CreateAnnouncement'];
export type UpdateAnnouncement = AdminSchemas['UpdateAnnouncement'];

export { ANNOUNCEMENTS_PATH, announcementPath, NEW_ANNOUNCEMENT_PATH } from './paths';

export const ANNOUNCEMENT_STATUSES: readonly AnnouncementStatus[] = [
  'draft',
  'scheduled',
  'published',
  'archived',
];

export const isAnnouncementStatus = (value: string | null): value is AnnouncementStatus =>
  ANNOUNCEMENT_STATUSES.includes(value as AnnouncementStatus);

/** Limites da spec 025 (RNF-02 e "Conteúdo"). */
export const ANNOUNCEMENT_TITLE_MIN = 5;
export const ANNOUNCEMENT_TITLE_MAX = 150;
export const ANNOUNCEMENT_BODY_MAX = 20000;
export const ANNOUNCEMENT_LINK_MAX = 2000;
export const ANNOUNCEMENT_LINK_LABEL_MAX = 100;
export const ANNOUNCEMENT_PRODUCTS_MAX = 50;
export const ANNOUNCEMENT_PINNED_MAX = 3;
export const ANNOUNCEMENTS_PAGE_SIZE = 25;

export const announcementsKeys = {
  all: ['announcements'] as const,
  lists: ['announcements', 'list'] as const,
  list: (status: AnnouncementStatus | undefined) =>
    ['announcements', 'list', status ?? 'any'] as const,
  detail: (id: string) => ['announcements', 'detail', id] as const,
};

/** Capa da novidade: `content_image` só tem a variante 1600, de proporção original (spec 029). */
export const announcementCoverUrl = (imageId: string) =>
  `/api/v1/images/${encodeURIComponent(imageId)}/1600.webp`;

/** Link de destino aceito: rota interna (`/...`) ou URL `https` (spec 025, "Conteúdo"). */
export const isAnnouncementLink = (value: string) =>
  /^\/\S*$/.test(value) || /^https:\/\/\S+$/i.test(value);

/** Lista por cursor (`GET /api/v1/announcements`), da mais nova para a mais antiga. */
export function useAnnouncementsList(status: AnnouncementStatus | undefined) {
  const api = useApi();
  const query = { ...(status ? { status } : {}), limit: ANNOUNCEMENTS_PAGE_SIZE };
  return useInfiniteQuery({
    queryKey: announcementsKeys.list(status),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET('/api/v1/announcements', {
        params: { query: pageParam ? { ...query, cursor: pageParam } : query },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/announcements respondeu sem corpo');
      return data;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** A novidade como a equipe a vê (`GET /api/v1/announcements/{id}`). */
export function useAnnouncement(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: announcementsKeys.detail(id),
    queryFn: async ({ signal }): Promise<Announcement> => {
      const { data } = await api.GET('/api/v1/announcements/{id}', {
        params: { path: { id } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/announcements/{id} respondeu sem corpo');
      return data;
    },
    enabled,
  });
}

/** Campo do formulário a que um código de recusa pertence (spec 025, "Casos de erro"). */
export type AnnouncementField = 'title' | 'body' | 'link' | 'products' | 'cover' | 'pinned';

const FIELD_BY_CODE: Record<string, AnnouncementField> = {
  announcement_title_invalid: 'title',
  markdown_invalid: 'body',
  markdown_too_long: 'body',
  announcement_link_invalid: 'link',
  announcement_products_invalid: 'products',
  cover_image_invalid: 'cover',
  announcement_pinned_limit: 'pinned',
};

/** Campo recusado pela API, quando o código é de um campo. */
export function announcementErrorField(error: unknown): AnnouncementField | undefined {
  return isApiError(error) ? FIELD_BY_CODE[error.code] : undefined;
}

/** Erro de uma escrita da novidade, em frase; `undefined` quando a tela usa o texto genérico. */
export function announcementErrorText(t: TFunction, error: unknown): string | undefined {
  if (isPermissionDenied(error)) return t('announcements.errors.forbidden');
  if (!isApiError(error)) return undefined;
  switch (error.code) {
    case 'announcement_archived':
      return t('announcements.errors.archived');
    case 'announcement_not_published':
      return t('announcements.errors.notPublished');
    case 'announcement_not_scheduled':
      return t('announcements.errors.notScheduled');
    case 'announcement_pinned_limit':
      return t('announcements.errors.pinnedLimit', { max: ANNOUNCEMENT_PINNED_MAX });
    case 'announcement_patch_empty':
      return t('announcements.errors.patchEmpty');
    case 'announcement_title_invalid':
      return t('announcements.errors.title', {
        min: ANNOUNCEMENT_TITLE_MIN,
        max: ANNOUNCEMENT_TITLE_MAX,
      });
    case 'markdown_invalid':
      return t('announcements.errors.markdown');
    case 'markdown_too_long':
      return t('announcements.errors.tooLong');
    case 'announcement_link_invalid':
      return t('announcements.errors.link');
    case 'announcement_products_invalid':
      return t('announcements.errors.products');
    case 'cover_image_invalid':
      return t('announcements.errors.cover');
    case 'payload_too_large':
      return t('announcements.errors.coverTooLarge');
    case 'image_type_unsupported':
      return t('announcements.errors.coverType');
    default:
      return error.status === 404 ? t('announcements.errors.gone') : undefined;
  }
}
