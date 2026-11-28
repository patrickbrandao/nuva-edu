import type { ToolDescriptor } from '../catalog.ts';

// Ferramentas de vendas (spec 027, domínio "Vendas"; specs 011 e 012): pedidos, assinaturas,
// reembolso, planos e cupons. Cada uma devolve o que a operação devolve: a lista de pedidos não
// traz o documento fiscal, e o detalhe o traz como a rota (spec 011). Reembolso, planos e
// cupons são só do `admin`, pela permissão da operação.

const ORDER = { type: 'order' } as const;
const PLAN = { type: 'plan' } as const;
const COUPON = { type: 'coupon' } as const;

export const SALES_TOOLS: readonly ToolDescriptor[] = [
  {
    name: 'orders_list',
    title: 'Listar pedidos',
    description:
      'Lista os pedidos, com os totais do filtro: período (from, to), situação, produto, cupom, busca por número, nome ou e-mail (q) e paginação por cursor (limit de 1 a 100).',
    operation: 'listOrders',
    kind: 'read',
  },
  {
    name: 'orders_get',
    title: 'Ver pedido',
    description:
      'Devolve um pedido com os itens e os preços congelados, o comprador, as cobranças e os reembolsos.',
    operation: 'getOrder',
    kind: 'read',
    target: ORDER,
  },
  {
    name: 'subscriptions_list',
    title: 'Listar assinaturas',
    description:
      'Lista as assinaturas, com filtros por período (from, to), situação, plano e usuário, busca (q) e paginação por cursor (limit de 1 a 100).',
    operation: 'listSubscriptions',
    kind: 'read',
  },
  {
    name: 'orders_refund',
    title: 'Reembolsar pedido',
    description:
      'Pede o reembolso de um pedido pago (id), com motivo obrigatório. Sem items, reembolsa o saldo de todos os itens; com items, só os itens e valores enviados. O acesso do item reembolsado é revogado. Envie idempotencyKey para repetir a chamada sem reembolsar duas vezes. Só o papel admin.',
    operation: 'requestOrderRefund',
    kind: 'destructive',
    target: ORDER,
  },
  {
    name: 'plans_list',
    title: 'Listar planos',
    description:
      'Lista os planos de assinatura, com busca (q), filtros por ativo, intervalo e grupo e paginação por cursor (limit de 1 a 100). Só o papel admin.',
    operation: 'listPlans',
    kind: 'read',
  },
  {
    name: 'plans_create',
    title: 'Criar plano',
    description:
      'Cria um plano de assinatura: grupo, título, intervalo e preço em centavos; os produtos incluídos vão em items, ou includesAll para tudo. Só o papel admin.',
    operation: 'createPlan',
  },
  {
    name: 'plans_update',
    title: 'Editar plano',
    description:
      'Altera um plano; envie só os campos que mudam. active false desativa o plano para novas assinaturas, sem encerrar as vigentes. Só o papel admin.',
    operation: 'updatePlan',
    target: PLAN,
  },
  {
    name: 'coupons_list',
    title: 'Listar cupons',
    description:
      'Lista os cupons, com busca pelo código (q), filtros por ativo e alcance e paginação por cursor (limit de 1 a 100). Só o papel admin.',
    operation: 'listCoupons',
    kind: 'read',
  },
  {
    name: 'coupons_create',
    title: 'Criar cupom',
    description:
      'Cria um cupom: código, tipo (percentual ou valor fixo), validade, limites de uso e os produtos a que se aplica. Só o papel admin.',
    operation: 'createCoupon',
  },
  {
    name: 'coupons_update',
    title: 'Editar cupom',
    description:
      'Altera um cupom; envie só os campos que mudam. active false desativa o cupom. Só o papel admin.',
    operation: 'updateCoupon',
    target: COUPON,
  },
];
