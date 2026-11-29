import { permissionScope } from './matrix.ts';
import { isStaffRole, type Role } from './roles.ts';

// Alcance da moderação dos alvos da Fase 6 (spec 026, "Alvos da Fase 6"; spec 008). O alcance
// dos alvos do fórum, que inclui o instrutor nos próprios cursos, continua em `./forum.ts`.

/** Quem modera: o usuário da sessão ou o emissor da chave MCP, relido na requisição. */
export interface CommunityModerator {
  id: string;
  role: Role;
  /** Com suspensão `posting`. */
  suspended: boolean;
}

/**
 * Cases, comentários de case, perfis e mensagens são de quem tem `report.handle` sem a restrição
 * de curso (`manager` e `admin`): o instrutor, cujo alcance é o fórum dos próprios cursos, não os
 * vê nem age sobre eles. Moderador suspenso não modera.
 */
export function mayModerateCommunity(user: CommunityModerator): boolean {
  return !user.suspended && permissionScope(user, 'report.handle') === 'all';
}

/**
 * Denúncia e ação contra conta da equipe são só do `admin` (spec 026, "Quem modera o quê"). Autor
 * sem papel conhecido (conta removida da leitura) conta como aluno.
 */
export function mayModerateAuthor(actorRole: Role, authorRole: string | null): boolean {
  return actorRole === 'admin' || authorRole === null || !isStaffRole(authorRole as Role);
}
