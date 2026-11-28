import { type AdminOperations, type AdminSchemas, isApiError } from '@nuva-edu/api-client/admin';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useApi } from '../../api/client';
import { coursesKeys, useCoursesList } from '../../api/courses';
import { isPermissionDenied } from '../../api/problems';
import { useProductsList } from '../../api/products';
import { useCan } from '../../session/session';
import '../../i18n/bundles/events';

/*
 * Eventos no admin (spec 018; `event.manage`). O alcance é da API: `manager` e `admin` gerem
 * todos; o `instructor`, só os ligados aos próprios cursos. O que a tela esconde por papel é
 * conveniência — a recusa (`403`, `404`, `409`) é tratada onde aparece.
 */
export type AdminEvent = AdminSchemas['Event'];
export type EventKind = AdminSchemas['EventKind'];
export type Audience = AdminSchemas['Audience'];
export type CreateEvent = AdminSchemas['CreateEvent'];
export type UpdateEvent = AdminSchemas['UpdateEvent'];
export type AudienceProduct = AdminSchemas['AudienceProductInput'];
export type EventsQuery = NonNullable<AdminOperations['listEvents']['parameters']['query']>;

export { EVENTS_PATH, eventPath, NEW_EVENT_PATH } from './paths';

export const EVENT_KINDS: readonly EventKind[] = ['live', 'meeting', 'workshop', 'other'];
export const AUDIENCES: readonly Audience[] = ['all', 'active', 'product'];

export const EVENT_TITLE_MAX = 160;
export const EVENT_DESCRIPTION_MAX = 20000;
export const EVENT_URL_MAX = 2000;
export const EVENT_PRODUCTS_MAX = 50;
/** Duração máxima (spec 018, "Regras"): 12 horas. */
export const EVENT_MAX_DURATION_MS = 12 * 60 * 60 * 1000;
export const REPEAT_WEEKS_MIN = 2;
export const REPEAT_WEEKS_MAX = 26;
export const EVENTS_PAGE_SIZE = 25;

export const eventsKeys = {
  all: ['events'] as const,
  lists: ['events', 'list'] as const,
  list: (query: Omit<EventsQuery, 'cursor'>) => ['events', 'list', query] as const,
  detail: (id: string) => ['events', 'detail', id] as const,
};

/** Capa de evento na variante de 480 px (spec 029: `event_cover` tem 480 e 1280, em 16:9). */
export const eventCoverUrl = (imageId: string) =>
  `/api/v1/images/${encodeURIComponent(imageId)}/480.webp`;

const pad = (value: number) => String(value).padStart(2, '0');

