import {
  Award,
  BookOpen,
  Briefcase,
  CalendarCheck,
  Compass,
  Crown,
  Flag,
  Flame,
  Gem,
  GraduationCap,
  Heart,
  Leaf,
  Lightbulb,
  type LucideIcon,
  Medal,
  MessageCircle,
  Rocket,
  ShieldCheck,
  Sparkles,
  Sprout,
  Star,
  Target,
  ThumbsUp,
  TreePine,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import '../../styles/tokens.css';
import '../admin/admin.css';
import '../flow/flow.css';
import './social.css';
import type { Loose } from '../../index';
import { AdminAvatar as RawAdminAvatar, AdminEmpty as RawAdminEmpty } from '../admin/AdminData.jsx';
import { type LinkComponent, useLinkComponent } from '../link/link';

/*
 * Gamificação (spec 020): medalha, fileira de até 3 medalhas ao lado do nome, selo de
 * nível e ranking.
 *
 * O ícone da medalha é um nome de uma lista fechada e a cor é uma das cores nomeadas dos
 * tokens (spec 020, "Ícone e cor da medalha"). As duas listas são as do núcleo
 * (`packages/core/src/modules/gamification/badges.ts`, `BADGE_ICONS` e `BADGE_COLORS`),
 * replicadas aqui na mesma ordem: o núcleo valida (`422` fora da lista), este pacote
 * desenha, e mudar a lista exige mudar os dois lados (o teste do pacote guarda a cópia).
 * Nome desconhecido cai no ícone padrão e na cor neutra, em vez de quebrar a tela.
 */

const AdminAvatar = RawAdminAvatar as Loose<typeof RawAdminAvatar>;
const AdminEmpty = RawAdminEmpty as Loose<typeof RawAdminEmpty>;

const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

/** Lista fechada de ícones de medalha: a `BADGE_ICONS` do núcleo, na mesma ordem. */
export const BADGE_ICON_NAMES = [
  'award',
  'medal',
  'trophy',
  'star',
  'crown',
  'flame',
  'rocket',
  'zap',
  'target',
  'heart',
  'gem',
  'sparkles',
  'graduation-cap',
  'book-open',
  'lightbulb',
  'message-circle',
  'users',
  'thumbs-up',
  'shield-check',
  'calendar-check',
  'briefcase',
  'compass',
  'flag',
  'leaf',
  'sprout',
  'tree-pine',
] as const;

export type BadgeIconName = (typeof BADGE_ICON_NAMES)[number];

/** Ícone usado quando o nome não está na lista. */
export const BADGE_ICON_FALLBACK: BadgeIconName = 'award';

const BADGE_ICONS: Record<BadgeIconName, LucideIcon> = {
  award: Award,
  medal: Medal,
  trophy: Trophy,
  star: Star,
  crown: Crown,
  flame: Flame,
  rocket: Rocket,
  zap: Zap,
  target: Target,
  heart: Heart,
  gem: Gem,
  sparkles: Sparkles,
  'graduation-cap': GraduationCap,
  'book-open': BookOpen,
  lightbulb: Lightbulb,
  'message-circle': MessageCircle,
  users: Users,
  'thumbs-up': ThumbsUp,
  'shield-check': ShieldCheck,
  'calendar-check': CalendarCheck,
  briefcase: Briefcase,
  compass: Compass,
  flag: Flag,
  leaf: Leaf,
  sprout: Sprout,
  'tree-pine': TreePine,
};

/**
 * Cores de medalha: a `BADGE_COLORS` do núcleo. `accent` é a cor de destaque da escola
 * (`--minui-accent`); as demais são os acentos dos tokens (`--minui-blue`, `--minui-green`,
 * `--minui-mint`, `--minui-red`).
 */
export const BADGE_COLORS = ['accent', 'blue', 'green', 'mint', 'red'] as const;

export type BadgeColor = (typeof BADGE_COLORS)[number];

export function isBadgeIconName(value: unknown): value is BadgeIconName {
  return typeof value === 'string' && (BADGE_ICON_NAMES as readonly string[]).includes(value);
}

export function isBadgeColor(value: unknown): value is BadgeColor {
  return typeof value === 'string' && (BADGE_COLORS as readonly string[]).includes(value);
}

export interface BadgeIconProps {
  /** Nome da lista fechada; fora dela, o ícone padrão. */
  icon: string;
  size?: number;
  className?: string | undefined;
}

/** Só o desenho do ícone da medalha, decorativo (para o seletor de ícone do admin). */
export function BadgeIcon({ icon, size = 16, className }: BadgeIconProps) {
  const Icon = BADGE_ICONS[isBadgeIconName(icon) ? icon : BADGE_ICON_FALLBACK];
  return <Icon size={size} aria-hidden="true" className={className} />;
}

export interface BadgeData {
  id: string;
  name: string;
  description?: string | null | undefined;
  /** Nome da lista `BADGE_ICON_NAMES`. */
  icon: string;
  /** Nome da lista `BADGE_COLORS`. */
  color: string;
  /** Medalha desativada pelo admin (`active = false`): continua com quem já a tem. */
  disabled?: boolean | undefined;
}

export interface BadgeMedalProps {
  badge: BadgeData;
  /** `sm`: só o ícone (ao lado do nome); `md`: ícone e nome; `lg`: com a descrição. */
  size?: 'sm' | 'md' | 'lg';
  /** Texto lido depois do nome de uma medalha desativada (ex.: "desativada"). */
  disabledLabel?: string | undefined;
  /** Complemento (ex.: a data da concessão). */
  children?: ReactNode;
  className?: string | undefined;
}

/** Uma medalha: ícone da lista fechada na cor dos tokens, com o nome sempre acessível. */
export function BadgeMedal({
  badge,
  size = 'md',
  disabledLabel,
  children,
  className,
}: BadgeMedalProps) {
  // cor fora da lista: sem `data-color`, a medalha sai no tom neutro
  const color = isBadgeColor(badge.color) ? badge.color : undefined;
  const disabled = badge.disabled === true;
  const suffix = disabled && disabledLabel ? ` (${disabledLabel})` : '';
  return (
    <span
      className={cx('minui-medal', className)}
      data-size={size}
      data-color={color}
      data-disabled={disabled ? 'true' : undefined}
      title={size === 'sm' ? `${badge.name}${suffix}` : undefined}
    >
      <span className="minui-medal__icon">
        <BadgeIcon icon={badge.icon} size={size === 'lg' ? 22 : size === 'md' ? 16 : 12} />
      </span>
      <span className={size === 'sm' ? 'minui-sr-only' : 'minui-medal__text'}>
        <span className="minui-medal__name">
          {badge.name}
          {suffix}
        </span>
        {size === 'lg' && badge.description ? (
          <span className="minui-medal__description">{badge.description}</span>
        ) : null}
        {size !== 'sm' ? children : null}
      </span>
    </span>
  );
}

/** Quantas medalhas aparecem ao lado do nome (spec 020, "Medalhas"). */
export const FEATURED_BADGES_MAX = 3;

export interface BadgeRowProps {
  /** Medalhas em destaque; só as 3 primeiras aparecem. */
  badges: readonly BadgeData[];
  /** Nome do grupo (ex.: "Medalhas em destaque"). */
  label: string;
  disabledLabel?: string | undefined;
  className?: string | undefined;
}

/** Fileira de até 3 medalhas ao lado do nome, no fórum e no perfil. */
export function BadgeRow({ badges, label, disabledLabel, className }: BadgeRowProps) {
  const shown = badges.slice(0, FEATURED_BADGES_MAX);
  if (shown.length === 0) return null;
  return (
    <ul className={cx('minui-medal-row', className)} aria-label={label}>
      {shown.map((badge) => (
        <li key={badge.id}>
          <BadgeMedal badge={badge} size="sm" disabledLabel={disabledLabel} />
        </li>
      ))}
    </ul>
  );
}

export interface LevelBadgeProps {
  /** Posição do nível (1, 2, 3…). */
  position: number;
  /** Nome do nível (ex.: "Broto"). */
  name: string;
  /** Texto lido antes do número (ex.: (2, "Broto") => "Nível 2: Broto"). */
  label: (position: number, name: string) => string;
  /** Só o número, com o nome para o leitor de tela. */
  compact?: boolean;
  className?: string | undefined;
}

/** Selo de nível: o número e o nome do nível. */
export function LevelBadge({ position, name, label, compact = false, className }: LevelBadgeProps) {
  const text = label(position, name);
  return (
    <span className={cx('minui-level', className)} title={compact ? text : undefined}>
      <span className="minui-level__number" aria-hidden="true">
        {position}
      </span>
      <span className="minui-level__name" aria-hidden="true" hidden={compact}>
        {name}
      </span>
      <span className="minui-sr-only">{text}</span>
    </span>
  );
}

export interface RankingEntry {
  /** Posição no ranking, a partir de 1. */
  position: number;
  /** Identificador estável (o handle). */
  handle: string;
  name: string;
  avatarUrl?: string | null | undefined;
  points: number;
  level?: { position: number; name: string } | null | undefined;
  /** Endereço do perfil; sem ele, o nome é texto. */
  href?: string | undefined;
}

export interface RankingLabels {
  /** Nome da lista (ex.: "Ranking da semana"). */
  region: string;
  /** Ex.: (4) => "4º lugar". */
  position: (position: number) => string;
  /** Ex.: (320) => "320 pontos". */
  points: (points: number) => string;
  level: (position: number, name: string) => string;
  /** Marca da própria linha (ex.: "Você"). */
  you: string;
  /** Título do bloco com a própria posição fora da lista (ex.: "Sua posição"). */
  ownPosition: string;
  empty: string;
  emptyText?: string | undefined;
}

export interface RankingRowProps {
  entry: RankingEntry;
  labels: Pick<RankingLabels, 'position' | 'points' | 'level' | 'you'>;
  /** A linha é de quem está olhando: fica em destaque. */
  own?: boolean;
  /** Elemento da linha: `li` dentro do RankingList, `div` quando solta. */
  as?: 'li' | 'div';
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Linha do ranking: posição, foto, nome, nível e pontos. */
export function RankingRow({
  entry,
  labels,
  own = false,
  as: Tag = 'li',
  linkComponent,
  className,
}: RankingRowProps) {
  const Link = useLinkComponent(linkComponent);
  return (
    <Tag
      className={cx('minui-rank-row', className)}
      data-own={own ? 'true' : undefined}
      data-top={entry.position <= 3 ? String(entry.position) : undefined}
      aria-current={own ? 'true' : undefined}
    >
      <span className="minui-rank-row__position">
        <span aria-hidden="true">{entry.position}</span>
        <span className="minui-sr-only">{labels.position(entry.position)}</span>
      </span>
      <span className="minui-rank-row__avatar" aria-hidden="true">
        <AdminAvatar name={entry.name} src={entry.avatarUrl ?? undefined} size={32} />
      </span>
      <span className="minui-rank-row__who">
        {entry.href ? (
          <Link href={entry.href} className="minui-rank-row__name">
            {entry.name}
          </Link>
        ) : (
          <span className="minui-rank-row__name">{entry.name}</span>
        )}
        {own ? <span className="minui-rank-row__you">{labels.you}</span> : null}
        {entry.level ? (
          <LevelBadge
            position={entry.level.position}
            name={entry.level.name}
            label={labels.level}
          />
        ) : null}
      </span>
      <span className="minui-rank-row__points">{labels.points(entry.points)}</span>
    </Tag>
  );
}

export interface RankingListProps {
  /** As posições da página (até 100), já ordenadas. */
  entries: readonly RankingEntry[];
  /**
   * A posição de quem está olhando. Se estiver em `entries`, a linha é destacada ali; fora
   * das primeiras, aparece num bloco à parte, abaixo da lista (spec 020, "Ranking").
   */
  own?: RankingEntry | null | undefined;
  labels: RankingLabels;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Ranking semanal ou geral, com a própria posição sempre à vista. */
export function RankingList({ entries, own, labels, linkComponent, className }: RankingListProps) {
  const ownListed = own != null && entries.some((entry) => entry.handle === own.handle);
  return (
    <div className={cx('minui-ranking', className)}>
      {entries.length === 0 ? (
        <AdminEmpty title={labels.empty} text={labels.emptyText} />
      ) : (
        <ol className="minui-ranking__list" aria-label={labels.region}>
          {entries.map((entry) => (
            <RankingRow
              key={entry.handle}
              entry={entry}
              labels={labels}
              own={own != null && entry.handle === own.handle}
              linkComponent={linkComponent}
            />
          ))}
        </ol>
      )}
      {own && !ownListed ? (
        <section className="minui-ranking__own" aria-label={labels.ownPosition}>
          <p className="minui-ranking__own-title" aria-hidden="true">
            {labels.ownPosition}
          </p>
          <RankingRow entry={own} labels={labels} own as="div" linkComponent={linkComponent} />
        </section>
      ) : null}
    </div>
  );
}
