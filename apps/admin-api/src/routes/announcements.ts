import type { FastifyInstance } from '@nuva-edu/api-kit';
import {
  type AdminAnnouncementsQuery,
  type AnnouncementInput,
  type AnnouncementPatch,
  archiveAnnouncement,
  createAnnouncement,
  type Database,
  deleteAnnouncement,
  listAnnouncements,
  type PublishAnnouncementInput,
  publishAnnouncement,
  readAnnouncement,
  unscheduleAnnouncement,
  updateAnnouncement,
} from '@nuva-edu/core';
import { forumActor, forumWire } from './forum.ts';

// Novidades para a equipe (spec 025). Aqui só transporte: o contrato valida a entrada e exige
// `announcement.publish`; o alcance por papel (instrutor só nas novidades restritas aos próprios
// cursos, sem fixar), os estados, o limite de fixadas, o agendamento na fila, o aviso ao público
// e a auditoria ficam no núcleo, que recebe o contexto da requisição nas escritas.

type Id = { id: string };

export function registerAnnouncementRoutes(app: FastifyInstance, { db }: { db: Database }): void {
  app.operation('listAnnouncements', async (request) =>
    forumWire(
      await listAnnouncements(db, forumActor(request).id, request.query as AdminAnnouncementsQuery),
    ),
  );
  // Nasce sempre como rascunho: publicar ou agendar é a rota própria.
  app.operation('createAnnouncement', async (request, reply) => {
    const actor = forumActor(request);
    const created = await createAnnouncement(
      db,
      actor.id,
      request.body as AnnouncementInput,
      actor.audit,
    );
    reply.status(201);
    return forumWire(created);
  });
  app.operation('getAnnouncement', async (request) => {
    const { id } = request.params as Id;
    return forumWire(await readAnnouncement(db, forumActor(request).id, id));
  });
  app.operation('updateAnnouncement', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(
      await updateAnnouncement(db, actor.id, id, request.body as AnnouncementPatch, actor.audit),
    );
  });
  app.operation('deleteAnnouncement', async (request, reply) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    await deleteAnnouncement(db, actor.id, id, actor.audit);
    reply.status(204);
  });
  // O corpo é opcional no contrato: sem ele (e sem `publishAt`), publica na hora.
  app.operation('publishAnnouncement', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    const { publishAt } = (request.body ?? {}) as PublishAnnouncementInput;
    return forumWire(await publishAnnouncement(db, actor.id, id, { publishAt }, actor.audit));
  });
  app.operation('unscheduleAnnouncement', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(await unscheduleAnnouncement(db, actor.id, id, actor.audit));
  });
  app.operation('archiveAnnouncement', async (request) => {
    const { id } = request.params as Id;
    const actor = forumActor(request);
    return forumWire(await archiveAnnouncement(db, actor.id, id, actor.audit));
  });
}
