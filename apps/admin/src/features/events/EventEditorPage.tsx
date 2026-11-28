import { isApiError, uploadAdminImage } from '@nuva-edu/api-client/admin';
import {
  AdminButton,
  AdminCard,
  AdminCheckbox,
  AdminEmpty,
  AdminField,
  AdminPageHeader,
  Alert,
  ConfirmDialog,
  ImagePicker,
  LoadingState,
  MarkdownEditor,
  TextLink,
  useToast,
} from '@nuva-edu/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useAction } from '../../api/action';
import { useApi } from '../../api/client';
import { QueryErrorState, useProblemText } from '../../api/problems';
import { useSession } from '../../session/session';
import { usePageCrumb } from '../../shell/crumbs';
import {
  type AdminEvent,
  AUDIENCES,
  type Audience,
  type AudienceProduct,
  type CreateEvent,
  EVENT_DESCRIPTION_MAX,
  EVENT_KINDS,
  EVENT_MAX_DURATION_MS,
  EVENT_PRODUCTS_MAX,
  EVENT_TITLE_MAX,
  EVENT_URL_MAX,
  EVENTS_PATH,
  type EventField,
  type EventKind,
  eventCoverUrl,
  eventErrorField,
  eventErrorText,
  eventsKeys,
  fromLocalInput,
  productOptionId,
  REPEAT_WEEKS_MAX,
  REPEAT_WEEKS_MIN,
  toLocalInput,
  type UpdateEvent,
  useCourseLessons,
  useCourseOptions,
  useEvent,
  useEventProductOptions,
} from './queries';
import '../../i18n/bundles/events';

const PRODUCT_TYPES = ['course', 'ebook', 'bundle'] as const;

/** Criação (`/eventos/novo`) e edição (`/eventos/:id`) de um evento (spec 018). */
export function EventEditorPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const creating = id === undefined;
  const event = useEvent(id ?? '', !creating);
  usePageCrumb(creating ? t('events.create') : (event.data?.title ?? null));

  if (creating) return <EventForm key="new" event={null} />;
  if (event.isPending) return <LoadingState label={t('events.editor.loading')} />;
  if (!event.data) {
    // Fora do alcance (instrutor em evento de outro curso) ou já apagado: `404`.
    if (isApiError(event.error) && event.error.status === 404) {
      return (
        <AdminEmpty
          icon={null}
          title={t('events.editor.notFound')}
          text={t('events.editor.notFoundText')}
        >
          <AdminButton href={EVENTS_PATH}>{t('events.editor.back')}</AdminButton>
        </AdminEmpty>
      );
    }
    return (
      <QueryErrorState
        error={event.error}
        title={t('events.editor.errorTitle')}
        onRetry={() => void event.refetch()}
        retrying={event.isFetching}
      />
    );
  }
  // A chave refaz o formulário quando o evento gravado muda (salvo aqui ou cancelado).
  return <EventForm key={`${event.data.id}:${event.data.updatedAt}`} event={event.data} />;
}

interface FormState {
  title: string;
  description: string;
  kind: EventKind;
  /** `datetime-local`, na hora do navegador. */
  startsAt: string;
  endsAt: string;
  streamUrl: string;
  audience: Audience;
  /** Produtos marcados, como `tipo:id`. */
  products: string[];
  courseId: string;
  recordingCourseId: string;
  recordingLessonId: string;
  coverImageId: string | null;
  repeat: boolean;
  repeatWeeks: string;
}

function formOf(event: AdminEvent | null): FormState {
  return {
    title: event?.title ?? '',
    description: event?.descriptionMd ?? '',
    kind: event?.kind ?? 'live',
    startsAt: event ? toLocalInput(event.startsAt) : '',
    endsAt: event ? toLocalInput(event.endsAt) : '',
    streamUrl: event?.streamUrl ?? '',
    audience: event?.audience ?? 'all',
    products: event?.products.map(productOptionId) ?? [],
    courseId: event?.courseId ?? '',
    recordingCourseId: event?.courseId ?? '',
    recordingLessonId: event?.recordingLessonId ?? '',
    coverImageId: event?.coverImageId ?? null,
    repeat: false,
    repeatWeeks: '4',
  };
}

