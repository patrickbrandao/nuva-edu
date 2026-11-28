import { LoadingState } from '@nuva-edu/ui';
import { lazy, type ReactNode, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteObject } from 'react-router';
import { CERTIFICATES_PATH } from './api/certificates';
import { COURSES_PATH } from './api/courses';
import { BUNDLES_PATH, EBOOKS_PATH } from './api/products';
import { TERMS_PATH } from './api/terms';
import { ANNOUNCEMENTS_PATH, NEW_ANNOUNCEMENT_PATH } from './features/announcements/paths';
import { EVENTS_PATH, NEW_EVENT_PATH } from './features/events/paths';
import { MCP_KEYS_PATH } from './features/mcp-keys/paths';
import { NotificationPreferencesPage } from './features/notifications/NotificationPreferencesPage';
import { NotificationsPage } from './features/notifications/NotificationsPage';
import { NOTIFICATION_PREFS_PATH, NOTIFICATIONS_PATH } from './features/notifications/paths';
import { OPERATIONS_PATH } from './features/payments/queries';
import { NEW_PLAN_PATH, PLANS_PATH } from './features/plans/queries';
import { COUPONS_PATH, EXPORT_PATH } from './features/sales/queries';
import { SUBSCRIPTIONS_PATH } from './features/subscriptions/queries';
import { TICKETS_PATH } from './features/tickets/queries';
import { AuditEntryPage } from './pages/audit/AuditEntryPage';
import { AUDIT_PATH, AuditPage } from './pages/audit/AuditPage';
import { CoursesPage } from './pages/courses/CoursesPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { UnderConstructionPage } from './pages/UnderConstructionPage';
import { StudentsPage } from './pages/users/StudentsPage';
import { STUDENTS_PATH } from './pages/users/UserBits';
import { UserDetailPage } from './pages/users/UserDetailPage';
import { RequirePermission } from './session/RequirePermission';
import { SessionGate } from './session/SessionGate';
import { HOME_PATH, LOGIN_PATH, MENU_ITEMS, type MenuItemId } from './shell/menu';
import { Shell } from './shell/Shell';

/*
 * Telas carregadas sob demanda (spec 006, RNF-03): o editor de curso e as telas de ebook e de
 * pacote ficam fora do JavaScript inicial.
 */
const CourseEditorPage = lazy(() =>
  import('./pages/courses/CourseEditorPage').then((module) => ({
    default: module.CourseEditorPage,
  })),
);
const ProductsPage = lazy(() =>
  import('./pages/products/ProductsPage').then((module) => ({ default: module.ProductsPage })),
);
const ProductEditorPage = lazy(() =>
  import('./pages/products/ProductEditorPage').then((module) => ({
    default: module.ProductEditorPage,
  })),
);

const AdminForumPage = lazy(() =>
  import('./features/forum/ForumPage').then((module) => ({ default: module.AdminForumPage })),
);
const AdminForumTopicPage = lazy(() =>
  import('./features/forum/ForumPage').then((module) => ({ default: module.AdminForumTopicPage })),
);
const ModerationPage = lazy(() =>
  import('./features/moderation/ModerationPage').then((module) => ({
    default: module.ModerationPage,
  })),
);
const ModerationDetailPage = lazy(() =>
  import('./features/moderation/ModerationPage').then((module) => ({
    default: module.ModerationDetailPage,
  })),
);
const EventsPage = lazy(() =>
  import('./features/events/EventsPage').then((module) => ({ default: module.EventsPage })),
);
const EventEditorPage = lazy(() =>
  import('./features/events/EventEditorPage').then((module) => ({
    default: module.EventEditorPage,
  })),
);
const AnnouncementsPage = lazy(() =>
  import('./features/announcements/AnnouncementsPage').then((module) => ({
    default: module.AnnouncementsPage,
  })),
);
const AnnouncementEditorPage = lazy(() =>
  import('./features/announcements/AnnouncementEditorPage').then((module) => ({
    default: module.AnnouncementEditorPage,
  })),
);
const TicketsPage = lazy(() =>
  import('./features/tickets/TicketsPage').then((module) => ({ default: module.TicketsPage })),
);
const TicketDetailPage = lazy(() =>
  import('./features/tickets/TicketDetailPage').then((module) => ({
    default: module.TicketDetailPage,
  })),
);

