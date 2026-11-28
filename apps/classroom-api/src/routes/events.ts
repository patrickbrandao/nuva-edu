import type { FastifyInstance, FastifyRequest } from '@nuva-edu/api-kit';
import {
  assertCan,
  getEventView,
  joinEvent,
  listEventAgenda,
  listEventRecordings,
  listLiveEvents,
} from '@nuva-edu/core';
import { toWire } from '../json.ts';
import { privateCache, viewerOf } from './catalog.ts';
import { paramsOf, type RouteContext } from './context.ts';

type Id = { id: string };

/** O usuário da sessão, com a permissão da operação (`x-permission: account.self_service`). */
function viewerId(request: FastifyRequest): string {
  const viewer = viewerOf(request);
  assertCan(viewer, 'account.self_service');
  return viewer.id;
}

/**
 * Calendário do aluno (spec 018): agenda do período, eventos ao vivo, gravações, detalhe e o link
 * de transmissão. As regras (público, janela de 15 minutos pela hora do servidor, cancelamento,
 * período de até 62 dias) são do núcleo; a rota só adapta ao contrato. O link de transmissão só
 * sai de `joinEvent`, em resposta `no-store`: nenhuma outra rota o devolve. Conta com suspensão
 * `full` não tem sessão: para na autenticação comum com `401`.
 */
export function registerEventRoutes(app: FastifyInstance, { db }: RouteContext): void {
  // `GET /events?from&to`: `from` e `to` chegam validados como `date-time`; período ≤ 0 ou maior
  // que 62 dias é `400 validation_failed`, do núcleo.
  app.operation('listEventAgenda', async (request, reply) => {
    const { from, to } = request.query as { from: string; to: string };
    const agenda = await listEventAgenda(db, viewerId(request), { from, to });
    privateCache(reply);
    return toWire(agenda);
  });

  // `GET /events/live`: caminho fixo, registrado antes de `/events/{id}`. Só os eventos de cujo
  // público o usuário faz parte.
  app.operation('listLiveEvents', async (request, reply) => {
    const agenda = await listLiveEvents(db, viewerId(request));
    privateCache(reply);
    return toWire(agenda);
  });

  // `GET /events/recordings`: paginado por cursor; a página não traz `serverTime`.
  app.operation('listEventRecordings', async (request, reply) => {
    const query = request.query as { limit?: number; cursor?: string };
    const page = await listEventRecordings(db, viewerId(request), query);
    privateCache(reply);
    return toWire(page);
  });

  // `GET /events/{id}`: detalhes sem o link; fora do público, `canJoin: false` e os produtos.
  app.operation('getEvent', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    const event = await getEventView(db, viewerId(request), id);
    privateCache(reply);
    return toWire(event);
  });

  // `GET /events/{id}/join`: a única que devolve `streamUrl`. `403 event_forbidden` fora do
  // público; `409 event_not_open` leva `opensAt` (já em ISO 8601 nos `extras` do núcleo) no corpo
  // do problem; cancelado ou inexistente, `404`.
  app.operation('joinEvent', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    reply.header('Cache-Control', 'no-store');
    const join = await joinEvent(db, viewerId(request), id);
    return toWire(join);
  });
}
