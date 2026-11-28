import { BellOff, Check, CheckCheck, SendHorizontal } from 'lucide-react';
import type { FormEvent, KeyboardEvent, ReactNode, Ref } from 'react';
import { useId } from 'react';
import '../../styles/tokens.css';
import '../admin/admin.css';
import '../flow/flow.css';
import './social.css';
import type { Loose } from '../../index';
import { AdminButton as RawAdminButton } from '../admin/AdminControls.jsx';
import { AdminAvatar as RawAdminAvatar, AdminEmpty as RawAdminEmpty } from '../admin/AdminData.jsx';
import { type LinkComponent, useLinkComponent } from '../link/link';
import { PresenceIndicator, type PresenceLabels } from './Members';

/*
 * Mensagens diretas (spec 021): lista de conversas, balão de mensagem e campo de envio.
 *
 * O corpo da mensagem é texto simples. Ele entra no DOM como nó de texto do React, que o
 * escapa: `<script>` escrito por alguém aparece como texto. Não há Markdown, HTML nem
 * `dangerouslySetInnerHTML`. As quebras de linha são preservadas pelo CSS
 * (`white-space: pre-wrap`) e só endereços `http(s)` viram link, com
 * `rel="nofollow noopener"`.
 *
 * Nada aqui abre conexão: o site recebe os eventos `dm.*` do SSE, busca a mensagem e
 * passa a lista pronta.
 */

const AdminButton = RawAdminButton as Loose<typeof RawAdminButton>;
const AdminAvatar = RawAdminAvatar as Loose<typeof RawAdminAvatar>;
const AdminEmpty = RawAdminEmpty as Loose<typeof RawAdminEmpty>;

const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

/** Limite de caracteres de uma mensagem (spec 021, RNF-02). */
export const MESSAGE_MAX_LENGTH = 5000;

/** Caracteres como a pessoa os conta (um emoji fora do plano básico vale 1, não 2). */
export function countMessageCharacters(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

export type MessagePart = { type: 'text'; value: string } | { type: 'link'; value: string };

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?'"»)\]}]+$/;

const occurrences = (text: string, char: string): number => text.split(char).length - 1;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Separa o texto da mensagem em trechos de texto e endereços `http(s)`. A pontuação
 * colada ao fim do endereço ("veja https://exemplo.com.") fica no texto; o parêntese que
 * fecha um aberto dentro do endereço continua nele.
 */
export function splitMessageText(text: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  const push = (value: string) => {
    if (!value) return;
    const previous = parts[parts.length - 1];
    if (previous?.type === 'text') previous.value += value;
    else parts.push({ type: 'text', value });
  };
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index;
    let trailing = TRAILING.exec(match[0])?.[0] ?? '';
    let url = match[0].slice(0, match[0].length - trailing.length);
    while (trailing.startsWith(')') && occurrences(url, '(') > occurrences(url, ')')) {
      url += ')';
      trailing = trailing.slice(1);
    }
    push(text.slice(last, start));
    if (isHttpUrl(url)) parts.push({ type: 'link', value: url });
    else push(url);
    push(trailing);
    last = start + match[0].length;
  }
  push(text.slice(last));
  return parts;
}

export interface MessageTextProps {
  text: string;
  /** Texto lido depois de cada link (ex.: "abre em nova aba"). */
  newTabLabel?: string | undefined;
  className?: string | undefined;
}

/** Texto simples com quebras de linha e links `http(s)`; tudo o mais é texto escapado. */
export function MessageText({ text, newTabLabel, className }: MessageTextProps) {
  const parts = splitMessageText(text);
  let offset = 0;
  return (
    <p className={cx('minui-dm-text', className)}>
      {parts.map((part) => {
        const key = `${offset}`;
        offset += part.value.length;
        return part.type === 'link' ? (
          <a key={key} href={part.value} target="_blank" rel="nofollow noopener">
            {part.value}
            {newTabLabel ? <span className="minui-sr-only"> {newTabLabel}</span> : null}
          </a>
        ) : (
          part.value
        );
      })}
    </p>
  );
}

/**
 * `sent`: enviada; `read`: lida pelo destinatário; `deleted`: apagada pelo autor;
 * `hidden`: ocultada pela moderação (o destinatário não recebe o corpo; o autor vê o
 * próprio texto com o aviso).
 */
