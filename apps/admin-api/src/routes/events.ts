import type { FastifyInstance } from '@nuva-edu/api-kit';
import {
  type AdminEventsQuery,
  type CreateEventInput,
  cancelEvent,
  createEvent,
  type Database,
  deleteEvent,
  type EventPatch,
  listEvents,
  readEvent,
  updateEvent,
} from '@nuva-edu/core';
import { forumActor, forumWire } from './forum.ts';

// Calendário e eventos para a equipe (spec 018). Aqui só transporte: o contrato valida a entrada
// e exige `event.manage`; o alcance por papel (instrutor só os eventos dos próprios cursos), a
// janela de horário, a repetição semanal, os lembretes, os avisos ao público e a auditoria ficam
// no núcleo, que recebe o contexto da requisição nas escritas.

type Id = { id: string };

export function registerEventRoutes(app: FastifyInstance, { db }: { db: Database }): void {
  app.operation('listEvents', async (request) =>
    forumWire(await listEvents(db, forumActor(request).id, request.query as AdminEventsQuery)),
  );
  // Sempre a lista dos criados: um, ou um por semana com `repeatWeeks`.
  app.operation('createEvent', async (request, reply) => {
    const actor = forumActor(request);
    const items = await createEvent(db, actor.id, request.body as CreateEventInput, actor.audit);
    reply.status(201);
    return forumWire({ items });
  });
  app.operation('getEvent', async (request) => {
    const { id } = request.params as Id;
    return forumWire(await readEvent(db, forumActor(request).id, id));
  });
  app.operation('updateEvent', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(await updateEvent(db, actor.id, id, request.body as EventPatch, actor.audit));
  });
  app.operation('deleteEvent', async (request, reply) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    await deleteEvent(db, actor.id, id, actor.audit);
    reply.status(204);
  });
  app.operation('cancelEvent', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(await cancelEvent(db, actor.id, id, actor.audit));
  });
}
