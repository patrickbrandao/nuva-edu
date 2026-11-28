/*
 * Endereços das telas de novidades, à parte das consultas: as rotas (`routes.tsx`) só precisam
 * deles, e o resto da funcionalidade fica fora do JavaScript inicial (spec 006, RNF-03).
 */
export const ANNOUNCEMENTS_PATH = '/novidades';
export const NEW_ANNOUNCEMENT_PATH = `${ANNOUNCEMENTS_PATH}/nova`;
export const announcementPath = (id: string) => `${ANNOUNCEMENTS_PATH}/${encodeURIComponent(id)}`;