export type DirectMessageState = 'sent' | 'read' | 'deleted' | 'hidden';

export interface DirectMessage {
  id: string;
  /** Texto simples; nulo quando apagada ou ocultada para quem lê. */
  body: string | null;
  sentAt: string;
  /** Mensagem de quem está olhando. */
  mine: boolean;
  state: DirectMessageState;
}

export interface MessageBubbleLabels {
  /** Hora da mensagem, ex.: (iso) => "14:32". */
  time: (at: string) => string;
  /** Estados visíveis só nas próprias mensagens (ex.: "Enviada", "Lida"). */
  sent: string;
  read: string;
  /** Ex.: "Mensagem apagada". */
  deleted: string;
  /** Ex.: "Mensagem ocultada pela moderação". */
  hidden: string;
  /** Quem escreveu, para o leitor de tela, ex.: "Você" e (name) => name. */
  you: string;
  newTab?: string | undefined;
}

export interface MessageBubbleProps {
  message: DirectMessage;
  /** Nome do outro participante, lido antes das mensagens dele. */
  peerName: string;
  labels: MessageBubbleLabels;
  /** Ações da mensagem (apagar, denunciar), montadas pelo site. */
  actions?: ReactNode;
  /** Elemento do balão: `li` dentro do MessageThread, `div` quando solto. */
  as?: 'li' | 'div';
  className?: string | undefined;
}

/** Um balão de mensagem, com hora e estado. */
export function MessageBubble({
  message,
  peerName,
  labels,
  actions,
  as: Tag = 'li',
  className,
}: MessageBubbleProps) {
  const notice =
    message.state === 'deleted'
      ? labels.deleted
      : message.state === 'hidden'
        ? labels.hidden
        : null;
  const showBody = message.body != null && message.state !== 'deleted';
  const receipt = message.mine && (message.state === 'sent' || message.state === 'read');
  return (
    <Tag
      className={cx('minui-dm-bubble', className)}
      data-mine={message.mine ? 'true' : undefined}
      data-state={message.state}
    >
      <span className="minui-sr-only">{message.mine ? labels.you : peerName}: </span>
      <div className="minui-dm-bubble__box">
        {showBody ? <MessageText text={message.body ?? ''} newTabLabel={labels.newTab} /> : null}
        {notice ? <p className="minui-dm-bubble__notice">{notice}</p> : null}
      </div>
      <div className="minui-dm-bubble__meta">
        <time dateTime={message.sentAt}>{labels.time(message.sentAt)}</time>
        {receipt ? (
          <span className="minui-dm-bubble__receipt" data-read={message.state === 'read'}>
            {message.state === 'read' ? (
              <CheckCheck aria-hidden="true" size={13} />
            ) : (
              <Check aria-hidden="true" size={13} />
            )}
            <span className="minui-sr-only">
              {message.state === 'read' ? labels.read : labels.sent}
            </span>
          </span>
        ) : null}
        {actions ? <span className="minui-dm-bubble__actions">{actions}</span> : null}
      </div>
    </Tag>
  );
}

export interface MessageThreadProps {
  /** Nome do histórico (ex.: "Conversa com Ana"). */
  label: string;
  /** Os balões (`MessageBubble`), do mais antigo ao mais novo. */
  children?: ReactNode;
  /** Referência da área rolável, para o site rolar até a última mensagem. */
  scrollRef?: Ref<HTMLDivElement> | undefined;
  className?: string | undefined;
}

/** Histórico da conversa: mensagem nova é anunciada com educação (`role="log"`). */
export function MessageThread({ label, children, scrollRef, className }: MessageThreadProps) {
  return (
    <div
      ref={scrollRef}
      role="log"
      aria-label={label}
      aria-live="polite"
      aria-relevant="additions"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: região rolável, alcançável pelo teclado
      tabIndex={0}
      className={cx('minui-dm-thread', className)}
    >
      <ol className="minui-dm-thread__list">{children}</ol>
    </div>
  );
}

export interface ConversationPeer {
  name: string;
  avatarUrl?: string | null | undefined;
  lastSeenAt?: string | null | undefined;
  /** Conta removida: aparece como "usuário removido", sem foto. */
  removed?: boolean | undefined;
}

