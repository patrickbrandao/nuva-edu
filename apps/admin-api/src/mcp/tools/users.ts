import type { ToolDescriptor } from '../catalog.ts';

// Ferramentas de usuários e de acessos (spec 027, domínios "Usuários" e "Acessos"). Nenhuma
// exibe nem define senha: `revealUserPassword` e `setUserPassword` não têm descritor, e o
// catálogo recusa quem apontar para elas (ADR 0002).

const USER = { type: 'user' } as const;

export const USER_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'users_list',
    title: 'Listar usuários',
    description:
      'Lista alunos e equipe, com busca por nome ou e-mail (q), filtros por papel e situação e paginação por cursor (limit de 1 a 100).',
    operation: 'listUsers',
    kind: 'read',
  },
  {
    name: 'users_get',
    title: 'Ver usuário',
    description:
      'Devolve a ficha de um usuário: dados da conta, papel, situação e a suspensão vigente.',
    operation: 'getUser',
    kind: 'read',
    target: USER,
  },
  {
    name: 'users_suspend',
    title: 'Suspender usuário',
    description:
      'Suspende um usuário. kind "full" encerra as sessões e impede o login; "posting" só impede publicar. durationDays nulo é por tempo indeterminado. Suspender conta da equipe exige o papel admin.',
    operation: 'suspendUser',
    kind: 'destructive',
    target: USER,
  },
  {
    name: 'users_unsuspend',
    title: 'Reativar usuário',
    description: 'Encerra a suspensão vigente de um usuário.',
    operation: 'reactivateUser',
    target: USER,
  },
  {
    name: 'users_set_role',
    title: 'Mudar o papel de um usuário',
    description:
      'Muda o papel de um usuário para student, instructor ou manager. Promover a admin não existe por aqui: só pelo painel.',
    operation: 'setUserRole',
    kind: 'destructive',
    target: USER,
    // Spec 027: "`users_set_role` com `role = admin` é recusada antes de chegar à operação".
    refuse: (args) => args.role === 'admin',
  },
  {
    name: 'entitlements_list',
    title: 'Listar os acessos de um usuário',
    description:
      'Devolve a árvore de direitos de acesso de um usuário (id): compras, assinaturas e concessões manuais, com os derivados, inclusive vencidos e revogados.',
    operation: 'listUserEntitlements',
    kind: 'read',
    target: USER,
  },
  {
    name: 'entitlements_grant',
    title: 'Conceder acesso',
    description:
      'Concede acesso manual a um curso, ebook ou pacote para o usuário (id), com motivo obrigatório e validade opcional. O usuário é avisado por e-mail.',
    operation: 'grantEntitlement',
    target: USER,
  },
  {
    name: 'entitlements_revoke',
    title: 'Revogar acesso concedido',
    description:
      'Revoga uma concessão manual de acesso (id do direito), com motivo obrigatório. Só vale para concessões manuais.',
    operation: 'revokeEntitlement',
    kind: 'destructive',
    target: { type: 'entitlement' },
  },
];
