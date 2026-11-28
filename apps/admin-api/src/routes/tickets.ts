import type { FastifyInstance } from '@nuva-edu/api-kit';
import {
  type Database,
  listTickets,
  readTicket,
  replyToTicket,
  type TicketPatch,
  type TicketsQuery,
  updateTicket,
} from '@nuva-edu/core';
import { forumActor, forumWire } from './forum.ts';

// Chamados de suporte para a equipe (spec 023). Aqui só transporte: o contrato valida a entrada
// e exige `ticket.handle`; o alcance por papel (instrutor só o conteúdo dos próprios cursos,
// `refund` e `privacy` só o admin), as transições e a auditoria ficam no núcleo, que recebe o
// contexto da requisição nas escritas.

type Id = { id: string };

export function registerTicketRoutes(app: FastifyInstance, { db }: { db: Database }): void {
  app.operation('listTickets', async (request) =>
    forumWire(await listTickets(db, forumActor(request).id, request.query as TicketsQuery)),
  );
  app.operation('getTicket', async (request) => {
    const { id } = request.params as Id;
    return forumWire(await readTicket(db, forumActor(request).id, id));
  });
  app.operation('updateTicket', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(
      await updateTicket(db, actor.id, id, request.body as TicketPatch, actor.audit),
    );
  });
  app.operation('replyToTicket', async (request, reply) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    const message = await replyToTicket(
      db,
      actor.id,
      id,
      request.body as { bodyMd: string; internal?: boolean },
      actor.audit,
    );
    reply.status(201);
    return forumWire(message);
  });
}
