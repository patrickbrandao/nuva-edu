import { isApiError } from '@nuva-edu/api-client/admin';
import {
  AdminButton,
  AdminCard,
  AdminDetails,
  AdminEmpty,
  AdminPageHeader,
  formatMoney,
  LoadingState,
  TextLink,
  TicketComposer,
  TicketConversation,
  TicketStatusBadge,
  useToast,
} from '@nuva-edu/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useAction } from '../../api/action';
import { useApi } from '../../api/client';
import { coursePath } from '../../api/courses';
import { useMeta } from '../../api/meta';
import { QueryErrorState, useProblemText } from '../../api/problems';
import { formatDate, formatDateTime } from '../../format';
import { userPath } from '../../pages/users/UserBits';
import { useCan, useSession } from '../../session/session';
import { usePageCrumb } from '../../shell/crumbs';
import { useRelativeTime } from '../notifications/entries';
import {
  CONTENT_KINDS,
  isAdminOnlyKind,
  TICKET_KINDS,
  TICKETS_PATH,
  type TicketDetail,
  type TicketKind,
  type TicketStatus,
  TRANSITIONS,
  ticketErrorText,
  ticketsKeys,
  type UpdateTicket,
  useStaffOptions,
  useTicket,
} from './queries';

const MESSAGE_MAX = 10000;
const orderPath = (id: string) => `/pedidos/${encodeURIComponent(id)}`;

/** Conversa do chamado (spec 006, `/chamados/:id`; spec 023). */
export function TicketDetailPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const ticket = useTicket(id);
  usePageCrumb(ticket.data ? t('tickets.number', { number: ticket.data.number }) : null);

  if (ticket.isPending) return <LoadingState label={t('tickets.detail.loading')} />;
  if (!ticket.data) {
    // Fora do alcance (instrutor em chamado de outro curso, de pagamento ou de conta): `404`.
    if (isApiError(ticket.error) && ticket.error.status === 404) {
      return (
        <AdminEmpty
          icon={null}
          title={t('tickets.detail.notFound')}
          text={t('tickets.detail.notFoundText')}
        >
          <AdminButton href={TICKETS_PATH}>{t('tickets.detail.back')}</AdminButton>
        </AdminEmpty>
      );
    }
    return (
      <QueryErrorState
        error={ticket.error}
        title={t('tickets.detail.errorTitle')}
        onRetry={() => void ticket.refetch()}
        retrying={ticket.isFetching}
      />
    );
  }
  return <TicketView ticket={ticket.data} />;
}

