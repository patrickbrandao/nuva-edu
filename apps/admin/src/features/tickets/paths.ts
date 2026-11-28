/*
 * Endereços das telas de chamados, à parte das consultas: as rotas (`routes.tsx`) só precisam
 * deles, e o resto da funcionalidade, com os textos, fica fora do JavaScript inicial (spec 006,
 * RNF-03).
 */
export const TICKETS_PATH = '/chamados';
export const ticketPath = (id: string) => `${TICKETS_PATH}/${encodeURIComponent(id)}`;
