import type { ClassroomSchemas } from '@nuva-edu/api-client/classroom';
import { isApiError } from '@nuva-edu/api-client/classroom';
import type { CalendarEvent } from '@nuva-edu/ui';
import { addMonths } from '@nuva-edu/ui';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useApi } from '../api/client';
import { describeError } from '../api/errors';
import { useSession } from '../session/session';

export type EventSummary = ClassroomSchemas['EventSummary'];
export type EventView = ClassroomSchemas['EventView'];
export type EventRecording = ClassroomSchemas['EventRecording'];
export type EventAgenda = ClassroomSchemas['EventAgenda'];

export const CALENDAR_PATH = '/calendario';
export const eventPath = (id: string) => `${CALENDAR_PATH}/${encodeURIComponent(id)}`;

export const eventsKey = (userId: string | null) => ['events', userId] as const;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const isMonthKey = (value: string | null): value is string =>
  value !== null && MONTH.test(value);
export const isDayKey = (value: string | null): value is string =>
  value !== null && DAY.test(value);

const DAY_MS = 86_400_000;
/** De quanto em quanto tempo o relógio da tela anda (RNF-02: o status nunca atrasa 60 s). */
export const CLOCK_TICK_MS = 10_000;
/** De quanto em quanto tempo o banner pergunta de novo se há evento ao vivo. */
const LIVE_REFETCH_MS = 60_000;

/**
 * Diferença entre a hora do servidor e a do navegador no instante da resposta (spec 018,
 * RNF-02). A janela de entrada e o status são decididos com ela, nunca só com o relógio de quem
 * olha, que pode estar errado.
 */
function clockOffsetOf(serverTime: string): number {
  const server = Date.parse(serverTime);
  return Number.isNaN(server) ? 0 : server - Date.now();
}

/**
 * Hora do servidor, estimada: relógio do navegador mais a diferença medida na última resposta.
 * Anda sozinha a cada `CLOCK_TICK_MS` e na volta à aba (o navegador segura os temporizadores de
 * aba escondida), para o status mudar sem recarregar a página.
 */
export function useServerNow(clockOffset = 0): number {
  const [browserNow, setBrowserNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setBrowserNow(Date.now());
    const timer = window.setInterval(tick, CLOCK_TICK_MS);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, []);
  return browserNow + clockOffset;
}

function useEventContext() {
  return { api: useApi(), userId: useSession().session?.user.id ?? null };
}

function required<T>(data: T | undefined): T {
  if (data === undefined) throw new Error('Resposta de eventos sem corpo.');
  return data;
}

/**
 * Agenda de um mês (`AAAA-MM`). O pedido leva um dia de folga de cada lado, em UTC, porque o mês
 * de quem olha começa em instantes diferentes conforme o fuso; a tela filtra pelo mês local.
 */
export function useAgenda(month: string) {
  const { api, userId } = useEventContext();
  const next = addMonths(month, 1);
  const from = new Date(Date.parse(`${month}-01T00:00:00Z`) - DAY_MS).toISOString();
  const to = new Date(Date.parse(`${next}-01T00:00:00Z`) + DAY_MS).toISOString();
  return useQuery({
    queryKey: [...eventsKey(userId), 'agenda', month],
    enabled: userId !== null,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const data = required(
        (await api.GET('/api/v1/events', { params: { query: { from, to } }, signal })).data,
      );
      return { ...data, clockOffset: clockOffsetOf(data.serverTime) };
    },
  });
}

/** Eventos ao vivo que a pessoa pode acompanhar (banner da página inicial). */
export function useLiveEvents() {
  const { api, userId } = useEventContext();
  return useQuery({
    queryKey: [...eventsKey(userId), 'live'],
    enabled: userId !== null,
    refetchInterval: LIVE_REFETCH_MS,
    queryFn: async ({ signal }) => {
      const data = required((await api.GET('/api/v1/events/live', { signal })).data);
      return { ...data, clockOffset: clockOffsetOf(data.serverTime) };
    },
  });
}

/** Detalhe do evento, sem o link de transmissão. */
export function useEvent(id: string) {
  const { api, userId } = useEventContext();
  return useQuery({
    queryKey: [...eventsKey(userId), 'detail', id],
    enabled: userId !== null && id !== '',
    queryFn: async ({ signal }) => {
      const data = required(
        (await api.GET('/api/v1/events/{id}', { params: { path: { id } }, signal })).data,
      );
      return { ...data, clockOffset: clockOffsetOf(data.serverTime) };
    },
  });
}

/** Aba "Gravações": eventos passados com aula de gravação, do mais recente ao mais antigo. */
export function useRecordings() {
  const { api, userId } = useEventContext();
  return useInfiniteQuery({
    queryKey: [...eventsKey(userId), 'recordings'],
    enabled: userId !== null,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<ClassroomSchemas['EventRecordingPage']> =>
      required(
        (
          await api.GET('/api/v1/events/recordings', {
            params: { query: { limit: 20, ...(pageParam ? { cursor: pageParam } : {}) } },
            signal,
          })
        ).data,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** `true` no `404` de evento inexistente. */
export function isEventMissing(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

/**
 * Evento do contrato no formato dos componentes de `packages/ui`. O cancelamento vem só como
 * `status`; os demais estados a tela recalcula pelo relógio.
 */
export function toCalendarEvent(event: EventSummary): CalendarEvent {
  const canceled = event.status === 'canceled';
  return {
    id: event.id,
    title: event.title,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    canceledAt: canceled ? event.startsAt : null,
    kind: event.kind,
    href: eventPath(event.id),
    blocked: !canceled && !event.canJoin,
  };
}

/** Link de transmissão aceito: só `https` (spec 018, "Regras"). */
export function safeStreamUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Mensagem dos erros de `GET /events/{id}/join` (spec 018, "Casos de erro"). O `409
 * event_not_open` traz `opensAt`, que `formatTime` mostra no fuso de quem vê.
 */
export function joinError(
  t: TFunction,
  error: unknown,
  formatTime: (iso: string) => string,
): string {
  if (isApiError(error)) {
    if (error.code === 'event_not_open') {
      const opensAt = (error.problem as { opensAt?: unknown }).opensAt;
      return typeof opensAt === 'string' && !Number.isNaN(Date.parse(opensAt))
        ? t('events.errors.notOpenAt', { time: formatTime(opensAt) })
        : t('events.errors.notOpen');
    }
    if (error.status === 404) return t('events.errors.missing');
  }
  return describeError(t, error, {
    event_ended: t('events.errors.ended'),
    event_link_unavailable: t('events.errors.linkUnavailable'),
    event_forbidden: t('events.errors.forbidden'),
  }).message;
}
