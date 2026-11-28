import { AdminButton, MarkdownEditor, PageTitle, TextLink } from '@nuva-edu/ui';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { useLesson } from '../learning/queries';
import { useMyEbooks, useShelf } from '../learning/shelf';
import { usePageMeta } from '../lib/usePageMeta';
import { useMyOrders } from '../sales/queries';
import { RequireSession } from '../session/RequireSession';
import {
  MESSAGE_MAX,
  type OpenTicketInput,
  SUBJECT_MAX,
  SUBJECT_MIN,
  SUPPORT_PATH,
  TICKET_KINDS,
  type TicketKind,
  ticketError,
  ticketPath,
  useTicketMutation,
} from './queries';

type ContextType = 'none' | 'order' | 'course' | 'lesson' | 'ebook';
const FIELD = 'rounded border border-line bg-surface p-2';
const NO_FILTERS = {};

interface Option {
  id: string;
  label: string;
}

/** Lista de itens do vínculo; cada tipo carrega só quando é escolhido. */
function ContextSelect({
  label,
  value,
  onChange,
  options,
  loading,
  failed,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  options: Option[];
  loading: boolean;
  failed: boolean;
}) {
  const { t } = useTranslation();
  if (loading) return <p role="status">{t('tickets.new.contextLoading')}</p>;
  if (failed) return <p role="alert">{t('tickets.new.contextError')}</p>;
  if (options.length === 0) return <p role="status">{t('tickets.new.contextEmpty')}</p>;
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
        required
      >
        <option value="">{t('tickets.new.choose')}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

type PickerProps = { value: string; onChange: (id: string) => void };

function OrderPicker(props: PickerProps) {
  const { t } = useTranslation();
  const orders = useMyOrders('all');
  const options = (orders.data?.pages.flatMap((page) => page.items) ?? []).map((order) => ({
    id: order.id,
    label: t('tickets.new.orderOption', {
      number: order.number,
      items: order.items.map((item) => item.title).join(', '),
    }),
  }));
  return (
    <ContextSelect
      {...props}
      label={t('tickets.new.order')}
      options={options}
      loading={orders.isPending}
      failed={orders.isError}
    />
  );
}

function CoursePicker(props: PickerProps) {
  const { t } = useTranslation();
  const shelf = useShelf(NO_FILTERS);
  const options = (shelf.data?.items ?? []).map(({ id, title }) => ({ id, label: title }));
  return (
    <ContextSelect
      {...props}
      label={t('tickets.new.course')}
      options={options}
      loading={shelf.isPending}
      failed={shelf.isError}
    />
  );
}

function EbookPicker(props: PickerProps) {
  const { t } = useTranslation();
  const ebooks = useMyEbooks();
  const options = (ebooks.data ?? []).map(({ id, title }) => ({ id, label: title }));
  return (
    <ContextSelect
      {...props}
      label={t('tickets.new.ebook')}
      options={options}
      loading={ebooks.isPending}
      failed={ebooks.isError}
    />
  );
}

/** A aula vem do endereço (link "abrir chamado" da própria aula); aqui só aparece o nome. */
function LessonContext({ lessonId }: { lessonId: string }) {
  const { t } = useTranslation();
  const lesson = useLesson(lessonId);
  const found = lesson.data?.kind === 'ok' ? lesson.data.lesson : null;
  return (
    <p className="m-0 text-sm">
      <strong>{t('tickets.new.lesson')}:</strong>{' '}
      {found ? `${found.title} · ${found.course.title}` : t('tickets.new.lessonUnknown')}
    </p>
  );
}

function NewTicketForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const ids = useId();
  const lessonId = params.get('aula') ?? '';
  const initial: { type: ContextType; id: string } = lessonId
    ? { type: 'lesson', id: lessonId }
    : params.get('pedido')
      ? { type: 'order', id: params.get('pedido') ?? '' }
      : params.get('curso')
        ? { type: 'course', id: params.get('curso') ?? '' }
        : params.get('ebook')
          ? { type: 'ebook', id: params.get('ebook') ?? '' }
          : { type: 'none', id: '' };
  const requestedKind = params.get('tipo') as TicketKind | null;
  const [kind, setKind] = useState<TicketKind>(
    requestedKind && TICKET_KINDS.includes(requestedKind) ? requestedKind : 'question',
  );
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [context, setContext] = useState(initial);
  const [invalid, setInvalid] = useState<string | null>(null);
  const mutation = useTicketMutation<string>();
  const contextTypes: ContextType[] = [
    'none',
    'order',
    'course',
    ...(lessonId ? (['lesson'] as const) : []),
    'ebook',
  ];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mutation.isPending) return;
    const title = subject.trim();
    const length = [...title].length;
    const limits = { min: SUBJECT_MIN, max: SUBJECT_MAX };
    if (length < SUBJECT_MIN || length > SUBJECT_MAX) {
      return setInvalid(t('tickets.new.invalidSubject', limits));
    }
    if (!body.trim()) return setInvalid(t('tickets.new.invalidBody'));
    if ([...body.trim()].length > MESSAGE_MAX) {
      return setInvalid(t('tickets.errors.tooLong', { max: MESSAGE_MAX }));
    }
    if (context.type !== 'none' && !context.id) return setInvalid(t('tickets.new.invalidContext'));
    setInvalid(null);
    const input: OpenTicketInput = {
      kind,
      subject: title,
      bodyMd: body.trim(),
      ...(context.type === 'order' ? { orderId: context.id } : {}),
      ...(context.type === 'course' ? { courseId: context.id } : {}),
      ...(context.type === 'lesson' ? { lessonId: context.id } : {}),
      ...(context.type === 'ebook' ? { ebookId: context.id } : {}),
    };
    mutation.mutate(
      async (api) => {
        const { data } = await api.POST('/api/v1/tickets', { body: input });
        if (!data) throw new Error('A API não devolveu o chamado aberto.');
        return data.id;
      },
      { onSuccess: (id) => navigate(ticketPath(id)) },
    );
  };

  const error = invalid ?? (mutation.error ? ticketError(t, mutation.error) : null);
  const picker = { value: context.id, onChange: (id: string) => setContext({ ...context, id }) };

  return (
    <form
      aria-label={t('tickets.new.form')}
      className="flex flex-col gap-4"
      onSubmit={submit}
      noValidate
    >
      <label className="flex flex-col gap-1 text-sm">
        {t('tickets.new.kind')}
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as TicketKind)}
          className={FIELD}
        >
          {TICKET_KINDS.map((value) => (
            <option key={value} value={value}>
              {t(`tickets.kinds.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={`${ids}-subject`}>{t('tickets.new.subject')}</label>
        <input
          id={`${ids}-subject`}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          minLength={SUBJECT_MIN}
          maxLength={SUBJECT_MAX}
          required
          aria-describedby={`${ids}-subject-hint`}
          className={FIELD}
        />
        <span id={`${ids}-subject-hint`} className="text-xs text-ink-3">
          {t('tickets.new.subjectHint', { min: SUBJECT_MIN, max: SUBJECT_MAX })}
        </span>
      </div>
      <MarkdownEditor
        value={body}
        onChange={setBody}
        maxLength={MESSAGE_MAX}
        required
        disabled={mutation.isPending}
        newTabLabel={t('common.newTab')}
        labels={{
          label: t('tickets.new.body'),
          hint: t('tickets.new.bodyHint'),
          showPreview: t('forum.preview'),
          hidePreview: t('forum.write'),
          previewRegion: t('forum.preview'),
          emptyPreview: t('forum.emptyPreview'),
          counter: (used, max) => t('forum.counter', { used, max }),
        }}
      />
      <label className="flex flex-col gap-1 text-sm">
        {t('tickets.new.context')}
        <select
          value={context.type}
          onChange={(event) => {
            const type = event.target.value as ContextType;
            setContext({ type, id: type === 'lesson' ? lessonId : '' });
          }}
          className={FIELD}
        >
          {contextTypes.map((value) => (
            <option key={value} value={value}>
              {t(`tickets.new.contexts.${value}`)}
            </option>
          ))}
        </select>
      </label>
      {context.type === 'order' ? <OrderPicker {...picker} /> : null}
      {context.type === 'course' ? <CoursePicker {...picker} /> : null}
      {context.type === 'ebook' ? <EbookPicker {...picker} /> : null}
      {context.type === 'lesson' ? <LessonContext lessonId={context.id} /> : null}
      {error ? (
        <p role="alert" className="m-0 text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <AdminButton type="submit" variant="primary" disabled={mutation.isPending}>
          {mutation.isPending ? t('tickets.new.sending') : t('tickets.new.submit')}
        </AdminButton>
        <AdminButton href={SUPPORT_PATH}>{t('tickets.new.cancel')}</AdminButton>
      </div>
    </form>
  );
}

/**
 * `/suporte/novo`: abre um chamado com tipo, assunto, descrição e vínculo opcional a pedido,
 * curso, aula ou ebook (spec 023, RF-01 e RF-05). O vínculo pode vir do endereço
 * (`?pedido=`, `?curso=`, `?aula=`, `?ebook=`, `?tipo=`).
 */
export function NewTicketPage() {
  const { t } = useTranslation();
  usePageMeta(t('tickets.new.title'), t('tickets.new.description'));
  return (
    <RequireSession>
      {() => (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:px-6">
          <TextLink href={SUPPORT_PATH}>{t('tickets.detail.back')}</TextLink>
          <PageTitle subtitle={t('tickets.new.description')}>{t('tickets.new.title')}</PageTitle>
          <NewTicketForm />
        </div>
      )}
    </RequireSession>
  );
}
