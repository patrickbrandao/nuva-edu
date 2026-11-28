import { openAdminStream } from '@nuva-edu/api-client/admin';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { notificationsKeys } from './queries';

/*
 * Sino da equipe em tempo real (spec 024, "Central"; ADR 0028): uma conexão por aba, com a
 * sessão do próprio host, no fluxo `GET /api/v1/stream` da admin-api via `openAdminStream`.
 *
 * `notification.created` chega com o contador de não lidas: o número vai direto para o cache e a
 * lista é invalidada, sem recarregar a página. Toda abertura do fluxo confere o contador e a lista
 * no servidor, inclusive a primeira: ela não leva `Last-Event-ID`, então o que nasceu entre a
 * leitura inicial das consultas e a abertura (ou enquanto a conexão falhava) não chega como
 * evento. Na reconexão o navegador repete o `Last-Event-ID` sozinho, mas eventos também podem
 * ter se perdido. Sem `EventSource` no ambiente (jsdom nos testes) a conexão não é aberta.
 */
export function useNotificationStream(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof globalThis.EventSource !== 'function') return undefined;
    const stream = openAdminStream({
      onEvent: (event) => {
        if (event.event !== 'notification.created') return;
        const unreadCount = event.data.unreadCount;
        // O evento é a informação mais nova: uma conferência do contador ainda em curso (a da
        // abertura do fluxo) é cancelada antes, para não sobrepor o número com um mais antigo.
        void queryClient.cancelQueries({ queryKey: notificationsKeys.unread() }).then(() => {
          queryClient.setQueryData(notificationsKeys.unread(), { unreadCount });
        });
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.list() });
      },
      onOpen: () => {
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.unread() });
        void queryClient.invalidateQueries({ queryKey: notificationsKeys.list() });
      },
      // Sessão encerrada ou recusada termina o fluxo (`closed`); queda comum o navegador repete
      // sozinho. Em nenhum dos casos a central deixa de funcionar com o que já está em tela.
      onError: () => {},
    });
    return () => stream.close();
  }, [queryClient]);
}
