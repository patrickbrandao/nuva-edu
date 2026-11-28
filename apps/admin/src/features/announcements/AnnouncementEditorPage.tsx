import { type AdminSchemas, isApiError, uploadAdminImage } from '@nuva-edu/api-client/admin';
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
import { formatDateTime } from '../../format';
import { useSession } from '../../session/session';
import { usePageCrumb } from '../../shell/crumbs';
import {
  AUDIENCES,
  type Audience,
  type AudienceProduct,
  fromLocalInput,
  productOptionId,
  useEventProductOptions,
} from '../events/queries';
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_LINK_LABEL_MAX,
  ANNOUNCEMENT_LINK_MAX,
  ANNOUNCEMENT_PINNED_MAX,
  ANNOUNCEMENT_PRODUCTS_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  ANNOUNCEMENT_TITLE_MIN,
  ANNOUNCEMENTS_PATH,
  type Announcement,
  type AnnouncementField,
  announcementCoverUrl,
  announcementErrorField,
  announcementErrorText,
  announcementPath,
  announcementsKeys,
  type CreateAnnouncement,
  isAnnouncementLink,
  type UpdateAnnouncement,
  useAnnouncement,
} from './queries';
import '../../i18n/bundles/announcements';

const PRODUCT_TYPES = ['course', 'ebook', 'bundle'] as const;

/** Criação (`/novidades/nova`) e edição (`/novidades/:id`) de uma novidade (spec 025). */
export function AnnouncementEditorPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const creating = id === undefined;
  const announcement = useAnnouncement(id ?? '', !creating);
  usePageCrumb(creating ? t('announcements.create') : (announcement.data?.title ?? null));

  if (creating) return <AnnouncementForm key="new" announcement={null} />;
  if (announcement.isPending) return <LoadingState label={t('announcements.editor.loading')} />;
  if (!announcement.data) {
    // Fora do alcance (instrutor em novidade de outro público) ou já apagada: `404`.
    if (isApiError(announcement.error) && announcement.error.status === 404) {
      return (
        <AdminEmpty
          icon={null}
          title={t('announcements.editor.notFound')}
          text={t('announcements.editor.notFoundText')}
        >
          <AdminButton href={ANNOUNCEMENTS_PATH}>{t('announcements.editor.back')}</AdminButton>
        </AdminEmpty>
      );
    }
    return (
      <QueryErrorState
        error={announcement.error}
        title={t('announcements.editor.errorTitle')}
        onRetry={() => void announcement.refetch()}
        retrying={announcement.isFetching}
      />
    );
  }
  const saved = announcement.data;
  // A chave refaz o formulário quando a novidade gravada muda (salva, publicada, arquivada).
  return (
    <AnnouncementForm
      key={`${saved.id}:${saved.updatedAt}:${saved.status}:${saved.publishedAt}`}
      announcement={saved}
    />
  );
}

interface FormState {
  title: string;
  body: string;
  audience: Audience;
  /** Produtos marcados, como `tipo:id`. */
  products: string[];
  linkUrl: string;
  linkLabel: string;
  coverImageId: string | null;
  pinned: boolean;
  notify: boolean;
  /** Só na edição de uma publicada; não é guardado (spec 025, "Estados"). */
  notifyAgain: boolean;
}

function formOf(announcement: Announcement | null, instructor: boolean): FormState {
  return {
    title: announcement?.title ?? '',
    body: announcement?.bodyMd ?? '',
    // O instrutor só publica para os alunos dos próprios cursos.
    audience: announcement?.audience ?? (instructor ? 'product' : 'all'),
    products: announcement?.products.map(productOptionId) ?? [],
    linkUrl: announcement?.linkUrl ?? '',
    linkLabel: announcement?.linkLabel ?? '',
    coverImageId: announcement?.coverImageId ?? null,
    pinned: announcement?.pinned ?? false,
    notify: announcement?.notify ?? false,
    notifyAgain: false,
  };
}

