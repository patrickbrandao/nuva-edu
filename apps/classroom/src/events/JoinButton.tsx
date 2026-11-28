import { isApiError } from '@nuva-edu/api-client/classroom';
import { AdminButton } from '@nuva-edu/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Radio } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '../api/client';
import { storeSession } from '../api/query';
import { useSession } from '../session/session';
import { eventsKey, joinError, safeStreamUrl } from './queries';
import { browserTimeZone } from './timeZone';

interface JoinButtonProps {
  eventId: string;
  /** Título do evento, para o nome acessível quando há vários botões na tela. */
  title: string;
}

/** Data e hora curtas no fuso do navegador ("28 de nov., 19:45"). */
export function useEventDateTime(): (iso: string) => string {
  const { i18n } = useTranslation();
  return (iso) =>
    new Intl.DateTimeFormat(i18n.language, {
      timeZone: browserTimeZone(),
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
}

/**
 * "Entrar na transmissão" (spec 018, RF-04). Quem decide se o link sai é o servidor, na hora do
 * clique; a tela só mostra o botão dentro da janela. O link nunca entra no cache de consultas
 * nem em armazenamento do navegador: fica no estado deste botão, que some quando o evento
 * termina (quem o mostra o desmonta) ou quando a pessoa sai da tela.
 */
export function JoinButton({ eventId, title }: JoinButtonProps) {
  const { t } = useTranslation();
  const api = useApi();
  const cache = useQueryClient();
  const userId = useSession().session?.user.id ?? null;
  const formatTime = useEventDateTime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.GET('/api/v1/events/{id}/join', {
        params: { path: { id: eventId } },
      });
      const url = data ? safeStreamUrl(data.streamUrl) : null;
      if (!url) {
        setError(t('events.errors.invalidLink'));
        return;
      }
      setLink(url);
      // Logo após o clique o navegador ainda aceita abrir a aba; se barrar, o link fica na tela.
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (failure) {
      setLink(null);
      if (isApiError(failure) && failure.status === 401 && failure.code === 'unauthenticated') {
        storeSession(cache, null);
        return;
      }
      setError(joinError(t, failure, formatTime));
      // A recusa diz que a tela está velha (cancelado, encerrado, fora do público): consulta de novo.
      void cache.invalidateQueries({ queryKey: eventsKey(userId) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="flex flex-col items-start gap-2">
      <AdminButton
        variant="primary"
        icon={<Radio size={14} aria-hidden="true" />}
        disabled={busy}
        aria-busy={busy || undefined}
        aria-label={t('events.join.buttonOf', { title })}
        onClick={() => void join()}
      >
        {busy ? t('events.join.loading') : t('events.join.button')}
      </AdminButton>
      {error ? (
        <span role="alert" className="text-sm text-danger">
          {error}
        </span>
      ) : null}
      <span aria-live="polite" className="text-sm">
        {link ? (
          <>
            {t('events.join.opened')}{' '}
            <a href={link} target="_blank" rel="noopener noreferrer">
              {t('events.join.open')}
              <span className="sr-only"> {t('common.newTab')}</span>
            </a>
          </>
        ) : null}
      </span>
    </span>
  );
}
