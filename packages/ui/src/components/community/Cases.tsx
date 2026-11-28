import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Eye, GripVertical, Heart, MessageSquare, Star, X } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import '../../styles/tokens.css';
import '../admin/admin.css';
import '../flow/flow.css';
import './social.css';
import type { Loose } from '../../index';
import { AdminCheckbox as RawAdminCheckbox } from '../admin/AdminControls.jsx';
import {
  AdminAvatar as RawAdminAvatar,
  AdminStatus as RawAdminStatus,
  AdminTag as RawAdminTag,
} from '../admin/AdminData.jsx';
import type { SortableListLabels } from '../catalog/SortableList';
import { type LinkComponent, useLinkComponent } from '../link/link';

/*
 * Cases (spec 022): cartão da vitrine, galeria com miniaturas, editor da galeria com
 * ordenação por arrastar, seletor de etiquetas com sugestão nova e campo de consentimento.
 *
 * Nenhuma regra mora aqui: limites (8 imagens, 10 ferramentas, 3 categorias) chegam por
 * props com o padrão da spec, e quem publica, oculta ou aprova etiqueta é a API. A galeria
 * devolve a ordem inteira (o site grava com `PUT /cases/{id}/images`); a primeira imagem é
 * a capa. Os textos vêm todos por `labels`.
 */

const AdminCheckbox = RawAdminCheckbox as Loose<typeof RawAdminCheckbox>;
const AdminAvatar = RawAdminAvatar as Loose<typeof RawAdminAvatar>;
const AdminStatus = RawAdminStatus as Loose<typeof RawAdminStatus>;
const AdminTag = RawAdminTag as Loose<typeof RawAdminTag>;

const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

/** Limites da spec 022 ("Campos"). */
export const CASE_IMAGES_MAX = 8;
export const CASE_TOOLS_MAX = 10;
export const CASE_CATEGORIES_MAX = 3;

export const CASE_STAGES = ['first_project', 'building', 'running'] as const;
export type CaseStage = (typeof CASE_STAGES)[number];
export type CaseStatus = 'draft' | 'published' | 'hidden';

const CASE_STATUS_TONES: Record<CaseStatus, 'gray' | 'green' | 'red'> = {
  draft: 'gray',
  published: 'green',
  hidden: 'red',
};

export interface CaseAuthor {
  name: string;
  avatarUrl?: string | null | undefined;
  /** Endereço do perfil; visitantes não o recebem (spec 022, "Visão do visitante"). */
  href?: string | undefined;
}

export interface CaseCardData {
  id: string;
  title: string;
  summary?: string | null | undefined;
  /** Endereço público do case (`/cases/:slug`) ou o do editor, em "Meus cases". */
  href: string;
  /** A primeira imagem da galeria. */
  coverUrl?: string | null | undefined;
  author?: CaseAuthor | undefined;
  categories?: readonly string[] | undefined;
  tools?: readonly string[] | undefined;
  stage?: CaseStage | null | undefined;
  /** Só em "Meus cases" e no admin; na vitrine todo case é publicado. */
  status?: CaseStatus | undefined;
  featured?: boolean | undefined;
  likes?: number | undefined;
  comments?: number | undefined;
  views?: number | undefined;
}

export interface CaseCardLabels {
  stages: Record<CaseStage, string>;
  statuses: Record<CaseStatus, string>;
  /** Ex.: "Destaque". */
  featured: string;
  /** Ex.: (12) => "12 curtidas". */
  likes: (count: number) => string;
  comments: (count: number) => string;
  views: (count: number) => string;
  /** Ex.: (name) => "por Ana". */
  author: (name: string) => string;
}

