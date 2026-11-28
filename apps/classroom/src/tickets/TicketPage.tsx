import {
  AdminButton,
  AdminEmpty,
  AdminTag,
  ErrorState,
  LoadingState,
  PageTitle,
  TextLink,
  TicketComposer,
  TicketConversation,
  TicketStatusBadge,
  useToast,
} from '@nuva-edu/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { describeError } from '../api/errors';
import { usePageMeta } from '../lib/usePageMeta';
import { useDateTimeFormatter } from '../sales/format';
import { RequireSession } from '../session/RequireSession';
import { ORDER_PATH } from '../shell/navigation';
import {
  isTicketMissing,
  MESSAGE_MAX,
  NEW_TICKET_PATH,
  SUPPORT_PATH,
  type TicketDetail,
  ticketError,
  useTicket,
  useTicketMutation,
} from './queries';

function Conversation({ ticket }: { ticket: TicketDetail }) {
  const { t } = useTranslation();
  const dateTime = useDateTimeFormatter();
  const toast = useToast();
  const [body, setBody] = useState('');
  const [invalid, setInvalid] = useState<string | null>(null);
  const reply = useTicketMutation();
  const resolve = useTicketMutation();
  const owner = ticket.relation === 'owner';
  const closed = ticket.status === 'closed';
  const busy = reply.isPending || resolve.isPending;
  const number = t('tickets.number', { number: ticket.number });

  const send = () => {
    const bodyMd = body.trim();
    if (!bodyMd) return setInvalid(t('tickets.detail.emptyMessage'));
    if ([...bodyMd].length > MESSAGE_MAX) {
      return setInvalid(t('tickets.errors.tooLong', { max: MESSAGE_MAX }));
    }
    setInvalid(null);
    resolve.reset();
    reply.mutate(
      (api) =>
        api.POST('/api/v1/tickets/{id}/messages', {
          params: { path: { id: ticket.id } },
          body: { bodyMd },
        }),
      { onSuccess: () => setBody('') },
    );
  };

  const markResolved = () => {
    reply.reset();
    resolve.mutate(
      (api) => api.POST('/api/v1/tickets/{id}/resolve', { params: { path: { id: ticket.id } } }),
      { onSuccess: () => toast.success(t('tickets.detail.resolved')) },
    );
  };

  const note = closed
    ? t('tickets.detail.closedNote', { number: ticket.number })
    : !owner
      ? t('tickets.detail.followerNote')
      : ticket.status === 'resolved'
        ? t('tickets.detail.resolvedNote')
        : ticket.status === 'pending'
          ? t('tickets.detail.pendingNote')
          : null;

  return (
    <article className="flex flex-col gap-5">
      <header className="flex flex-col gap-2">
        <PageTitle subtitle={number}>{ticket.subject}</PageTitle>
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-2">
          <TicketStatusBadge
            status={ticket.status}
            label={t(`tickets.statuses.${ticket.status}`)}
          />
          <AdminTag>{t(`tickets.kinds.${ticket.kind}`)}</AdminTag>
          {!owner ? <AdminTag>{t('tickets.following')}</AdminTag> : null}
          <span>{t('tickets.detail.opened', { date: dateTime(ticket.createdAt) })}</span>
          {ticket.kind === 'broken_link' ? (
            <span>{t('tickets.reports', { count: ticket.reportsCount })}</span>
          ) : null}
          {owner && ticket.orderId ? (
            <TextLink href={`${ORDER_PATH}/${encodeURIComponent(ticket.orderId)}`}>
              {t('tickets.detail.order')}
            </TextLink>
          ) : null}
        </p>
      </header>

      {note ? (
        <p role="status" className="m-0 text-sm text-ink-2">
          {note}
        </p>
      ) : null}

      {ticket.messages.length > 0 ? (
        <TicketConversation
          messages={ticket.messages.map((message) => ({
            id: message.id,
            author: { name: message.author.displayName },
            createdAt: message.createdAt,
            // só o HTML saneado no servidor vai à tela (ADR 0027); o esquema não traz nota interna
            bodyHtml: message.bodyHtml,
            staff: message.fromStaff,
          }))}
          labels={{
            region: t('tickets.detail.conversation'),
            internal: '',
            staff: (name) => t('tickets.detail.staff', { name }),
            time: dateTime,
            newTabLabel: t('common.newTab'),
          }}
        />
      ) : (
        <p className="m-0 text-sm text-ink-3">{t('tickets.detail.noMessages')}</p>
      )}

      {owner && !closed ? (
        <>
          <TicketComposer
            value={body}
            onChange={(value) => {
              setBody(value);
              setInvalid(null);
            }}
            onSubmit={send}
            busy={reply.isPending}
            disabled={busy}
            error={invalid ?? (reply.error ? ticketError(t, reply.error) : undefined)}
            labels={{
              region: t('tickets.detail.reply'),
              label: t('tickets.detail.message'),
              submit: t('tickets.detail.send'),
              sending: t('tickets.detail.sending'),
              showPreview: t('forum.preview'),
              hidePreview: t('forum.write'),
              previewRegion: t('forum.preview'),
              emptyPreview: t('forum.emptyPreview'),
              counter: (used, max) => t('forum.counter', { used, max }),
            }}
          />
          {ticket.status !== 'resolved' ? (
            <span className="flex">
              <AdminButton onClick={markResolved} disabled={busy}>
                {t('tickets.detail.resolve')}
              </AdminButton>
            </span>
          ) : null}
          {resolve.error ? (
            <p role="alert" className="m-0 text-sm">
              {ticketError(t, resolve.error)}
            </p>
          ) : null}
        </>
      ) : null}

      {closed ? (
        <span className="flex">
          <AdminButton href={NEW_TICKET_PATH} variant="primary">
            {t('tickets.open')}
          </AdminButton>
        </span>
      ) : null}
    </article>
  );
}

function TicketView({ id }: { id: string }) {
  const { t } = useTranslation();
  const query = useTicket(id);
  usePageMeta(
    query.data ? t('tickets.number', { number: query.data.number }) : t('tickets.detail.title'),
    t('tickets.description'),
  );

  if (query.isPending) return <LoadingState label={t('tickets.detail.loading')} />;
  if (query.isError && isTicketMissing(query.error)) {
    return (
      <AdminEmpty
        icon={null}
        title={t('tickets.detail.notFoundTitle')}
        text={t('tickets.detail.notFoundText')}
      />
    );
  }
  if (query.isError) {
    const failure = describeError(t, query.error);
    return (
      <ErrorState
        title={t('tickets.detail.errorTitle')}
        text={failure.message}
        detail={failure.detail}
        retryLabel={t('common.retry')}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  return <Conversation ticket={query.data} />;
}

/**
 * `/suporte/:id`: o chamado e a conversa visível ao aluno, com resposta e "marcar como
 * resolvido" para quem abriu (spec 023). Quem só acompanha um link quebrado lê o estado e o que
 * ele mesmo escreveu. O endereço é o dos links de notificação e de e-mail e exige sessão como
 * qualquer outra tela: sem ela, vai ao login.
 */
export function TicketPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
          <TextLink href={SUPPORT_PATH}>{t('tickets.detail.back')}</TextLink>
          <TicketView key={id} id={id} />
        </div>
      )}
    </RequireSession>
  );
}