/** Instante da API no valor de um `datetime-local`, no fuso do navegador (spec 018, "Regras"). */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Valor de um `datetime-local` (hora do navegador) como instante UTC; `undefined` se inválido. */
export function fromLocalInput(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Início do dia local (`AAAA-MM-DD`), somando `days`, como instante UTC. */
export function localDayStart(day: string, days = 0): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(`${day}T00:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

/**
 * Lista por cursor (`GET /api/v1/events`), do início mais recente para o mais antigo. Cada página
 * guarda a diferença entre o relógio do servidor (`serverTime`) e o do navegador, para o status
 * exibido seguir a hora do servidor.
 */
export function useEventsList(query: Omit<EventsQuery, 'cursor' | 'limit'>) {
  const api = useApi();
  const full = { ...query, limit: EVENTS_PAGE_SIZE };
  return useInfiniteQuery({
    queryKey: eventsKeys.list(full),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET('/api/v1/events', {
        params: { query: pageParam ? { ...full, cursor: pageParam } : full },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/events respondeu sem corpo');
      const server = Date.parse(data.serverTime);
      return { ...data, clockOffset: Number.isNaN(server) ? 0 : server - Date.now() };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/** O evento como a equipe o vê (`GET /api/v1/events/{id}`). */
export function useEvent(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: eventsKeys.detail(id),
    queryFn: async ({ signal }): Promise<AdminEvent> => {
      const { data } = await api.GET('/api/v1/events/{id}', {
        params: { path: { id } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/events/{id} respondeu sem corpo');
      return data;
    },
    enabled,
  });
}

export interface LessonOption {
  id: string;
  title: string;
}

/** Aulas de um curso, na ordem, para apontar a gravação (spec 018, RF-05). */
export function useCourseLessons(courseId: string): {
  lessons: LessonOption[];
  loading: boolean;
} {
  const api = useApi();
  const course = useQuery({
    queryKey: coursesKeys.detail(courseId),
    queryFn: async ({ signal }) => {
      const { data } = await api.GET('/api/v1/courses/{id}', {
        params: { path: { id: courseId } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/courses/{id} respondeu sem corpo');
      return data;
    },
    enabled: courseId !== '',
  });
  const lessons =
    course.data?.modules.flatMap((module) =>
      module.lessons.map((lesson) => ({
        id: lesson.id,
        title: `${module.title} · ${lesson.title}`,
      })),
    ) ?? [];
  return { lessons, loading: courseId !== '' && course.isPending };
}

export interface CourseOption {
  id: string;
  title: string;
}

/** Cursos ao alcance de quem edita (o instrutor recebe só os seus), por título. */
export function useCourseOptions(): CourseOption[] {
  const courses = useCoursesList({ sort: 'title' });
  return (
    courses.data?.pages.flatMap((page) =>
      page.items.map((course) => ({ id: course.id, title: course.title })),
    ) ?? []
  );
}

export const productOptionId = (product: AudienceProduct) =>
  `${product.productType}:${product.productId}`;

export interface EventProductOption extends AudienceProduct {
  /** `tipo:id`, o valor marcado no formulário. */
  id: string;
  title: string;
}

/**
 * Produtos que o público `product` pode listar: cursos e, para quem gere ebooks e pacotes, os
 * dois catálogos. Os que o evento já tem entram mesmo fora da primeira página, pelo título que o
 * próprio evento devolve — nenhum produto salvo some do formulário.
 */
export function useEventProductOptions(
  selected: readonly AdminSchemas['AudienceProductRef'][] = [],
): EventProductOption[] {
  const can = useCan();
  const others = can('ebook_bundle.manage');
  const courses = useCoursesList({ sort: 'title' });
  const ebooks = useProductsList('ebook', { sort: 'title' }, others);
  const bundles = useProductsList('bundle', { sort: 'title' }, others);

  const known = new Map<string, EventProductOption>();
  const push = (productType: AudienceProduct['productType'], productId: string, title: string) => {
    const id = productOptionId({ productType, productId });
    if (!known.has(id)) known.set(id, { id, productType, productId, title });
  };
  for (const item of selected) push(item.productType, item.productId, item.title);
  for (const course of courses.data?.pages.flatMap((page) => page.items) ?? []) {
    push('course', course.id, course.title);
  }
  for (const ebook of ebooks.data?.pages.flatMap((page) => page.items) ?? []) {
    push('ebook', ebook.id, ebook.title);
  }
  for (const bundle of bundles.data?.pages.flatMap((page) => page.items) ?? []) {
    push('bundle', bundle.id, bundle.title);
  }
  return [...known.values()];
}

/** Campo do formulário a que um código de recusa pertence (spec 018, "Casos de erro"). */
export type EventField =
  | 'title'
  | 'description'
  | 'time'
  | 'streamUrl'
  | 'products'
  | 'course'
  | 'recording'
  | 'cover';

const FIELD_BY_CODE: Record<string, EventField> = {
  event_title_invalid: 'title',
  markdown_invalid: 'description',
  markdown_too_long: 'description',
  event_time_invalid: 'time',
  event_stream_url_invalid: 'streamUrl',
  event_products_invalid: 'products',
  event_course_invalid: 'course',
  event_recording_invalid: 'recording',
  cover_image_invalid: 'cover',
};

/** Campo recusado pela API, quando o código é de um campo. */
export function eventErrorField(error: unknown): EventField | undefined {
  return isApiError(error) ? FIELD_BY_CODE[error.code] : undefined;
}

/** Erro de uma escrita do evento, em frase; `undefined` quando a tela usa o texto genérico. */
export function eventErrorText(t: TFunction, error: unknown): string | undefined {
  if (isPermissionDenied(error)) return t('events.errors.forbidden');
  if (!isApiError(error)) return undefined;
  switch (error.code) {
    case 'event_canceled':
      return t('events.errors.canceled');
    case 'event_time_invalid':
      return t('events.errors.time');
    case 'event_title_invalid':
      return t('forms.required');
    case 'markdown_invalid':
      return t('events.errors.markdown');
    case 'markdown_too_long':
      return t('events.errors.tooLong');
    case 'event_stream_url_invalid':
      return t('events.errors.streamUrl');
    case 'event_products_invalid':
      return t('events.errors.products');
    case 'event_course_invalid':
      return t('events.errors.course');
    case 'event_recording_invalid':
      return t('events.errors.recording');
    case 'cover_image_invalid':
      return t('events.errors.cover');
    case 'payload_too_large':
      return t('events.errors.coverTooLarge');
    case 'image_type_unsupported':
      return t('events.errors.coverType');
    default:
      return error.status === 404 ? t('events.errors.gone') : undefined;
  }
}