export interface ConversationEntry {
  id: string;
  peer: ConversationPeer;
  /** Trecho da última mensagem (texto simples); nulo quando apagada ou ocultada. */
  preview: string | null;
  /** Estado da última mensagem, quando não há trecho a mostrar. */
  previewState?: 'deleted' | 'hidden' | undefined;
  /** A última mensagem é de quem está olhando. */
  previewMine?: boolean | undefined;
  lastMessageAt?: string | null | undefined;
  unread: number;
  muted?: boolean | undefined;
  /** Endereço da conversa; sem ele, a linha é um botão (`onSelect`). */
  href?: string | undefined;
}

export interface ConversationListLabels {
  /** Nome da lista (ex.: "Conversas"). */
  region: string;
  /** Hora da última mensagem, ex.: (iso) => "14:32" ou "ontem". */
  time: (at: string) => string;
  /** Ex.: (3) => "3 não lidas". */
  unread: (count: number) => string;
  /** Ex.: "Silenciada". */
  muted: string;
  /** Ex.: "Usuário removido". */
  removedUser: string;
  /** Prefixo da própria mensagem na prévia (ex.: "Você:"). */
  you: string;
  deleted: string;
  hidden: string;
  presence?: PresenceLabels | undefined;
  empty: string;
  emptyText?: string | undefined;
}

