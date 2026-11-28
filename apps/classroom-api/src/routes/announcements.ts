import type { FastifyInstance, FastifyRequest } from '@nuva-edu/api-kit';
import {
  assertCan,
  countUnreadAnnouncements,
  listMyAnnouncements,
  markAnnouncementsSeen,
  readMyAnnouncement,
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
 * Mural de novidades do aluno (spec 025): lista, contador do menu, abertura do mural e leitura
 * de uma novidade. As regras (só publicadas, público do usuário, fixadas no topo, "não lida"
 * pela última abertura ou pelo cadastro) são do núcleo; a rota só adapta ao contrato. O contador
 * em tempo real é o `announcement.published` do fluxo SSE, publicado pelo núcleo na transação
 * que publica a novidade. Conta com suspensão `full` não tem sessão: para na autenticação comum
 * com `401`.
 */
export function registerAnnouncementRoutes(app: FastifyInstance, { db }: RouteContext): void {
  // `GET /announcements?limit&cursor`: o padrão de 20 por página vem do contrato (o `limit`
  // próprio da operação) e, na falta dele, do núcleo. Listar não marca nada como lido.
  app.operation('listAnnouncements', async (request, reply) => {
    const query = request.query as { limit?: number; cursor?: string };
    const page = await listMyAnnouncements(db, viewerId(request), query);
    privateCache(reply);
    return toWire(page);
  });

  // `GET /announcements/unread-count`: caminho fixo, registrado antes de `/announcements/{id}`.
  app.operation('getAnnouncementUnreadCount', async (request, reply) => {
    const count = await countUnreadAnnouncements(db, viewerId(request));
    privateCache(reply);
    return count;
  });

  // `POST /announcements/seen`: sem corpo; grava a hora do servidor como última abertura.
  app.operation('markAnnouncementsSeen', async (request, reply) => {
    const seen = await markAnnouncementsSeen(db, viewerId(request));
    reply.header('Cache-Control', 'no-store');
    return toWire(seen);
  });

  // `GET /announcements/{id}`: rascunho, agendada, arquivada, fora do público ou inexistente,
  // `404` do núcleo. Ler não marca como lida.
  app.operation('getAnnouncement', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    const announcement = await readMyAnnouncement(db, viewerId(request), id);
    privateCache(reply);
    return toWire(announcement);
  });
}
