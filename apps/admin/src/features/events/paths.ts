/*
 * Endereços das telas de eventos, à parte das consultas: as rotas (`routes.tsx`) só precisam
 * deles, e o resto da funcionalidade fica fora do JavaScript inicial (spec 006, RNF-03).
 */
export const EVENTS_PATH = '/eventos';
export const NEW_EVENT_PATH = `${EVENTS_PATH}/novo`;
export const eventPath = (id: string) => `${EVENTS_PATH}/${encodeURIComponent(id)}`;