export interface ConversationListProps {
  conversations: readonly ConversationEntry[];
  /** Conversa aberta. */
  activeId?: string | null | undefined;
  onSelect?: ((id: string) => void) | undefined;
  labels: ConversationListLabels;
  /** Relógio para a presença; sem ele (ou sem `labels.presence`), a presença não aparece. */
  now?: string | number | Date | undefined;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Lista de conversas: foto, nome, prévia, hora e não lidas. */
export function ConversationList({
  conversations,
  activeId,
  onSelect,
  labels,
  now,
  linkComponent,
  className,
}: ConversationListProps) {
  const Link = useLinkComponent(linkComponent);
  if (conversations.length === 0) {
    return (
      <div className={cx('minui-dm-list', className)}>
        <AdminEmpty title={labels.empty} text={labels.emptyText} />
      </div>
    );
  }
  return (
    <ul className={cx('minui-dm-list', className)} aria-label={labels.region}>
      {conversations.map((conversation) => {
        const { peer } = conversation;
        const name = peer.removed ? labels.removedUser : peer.name;
        const active = conversation.id === activeId;
        const preview =
          conversation.previewState === 'deleted'
            ? labels.deleted
            : conversation.previewState === 'hidden'
              ? labels.hidden
              : conversation.preview;
        const content = (
          <>
            <span className="minui-dm-row__avatar" aria-hidden="true">
              <AdminAvatar
                name={name}
                src={peer.removed ? undefined : (peer.avatarUrl ?? undefined)}
                soft={peer.removed === true}
                size={40}
              />
            </span>
            <span className="minui-dm-row__main">
              <span className="minui-dm-row__top">
                <span className="minui-dm-row__name">{name}</span>
                {labels.presence && now !== undefined && !peer.removed ? (
                  <PresenceIndicator
                    lastSeenAt={peer.lastSeenAt}
                    now={now}
                    labels={labels.presence}
                    compact
                  />
                ) : null}
                {conversation.muted ? (
                  <span className="minui-dm-row__muted">
                    <BellOff aria-hidden="true" size={12} />
                    <span className="minui-sr-only">{labels.muted}</span>
                  </span>
                ) : null}
                {conversation.lastMessageAt ? (
                  <time className="minui-dm-row__time" dateTime={conversation.lastMessageAt}>
                    {labels.time(conversation.lastMessageAt)}
                  </time>
                ) : null}
              </span>
              <span className="minui-dm-row__bottom">
                <span
                  className="minui-dm-row__preview"
                  data-state={conversation.previewState ?? undefined}
                >
                  {conversation.previewMine && preview ? `${labels.you} ` : null}
                  {preview}
                </span>
                {conversation.unread > 0 ? (
                  <span className="minui-dm-row__unread">
                    <span aria-hidden="true">
                      {conversation.unread > 99 ? '99+' : conversation.unread}
                    </span>
                    <span className="minui-sr-only">{labels.unread(conversation.unread)}</span>
                  </span>
                ) : null}
              </span>
            </span>
          </>
        );
        return (
          <li key={conversation.id}>
            {conversation.href ? (
              <Link
                href={conversation.href}
                className="minui-dm-row"
                aria-current={active ? 'page' : undefined}
                data-unread={conversation.unread > 0 ? 'true' : undefined}
                onClick={() => onSelect?.(conversation.id)}
              >
                {content}
              </Link>
            ) : (
              <button
                type="button"
                className="minui-dm-row"
                aria-current={active ? 'true' : undefined}
                data-unread={conversation.unread > 0 ? 'true' : undefined}
                onClick={() => onSelect?.(conversation.id)}
              >
                {content}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface MessageComposerLabels {
  /** Rótulo do campo (ex.: "Mensagem"). */
  label: string;
  /** Nome do botão (ex.: "Enviar"). */
  send: string;
  /** Contador, ex.: (120, 5000) => "120 de 5.000 caracteres". */
  counter: (used: number, max: number) => string;
  /** Aviso de excesso (ex.: (5000) => "A mensagem passa de 5.000 caracteres."). */
  overLimit: (max: number) => ReactNode;
  /** Dica (ex.: "Enter envia; Shift+Enter quebra a linha."). */
  hint?: ReactNode;
  placeholder?: string | undefined;
}

export interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** Envia o texto atual. Só é chamado com texto não vazio e dentro do limite. */
  onSubmit: (value: string) => void;
  labels: MessageComposerLabels;
  maxLength?: number;
  /** Conversa somente leitura (sem acesso ativo, bloqueio, usuário removido). */
  disabled?: boolean;
  /** Motivo de estar desabilitado, ou erro do envio, já traduzido. */
  notice?: ReactNode;
  /** `notice` é um erro (ex.: limite de envio): é anunciado como alerta. */
  noticeTone?: 'info' | 'error';
  /** Envio em andamento. */
  busy?: boolean;
  textareaRef?: Ref<HTMLTextAreaElement> | undefined;
  className?: string | undefined;
}

/** Campo de envio com contador de 5.000 caracteres. Enter envia; Shift+Enter quebra a linha. */
export function MessageComposer({
  value,
  onChange,
  onSubmit,
  labels,
  maxLength = MESSAGE_MAX_LENGTH,
  disabled = false,
  notice,
  noticeTone = 'info',
  busy = false,
  textareaRef,
  className,
}: MessageComposerProps) {
  const id = useId();
  const fieldId = `${id}-field`;
  const counterId = `${id}-counter`;
  const hintId = `${id}-hint`;
  const noticeId = `${id}-notice`;
  const errorId = `${id}-error`;

  const used = countMessageCharacters(value);
  const over = used > maxLength;
  const canSend = !disabled && !busy && !over && value.trim().length > 0;
  const send = () => {
    if (canSend) onSubmit(value);
  };
  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter durante a composição (IME) confirma o caractere, não envia
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  const describedBy = [
    counterId,
    labels.hint ? hintId : null,
    over ? errorId : null,
    notice ? noticeId : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <form className={cx('minui-dm-composer', className)} onSubmit={onFormSubmit} aria-busy={busy}>
      <label className="minui-sr-only" htmlFor={fieldId}>
        {labels.label}
      </label>
      <div className="minui-dm-composer__row">
        <textarea
          ref={textareaRef}
          id={fieldId}
          value={value}
          rows={2}
          disabled={disabled}
          placeholder={labels.placeholder}
          aria-invalid={over ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="minui-dm-composer__input"
        />
        <AdminButton
          type="submit"
          variant="primary"
          disabled={!canSend}
          icon={<SendHorizontal aria-hidden="true" />}
        >
          {labels.send}
        </AdminButton>
      </div>
      <div className="minui-dm-composer__foot">
        {labels.hint ? (
          <span id={hintId} className="minui-dm-composer__hint">
            {labels.hint}
          </span>
        ) : null}
        <span
          id={counterId}
          className="minui-dm-composer__counter"
          data-over={over ? 'true' : undefined}
        >
          {labels.counter(used, maxLength)}
        </span>
      </div>
      {over ? (
        <p id={errorId} className="minui-dm-composer__error" role="alert">
          {labels.overLimit(maxLength)}
        </p>
      ) : null}
      {notice ? (
        <p
          id={noticeId}
          className={
            noticeTone === 'error' ? 'minui-dm-composer__error' : 'minui-dm-composer__notice'
          }
          role={noticeTone === 'error' ? 'alert' : undefined}
        >
          {notice}
        </p>
      ) : null}
    </form>
  );
}
