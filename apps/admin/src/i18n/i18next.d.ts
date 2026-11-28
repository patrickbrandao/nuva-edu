import 'i18next';
import type access from '../locales/pt-BR/access.json';
import type announcements from '../locales/pt-BR/announcements.json';
import type certificates from '../locales/pt-BR/certificates.json';
import type certificateTemplate from '../locales/pt-BR/certificateTemplate.json';
import type events from '../locales/pt-BR/events.json';
import type forumAdmin from '../locales/pt-BR/forumAdmin.json';
import type mcpKeys from '../locales/pt-BR/mcpKeys.json';
import type operations from '../locales/pt-BR/operations.json';
import type payments from '../locales/pt-BR/payments.json';
import type plans from '../locales/pt-BR/plans.json';
import type products from '../locales/pt-BR/products.json';
import type sales from '../locales/pt-BR/sales.json';
import type settings from '../locales/pt-BR/settings.json';
import type subscriptions from '../locales/pt-BR/subscriptions.json';
import type team from '../locales/pt-BR/team.json';
import type tickets from '../locales/pt-BR/tickets.json';
import type ptBR from '../locales/pt-BR.json';

/** Textos carregados sob demanda, um arquivo por recurso (`i18n/bundles/`). */
interface OnDemandTranslations {
  access: typeof access;
  announcements: typeof announcements;
  certificateTemplate: typeof certificateTemplate;
  certificates: typeof certificates;
  events: typeof events;
  forumAdmin: typeof forumAdmin;
  mcpKeys: typeof mcpKeys;
  operations: typeof operations;
  payments: typeof payments;
  plans: typeof plans;
  products: typeof products;
  sales: typeof sales;
  settings: typeof settings;
  subscriptions: typeof subscriptions;
  team: typeof team;
  tickets: typeof tickets;
}

// Chaves de tradução conferidas pelo compilador: `t('chave.que.nao.existe')` não compila.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof ptBR & OnDemandTranslations };
  }
}