type Problems = Map<EventField | 'repeat', string>;

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/**
 * Formulário do evento. Os horários são digitados na hora do navegador e enviados em UTC. Na
 * edição só os campos alterados seguem no `PATCH`, e a mudança vale só para este evento, mesmo
 * numa série. Evento cancelado não se edita (`409 event_canceled`): só se apaga. O que a tela
 * esconde do instrutor (capa, evento sem curso) é conveniência: quem recusa é a API, e o `403`
 * aparece no formulário.
 */
function EventForm({ event }: { event: AdminEvent | null }) {
  const { t } = useTranslation();
  const api = useApi();
  const cache = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const describe = useProblemText();
  const session = useSession();
  const instructor = session.user.role === 'instructor';
  const canceled = event?.canceledAt != null;

  const [form, setForm] = useState<FormState>(() => formOf(event));
  const [invalid, setInvalid] = useState<Problems>(new Map());
  const [pickerKey, setPickerKey] = useState(0);
  const [confirming, setConfirming] = useState<'cancel' | 'delete' | null>(null);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const courses = useCourseOptions();
  const productOptions = useEventProductOptions(event?.products);
  const recording = useCourseLessons(form.recordingCourseId);
  const lessonKnown = recording.lessons.some((lesson) => lesson.id === form.recordingLessonId);

  const create = useAction(async (body: CreateEvent) => {
    const { data } = await api.POST('/api/v1/events', { body });
    if (!data) throw new Error('POST /api/v1/events respondeu sem corpo');
    return data;
  });
  const update = useAction(async (body: UpdateEvent) => {
    const { data } = await api.PATCH('/api/v1/events/{id}', {
      params: { path: { id: event?.id ?? '' } },
      body,
    });
    if (!data) throw new Error('PATCH /api/v1/events/{id} respondeu sem corpo');
    return data;
  });
  const upload = useAction(async (file: File) => {
    const { data } = await uploadAdminImage(api, file, 'event_cover');
    if (!data) throw new Error('POST /api/v1/images respondeu sem corpo');
    return data;
  });
  const cancel = useAction(async () => {
    const { data } = await api.POST('/api/v1/events/{id}/cancel', {
      params: { path: { id: event?.id ?? '' } },
    });
    if (!data) throw new Error('POST /api/v1/events/{id}/cancel respondeu sem corpo');
    return data;
  });
  const remove = useAction(async () => {
    await api.DELETE('/api/v1/events/{id}', { params: { path: { id: event?.id ?? '' } } });
  });

  const saving = create.busy || update.busy;
  const saveError = create.error ?? update.error;
  const refusedField = eventErrorField(saveError);
  const fieldError = (field: EventField | 'repeat'): string | undefined =>
    invalid.get(field) ??
    (refusedField === field ? (eventErrorText(t, saveError) ?? undefined) : undefined);
  const generalError =
    saveError && !refusedField
      ? (eventErrorText(t, saveError) ?? describe(saveError).text)
      : undefined;
  const actionError = cancel.error ?? remove.error;

  const selectedProducts = (): AudienceProduct[] =>
    productOptions
      .filter((option) => form.products.includes(option.id))
      .map(({ productType, productId }) => ({ productType, productId }));

  /** Confere o formulário e devolve os valores no formato do contrato. */
  const read = () => {
    const problems: Problems = new Map();
    const title = form.title.trim();
    if (!title) problems.set('title', t('forms.required'));
    if (!form.description.trim()) problems.set('description', t('events.errors.markdown'));

    const startsAt = fromLocalInput(form.startsAt);
    const endsAt = fromLocalInput(form.endsAt);
    if (!startsAt || !endsAt) {
      problems.set('time', t('events.errors.timeRequired'));
    } else {
      const duration = Date.parse(endsAt) - Date.parse(startsAt);
      if (duration <= 0 || duration > EVENT_MAX_DURATION_MS) {
        problems.set('time', t('events.errors.time'));
      }
    }

    const streamUrl = form.streamUrl.trim();
    if (streamUrl && !/^https:\/\/\S+$/i.test(streamUrl)) {
      problems.set('streamUrl', t('events.errors.streamUrl'));
    }
    const products = selectedProducts();
    if (form.audience === 'product') {
      if (products.length === 0) problems.set('products', t('events.errors.productsRequired'));
      else if (products.length > EVENT_PRODUCTS_MAX) {
        problems.set('products', t('events.errors.productsMax', { max: EVENT_PRODUCTS_MAX }));
      }
    }
    if (instructor && !form.courseId) problems.set('course', t('events.errors.courseRequired'));

    let repeatWeeks = 1;
    if (!event && form.repeat) {
      const weeks = Number(form.repeatWeeks);
      if (!Number.isInteger(weeks) || weeks < REPEAT_WEEKS_MIN || weeks > REPEAT_WEEKS_MAX) {
        problems.set(
          'repeat',
          t('events.errors.repeat', { min: REPEAT_WEEKS_MIN, max: REPEAT_WEEKS_MAX }),
        );
      } else {
        repeatWeeks = weeks;
      }
    }
    return {
      problems,
      values: {
        title,
        descriptionMd: form.description,
        kind: form.kind,
        startsAt: startsAt ?? '',
        endsAt: endsAt ?? '',
        streamUrl: streamUrl || null,
        audience: form.audience,
        products,
        courseId: form.courseId || null,
        recordingLessonId: form.recordingLessonId || null,
        coverImageId: form.coverImageId,
        repeatWeeks,
      },
    };
  };

  /** Só o que mudou em relação ao evento gravado (`PATCH`: campo ausente não muda). */
  const changesFrom = (saved: AdminEvent, values: ReturnType<typeof read>['values']) => {
    const body: UpdateEvent = {};
    if (values.title !== saved.title) body.title = values.title;
    if (values.descriptionMd !== saved.descriptionMd) body.descriptionMd = values.descriptionMd;
    if (values.kind !== saved.kind) body.kind = values.kind;
    if (form.startsAt !== toLocalInput(saved.startsAt)) body.startsAt = values.startsAt;
    if (form.endsAt !== toLocalInput(saved.endsAt)) body.endsAt = values.endsAt;
    if (values.streamUrl !== saved.streamUrl) body.streamUrl = values.streamUrl;
    const productsChanged = !sameSet(form.products, saved.products.map(productOptionId));
    if (values.audience !== saved.audience || (values.audience === 'product' && productsChanged)) {
      body.audience = values.audience;
      if (values.audience === 'product') body.products = values.products;
    }
    if (values.courseId !== saved.courseId) body.courseId = values.courseId;
    if (values.recordingLessonId !== saved.recordingLessonId) {
      body.recordingLessonId = values.recordingLessonId;
    }
    if (!instructor && values.coverImageId !== saved.coverImageId) {
      body.coverImageId = values.coverImageId;
    }
    return body;
  };

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(event));

  const submit = async (submitted: FormEvent) => {
    submitted.preventDefault();
    if (saving || canceled) return;
    const { problems, values } = read();
    setInvalid(problems);
    create.reset();
    update.reset();
    if (problems.size > 0) return;

    if (!event) {
      const { products, coverImageId, ...rest } = values;
      const result = await create.run({
        ...rest,
        ...(values.audience === 'product' ? { products } : {}),
        // O instrutor não envia capa (spec 029: `event_cover` é de gerente e admin).
        ...(instructor ? {} : { coverImageId }),
      });
      if (!result.ok) return;
      void cache.invalidateQueries({ queryKey: eventsKeys.all });
      toast.success(t('events.created', { count: result.data.items.length }));
      void navigate(EVENTS_PATH);
      return;
    }

    const body = changesFrom(event, values);
    if (Object.keys(body).length === 0) return;
    const result = await update.run(body);
    if (!result.ok) {
      // Cancelado ou apagado por outra pessoa: relê para a tela mostrar o estado real.
      if (isApiError(result.error) && [404, 409].includes(result.error.status)) {
        void cache.invalidateQueries({ queryKey: eventsKeys.all });
      }
      return;
    }
    cache.setQueryData(eventsKeys.detail(event.id), result.data);
    void cache.invalidateQueries({ queryKey: eventsKeys.lists });
    toast.success(t('events.saved'));
  };

  const pickCover = async (file: File) => {
    const result = await upload.run(file);
    if (result.ok) set('coverImageId', result.data.id);
    // Envio recusado: a prévia local some e fica a capa anterior.
    else setPickerKey((key) => key + 1);
  };
  const removeCover = () => {
    upload.reset();
    set('coverImageId', null);
    setPickerKey((key) => key + 1);
  };

  const onCancelEvent = async () => {
    if (!event) return;
    const result = await cancel.run();
    setConfirming(null);
    if (!result.ok) return;
    cache.setQueryData(eventsKeys.detail(event.id), result.data);
    void cache.invalidateQueries({ queryKey: eventsKeys.lists });
    toast.success(t('events.canceledToast'));
  };
  const onDelete = async () => {
    if (!event) return;
    const result = await remove.run();
    setConfirming(null);
    if (!result.ok) return;
    cache.removeQueries({ queryKey: eventsKeys.detail(event.id) });
    void cache.invalidateQueries({ queryKey: eventsKeys.lists });
    toast.success(t('events.deleted'));
    void navigate(EVENTS_PATH);
  };

  const toggleProduct = (id: string, checked: boolean) =>
    set(
      'products',
      checked ? [...new Set([...form.products, id])] : form.products.filter((item) => item !== id),
    );

  const locked = canceled || saving;
  const coverError =
    fieldError('cover') ??
    (upload.error ? (eventErrorText(t, upload.error) ?? describe(upload.error).text) : undefined);
  const courseKnown = courses.some((course) => course.id === form.courseId);
  const recordingCourseKnown = courses.some((course) => course.id === form.recordingCourseId);

  return (
    <div className="flex flex-col gap-4">
      <TextLink href={EVENTS_PATH}>{t('events.editor.back')}</TextLink>
      <AdminPageHeader
        title={event ? event.title : t('events.create')}
        subtitle={event ? t(`events.status.${event.status}`) : t('events.editor.createSubtitle')}
      />
      {canceled ? <Alert tone="warning">{t('events.editor.canceledNotice')}</Alert> : null}
      {event?.seriesId && !canceled ? (
        <Alert tone="info">{t('events.editor.seriesNotice')}</Alert>
      ) : null}
      {generalError ? <Alert tone="error">{generalError}</Alert> : null}
      {actionError ? (
        <Alert tone="error">{eventErrorText(t, actionError) ?? describe(actionError).text}</Alert>
      ) : null}
      <AdminCard pad>
        <form
          className="flex max-w-3xl flex-col gap-4"
          noValidate
          aria-label={t('events.editor.formLabel')}
          onSubmit={(submitted) => void submit(submitted)}
        >
          <AdminField
            label={t('events.fields.title')}
            value={form.title}
            onChange={(value: string) => set('title', value)}
            maxLength={EVENT_TITLE_MAX}
            autoComplete="off"
            disabled={locked}
            error={fieldError('title')}
          />
          <label className="flex flex-col gap-1 text-sm">
            {t('events.fields.kind')}
            <select
              value={form.kind}
              disabled={locked}
              onChange={(changed) => set('kind', changed.target.value as EventKind)}
            >
              {EVENT_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`events.kind.${kind}`)}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <AdminField
              type="datetime-local"
              label={t('events.fields.startsAt')}
              hint={t('events.fields.timeHint')}
              value={form.startsAt}
              onChange={(value: string) => set('startsAt', value)}
              disabled={locked}
            />
            <AdminField
              type="datetime-local"
              label={t('events.fields.endsAt')}
              hint={t('events.fields.endsAtHint')}
              value={form.endsAt}
              onChange={(value: string) => set('endsAt', value)}
              disabled={locked}
              error={fieldError('time')}
            />
          </div>
          {!event ? (
            <div className="flex flex-col gap-2">
              <AdminCheckbox
                checked={form.repeat}
                disabled={locked}
                onChange={(checked: boolean) => set('repeat', checked)}
              >
                {t('events.fields.repeat')}
              </AdminCheckbox>
              {form.repeat ? (
                <AdminField
                  type="number"
                  label={t('events.fields.repeatWeeks')}
                  hint={t('events.fields.repeatHint', {
                    min: REPEAT_WEEKS_MIN,
                    max: REPEAT_WEEKS_MAX,
                  })}
                  value={form.repeatWeeks}
                  onChange={(value: string) => set('repeatWeeks', value)}
                  min={REPEAT_WEEKS_MIN}
                  max={REPEAT_WEEKS_MAX}
                  inputMode="numeric"
                  disabled={locked}
                  error={fieldError('repeat')}
                />
              ) : null}
            </div>
          ) : null}
          <AdminField
            type="url"
            label={t('events.fields.streamUrl')}
            hint={t('events.fields.streamUrlHint')}
            value={form.streamUrl}
            onChange={(value: string) => set('streamUrl', value)}
            maxLength={EVENT_URL_MAX}
            autoComplete="off"
            spellCheck={false}
            disabled={locked}
            error={fieldError('streamUrl')}
          />
          <MarkdownEditor
            value={form.description}
            onChange={(value) => set('description', value)}
            maxLength={EVENT_DESCRIPTION_MAX}
            rows={8}
            disabled={locked}
            newTabLabel={t('common.newTab')}
            missingAltLabel={t('events.editor.missingAlt')}
            labels={{
              label: t('events.fields.description'),
              hint: t('events.fields.descriptionHint'),
              showPreview: t('events.editor.showPreview'),
              hidePreview: t('events.editor.hidePreview'),
              previewRegion: t('events.editor.previewRegion'),
              emptyPreview: t('events.editor.emptyPreview'),
              counter: (used, max) => t('events.editor.counter', { used, max }),
              error: fieldError('description'),
            }}
          />
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex flex-col gap-1">
              {t('events.fields.audience')}
              <select
                value={form.audience}
                disabled={locked}
                onChange={(changed) => set('audience', changed.target.value as Audience)}
              >
                {AUDIENCES.map((audience) => (
                  <option key={audience} value={audience}>
                    {t(`events.audience.${audience}`)}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-ink-2">{t(`events.audienceHint.${form.audience}`)}</span>
          </div>
          {form.audience === 'product' ? (
            <div className="flex flex-col gap-3">
              {PRODUCT_TYPES.map((type) => {
                const group = productOptions.filter((option) => option.productType === type);
                if (group.length === 0) return null;
                return (
                  <fieldset key={type} className="flex flex-col gap-2 border-0 p-0">
                    <legend className="minui-adm-field__label">
                      {t(`events.productTypes.${type}`)}
                    </legend>
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {group.map((option) => (
                        <li key={option.id}>
                          <AdminCheckbox
                            checked={form.products.includes(option.id)}
                            disabled={locked}
                            onChange={(checked: boolean) => toggleProduct(option.id, checked)}
                          >
                            {option.title}
                          </AdminCheckbox>
                        </li>
                      ))}
                    </ul>
                  </fieldset>
                );
              })}
              {productOptions.length === 0 ? (
                <span className="text-sm text-ink-2">{t('events.fields.noProducts')}</span>
              ) : null}
              {fieldError('products') ? (
                <p role="alert" className="m-0 text-sm">
                  {fieldError('products')}
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex flex-col gap-1">
              {t('events.fields.course')}
              <select
                value={form.courseId}
                disabled={locked}
                aria-invalid={fieldError('course') ? true : undefined}
                onChange={(changed) => {
                  const next = changed.target.value;
                  setForm((current) => ({
                    ...current,
                    courseId: next,
                    // Sem gravação escolhida, a busca da aula acompanha o curso do evento.
                    ...(current.recordingLessonId ? {} : { recordingCourseId: next }),
                  }));
                }}
              >
                <option value="">{t('events.fields.noCourse')}</option>
                {form.courseId && !courseKnown ? (
                  <option value={form.courseId}>{t('events.courseUnknown')}</option>
                ) : null}
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.title}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-ink-2">
              {t(instructor ? 'events.fields.courseHintInstructor' : 'events.fields.courseHint')}
            </span>
            {fieldError('course') ? <span role="alert">{fieldError('course')}</span> : null}
          </div>
          <fieldset className="flex flex-col gap-3 border-0 p-0">
            <legend className="minui-adm-field__label">{t('events.fields.recording')}</legend>
            <span className="text-sm text-ink-2">{t('events.fields.recordingHint')}</span>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm">
                {t('events.fields.recordingCourse')}
                <select
                  value={form.recordingCourseId}
                  disabled={locked}
                  onChange={(changed) =>
                    setForm((current) => ({
                      ...current,
                      recordingCourseId: changed.target.value,
                      recordingLessonId: '',
                    }))
                  }
                >
                  <option value="">{t('events.fields.recordingNoCourse')}</option>
                  {form.recordingCourseId && !recordingCourseKnown ? (
                    <option value={form.recordingCourseId}>{t('events.courseUnknown')}</option>
                  ) : null}
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t('events.fields.recordingLesson')}
                <select
                  value={form.recordingLessonId}
                  disabled={locked || (!form.recordingCourseId && !form.recordingLessonId)}
                  aria-busy={recording.loading || undefined}
                  onChange={(changed) => set('recordingLessonId', changed.target.value)}
                >
                  <option value="">{t('events.fields.noRecording')}</option>
                  {form.recordingLessonId && !lessonKnown ? (
                    <option value={form.recordingLessonId}>
                      {t('events.fields.recordingCurrent')}
                    </option>
                  ) : null}
                  {recording.lessons.map((lesson) => (
                    <option key={lesson.id} value={lesson.id}>
                      {lesson.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {fieldError('recording') ? (
              <p role="alert" className="m-0 text-sm">
                {fieldError('recording')}
              </p>
            ) : null}
          </fieldset>
          {instructor ? (
            <p className="m-0 text-sm text-ink-2">{t('events.cover.staffOnly')}</p>
          ) : (
            <ImagePicker
              key={pickerKey}
              shape="wide"
              label={t('events.cover.label')}
              chooseLabel={t('events.cover.choose')}
              changeLabel={t('events.cover.change')}
              removeLabel={t('events.cover.remove')}
              limitHint={t('events.cover.hint')}
              errors={{
                tooLarge: t('events.errors.coverTooLarge'),
                wrongType: t('events.errors.coverType'),
              }}
              previewAlt={t('events.cover.alt')}
              currentUrl={form.coverImageId ? eventCoverUrl(form.coverImageId) : null}
              placeholder={t('events.cover.none')}
              busy={upload.busy}
              disabled={locked}
              error={coverError}
              onChange={(file) => {
                if (file) void pickCover(file);
              }}
              onRemove={form.coverImageId && !locked ? removeCover : undefined}
            />
          )}
          {canceled ? null : (
            <div>
              <AdminButton
                type="submit"
                variant="primary"
                disabled={saving || upload.busy || (event !== null && !dirty)}
              >
                {saving ? t('common.saving') : t(event ? 'common.save' : 'events.editor.create')}
              </AdminButton>
            </div>
          )}
        </form>
      </AdminCard>
      {event ? (
        <AdminCard pad>
          <section className="flex flex-col gap-3" aria-label={t('events.danger.title')}>
            <h2>{t('events.danger.title')}</h2>
            <p className="m-0 text-sm text-ink-2">
              {t(canceled ? 'events.danger.textCanceled' : 'events.danger.text')}
            </p>
            <div className="flex flex-wrap gap-2">
              {canceled ? null : (
                <AdminButton disabled={cancel.busy} onClick={() => setConfirming('cancel')}>
                  {t('events.danger.cancel')}
                </AdminButton>
              )}
              <AdminButton disabled={remove.busy} onClick={() => setConfirming('delete')}>
                {t('events.danger.delete')}
              </AdminButton>
            </div>
          </section>
          <ConfirmDialog
            open={confirming === 'cancel'}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onCancelEvent()}
            title={t('events.danger.cancelTitle')}
            itemName={event.title}
            message={t('events.danger.cancelMessage')}
            confirmLabel={t('events.danger.cancelConfirm')}
            cancelLabel={t('events.danger.keep')}
            busy={cancel.busy}
            busyLabel={t('events.danger.canceling')}
          />
          <ConfirmDialog
            open={confirming === 'delete'}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onDelete()}
            title={t('events.danger.deleteTitle')}
            itemName={event.title}
            message={t('events.danger.deleteMessage')}
            confirmLabel={t('events.danger.deleteConfirm')}
            cancelLabel={t('common.cancel')}
            busy={remove.busy}
            busyLabel={t('events.danger.deleting')}
          />
        </AdminCard>
      ) : null}
    </div>
  );
}