export interface CaseShowcaseCardProps {
  item: CaseCardData;
  labels: CaseCardLabels;
  /** Ações do cartão (curtir, salvar, editar), montadas pelo site. */
  actions?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

const formatCount = (count: number): string => (count > 9999 ? '9999+' : String(count));

/** Cartão de case da vitrine: capa, título, resumo, autor, etiquetas e contadores. */
export function CaseShowcaseCard({
  item,
  labels,
  actions,
  headingLevel = 3,
  linkComponent,
  className,
}: CaseShowcaseCardProps) {
  const Link = useLinkComponent(linkComponent);
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const counters: [key: 'likes' | 'comments' | 'views', icon: ReactNode][] = [
    ['likes', <Heart key="likes" aria-hidden="true" size={13} />],
    ['comments', <MessageSquare key="comments" aria-hidden="true" size={13} />],
    ['views', <Eye key="views" aria-hidden="true" size={13} />],
  ];
  return (
    <article
      className={cx('minui-case', className)}
      data-status={item.status}
      data-featured={item.featured ? 'true' : undefined}
    >
      <div className="minui-case__cover" data-empty={item.coverUrl ? undefined : 'true'}>
        {/* a capa repete o título, que vem logo abaixo: decorativa para o leitor de tela */}
        {item.coverUrl ? <img src={item.coverUrl} alt="" loading="lazy" /> : null}
        {item.featured ? (
          <span className="minui-case__featured">
            <Star aria-hidden="true" size={12} /> {labels.featured}
          </span>
        ) : null}
      </div>
      <div className="minui-case__body">
        <div className="minui-case__badges">
          {item.status ? (
            <AdminStatus dot tone={CASE_STATUS_TONES[item.status]}>
              {labels.statuses[item.status]}
            </AdminStatus>
          ) : null}
          {item.stage ? <AdminStatus tone="blue">{labels.stages[item.stage]}</AdminStatus> : null}
        </div>
        <Heading className="minui-case__title">
          <Link href={item.href} className="minui-case__link">
            {item.title}
          </Link>
        </Heading>
        {item.summary ? <p className="minui-case__summary">{item.summary}</p> : null}
        {item.categories?.length || item.tools?.length ? (
          <ul className="minui-case__tags">
            {[...(item.categories ?? []), ...(item.tools ?? [])].map((tag, index) => (
              <li
                // a mesma palavra pode ser categoria e ferramenta
                // biome-ignore lint/suspicious/noArrayIndexKey: lista estática, sem reordenação
                key={`${index}-${tag}`}
                data-kind={index < (item.categories?.length ?? 0) ? 'category' : 'tool'}
              >
                <AdminTag>{tag}</AdminTag>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="minui-case__foot">
          {item.author ? (
            <span className="minui-case__author">
              <span aria-hidden="true">
                <AdminAvatar
                  name={item.author.name}
                  src={item.author.avatarUrl ?? undefined}
                  size={20}
                />
              </span>
              {item.author.href ? (
                <Link href={item.author.href} className="minui-case__author-link">
                  {labels.author(item.author.name)}
                </Link>
              ) : (
                <span>{labels.author(item.author.name)}</span>
              )}
            </span>
          ) : null}
          <span className="minui-case__counters">
            {counters.map(([key, icon]) => {
              const count = item[key];
              return count == null ? null : (
                <span key={key} className="minui-case__counter">
                  {icon}
                  <span aria-hidden="true">{formatCount(count)}</span>
                  <span className="minui-sr-only">{labels[key](count)}</span>
                </span>
              );
            })}
          </span>
        </div>
        {actions ? <div className="minui-case__actions">{actions}</div> : null}
      </div>
    </article>
  );
}

export interface CaseImage {
  id: string;
  url: string;
  /** Texto alternativo; sem ele, vale `labels.image(posição, total)`. */
  alt?: string | null | undefined;
}

export interface CaseGalleryLabels {
  /** Nome da galeria (ex.: "Imagens do case"). */
  region: string;
  /** Texto alternativo padrão, ex.: (1, 4) => "Imagem 1 de 4". */
  image: (position: number, total: number) => string;
  /** Nome do botão da miniatura, ex.: (2, 4) => "Mostrar a imagem 2 de 4". */
  show: (position: number, total: number) => string;
}

export interface CaseGalleryProps {
  images: readonly CaseImage[];
  labels: CaseGalleryLabels;
  /** Imagem à mostra, controlada de fora; sem ela, o componente guarda a escolha. */
  selectedId?: string | undefined;
  onSelect?: ((id: string) => void) | undefined;
  className?: string | undefined;
}

/** Galeria do case: a imagem escolhida em tamanho grande e as miniaturas embaixo. */
export function CaseGallery({ images, labels, selectedId, onSelect, className }: CaseGalleryProps) {
  const [ownSelected, setOwnSelected] = useState<string | undefined>(undefined);
  if (images.length === 0) return null;
  const wanted = selectedId ?? ownSelected;
  const found = images.findIndex((image) => image.id === wanted);
  const index = Math.max(found, 0);
  const current = images[index];
  if (!current) return null;
  const total = images.length;
  const select = (id: string) => {
    if (selectedId === undefined) setOwnSelected(id);
    onSelect?.(id);
  };
  return (
    <section className={cx('minui-case-gallery', className)} aria-label={labels.region}>
      <div className="minui-case-gallery__stage">
        <img src={current.url} alt={current.alt || labels.image(index + 1, total)} />
      </div>
      {total > 1 ? (
        <ul className="minui-case-gallery__thumbs">
          {images.map((image, position) => (
            <li key={image.id}>
              <button
                type="button"
                className="minui-case-gallery__thumb"
                aria-label={labels.show(position + 1, total)}
                aria-current={position === index ? 'true' : undefined}
                onClick={() => select(image.id)}
              >
                <img src={image.url} alt="" loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export interface CaseGalleryEditorLabels
  extends Omit<SortableListLabels, 'handle' | 'pickedUp' | 'movedTo' | 'dropped' | 'cancelled'> {
  /** Nome da lista (ex.: "Imagens do case, na ordem de exibição"). */
  region: string;
  /** Nome de cada imagem, ex.: (2, 4) => "Imagem 2 de 4". */
  image: (position: number, total: number) => string;
  /** Marca da primeira imagem (ex.: "Capa"). */
  cover: string;
  /** Nome da alça, ex.: (2) => "Mover a imagem 2". */
  handle: (position: number) => string;
  /** Nome do botão de remover, ex.: (2) => "Remover a imagem 2". */
  remove: (position: number) => string;
  /** Anúncios do arrasto; `from` é a posição de onde a imagem saiu. */
  pickedUp: (position: number, total: number) => string;
  movedTo: (from: number, position: number, total: number) => string;
  dropped: (from: number, position: number, total: number) => string;
  cancelled: (position: number, total: number) => string;
  /** Contagem, ex.: (3, 8) => "3 de 8 imagens". */
  count: (used: number, max: number) => string;
}

export interface CaseGalleryEditorProps {
  images: readonly CaseImage[];
  /** A ordem nova, inteira, quando uma imagem muda de posição. */
  onReorder: (images: CaseImage[]) => void;
  onRemove?: ((id: string) => void) | undefined;
  labels: CaseGalleryEditorLabels;
  /** Máximo de imagens (padrão: 8, spec 022). */
  max?: number;
  /** Botão ou seletor de envio (ex.: um ImagePicker); some ao atingir o máximo. */
  addSlot?: ReactNode;
  disabled?: boolean;
  className?: string | undefined;
}

interface ThumbProps {
  image: CaseImage;
  position: number;
  total: number;
  labels: CaseGalleryEditorLabels;
  disabled: boolean;
  onRemove?: ((id: string) => void) | undefined;
}

function SortableThumb({ image, position, total, labels, disabled, onRemove }: ThumbProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: image.id,
    disabled,
    attributes: { roleDescription: labels.roleDescription },
  });
  // estilo pelo CSSOM (o React grava em element.style), permitido pela CSP style-src 'self'
  const style = { transform: CSS.Translate.toString(transform), transition };
  return (
    <li
      ref={setNodeRef}
      style={style}
      className="minui-case-edit__item"
      data-dragging={isDragging ? 'true' : undefined}
      data-sortable-id={image.id}
    >
      <img src={image.url} alt={image.alt || labels.image(position, total)} />
      {position === 1 ? <span className="minui-case-edit__cover">{labels.cover}</span> : null}
      <span className="minui-case-edit__tools">
        <button
          type="button"
          ref={setActivatorNodeRef}
          className="minui-case-edit__handle"
          {...attributes}
          {...listeners}
          aria-label={labels.handle(position)}
        >
          <GripVertical size={14} aria-hidden="true" />
        </button>
        {onRemove ? (
          <button
            type="button"
            className="minui-case-edit__remove"
            aria-label={labels.remove(position)}
            disabled={disabled}
            onClick={() => onRemove(image.id)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </li>
  );
}

/**
 * Editor da galeria: miniaturas que se reordenam por arrastar (mouse, toque e teclado:
 * espaço pega, setas movem, espaço solta, Esc cancela), com remoção e a capa marcada.
 */
export function CaseGalleryEditor({
  images,
  onReorder,
  onRemove,
  labels,
  max = CASE_IMAGES_MAX,
  addSlot,
  disabled = false,
  className,
}: CaseGalleryEditorProps) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = images.map((image) => image.id);
  const total = ids.length;
  const positionOf = (id: UniqueIdentifier | undefined, fallback: UniqueIdentifier): number => {
    const index = id === undefined ? -1 : ids.indexOf(String(id));
    return (index >= 0 ? index : ids.indexOf(String(fallback))) + 1;
  };

  // ao pegar, o item já está "sobre" a própria posição: só anuncia quando a posição muda
  const lastOver = useRef<UniqueIdentifier | null>(null);
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      lastOver.current = active.id;
      return labels.pickedUp(positionOf(active.id, active.id), total);
    },
    onDragOver: ({ active, over }) => {
      if (!over || over.id === lastOver.current) return undefined;
      lastOver.current = over.id;
      return labels.movedTo(
        positionOf(active.id, active.id),
        positionOf(over.id, active.id),
        total,
      );
    },
    onDragEnd: ({ active, over }) =>
      labels.dropped(positionOf(active.id, active.id), positionOf(over?.id, active.id), total),
    onDragCancel: ({ active }) => labels.cancelled(positionOf(active.id, active.id), total),
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove([...images], from, to));
  };

  return (
    <div className={cx('minui-case-edit', className)}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
        accessibility={{
          announcements,
          screenReaderInstructions: { draggable: labels.instructions },
        }}
      >
        <SortableContext items={ids} strategy={rectSortingStrategy} disabled={disabled}>
          <ol className="minui-case-edit__list" aria-label={labels.region}>
            {images.map((image, index) => (
              <SortableThumb
                key={image.id}
                image={image}
                position={index + 1}
                total={total}
                labels={labels}
                disabled={disabled}
                onRemove={onRemove}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <div className="minui-case-edit__foot">
        <span className="minui-case-edit__count">{labels.count(total, max)}</span>
        {total < max ? addSlot : null}
      </div>
    </div>
  );
}

export interface TagPickerLabels {
  /** Rótulo do campo (ex.: "Ferramentas"). */
  label: string;
  /** Nome da lista das escolhidas (ex.: "Ferramentas escolhidas"). */
  selected: string;
  /** Nome da lista de sugestões (ex.: "Ferramentas disponíveis"). */
  options: string;
  /** Nome do botão de retirar, ex.: (tag) => "Remover n8n". */
  remove: (tag: string) => string;
  /** Opção de sugerir uma etiqueta nova, ex.: (text) => "Sugerir “Zapier”". */
  suggest: (text: string) => string;
  /** Marca de etiqueta ainda não aprovada (ex.: "sugestão"). */
  suggested: string;
  /** Contagem, ex.: (3, 10) => "3 de 10". */
  count: (used: number, max: number) => string;
  /** Aviso ao atingir o máximo, ex.: (10) => "Limite de 10 ferramentas atingido." */
  limit: (max: number) => string;
  /** Sem sugestão para o texto digitado (ex.: "Nada encontrado"). */
  noOptions: string;
  hint?: ReactNode;
  error?: ReactNode;
  placeholder?: string | undefined;
}

export interface TagPickerProps {
  /** Etiquetas escolhidas, na ordem. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  /** Lista aprovada, gerida pelo admin. */
  options: readonly string[];
  labels: TagPickerLabels;
  /** Máximo de etiquetas (padrão: 10, o das ferramentas; categorias usam 3). */
  max?: number;
  /** Permite sugerir etiqueta fora da lista (ferramentas: sim; categorias: não). */
  allowNew?: boolean;
  /** Tamanho máximo de uma etiqueta nova. */
  maxTagLength?: number;
  disabled?: boolean;
  required?: boolean;
  className?: string | undefined;
}

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();

/** Arruma o texto digitado: sem espaços nas pontas nem espaços repetidos. */
export function normalizeTag(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Seletor de etiquetas: campo com sugestões da lista aprovada (padrão combobox do ARIA) e,
 * com `allowNew`, a opção de sugerir uma nova. Enter escolhe, Backspace no campo vazio
 * retira a última, Esc fecha a lista.
 */
export function TagPicker({
  value,
  onChange,
  options,
  labels,
  max = CASE_TOOLS_MAX,
  allowNew = false,
  maxTagLength = 40,
  disabled = false,
  required = false,
  className,
}: TagPickerProps) {
  const id = useId();
  const inputId = `${id}-input`;
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const countId = `${id}-count`;
  const errorId = `${id}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const full = value.length >= max;
  const chosen = new Set(value.map(fold));
  const approved = new Set(options.map(fold));
  const query = fold(text);
  const matches = options.filter(
    (option) => !chosen.has(fold(option)) && (query === '' || fold(option).includes(query)),
  );
  const fresh = normalizeTag(text).slice(0, maxTagLength);
  const canSuggest = allowNew && fresh !== '' && !approved.has(query) && !chosen.has(query);
  const items: { key: string; tag: string; fresh: boolean }[] = [
    ...matches.map((tag) => ({ key: `o-${tag}`, tag, fresh: false })),
    ...(canSuggest ? [{ key: 'new', tag: fresh, fresh: true }] : []),
  ];
  const showList = open && !full && !disabled;
  const active = Math.min(activeIndex, Math.max(0, items.length - 1));
  const optionId = (index: number) => `${id}-opt-${index}`;

  const add = (tag: string) => {
    if (full || chosen.has(fold(tag))) return;
    onChange([...value, tag]);
    setText('');
    setActiveIndex(0);
  };
  const remove = (tag: string) => {
    onChange(value.filter((item) => item !== tag));
    inputRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (items.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((active + step + items.length) % items.length);
    } else if (event.key === 'Enter') {
      // Enter nunca envia o formulário do case a partir deste campo
      event.preventDefault();
      const item = showList ? items[active] : undefined;
      if (item) add(item.tag);
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    } else if (event.key === 'Backspace' && text === '') {
      const last = value[value.length - 1];
      if (last !== undefined) onChange(value.slice(0, -1));
    }
  };
  const describedBy = [countId, labels.hint ? hintId : null, labels.error ? errorId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={cx('minui-tag-picker', className)}>
      <label className="minui-tag-picker__label" htmlFor={inputId}>
        {labels.label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      {value.length > 0 ? (
        <ul className="minui-tag-picker__chosen" aria-label={labels.selected}>
          {value.map((tag) => {
            const pending = !approved.has(fold(tag));
            return (
              <li
                key={tag}
                className="minui-tag-picker__chip"
                data-pending={pending ? 'true' : undefined}
              >
                <span>{tag}</span>
                {pending ? (
                  <span className="minui-tag-picker__pending">{labels.suggested}</span>
                ) : null}
                <button
                  type="button"
                  className="minui-tag-picker__remove"
                  aria-label={labels.remove(tag)}
                  disabled={disabled}
                  onClick={() => remove(tag)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="minui-tag-picker__field">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          className="minui-tag-picker__input"
          value={text}
          disabled={disabled || full}
          placeholder={labels.placeholder}
          autoComplete="off"
          aria-required={required ? true : undefined}
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && items.length > 0 ? optionId(active) : undefined}
          aria-invalid={labels.error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
            setActiveIndex(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {/* padrão combobox do ARIA: o foco fica no campo, que aponta a opção ativa por
            aria-activedescendant; as opções não recebem foco nem teclado próprios */}
        <div
          id={listId}
          role="listbox"
          aria-label={labels.options}
          className="minui-tag-picker__list"
          hidden={!showList}
        >
          {showList
            ? items.map((item, index) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: o teclado é tratado no campo (Enter escolhe a opção ativa)
                <div
                  key={item.key}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  tabIndex={-1}
                  className="minui-tag-picker__option"
                  data-new={item.fresh ? 'true' : undefined}
                  // o mousedown tiraria o foco do campo antes do clique
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => add(item.tag)}
                >
                  {item.fresh ? labels.suggest(item.tag) : item.tag}
                </div>
              ))
            : null}
        </div>
        {showList && items.length === 0 && text !== '' ? (
          <p className="minui-tag-picker__empty">{labels.noOptions}</p>
        ) : null}
      </div>
      <p id={countId} className="minui-tag-picker__count" aria-live="polite">
        {full ? labels.limit(max) : labels.count(value.length, max)}
      </p>
      {labels.hint ? (
        <p id={hintId} className="minui-tag-picker__hint">
          {labels.hint}
        </p>
      ) : null}
      {labels.error ? (
        <p id={errorId} className="minui-tag-picker__error" role="alert">
          {labels.error}
        </p>
      ) : null}
    </div>
  );
}

export interface ConsentFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Título do bloco (ex.: "Exibição pública"). */
  title: ReactNode;
  /** O texto de consentimento da instalação (spec 022, "Consentimento"). */
  text: ReactNode;
  /** Rótulo da caixa (ex.: "Li e concordo com a exibição pública do meu case"). */
  label: ReactNode;
  /** Erro, ex.: publicar sem marcar. */
  error?: ReactNode;
  disabled?: boolean;
  className?: string | undefined;
}

/** Campo de consentimento: o texto sempre à vista e a caixa que o aceita. */
export function ConsentField({
  checked,
  onChange,
  title,
  text,
  label,
  error,
  disabled = false,
  className,
}: ConsentFieldProps) {
  const id = useId();
  const textId = `${id}-text`;
  const errorId = `${id}-error`;
  return (
    <fieldset className={cx('minui-consent', className)} data-error={error ? 'true' : undefined}>
      <legend className="minui-consent__title">{title}</legend>
      <div id={textId} className="minui-consent__text">
        {text}
      </div>
      <AdminCheckbox
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        required
        aria-describedby={error ? `${textId} ${errorId}` : textId}
        aria-invalid={error ? true : undefined}
      >
        {label}
      </AdminCheckbox>
      {error ? (
        <p id={errorId} className="minui-consent__error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