function TicketView({ ticket }: { ticket: TicketDetail }) {
  const { t } = useTranslation();
  const can = useCan();
  const relative = useRelativeTime();
  const userName = ticket.user.id ? ticket.user.displayName : t('tickets.removedUser');

  return (
    <div className="flex flex-col gap-4">
      <TextLink href={TICKETS_PATH}>{t('tickets.detail.back')}</TextLink>
      <AdminPageHeader
        title={`${t('tickets.number', { number: ticket.number })} · ${ticket.subject}`}
        subtitle={t(`tickets.kind.${ticket.kind}`)}
        actions={
          <TicketStatusBadge status={ticket.status} label={t(`tickets.status.${ticket.status}`)} />
        }
      />
      <AdminCard pad>
        <AdminDetails
          wrap
          items={[
            { label: t('tickets.detail.openedBy'), value: userName },
            { label: t('tickets.detail.openedAt'), value: formatDateTime(ticket.createdAt) },
            {
              label: t('tickets.detail.lastUserReply'),
              value: (
                <time dateTime={ticket.lastUserMessageAt}>
                  {relative(ticket.lastUserMessageAt)}
                </time>
              ),
            },
            ...(ticket.course
              ? [
                  {
                    label: t('tickets.detail.course'),
                    value: can('course.edit') ? (
                      <TextLink href={coursePath(ticket.course.id)}>{ticket.course.title}</TextLink>
                    ) : (
                      ticket.course.title
                    ),
                  },
                ]
              : []),
            ...(ticket.orderId && can('sales.view')
              ? [
                  {
                    label: t('tickets.detail.order'),
                    value: (
                      <TextLink href={orderPath(ticket.orderId)}>
                        {t('tickets.detail.openOrder')}
                      </TextLink>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {ticket.reportsCount > 1 ? (
          <p className="mt-2">
            <strong>{t('tickets.reports', { count: ticket.reportsCount })}</strong>
          </p>
        ) : null}
      </AdminCard>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <TicketConversation
            showInternal
            messages={ticket.messages.map((message) => ({
              id: message.id,
              author: {
                name: message.author.id ? message.author.displayName : t('tickets.removedUser'),
              },
              createdAt: message.createdAt,
              bodyHtml: message.bodyHtml,
              bodyMarkdown: message.bodyMd,
              internal: message.internal,
              staff: message.fromStaff,
            }))}
            labels={{
              region: t('tickets.conversation.region'),
              internal: t('tickets.conversation.internal'),
              staff: (name) => t('tickets.conversation.staff', { name }),
              time: formatDateTime,
              newTabLabel: t('common.newTab'),
              missingAltLabel: t('tickets.reply.missingAlt'),
            }}
          />
          <ReplyForm ticket={ticket} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <ManageForm
            key={`${ticket.status}|${ticket.kind}|${ticket.assignee?.id}`}
            ticket={ticket}
          />
          <StudentContext ticket={ticket} />
        </div>
      </div>
    </div>
  );
}

/**
 * Resposta ao aluno ou nota interna; chamado encerrado só aceita nota (spec 023). O contador do
 * editor usa o limite do fórum; o da mensagem de chamado (RNF-02) é conferido no envio.
 */
function ReplyForm({ ticket }: { ticket: TicketDetail }) {
  const { t } = useTranslation();
  const api = useApi();
  const cache = useQueryClient();
  const toast = useToast();
  const describe = useProblemText();
  const closed = ticket.status === 'closed';
  const [body, setBody] = useState('');
  const [internalChoice, setInternal] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const internal = closed || internalChoice;
  const send = useAction(async (bodyMd: string, asInternal: boolean) => {
    await api.POST('/api/v1/tickets/{id}/messages', {
      params: { path: { id: ticket.id } },
      body: { bodyMd, internal: asInternal },
    });
  });

  const submit = async () => {
    const bodyMd = body.trim();
    setEmpty(!bodyMd);
    if (!bodyMd) return;
    if (bodyMd.length > MESSAGE_MAX) {
      setTooLong(true);
      return;
    }
    const result = await send.run(bodyMd, internal);
    // Recusado ou não, o chamado pode ter mudado (encerrado por outra pessoa): relê.
    void cache.invalidateQueries({ queryKey: ticketsKeys.all });
    if (!result.ok) return;
    setBody('');
    toast.success(t(internal ? 'tickets.reply.noted' : 'tickets.reply.sent'));
  };

  const error = empty
    ? t('tickets.reply.empty')
    : tooLong
      ? t('tickets.errors.tooLong')
      : send.error
        ? (ticketErrorText(t, send.error) ?? describe(send.error).text)
        : undefined;

  return (
    <AdminCard pad>
      <TicketComposer
        value={body}
        onChange={(value) => {
          setBody(value);
          setEmpty(false);
          setTooLong(false);
        }}
        onSubmit={() => void submit()}
        showInternalToggle
        internal={internal}
        onInternalChange={closed ? undefined : setInternal}
        busy={send.busy}
        error={error}
        labels={{
          region: t('tickets.reply.region'),
          label: t('tickets.reply.label'),
          submit: t(internal ? 'tickets.reply.submitInternal' : 'tickets.reply.submit'),
          sending: t('tickets.reply.sending'),
          internal: t('tickets.reply.internal'),
          internalHint: t(closed ? 'tickets.reply.closedHint' : 'tickets.reply.internalHint'),
          showPreview: t('tickets.reply.showPreview'),
          hidePreview: t('tickets.reply.hidePreview'),
          previewRegion: t('tickets.reply.previewRegion'),
          emptyPreview: t('tickets.reply.emptyPreview'),
          counter: (used, max) => t('tickets.reply.counter', { used, max }),
        }}
      />
    </AdminCard>
  );
}

/**
 * Estado, tipo e responsável. As opções seguem o papel só para não oferecer o que a API recusa
 * (instrutor: tipos de conteúdo e atribuição a si; `refund`/`privacy`: resolver, encerrar e
 * reclassificar são do admin). Quem autoriza é a API: o `403` aparece no formulário.
 */
function ManageForm({ ticket }: { ticket: TicketDetail }) {
  const { t } = useTranslation();
  const api = useApi();
  const cache = useQueryClient();
  const toast = useToast();
  const describe = useProblemText();
  const session = useSession();
  const role = session.user.role;
  const me = session.user.id;
  const instructor = role === 'instructor';
  const admin = role === 'admin';
  const closed = ticket.status === 'closed';
  const restricted = isAdminOnlyKind(ticket.kind) && !admin;
  const staff = useStaffOptions(!instructor);

  const current = ticket.assignee?.id ?? '';
  const [status, setStatus] = useState<TicketStatus>(ticket.status);
  const [kind, setKind] = useState<TicketKind>(ticket.kind);
  const [assignee, setAssignee] = useState(current);

  const statuses = [
    ticket.status,
    ...TRANSITIONS[ticket.status].filter(
      (next) => !(restricted && (next === 'resolved' || next === 'closed')),
    ),
  ];
  const kinds = restricted
    ? [ticket.kind]
    : (instructor ? CONTENT_KINDS : TICKET_KINDS).filter(
        (value) => value === ticket.kind || admin || !isAdminOnlyKind(value),
      );
  if (!kinds.includes(ticket.kind)) kinds.unshift(ticket.kind);

  const people = new Map<string, string>();
  if (ticket.assignee) people.set(ticket.assignee.id, ticket.assignee.displayName);
  if (!instructor) for (const member of staff) people.set(member.id, member.name);
  people.set(me, t('tickets.manage.me', { name: session.user.name }));
  // O instrutor só retira a própria atribuição.
  const canUnassign = !instructor || current === '' || current === me;

  const save = useAction(async (body: UpdateTicket) => {
    const { data } = await api.PATCH('/api/v1/tickets/{id}', {
      params: { path: { id: ticket.id } },
      body,
    });
    return data;
  });

  const changes: UpdateTicket = {
    ...(status !== ticket.status ? { status } : {}),
    ...(kind !== ticket.kind ? { kind } : {}),
    ...(assignee !== current ? { assigneeId: assignee || null } : {}),
  };
  const dirty = Object.keys(changes).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || save.busy) return;
    const result = await save.run(changes);
    if (result.ok && result.data) cache.setQueryData(ticketsKeys.detail(ticket.id), result.data);
    void cache.invalidateQueries({ queryKey: ticketsKeys.all });
    if (result.ok) toast.success(t('tickets.manage.saved'));
  };

  return (
    <AdminCard pad>
      <form
        className="flex flex-col gap-3"
        aria-label={t('tickets.manage.title')}
        onSubmit={(event) => void submit(event)}
      >
        <h2>{t('tickets.manage.title')}</h2>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.manage.status')}
          <select
            value={status}
            disabled={closed || save.busy}
            onChange={(event) => setStatus(event.target.value as TicketStatus)}
          >
            {statuses.map((value) => (
              <option key={value} value={value}>
                {t(`tickets.status.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.manage.kind')}
          <select
            value={kind}
            disabled={closed || restricted || save.busy}
            onChange={(event) => setKind(event.target.value as TicketKind)}
          >
            {kinds.map((value) => (
              <option key={value} value={value}>
                {t(`tickets.kind.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('tickets.manage.assignee')}
          <select
            value={assignee}
            disabled={closed || save.busy}
            onChange={(event) => setAssignee(event.target.value)}
          >
            {canUnassign ? <option value="">{t('tickets.manage.unassigned')}</option> : null}
            {[...people].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {closed ? <p className="text-sm text-ink-2">{t('tickets.manage.closed')}</p> : null}
        {!closed && restricted ? (
          <p className="text-sm text-ink-2">{t('tickets.manage.adminOnly')}</p>
        ) : null}
        {!closed && instructor ? (
          <p className="text-sm text-ink-2">{t('tickets.manage.instructorScope')}</p>
        ) : null}
        {save.error ? (
          <p role="alert">{ticketErrorText(t, save.error) ?? describe(save.error).text}</p>
        ) : null}
        <div>
          <AdminButton type="submit" variant="primary" disabled={closed || !dirty || save.busy}>
            {save.busy ? t('common.saving') : t('tickets.manage.save')}
          </AdminButton>
        </div>
      </form>
    </AdminCard>
  );
}

/**
 * Contexto do aluno (spec 023, "Regras"): produtos com acesso e, quando a API manda (só para
 * `manager` e `admin`), conta e pedidos recentes. A senha não vem e não é pedida aqui.
 */
function StudentContext({ ticket }: { ticket: TicketDetail }) {
  const { t } = useTranslation();
  const can = useCan();
  const meta = useMeta();
  const { account, products, recentOrders } = ticket.userContext;
  const money = (cents: number) =>
    formatMoney(cents, { currency: meta.data?.currency, locale: meta.data?.locale });

  return (
    <AdminCard pad>
      <section className="flex flex-col gap-3" aria-label={t('tickets.context.title')}>
        <h2>{t('tickets.context.title')}</h2>
        {account ? (
          <div className="flex flex-col gap-2">
            <h3>{t('tickets.context.account')}</h3>
            <AdminDetails
              items={[
                { label: t('tickets.context.email'), value: account.email },
                { label: t('tickets.context.role'), value: t(`roles.${account.role}`) },
                {
                  label: t('tickets.context.verified'),
                  value: t(account.emailVerified ? 'tickets.context.yes' : 'tickets.context.no'),
                },
                {
                  label: t('tickets.context.suspension'),
                  value: t(`tickets.context.suspensionKind.${account.suspendedKind ?? 'none'}`),
                },
                { label: t('tickets.context.createdAt'), value: formatDate(account.createdAt) },
                {
                  label: t('tickets.context.lastLogin'),
                  value: account.lastLoginAt
                    ? formatDateTime(account.lastLoginAt)
                    : t('tickets.context.never'),
                },
              ]}
            />
            {ticket.user.id && can('users.view_private') ? (
              <TextLink href={userPath(ticket.user.id)}>
                {t('tickets.context.openProfile')}
              </TextLink>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-col gap-2">
          <h3>{t('tickets.context.products')}</h3>
          {products.length === 0 ? (
            <p className="text-sm text-ink-2">{t('tickets.context.noProducts')}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {products.map((product) => (
                <li key={`${product.productType}:${product.productId}`}>
                  {product.title} · {t(`tickets.context.productType.${product.productType}`)}
                  {product.expiresAt
                    ? ` · ${t('tickets.context.expires', { date: formatDate(product.expiresAt) })}`
                    : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
        {account ? (
          <div className="flex flex-col gap-2">
            <h3>{t('tickets.context.orders')}</h3>
            {recentOrders.length === 0 ? (
              <p className="text-sm text-ink-2">{t('tickets.context.noOrders')}</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {recentOrders.map((order) => {
                  const label = t('tickets.context.orderNumber', { number: order.number });
                  return (
                    <li key={order.id}>
                      {can('sales.view') ? (
                        <TextLink href={orderPath(order.id)}>{label}</TextLink>
                      ) : (
                        label
                      )}
                      {' · '}
                      {t(`sales.status.${order.status}`)} · {money(order.totalCents)} ·{' '}
                      {formatDate(order.createdAt)}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}
        {ticket.followers.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3>{t('tickets.detail.followers')}</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {ticket.followers.map((follower) => (
                <li key={follower.id}>{follower.displayName}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </AdminCard>
  );
}