/*
 * Vendas, assinaturas, planos, operação, certificados, equipe e configurações também saem do JavaScript inicial (RNF-03): são telas de
 * `manager`/`admin` que nem todo acesso abre, e juntas pesavam mais que o resto do painel.
 */
const OrdersPage = lazy(() =>
  import('./features/sales/OrdersPage').then((module) => ({ default: module.OrdersPage })),
);
const OrderDetailPage = lazy(() =>
  import('./features/sales/OrderDetailPage').then((module) => ({
    default: module.OrderDetailPage,
  })),
);
const ExportPage = lazy(() =>
  import('./features/sales/ExportPage').then((module) => ({ default: module.ExportPage })),
);
const CouponsPage = lazy(() =>
  import('./features/sales/CouponsPage').then((module) => ({ default: module.CouponsPage })),
);
const SubscriptionsPage = lazy(() =>
  import('./features/subscriptions/SubscriptionsPage').then((module) => ({
    default: module.SubscriptionsPage,
  })),
);
const SubscriptionDetailPage = lazy(() =>
  import('./features/subscriptions/SubscriptionDetailPage').then((module) => ({
    default: module.SubscriptionDetailPage,
  })),
);
const PlansPage = lazy(() =>
  import('./features/plans/PlansPage').then((module) => ({ default: module.PlansPage })),
);
const PlanEditorPage = lazy(() =>
  import('./features/plans/PlanEditorPage').then((module) => ({
    default: module.PlanEditorPage,
  })),
);
const OperationsPage = lazy(() =>
  import('./features/email-operations/OperationsPage').then((module) => ({
    default: module.OperationsPage,
  })),
);
const CertificatesPage = lazy(() =>
  import('./pages/certificates/CertificatesPage').then((module) => ({
    default: module.CertificatesPage,
  })),
);
const TeamPage = lazy(() =>
  import('./pages/users/TeamPage').then((module) => ({ default: module.TeamPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);
const TermsPage = lazy(() =>
  import('./pages/terms/TermsPage').then((module) => ({ default: module.TermsPage })),
);
const McpKeysPage = lazy(() =>
  import('./features/mcp-keys/McpKeysPage').then((module) => ({ default: module.McpKeysPage })),
);

function PageFallback() {
  const { t } = useTranslation();
  return <LoadingState label={t('common.loadingPage')} />;
}

const onDemand = (element: ReactNode): ReactNode => (
  <Suspense fallback={<PageFallback />}>{element}</Suspense>
);

const itemOf = (id: MenuItemId) => MENU_ITEMS.find((item) => item.id === id);

/** Tela de um item do menu, atrás da ação que o item exige. */
function guarded(id: MenuItemId, element: ReactNode): ReactNode {
  const item = itemOf(id);
  return item ? (
    <RequirePermission permission={item.permission}>{element}</RequirePermission>
  ) : (
    element
  );
}

/** Telas já construídas, por item do menu. Item sem tela leva à página "em construção". */
const PAGES: Partial<Record<MenuItemId, RouteObject[]>> = {
  forum: [
    { path: '/forum', element: onDemand(<AdminForumPage />) },
    { path: '/forum/t/:id', element: onDemand(<AdminForumTopicPage />) },
  ],
  reports: [
    { path: '/denuncias', element: onDemand(<ModerationPage />) },
    { path: '/denuncias/:targetType/:targetId', element: onDemand(<ModerationDetailPage />) },
  ],
  events: [
    { path: EVENTS_PATH, element: onDemand(<EventsPage />) },
    { path: NEW_EVENT_PATH, element: onDemand(<EventEditorPage />) },
    { path: `${EVENTS_PATH}/:id`, element: onDemand(<EventEditorPage />) },
  ],
  news: [
    { path: ANNOUNCEMENTS_PATH, element: onDemand(<AnnouncementsPage />) },
    { path: NEW_ANNOUNCEMENT_PATH, element: onDemand(<AnnouncementEditorPage />) },
    { path: `${ANNOUNCEMENTS_PATH}/:id`, element: onDemand(<AnnouncementEditorPage />) },
  ],
  tickets: [
    { path: TICKETS_PATH, element: onDemand(<TicketsPage />) },
    { path: `${TICKETS_PATH}/:id`, element: onDemand(<TicketDetailPage />) },
  ],
  orders: [
    { path: '/pedidos', element: onDemand(<OrdersPage />) },
    { path: '/pedidos/:id', element: onDemand(<OrderDetailPage />) },
  ],
  exportSales: [{ path: EXPORT_PATH, element: onDemand(<ExportPage />) }],
  subscriptions: [
    { path: SUBSCRIPTIONS_PATH, element: onDemand(<SubscriptionsPage />) },
    { path: `${SUBSCRIPTIONS_PATH}/:id`, element: onDemand(<SubscriptionDetailPage />) },
  ],
  plans: [
    { path: PLANS_PATH, element: onDemand(<PlansPage />) },
    { path: NEW_PLAN_PATH, element: onDemand(<PlanEditorPage />) },
    { path: `${PLANS_PATH}/:id`, element: onDemand(<PlanEditorPage />) },
  ],
  coupons: [{ path: COUPONS_PATH, element: onDemand(<CouponsPage />) }],
  operations: [{ path: OPERATIONS_PATH, element: onDemand(<OperationsPage />) }],
  students: [
    { path: STUDENTS_PATH, element: <StudentsPage /> },
    { path: `${STUDENTS_PATH}/:id`, element: <UserDetailPage /> },
  ],
  team: [{ path: '/equipe', element: onDemand(<TeamPage />) }],
  certificates: [{ path: CERTIFICATES_PATH, element: onDemand(<CertificatesPage />) }],
  courses: [
    { path: COURSES_PATH, element: <CoursesPage /> },
    { path: `${COURSES_PATH}/:id`, element: onDemand(<CourseEditorPage />) },
  ],
  ebooks: [
    { path: EBOOKS_PATH, element: onDemand(<ProductsPage kind="ebook" />) },
    { path: `${EBOOKS_PATH}/:id`, element: onDemand(<ProductEditorPage kind="ebook" />) },
  ],
  bundles: [
    { path: BUNDLES_PATH, element: onDemand(<ProductsPage kind="bundle" />) },
    { path: `${BUNDLES_PATH}/:id`, element: onDemand(<ProductEditorPage kind="bundle" />) },
  ],
  mcpKeys: [{ path: MCP_KEYS_PATH, element: onDemand(<McpKeysPage />) }],
  audit: [
    { path: AUDIT_PATH, element: <AuditPage /> },
    { path: `${AUDIT_PATH}/:id`, element: <AuditEntryPage /> },
  ],
  settings: [
    { path: '/configuracoes', element: onDemand(<SettingsPage />) },
    { path: TERMS_PATH, element: onDemand(<TermsPage />) },
  ],
};

/** Rotas do site: `/entrar` fora da guarda; o resto exige sessão (spec 006, "Sessão"). */
export const routes: RouteObject[] = [
  { path: LOGIN_PATH, element: <LoginPage /> },
  {
    element: <SessionGate />,
    children: [
      {
        element: <Shell />,
        children: [
          { path: HOME_PATH, element: guarded('dashboard', <HomePage />) },
          ...MENU_ITEMS.filter((item) => item.path !== HOME_PATH).flatMap(
            (item) =>
              PAGES[item.id]?.map((route) => ({
                ...route,
                element: guarded(item.id, route.element),
              })) ?? [
                {
                  path: item.path,
                  element: guarded(item.id, <UnderConstructionPage item={item.id} />),
                },
              ],
          ),
          // Central e preferências da equipe: sem item de menu (spec 006 não as lista no mapa);
          // chegam pelo sino da barra superior e valem para qualquer sessão administrativa.
          {
            path: NOTIFICATIONS_PATH,
            element: (
              <RequirePermission permission="admin.access">
                <NotificationsPage />
              </RequirePermission>
            ),
          },
          {
            path: NOTIFICATION_PREFS_PATH,
            element: (
              <RequirePermission permission="admin.access">
                <NotificationPreferencesPage />
              </RequirePermission>
            ),
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
