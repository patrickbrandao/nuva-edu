import { openClassroomStream } from '@nuva-edu/api-client/classroom';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import {
  announcementsListKey,
  announcementsUnreadKey,
  setAnnouncementUnreadCount,
} from '../announcements/queries';
import { forumKey, topicKey } from '../forum/queries';
import { useSession } from '../session/session';
import { notificationsListKey, notificationsUnreadKey, setUnreadCount } from './queries';

export interface NotificationStreamOptions {
  /** Substitui o `EventSource` global (testes). */
  EventSource?: typeof EventSource | undefined;
}

/**
 * Fluxo SSE da classroom-api para o sino (spec 024, "Central"): uma conexão por aba, com o
 * cookie de sessão. `notification.created` traz o contador já somado e invalida a lista; toda
 * abertura depois de uma queda (o navegador repete o `Last-Event-ID`) recarrega contador e lista. Nada aqui depende
 * de ter recebido todos os eventos: a API é a fonte do estado. O mesmo fluxo traz
 * `announcement.published`, que troca o contador de novidades do menu.
 */
export function useNotificationStream({
  EventSource: Implementation,
}: NotificationStreamOptions = {}) {
  const client = useQueryClient();
  const { session } = useSession();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (userId === null) return undefined;
    const EventSourceImpl = Implementation ?? globalThis.EventSource;
    if (typeof EventSourceImpl !== 'function') return undefined;

    let opened = false;
    let failed = false;
    const reload = () => {
      void client.invalidateQueries({ queryKey: notificationsUnreadKey(userId) });
      void client.invalidateQueries({ queryKey: notificationsListKey(userId) });
    };
    const stream = openClassroomStream({
      ...(Implementation ? { EventSource: Implementation } : {}),
      onOpen: () => {
        // A abertura limpa junto da carga da página não recarrega. Toda abertura depois de uma
        // queda recarrega, inclusive a primeira bem-sucedida: quando a tentativa inicial falha, a
        // leitura da página é anterior à conexão e o que nasceu no intervalo não chega por evento.
        const stale = opened || failed;
        opened = true;
        failed = false;
        if (!stale) return;
        reload();
        void client.invalidateQueries({ queryKey: forumKey(userId) });
        void client.invalidateQueries({ queryKey: announcementsUnreadKey(userId) });
        void client.invalidateQueries({ queryKey: announcementsListKey(userId) });
      },
      onEvent: (event) => {
        if (event.event === 'forum.post.created') {
          void client.invalidateQueries({ queryKey: topicKey(userId, event.data.topicId) });
          return;
        }
        if (event.event === 'announcement.published') {
          // Novidade nova para o público de quem está na aba (spec 025, "Não lidas").
          setAnnouncementUnreadCount(client, userId, event.data.unreadCount);
          void client.invalidateQueries({ queryKey: announcementsListKey(userId) });
          return;
        }
        if (event.event !== 'notification.created') return;
        setUnreadCount(client, userId, event.data.unreadCount);
        void client.invalidateQueries({ queryKey: notificationsListKey(userId) });
      },
      // O `EventSource` reconecta sozinho; a recarga acontece no próximo `open`.
      onError: () => {
        failed = true;
      },
    });
    return () => stream.close();
  }, [client, userId, Implementation]);
}
