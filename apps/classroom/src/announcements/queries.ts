import type { ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { isApiError } from '@nuva-edu/api-client/classroom';
import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useApi } from '../api/client';
import { safeHref } from '../lib/markdown';
import { useSession } from '../session/session';
import { NEWS_PATH } from '../shell/navigation';

/*
 * Mural de novidades (spec 025): lista, contador do menu, "visto" e leitura de uma novidade. Tudo
 * pelo cliente gerado do contrato da classroom-api. O contador muda pelo evento SSE
 * `announcement.published` (em `../notifications/stream.ts`, a única conexão da aba) e zera
 * quando o mural abre.
 */

export type Announcement = ClassroomSchemas['Announcement'];
export type AnnouncementPage = ClassroomSchemas['AnnouncementPage'];
type UnreadCount = ClassroomSchemas['AnnouncementUnreadCount'];

/** Itens por página do mural (spec 025, RNF-01). */
export const ANNOUNCEMENTS_PAGE_SIZE = 20;

export const announcementPath = (id: string) => `${NEWS_PATH}/${encodeURIComponent(id)}`;

const announcementsPrefix = (userId: string | null) => ['announcements', userId] as const;
/** Lista do mural do usuário da sessão. */
export const announcementsListKey = (userId: string | null) =>
  [...announcementsPrefix(userId), 'list'] as const;
/** Contador de não lidas do menu. */
export const announcementsUnreadKey = (userId: string | null) =>
  [...announcementsPrefix(userId), 'unread'] as const;

function useContext() {
  return { api: useApi(), userId: useSession().session?.user.id ?? null };
}

/** Contador do menu (`GET /api/v1/announcements/unread-count`); visitante não consulta. */
export function useAnnouncementUnreadCount() {
  const { api, userId } = useContext();
  return useQuery({
    queryKey: announcementsUnreadKey(userId),
    enabled: userId !== null,
    queryFn: async ({ signal }): Promise<UnreadCount> => {
      const { data } = await api.GET('/api/v1/announcements/unread-count', { signal });
      if (!data) throw new Error('GET /api/v1/announcements/unread-count respondeu sem corpo');
      return data;
    },
  });
}

/** Troca o contador do menu no cache (SSE e abertura do mural). */
export function setAnnouncementUnreadCount(
  client: QueryClient,
  userId: string | null,
  unreadCount: number,
): void {
  client.setQueryData<UnreadCount>(announcementsUnreadKey(userId), { unreadCount });
}

/**
 * Mural: fixadas no topo, depois da mais recente para a mais antiga, na ordem que a API manda.
 * A lista não fica guardada depois que a tela fecha: o `unread` de cada item vale para a abertura
 * em que foi lido, e a próxima abertura pergunta de novo.
 */
export function useAnnouncements() {
  const { api, userId } = useContext();
  return useInfiniteQuery({
    queryKey: announcementsListKey(userId),
    enabled: userId !== null,
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<AnnouncementPage> => {
      const { data } = await api.GET('/api/v1/announcements', {
        params: {
          query: { limit: ANNOUNCEMENTS_PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) },
        },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/announcements respondeu sem corpo');
      return data;
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

/**
 * Abrir o mural marca tudo como visto (`POST /api/v1/announcements/seen`, sem corpo): o contador
 * do menu fica com o número da resposta, que é zero.
 */
export function useMarkAnnouncementsSeen() {
  const { api, userId } = useContext();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<ClassroomSchemas['AnnouncementsSeen']> => {
      const { data } = await api.POST('/api/v1/announcements/seen');
      if (!data) throw new Error('POST /api/v1/announcements/seen respondeu sem corpo');
      return data;
    },
    onSuccess: (result) => setAnnouncementUnreadCount(client, userId, result.unreadCount),
  });
}

/** Uma novidade publicada do público do usuário; ler não a marca como lida. */
export function useAnnouncement(id: string) {
  const { api, userId } = useContext();
  return useQuery({
    queryKey: [...announcementsPrefix(userId), 'detail', id],
    enabled: userId !== null && id !== '',
    queryFn: async ({ signal }): Promise<Announcement> => {
      const { data } = await api.GET('/api/v1/announcements/{id}', {
        params: { path: { id } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/announcements/{id} respondeu sem corpo');
      return data;
    },
  });
}

/** `true` no `404`: novidade inexistente, não publicada ou fora do público (spec 025). */
export function isAnnouncementMissing(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

/** Capa da novidade: imagem `content_image`, variante 1600 (spec 029). */
export const announcementCoverUrl = (imageId: string) =>
  `/api/v1/images/${encodeURIComponent(imageId)}/1600.webp`;

export interface AnnouncementLinkTarget {
  href: string;
  external: boolean;
}

/**
 * Link de destino aceito (spec 025, "Conteúdo"): rota interna começando com `/` ou URL `https`.
 * Qualquer outra coisa não vira botão.
 */
export function announcementLinkTarget(raw: string | null): AnnouncementLinkTarget | null {
  if (!raw) return null;
  const href = safeHref(raw);
  if (!href) return null;
  if (href.startsWith('/')) return { href, external: false };
  return href.startsWith('https://') ? { href, external: true } : null;
}
