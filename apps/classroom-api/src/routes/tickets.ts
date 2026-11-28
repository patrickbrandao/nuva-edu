import type { FastifyInstance, FastifyReply, FastifyRequest } from '@nuva-edu/api-kit';
import {
  type AuditContext,
  assertCan,
  type BrokenLinkTarget,
  listMyTickets,
  type MyTicketDetail,
  type MyTicketsQuery,
  type OpenTicketInput,
  openTicket,
  readMyTicket,
  replyToMyTicket,
  reportBrokenLink,
  resolveMyTicket,
  type TicketMessage,
} from '@nuva-edu/core';
import { toWire } from '../json.ts';
import { requestContext } from '../session.ts';
import { privateCache, viewerOf } from './catalog.ts';
import { bodyOf, paramsOf, type RouteContext } from './context.ts';

type Id = { id: string };

/** O usuário da sessão, com a permissão da operação (`x-permission: ticket.open`). */
function requesterId(request: FastifyRequest): string {
  const viewer = viewerOf(request);
  assertCan(viewer, 'ticket.open');
  return viewer.id;
}

function audit(request: FastifyRequest): AuditContext {
  return { origin: 'classroom', ...requestContext(request) };
}

/**
 * A mensagem como o contrato do classroom a descreve: sem o campo `internal`. O núcleo já não
 * devolve nota interna por aqui; a rota também não deixa o campo sair.
 */
function messageOut({ internal: _internal, ...message }: TicketMessage) {
  return message;
}

function detailOut(ticket: MyTicketDetail) {
  return toWire({ ...ticket, messages: ticket.messages.map(messageOut) });
}

/**
 * Chamados de suporte do lado do aluno (spec 023): abrir, listar, ler, responder, resolver e o
 * "Reportar problema" da aula e do ebook. As regras (só os próprios chamados, `404` para os de
 * terceiros, quem acompanha não responde, limites por dia e por hora, deduplicação do
 * `broken_link`, acesso ao alvo do relato) são do núcleo; a rota só adapta ao contrato. Conta com
 * suspensão `full` não tem sessão: para na autenticação comum com `401`, sem rota de exceção.
 */
export function registerTicketRoutes(app: FastifyInstance, { db }: RouteContext): void {
  // `GET /tickets`: os que o usuário abriu ou acompanha, mais recentes primeiro.
  app.operation('listMyTickets', async (request, reply) => {
    const page = await listMyTickets(db, requesterId(request), request.query as MyTicketsQuery);
    privateCache(reply);
    return toWire(page);
  });

  // `POST /tickets`: `422` nas regras de tipo, assunto, vínculo e texto; `429` no sexto do dia.
  app.operation('openTicket', async (request, reply) => {
    const ticket = await openTicket(
      db,
      requesterId(request),
      bodyOf<OpenTicketInput>(request),
      audit(request),
    );
    reply.status(201);
    privateCache(reply);
    return detailOut(ticket);
  });

  // `GET /tickets/{id}`: de terceiros ou inexistente, `404`.
  app.operation('getMyTicket', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    const ticket = await readMyTicket(db, requesterId(request), id);
    privateCache(reply);
    return detailOut(ticket);
  });

  // `POST /tickets/{id}/messages`: `409 ticket_closed`; quem só acompanha, `403`.
  app.operation('replyToMyTicket', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    const message = await replyToMyTicket(
      db,
      requesterId(request),
      id,
      bodyOf<{ bodyMd: string }>(request),
    );
    reply.status(201);
    privateCache(reply);
    return toWire(messageOut(message));
  });

  // `POST /tickets/{id}/resolve`: sem corpo; já resolvido devolve o chamado como está.
  app.operation('resolveMyTicket', async (request, reply) => {
    const { id } = paramsOf<Id>(request);
    const ticket = await resolveMyTicket(db, requesterId(request), id, audit(request));
    privateCache(reply);
    return detailOut(ticket);
  });

  // `POST /lessons/{id}/report-link` e `POST /ebooks/{id}/report-link`: chamado novo é `201`;
  // relato somado a um chamado aberto do mesmo alvo é `200`. O corpo é opcional.
  const report =
    (target: (id: string) => BrokenLinkTarget) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = paramsOf<Id>(request);
      const body = bodyOf<{ note?: string } | undefined | null>(request) ?? {};
      const result = await reportBrokenLink(
        db,
        requesterId(request),
        target(id),
        body,
        audit(request),
      );
      reply.status(result.merged ? 200 : 201);
      privateCache(reply);
      return toWire(result);
    };
  app.operation(
    'reportLessonBrokenLink',
    report((lessonId) => ({ lessonId })),
  );
  app.operation(
    'reportEbookBrokenLink',
    report((ebookId) => ({ ebookId })),
  );
}
