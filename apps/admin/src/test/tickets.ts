import type { AdminSchemas } from '@nuva-edu/api-client/admin';
import { ADMIN_ID } from './api';

export const TICKET_ID = '0193a5b2-0000-7000-8000-0000000000c1';
export const TICKET_USER_ID = '0193a5b2-0000-7000-8000-0000000000c2';
export const TICKET_COURSE_ID = '0193a5b2-0000-7000-8000-0000000000c3';
export const TICKET_ORDER_ID = '0193a5b2-0000-7000-8000-0000000000c4';
export const OTHER_STAFF_ID = '0193a5b2-0000-7000-8000-0000000000c5';

/** Chamado `Ticket` de dúvida, aberto, sem responsável, ligado a um curso. */
export function ticket(overrides: Partial<AdminSchemas['Ticket']> = {}): AdminSchemas['Ticket'] {
  return {
    id: TICKET_ID,
    number: 42,
    kind: 'question',
    subject: 'Não entendi a aula 3',
    status: 'open',
    orderId: null,
    courseId: TICKET_COURSE_ID,
    lessonId: null,
    ebookId: null,
    reportsCount: 1,
    lastUserMessageAt: '2026-11-27T10:00:00Z',
    resolvedAt: null,
    closedAt: null,
    createdAt: '2026-11-27T09:00:00Z',
    updatedAt: '2026-11-27T10:00:00Z',
    user: { id: TICKET_USER_ID, displayName: 'Bia Aluna' },
    assignee: null,
    course: { id: TICKET_COURSE_ID, title: 'Curso de Violão' },
    ...overrides,
  };
}

/** Contexto que `manager` e `admin` recebem: conta, produtos e pedidos. */
export const STAFF_CONTEXT: AdminSchemas['TicketUserContext'] = {
  account: {
    email: 'bia@aluna.test',
    role: 'student',
    emailVerified: true,
    suspendedKind: null,
    createdAt: '2026-10-01T12:00:00Z',
    lastLoginAt: '2026-11-27T08:00:00Z',
  },
  products: [
    {
      productType: 'course',
      productId: TICKET_COURSE_ID,
      title: 'Curso de Violão',
      expiresAt: null,
    },
  ],
  recentOrders: [
    {
      id: TICKET_ORDER_ID,
      number: 7,
      status: 'paid',
      totalCents: 9700,
      createdAt: '2026-11-01T12:00:00Z',
    },
  ],
};

/** Contexto que o `instructor` recebe: só os produtos. */
export const INSTRUCTOR_CONTEXT: AdminSchemas['TicketUserContext'] = {
  account: null,
  products: STAFF_CONTEXT.products,
  recentOrders: [],
};

/** Detalhe `TicketDetail`: mensagem do aluno, resposta da equipe e nota interna. */
export function ticketDetail(
  overrides: Partial<AdminSchemas['TicketDetail']> = {},
): AdminSchemas['TicketDetail'] {
  return {
    ...ticket(),
    messages: [
      {
        id: '0193a5b2-0000-7000-8000-0000000000d1',
        author: { id: TICKET_USER_ID, displayName: 'Bia Aluna' },
        fromStaff: false,
        bodyMd: 'O vídeo não explica o acorde.',
        bodyHtml: '<p>O vídeo não explica o acorde.</p>',
        internal: false,
        createdAt: '2026-11-27T09:00:00Z',
      },
      {
        id: '0193a5b2-0000-7000-8000-0000000000d2',
        author: { id: ADMIN_ID, displayName: 'Ana Admin' },
        fromStaff: true,
        bodyMd: 'Vamos regravar o trecho.',
        bodyHtml: '<p>Vamos regravar o trecho.</p>',
        internal: false,
        createdAt: '2026-11-27T09:30:00Z',
      },
      {
        id: '0193a5b2-0000-7000-8000-0000000000d3',
        author: { id: ADMIN_ID, displayName: 'Ana Admin' },
        fromStaff: true,
        bodyMd: 'Aluna já reclamou disso antes.',
        bodyHtml: '<p>Aluna já reclamou disso antes.</p>',
        internal: true,
        createdAt: '2026-11-27T09:40:00Z',
      },
    ],
    followers: [],
    userContext: STAFF_CONTEXT,
    ...overrides,
  };
}