type Problems = Map<AnnouncementField, string>;
type Confirming = 'archive' | 'delete' | null;

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/**
 * Formulário e publicação da novidade. Toda novidade nasce rascunho; publicar, agendar, cancelar
 * o agendamento e arquivar são ações próprias, feitas sobre o que está gravado (com alteração
 * pendente, a tela pede para salvar antes). Na edição só os campos alterados seguem no `PATCH`.
 * A arquivada não se edita nem se republica: só se apaga. O que a tela esconde do instrutor
 * (fixar, os outros públicos) é conveniência: quem recusa é a API, e o `403` aparece na tela.
 */
function AnnouncementForm({ announcement }: { announcement: Announcement | null }) {
  const { t } = useTranslation();
  const api = useApi();
  const cache = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const describe = useProblemText();
  const session = useSession();
  const instructor = session.user.role === 'instructor';
  const status = announcement?.status ?? 'draft';
  const archived = status === 'archived';
  const id = announcement?.id ?? '';

  const [form, setForm] = useState<FormState>(() => formOf(announcement, instructor));
  const [invalid, setInvalid] = useState<Problems>(new Map());
  const [pickerKey, setPickerKey] = useState(0);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [publishAt, setPublishAt] = useState('');
  const [scheduleError, setScheduleError] = useState<string | undefined>();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const productOptions = useEventProductOptions(announcement?.products);

  const create = useAction(async (body: CreateAnnouncement) => {
    const { data } = await api.POST('/api/v1/announcements', { body });
    if (!data) throw new Error('POST /api/v1/announcements respondeu sem corpo');
    return data;
  });
  const update = useAction(async (body: UpdateAnnouncement) => {
    const { data } = await api.PATCH('/api/v1/announcements/{id}', {
      params: { path: { id } },
      body,
    });
    if (!data) throw new Error('PATCH /api/v1/announcements/{id} respondeu sem corpo');
    return data;
  });
  const upload = useAction(async (file: File) => {
    const { data } = await uploadAdminImage(api, file, 'content_image');
    if (!data) throw new Error('POST /api/v1/images respondeu sem corpo');
    return data;
  });
  const publish = useAction(async (body?: AdminSchemas['PublishAnnouncement']) => {
    const { data } = await api.POST('/api/v1/announcements/{id}/publish', {
      params: { path: { id } },
      ...(body ? { body } : {}),
    });
    if (!data) throw new Error('POST /api/v1/announcements/{id}/publish respondeu sem corpo');
    return data;
  });
  const unschedule = useAction(async () => {
    const { data } = await api.POST('/api/v1/announcements/{id}/unschedule', {
      params: { path: { id } },
    });
    if (!data) throw new Error('POST /api/v1/announcements/{id}/unschedule respondeu sem corpo');
    return data;
  });
  const archive = useAction(async () => {
    const { data } = await api.POST('/api/v1/announcements/{id}/archive', {
      params: { path: { id } },
    });
    if (!data) throw new Error('POST /api/v1/announcements/{id}/archive respondeu sem corpo');
    return data;
  });
  const remove = useAction(async () => {
    await api.DELETE('/api/v1/announcements/{id}', { params: { path: { id } } });
  });

  const saving = create.busy || update.busy;
  const acting = publish.busy || unschedule.busy || archive.busy || remove.busy;
  const saveError = create.error ?? update.error;
  const refusedField = announcementErrorField(saveError);
  const fieldError = (field: AnnouncementField): string | undefined =>
    invalid.get(field) ??
    (refusedField === field ? (announcementErrorText(t, saveError) ?? undefined) : undefined);
  const generalError =
    saveError && !refusedField
      ? (announcementErrorText(t, saveError) ?? describe(saveError).text)
      : undefined;
  const actionError = publish.error ?? unschedule.error ?? archive.error ?? remove.error;

  const selectedProducts = (): AudienceProduct[] =>
    productOptions
      .filter((option) => form.products.includes(option.id))
      .map(({ productType, productId }) => ({ productType, productId }));

  /** Confere o formulário e devolve os valores no formato do contrato. */
  const read = () => {
    const problems: Problems = new Map();
    const title = form.title.trim();
    if (title.length < ANNOUNCEMENT_TITLE_MIN || title.length > ANNOUNCEMENT_TITLE_MAX) {
      problems.set(
        'title',
        t('announcements.errors.title', {
          min: ANNOUNCEMENT_TITLE_MIN,
          max: ANNOUNCEMENT_TITLE_MAX,
        }),
      );
    }
    if (!form.body.trim()) problems.set('body', t('announcements.errors.markdown'));

    const linkUrl = form.linkUrl.trim();
    const linkLabel = form.linkLabel.trim();
    if (linkUrl && !isAnnouncementLink(linkUrl)) {
      problems.set('link', t('announcements.errors.link'));
    } else if (linkLabel && !linkUrl) {
      problems.set('link', t('announcements.errors.linkLabel'));
    }

    const products = selectedProducts();
    if (form.audience === 'product') {
      if (products.length === 0) {
        problems.set('products', t('announcements.errors.productsRequired'));
      } else if (products.length > ANNOUNCEMENT_PRODUCTS_MAX) {
        problems.set(
          'products',
          t('announcements.errors.productsMax', { max: ANNOUNCEMENT_PRODUCTS_MAX }),
        );
      }
    }
    return {
      problems,
      values: {
        title,
        bodyMd: form.body,
        audience: form.audience,
        products,
        linkUrl: linkUrl || null,
        linkLabel: linkUrl ? linkLabel || null : null,
        coverImageId: form.coverImageId,
        pinned: form.pinned,
        notify: form.notify,
      },
    };
  };

  /** Só o que mudou em relação à novidade gravada (`PATCH`: campo ausente não muda). */
  const changesFrom = (saved: Announcement, values: ReturnType<typeof read>['values']) => {
    const body: UpdateAnnouncement = {};
    if (values.title !== saved.title) body.title = values.title;
    if (values.bodyMd !== saved.bodyMd) body.bodyMd = values.bodyMd;
    const productsChanged = !sameSet(form.products, saved.products.map(productOptionId));
    if (values.audience !== saved.audience || (values.audience === 'product' && productsChanged)) {
      body.audience = values.audience;
      if (values.audience === 'product') body.products = values.products;
    }
    if (values.linkUrl !== saved.linkUrl) body.linkUrl = values.linkUrl;
    if (values.linkLabel !== saved.linkLabel) body.linkLabel = values.linkLabel;
    if (values.coverImageId !== saved.coverImageId) body.coverImageId = values.coverImageId;
    if (values.pinned !== saved.pinned) body.pinned = values.pinned;
    if (values.notify !== saved.notify) body.notify = values.notify;
    if (form.notifyAgain && saved.status === 'published') body.notifyAgain = true;
    return body;
  };

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(announcement, instructor));

  /** Estado novo da novidade, vindo de uma escrita: vai para o cache, e a lista é relida. */
  const store = (next: Announcement) => {
    cache.setQueryData(announcementsKeys.detail(next.id), next);
    void cache.invalidateQueries({ queryKey: announcementsKeys.lists });
  };
  /**
   * Recusa por estado (`404`, `409`): relê para a tela mostrar a novidade como está. O motivo vai
   * num aviso flutuante, porque a releitura refaz o formulário e apagaria o erro da tela.
   */
  const rereadOnConflict = (error: unknown) => {
    if (!isApiError(error) || ![404, 409].includes(error.status)) return;
    toast.error(announcementErrorText(t, error) ?? describe(error).text);
    update.reset();
    publish.reset();
    unschedule.reset();
    archive.reset();
    void cache.invalidateQueries({ queryKey: announcementsKeys.all });
  };

  const submit = async (submitted: FormEvent) => {
    submitted.preventDefault();
    if (saving || archived) return;
    const { problems, values } = read();
    setInvalid(problems);
    create.reset();
    update.reset();
    if (problems.size > 0) return;

    if (!announcement) {
      const { products, ...rest } = values;
      const result = await create.run({
        ...rest,
        ...(values.audience === 'product' ? { products } : {}),
      });
      if (!result.ok) return;
      cache.setQueryData(announcementsKeys.detail(result.data.id), result.data);
      void cache.invalidateQueries({ queryKey: announcementsKeys.lists });
      toast.success(t('announcements.created'));
      // A novidade nasce rascunho: a publicação é feita na tela dela.
      void navigate(announcementPath(result.data.id));
      return;
    }

    const body = changesFrom(announcement, values);
    if (Object.keys(body).length === 0) return;
    const result = await update.run(body);
    if (!result.ok) {
      rereadOnConflict(result.error);
      return;
    }
    store(result.data);
    toast.success(t(body.notifyAgain ? 'announcements.savedNotified' : 'announcements.saved'));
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

  const resetActions = () => {
    publish.reset();
    unschedule.reset();
    archive.reset();
    remove.reset();
    setScheduleError(undefined);
  };

  const onPublishNow = async () => {
    resetActions();
    const result = await publish.run();
    if (!result.ok) return rereadOnConflict(result.error);
    store(result.data);
    toast.success(t('announcements.publishedToast'));
  };
  const onSchedule = async () => {
    resetActions();
    const instant = fromLocalInput(publishAt);
    // Data passada publicaria na hora (spec 025, "Estados"): agendar pede uma data futura.
    if (!instant || Date.parse(instant) <= Date.now()) {
      setScheduleError(t('announcements.errors.scheduleFuture'));
      return;
    }
    const result = await publish.run({ publishAt: instant });
    if (!result.ok) return rereadOnConflict(result.error);
    store(result.data);
    toast.success(
      t(
        result.data.status === 'scheduled'
          ? 'announcements.scheduledToast'
          : 'announcements.publishedToast',
      ),
    );
  };
  const onUnschedule = async () => {
    resetActions();
    const result = await unschedule.run();
    if (!result.ok) return rereadOnConflict(result.error);
    store(result.data);
    toast.success(t('announcements.unscheduledToast'));
  };
  const onArchive = async () => {
    resetActions();
    const result = await archive.run();
    setConfirming(null);
    if (!result.ok) return rereadOnConflict(result.error);
    store(result.data);
    toast.success(t('announcements.archivedToast'));
  };
  const onDelete = async () => {
    resetActions();
    const result = await remove.run();
    setConfirming(null);
    if (!result.ok) return;
    cache.removeQueries({ queryKey: announcementsKeys.detail(id) });
    void cache.invalidateQueries({ queryKey: announcementsKeys.lists });
    toast.success(t('announcements.deleted'));
    void navigate(ANNOUNCEMENTS_PATH);
  };

  const toggleProduct = (option: string, checked: boolean) =>
    set(
      'products',
      checked
        ? [...new Set([...form.products, option])]
        : form.products.filter((item) => item !== option),
    );

  const locked = archived || saving;
  const coverError =
    fieldError('cover') ??
    (upload.error
      ? (announcementErrorText(t, upload.error) ?? describe(upload.error).text)
      : undefined);
  // O instrutor só vê o público que pode usar; uma novidade gravada com outro mantém a opção.
  const audiences = AUDIENCES.filter(
    (audience) => !instructor || audience === 'product' || audience === form.audience,
  );
  const canPublish = status === 'draft' || status === 'scheduled';
  const statusText = !announcement
    ? t('announcements.editor.createSubtitle')
    : status === 'scheduled'
      ? t('announcements.when.scheduled', { date: formatDateTime(announcement.publishAt) })
      : status === 'published'
        ? t('announcements.when.published', { date: formatDateTime(announcement.publishedAt) })
        : status === 'archived'
          ? t('announcements.when.archived', { date: formatDateTime(announcement.archivedAt) })
          : t('announcements.status.draft');

  return (
    <div className="flex flex-col gap-4">
      <TextLink href={ANNOUNCEMENTS_PATH}>{t('announcements.editor.back')}</TextLink>
      <AdminPageHeader
        title={announcement ? announcement.title : t('announcements.create')}
        subtitle={statusText}
      />
      {archived ? <Alert tone="warning">{t('announcements.editor.archivedNotice')}</Alert> : null}
      {generalError ? <Alert tone="error">{generalError}</Alert> : null}
      {actionError ? (
        <Alert tone="error">
          {announcementErrorText(t, actionError) ?? describe(actionError).text}
        </Alert>
      ) : null}
      <AdminCard pad>
        <form
          className="flex max-w-3xl flex-col gap-4"
          noValidate
          aria-label={t('announcements.editor.formLabel')}
          onSubmit={(submitted) => void submit(submitted)}
        >
          <AdminField
            label={t('announcements.fields.title')}
            hint={t('announcements.fields.titleHint', {
              min: ANNOUNCEMENT_TITLE_MIN,
              max: ANNOUNCEMENT_TITLE_MAX,
            })}
            value={form.title}
            onChange={(value: string) => set('title', value)}
            maxLength={ANNOUNCEMENT_TITLE_MAX}
            autoComplete="off"
            disabled={locked}
            error={fieldError('title')}
          />
          <MarkdownEditor
            value={form.body}
            onChange={(value) => set('body', value)}
            maxLength={ANNOUNCEMENT_BODY_MAX}
            rows={10}
            disabled={locked}
            newTabLabel={t('common.newTab')}
            missingAltLabel={t('announcements.editor.missingAlt')}
            labels={{
              label: t('announcements.fields.body'),
              hint: t('announcements.fields.bodyHint'),
              showPreview: t('announcements.editor.showPreview'),
              hidePreview: t('announcements.editor.hidePreview'),
              previewRegion: t('announcements.editor.previewRegion'),
              emptyPreview: t('announcements.editor.emptyPreview'),
              counter: (used, max) => t('announcements.editor.counter', { used, max }),
              error: fieldError('body'),
            }}
          />
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex flex-col gap-1">
              {t('announcements.fields.audience')}
              <select
                value={form.audience}
                disabled={locked}
                onChange={(changed) => set('audience', changed.target.value as Audience)}
              >
                {audiences.map((audience) => (
                  <option key={audience} value={audience}>
                    {t(`announcements.audience.${audience}`)}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-ink-2">
              {instructor
                ? t('announcements.audienceHint.instructor')
                : t(`announcements.audienceHint.${form.audience}`)}
            </span>
          </div>
          {form.audience === 'product' ? (
            <div className="flex flex-col gap-3">
              {PRODUCT_TYPES.map((type) => {
                const group = productOptions.filter((option) => option.productType === type);
                if (group.length === 0) return null;
                return (
                  <fieldset key={type} className="flex flex-col gap-2 border-0 p-0">
                    <legend className="minui-adm-field__label">
                      {t(`announcements.productTypes.${type}`)}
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
                <span className="text-sm text-ink-2">{t('announcements.fields.noProducts')}</span>
              ) : null}
              {fieldError('products') ? (
                <p role="alert" className="m-0 text-sm">
                  {fieldError('products')}
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <AdminField
              label={t('announcements.fields.linkUrl')}
              hint={t('announcements.fields.linkUrlHint')}
              value={form.linkUrl}
              onChange={(value: string) => set('linkUrl', value)}
              maxLength={ANNOUNCEMENT_LINK_MAX}
              autoComplete="off"
              spellCheck={false}
              disabled={locked}
              error={fieldError('link')}
            />
            <AdminField
              label={t('announcements.fields.linkLabel')}
              hint={t('announcements.fields.linkLabelHint')}
              value={form.linkLabel}
              onChange={(value: string) => set('linkLabel', value)}
              maxLength={ANNOUNCEMENT_LINK_LABEL_MAX}
              autoComplete="off"
              disabled={locked}
            />
          </div>
          <ImagePicker
            key={pickerKey}
            shape="wide"
            label={t('announcements.cover.label')}
            chooseLabel={t('announcements.cover.choose')}
            changeLabel={t('announcements.cover.change')}
            removeLabel={t('announcements.cover.remove')}
            limitHint={t('announcements.cover.hint')}
            errors={{
              tooLarge: t('announcements.errors.coverTooLarge'),
              wrongType: t('announcements.errors.coverType'),
            }}
            previewAlt={t('announcements.cover.alt')}
            currentUrl={form.coverImageId ? announcementCoverUrl(form.coverImageId) : null}
            placeholder={t('announcements.cover.none')}
            busy={upload.busy}
            disabled={locked}
            error={coverError}
            onChange={(file) => {
              if (file) void pickCover(file);
            }}
            onRemove={form.coverImageId && !locked ? removeCover : undefined}
          />
          <div className="flex flex-col gap-2">
            {instructor && !form.pinned ? null : (
              <div className="flex flex-col gap-1">
                <AdminCheckbox
                  checked={form.pinned}
                  disabled={locked}
                  onChange={(checked: boolean) => set('pinned', checked)}
                >
                  {t('announcements.fields.pinned', { max: ANNOUNCEMENT_PINNED_MAX })}
                </AdminCheckbox>
                {fieldError('pinned') ? (
                  <p role="alert" className="m-0 text-sm">
                    {fieldError('pinned')}
                  </p>
                ) : null}
              </div>
            )}
            <AdminCheckbox
              checked={form.notify}
              disabled={locked}
              onChange={(checked: boolean) => set('notify', checked)}
            >
              {t('announcements.fields.notify')}
            </AdminCheckbox>
            {status === 'published' ? (
              <div className="flex flex-col gap-1">
                <AdminCheckbox
                  checked={form.notifyAgain}
                  disabled={locked}
                  onChange={(checked: boolean) => set('notifyAgain', checked)}
                >
                  {t('announcements.fields.notifyAgain')}
                </AdminCheckbox>
                <span className="text-sm text-ink-2">
                  {t('announcements.fields.notifyAgainHint')}
                </span>
              </div>
            ) : null}
          </div>
          {archived ? null : (
            <div>
              <AdminButton
                type="submit"
                variant="primary"
                disabled={saving || upload.busy || (announcement !== null && !dirty)}
              >
                {saving
                  ? t('common.saving')
                  : t(announcement ? 'common.save' : 'announcements.editor.create')}
              </AdminButton>
            </div>
          )}
        </form>
      </AdminCard>
      {announcement ? (
        <AdminCard pad>
          <section
            className="flex max-w-3xl flex-col gap-3"
            aria-label={t('announcements.publication.title')}
          >
            <h2>{t('announcements.publication.title')}</h2>
            <p className="m-0 text-sm text-ink-2">
              {t(`announcements.publication.text.${status}`)}
            </p>
            {canPublish && dirty ? (
              <p className="m-0 text-sm">{t('announcements.publication.saveFirst')}</p>
            ) : null}
            {canPublish ? (
              <>
                <div className="flex flex-wrap items-end gap-3">
                  <AdminField
                    type="datetime-local"
                    label={t('announcements.publication.publishAt')}
                    hint={t('announcements.publication.publishAtHint')}
                    value={publishAt}
                    onChange={(value: string) => setPublishAt(value)}
                    disabled={acting}
                    error={scheduleError}
                  />
                  <AdminButton disabled={acting || dirty} onClick={() => void onSchedule()}>
                    {t(
                      status === 'scheduled'
                        ? 'announcements.publication.reschedule'
                        : 'announcements.publication.schedule',
                    )}
                  </AdminButton>
                </div>
                <div className="flex flex-wrap gap-2">
                  <AdminButton
                    variant="primary"
                    disabled={acting || dirty}
                    onClick={() => void onPublishNow()}
                  >
                    {t('announcements.publication.publishNow')}
                  </AdminButton>
                  {status === 'scheduled' ? (
                    <AdminButton disabled={acting} onClick={() => void onUnschedule()}>
                      {t('announcements.publication.unschedule')}
                    </AdminButton>
                  ) : null}
                </div>
              </>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {status === 'published' ? (
                <AdminButton disabled={acting} onClick={() => setConfirming('archive')}>
                  {t('announcements.publication.archive')}
                </AdminButton>
              ) : null}
              <AdminButton disabled={acting} onClick={() => setConfirming('delete')}>
                {t('announcements.publication.delete')}
              </AdminButton>
            </div>
          </section>
          <ConfirmDialog
            open={confirming === 'archive'}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onArchive()}
            title={t('announcements.publication.archiveTitle')}
            itemName={announcement.title}
            message={t('announcements.publication.archiveMessage')}
            confirmLabel={t('announcements.publication.archive')}
            cancelLabel={t('common.cancel')}
            busy={archive.busy}
            busyLabel={t('announcements.publication.archiving')}
          />
          <ConfirmDialog
            open={confirming === 'delete'}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onDelete()}
            title={t('announcements.publication.deleteTitle')}
            itemName={announcement.title}
            message={t('announcements.publication.deleteMessage')}
            confirmLabel={t('announcements.publication.delete')}
            cancelLabel={t('common.cancel')}
            busy={remove.busy}
            busyLabel={t('announcements.publication.deleting')}
          />
        </AdminCard>
      ) : null}
    </div>
  );
}
