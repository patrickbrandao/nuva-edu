import { MapPin } from 'lucide-react';
import type { ReactNode } from 'react';
import '../../styles/tokens.css';
import '../admin/admin.css';
import '../flow/flow.css';
import './social.css';
import type { Loose } from '../../index';
import { AdminButton as RawAdminButton } from '../admin/AdminControls.jsx';
import {
  AdminAvatar as RawAdminAvatar,
  AdminEmpty as RawAdminEmpty,
  AdminStatus as RawAdminStatus,
} from '../admin/AdminData.jsx';
import { clampPercent, ProgressBar } from '../catalog/ProgressBar';
import { TextLink } from '../flow/flow';
import { type LinkComponent, useLinkComponent } from '../link/link';
import { toInstant } from './time';

/*
 * Perfil e diretório de membros (spec 019): presença, selo de papel, cartão de membro,
 * cabeçalho de perfil com capa 4:1 e quadro de completude.
 *
 * Nada aqui chama a API nem decide regra: quem pode receber mensagem, quem aparece e o
 * percentual de completude vêm prontos. A presença é a única conta feita no componente
 * ("online agora" até 2 minutos, "ativo há X" até 30 dias, depois nada), com o relógio
 * injetado por `now`, para a tela a renovar a cada 60 s sem nova resposta da API.
 */

const AdminButton = RawAdminButton as Loose<typeof RawAdminButton>;
const AdminAvatar = RawAdminAvatar as Loose<typeof RawAdminAvatar>;
const AdminEmpty = RawAdminEmpty as Loose<typeof RawAdminEmpty>;
const AdminStatus = RawAdminStatus as Loose<typeof RawAdminStatus>;

const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');

/** "Online agora": visto nos últimos 2 minutos (spec 019, "Presença"). */
export const PRESENCE_ONLINE_MS = 2 * 60 * 1000;
/** Acima de 30 dias sem atividade, nada é mostrado. */
export const PRESENCE_MAX_DAYS = 30;

export type PresenceUnit = 'minute' | 'hour' | 'day';

export type Presence = { state: 'online' } | { state: 'away'; value: number; unit: PresenceUnit };

/**
 * Presença a partir de `last_seen_at`. `null` quando não há o que mostrar: presença
 * oculta (a API não manda a data), data inválida ou mais de 30 dias.
 */
export function presenceOf(
  lastSeenAt: string | number | Date | null | undefined,
  now: string | number | Date,
): Presence | null {
  if (lastSeenAt == null) return null;
  const seen = toInstant(lastSeenAt);
  const current = toInstant(now);
  if (Number.isNaN(seen) || Number.isNaN(current)) return null;
  const diff = current - seen;
  if (diff < PRESENCE_ONLINE_MS) return { state: 'online' };
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return { state: 'away', value: minutes, unit: 'minute' };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { state: 'away', value: hours, unit: 'hour' };
  const days = Math.floor(hours / 24);
  if (days > PRESENCE_MAX_DAYS) return null;
  return { state: 'away', value: days, unit: 'day' };
}

export interface PresenceLabels {
  /** Ex.: "Online agora". */
  online: string;
  /** Ex.: (3, 'hour') => "Ativo há 3 horas". */
  away: (value: number, unit: PresenceUnit) => string;
}

export interface PresenceIndicatorProps {
  /** `last_seen_at` da API; nulo quando a pessoa oculta a presença. */
  lastSeenAt: string | number | Date | null | undefined;
  /** Relógio injetado (a hora corrigida pela API, renovada pela tela). */
  now: string | number | Date;
  labels: PresenceLabels;
  /** Só o ponto; o texto continua disponível ao leitor de tela. */
  compact?: boolean;
  className?: string | undefined;
}

/** "Online agora" ou "ativo há X"; não desenha nada sem presença. */
export function PresenceIndicator({
  lastSeenAt,
  now,
  labels,
  compact = false,
  className,
}: PresenceIndicatorProps) {
  const presence = presenceOf(lastSeenAt, now);
  if (!presence) return null;
  const text =
    presence.state === 'online' ? labels.online : labels.away(presence.value, presence.unit);
  return (
    <span className={cx('minui-presence', className)} data-state={presence.state}>
      <span className="minui-presence__dot" aria-hidden="true" />
      <span className={compact ? 'minui-sr-only' : 'minui-presence__text'}>{text}</span>
    </span>
  );
}

/** Selo de papel do perfil: `manager` e `admin` chegam como `staff` ("Equipe"). */
export type MemberRole = 'student' | 'instructor' | 'staff';

export type MemberRoleLabels = Record<MemberRole, string>;

const ROLE_TONES: Record<MemberRole, 'gray' | 'blue' | 'violet'> = {
  student: 'gray',
  instructor: 'blue',
  staff: 'violet',
};

export interface RoleBadgeProps {
  role: MemberRole;
  labels: MemberRoleLabels;
  className?: string | undefined;
}

/** Selo "Aluno", "Instrutor" ou "Equipe". */
export function RoleBadge({ role, labels, className }: RoleBadgeProps) {
  return (
    <AdminStatus tone={ROLE_TONES[role]} className={cx('minui-role-badge', className)}>
      {labels[role]}
    </AdminStatus>
  );
}

export interface MemberCardData {
  handle: string;
  name: string;
  avatarUrl?: string | null | undefined;
  role: MemberRole;
  /** Título do perfil (ex.: "Desenvolvedora de automações"). */
  headline?: string | null | undefined;
  city?: string | null | undefined;
  /** Pontos mostrados no cartão (no diretório, os da semana ou o total). */
  points?: number | null | undefined;
  lastSeenAt?: string | null | undefined;
  /** "Disponível para conversar". */
  available?: boolean | undefined;
  /** Endereço do perfil. */
  href: string;
  /** A API permite iniciar conversa com esta pessoa (spec 021). */
  canMessage?: boolean | undefined;
}

export interface MemberCardLabels {
  roles: MemberRoleLabels;
  presence: PresenceLabels;
  /** Ex.: (120) => "120 pontos". */
  points: (points: number) => string;
  /** Ex.: "Ver perfil". */
  viewProfile: string;
  /** Nome acessível do botão de perfil, ex.: (name) => "Ver perfil de Ana". */
  viewProfileOf: (name: string) => string;
  /** Ex.: "Mensagem". */
  message: string;
  /** Ex.: (name) => "Enviar mensagem para Ana". */
  messageTo: (name: string) => string;
  /** Ex.: "Disponível para conversar". */
  available: string;
}

export interface MemberCardProps {
  member: MemberCardData;
  labels: MemberCardLabels;
  now: string | number | Date;
  /** `grid`: cartão em coluna; `list`: linha. */
  view?: 'grid' | 'list';
  /** Botão "Mensagem"; só aparece com `member.canMessage`. */
  onMessage?: ((member: MemberCardData) => void) | undefined;
  /** Nível, medalhas ou outro complemento ao lado do nome. */
  extra?: ReactNode;
  /** Nível do título do nome (padrão: 3). */
  headingLevel?: 2 | 3 | 4;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Cartão de membro do diretório. */
export function MemberCard({
  member,
  labels,
  now,
  view = 'grid',
  onMessage,
  extra,
  headingLevel = 3,
  linkComponent,
  className,
}: MemberCardProps) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  return (
    <article className={cx('minui-member', className)} data-view={view}>
      <span className="minui-member__avatar" aria-hidden="true">
        <AdminAvatar name={member.name} src={member.avatarUrl ?? undefined} size={56} />
      </span>
      <div className="minui-member__body">
        <div className="minui-member__name-row">
          <Heading className="minui-member__name">{member.name}</Heading>
          <RoleBadge role={member.role} labels={labels.roles} />
          {extra}
        </div>
        <p className="minui-member__handle">@{member.handle}</p>
        {member.headline ? <p className="minui-member__headline">{member.headline}</p> : null}
        <div className="minui-member__meta">
          {member.city ? (
            <span className="minui-member__city">
              <MapPin aria-hidden="true" size={12} />
              {member.city}
            </span>
          ) : null}
          {member.points != null ? (
            <span className="minui-member__points">{labels.points(member.points)}</span>
          ) : null}
          <PresenceIndicator lastSeenAt={member.lastSeenAt} now={now} labels={labels.presence} />
          {member.available ? (
            <AdminStatus dot tone="green">
              {labels.available}
            </AdminStatus>
          ) : null}
        </div>
      </div>
      <div className="minui-member__actions">
        {member.canMessage && onMessage ? (
          <AdminButton
            size="sm"
            aria-label={labels.messageTo(member.name)}
            onClick={() => onMessage(member)}
          >
            {labels.message}
          </AdminButton>
        ) : null}
        <AdminButton
          size="sm"
          href={member.href}
          linkComponent={linkComponent}
          aria-label={labels.viewProfileOf(member.name)}
        >
          {labels.viewProfile}
        </AdminButton>
      </div>
    </article>
  );
}

export interface MemberListProps {
  members: readonly MemberCardData[];
  labels: MemberCardLabels & {
    /** Nome da lista (ex.: "Membros"). */
    region: string;
    /** Estado vazio (ex.: "Nenhum membro encontrado"). */
    empty: string;
    emptyText?: string | undefined;
  };
  now: string | number | Date;
  view?: 'grid' | 'list';
  onMessage?: ((member: MemberCardData) => void) | undefined;
  /** Complemento de cada cartão (nível, medalhas). */
  renderExtra?: ((member: MemberCardData) => ReactNode) | undefined;
  headingLevel?: 2 | 3 | 4;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Diretório em grade ou em lista. */
export function MemberList({
  members,
  labels,
  now,
  view = 'grid',
  onMessage,
  renderExtra,
  headingLevel,
  linkComponent,
  className,
}: MemberListProps) {
  if (members.length === 0) {
    return (
      <div className={cx('minui-members', className)}>
        <AdminEmpty title={labels.empty} text={labels.emptyText} />
      </div>
    );
  }
  return (
    <ul className={cx('minui-members', className)} data-view={view} aria-label={labels.region}>
      {members.map((member) => (
        <li key={member.handle}>
          <MemberCard
            member={member}
            labels={labels}
            now={now}
            view={view}
            onMessage={onMessage}
            extra={renderExtra?.(member)}
            {...(headingLevel ? { headingLevel } : {})}
            linkComponent={linkComponent}
          />
        </li>
      ))}
    </ul>
  );
}

export interface ProfileHeaderData {
  handle: string;
  name: string;
  avatarUrl?: string | null | undefined;
  /** Capa 1600×400 (spec 029); sem ela, uma faixa neutra. */
  coverUrl?: string | null | undefined;
  role: MemberRole;
  headline?: string | null | undefined;
  city?: string | null | undefined;
  lastSeenAt?: string | null | undefined;
  available?: boolean | undefined;
  followers?: number | undefined;
  following?: number | undefined;
}

export interface ProfileHeaderLabels {
  roles: MemberRoleLabels;
  presence: PresenceLabels;
  /** Ex.: (12) => "12 seguidores". */
  followers: (count: number) => string;
  /** Ex.: (8) => "seguindo 8". */
  following: (count: number) => string;
  available: string;
}

export interface ProfileHeaderProps {
  profile: ProfileHeaderData;
  labels: ProfileHeaderLabels;
  now: string | number | Date;
  /** Endereços das listas; sem eles, as contagens são texto. */
  followersHref?: string | undefined;
  followingHref?: string | undefined;
  /** Selo de nível, ao lado do nome. */
  level?: ReactNode;
  /** Fileira de medalhas, ao lado do nome. */
  badges?: ReactNode;
  /** Botões: seguir, mensagem, editar, bloquear. */
  actions?: ReactNode;
  /** Nível do título do nome (padrão: 1, o título da página). */
  headingLevel?: 1 | 2 | 3;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Cabeçalho do perfil: capa 4:1, foto, nome, `@handle`, selo, título, cidade e contagens. */
export function ProfileHeader({
  profile,
  labels,
  now,
  followersHref,
  followingHref,
  level,
  badges,
  actions,
  headingLevel = 1,
  linkComponent,
  className,
}: ProfileHeaderProps) {
  const Heading = `h${headingLevel}` as 'h1' | 'h2' | 'h3';
  const count = (text: string, href: string | undefined) =>
    href ? (
      <TextLink href={href} quiet linkComponent={linkComponent}>
        {text}
      </TextLink>
    ) : (
      <span>{text}</span>
    );
  return (
    <header className={cx('minui-profile-head', className)}>
      <div className="minui-profile-head__cover" data-empty={profile.coverUrl ? undefined : 'true'}>
        {/* a capa é decorativa: o nome e o título vêm logo abaixo */}
        {profile.coverUrl ? <img src={profile.coverUrl} alt="" /> : null}
      </div>
      <div className="minui-profile-head__main">
        <span className="minui-profile-head__avatar" aria-hidden="true">
          <AdminAvatar name={profile.name} src={profile.avatarUrl ?? undefined} size={96} />
        </span>
        <div className="minui-profile-head__identity">
          <div className="minui-profile-head__name-row">
            <Heading className="minui-profile-head__name">{profile.name}</Heading>
            <RoleBadge role={profile.role} labels={labels.roles} />
            {level}
            {badges}
          </div>
          <p className="minui-profile-head__handle">@{profile.handle}</p>
          {profile.headline ? (
            <p className="minui-profile-head__headline">{profile.headline}</p>
          ) : null}
          <div className="minui-profile-head__meta">
            {profile.city ? (
              <span className="minui-member__city">
                <MapPin aria-hidden="true" size={12} />
                {profile.city}
              </span>
            ) : null}
            <PresenceIndicator lastSeenAt={profile.lastSeenAt} now={now} labels={labels.presence} />
            {profile.available ? (
              <AdminStatus dot tone="green">
                {labels.available}
              </AdminStatus>
            ) : null}
            {profile.followers != null
              ? count(labels.followers(profile.followers), followersHref)
              : null}
            {profile.following != null
              ? count(labels.following(profile.following), followingHref)
              : null}
          </div>
        </div>
        {actions ? <div className="minui-profile-head__actions">{actions}</div> : null}
      </div>
    </header>
  );
}

export interface ProfileCompletenessLabels {
  /** Ex.: "Complete seu perfil". */
  title: string;
  /** Nome da barra para o leitor de tela (ex.: "Completude do perfil"). */
  progress: string;
  /** Ex.: (70) => "70% completo". */
  percent: (percent: number) => string;
  /** Ex.: "Próximo passo". */
  nextStep: string;
  /** Texto com 100% (ex.: "Seu perfil está completo."). */
  complete: string;
}

export interface ProfileNextStep {
  /** O que falta (ex.: "Adicione um título"). */
  label: string;
  /** Para onde o passo leva; com `onSelect`, vira botão. */
  href?: string | undefined;
  onSelect?: (() => void) | undefined;
}

export interface ProfileCompletenessProps {
  /** Percentual de 0 a 100, calculado pela API (spec 019, "Completude"). */
  percent: number;
  /** Próximo passo sugerido; ignorado com 100%. */
  nextStep?: ProfileNextStep | null | undefined;
  labels: ProfileCompletenessLabels;
  headingLevel?: 2 | 3 | 4;
  linkComponent?: LinkComponent | undefined;
  className?: string | undefined;
}

/** Quadro de completude, só para o dono do perfil: percentual e próximo passo. */
export function ProfileCompleteness({
  percent,
  nextStep,
  labels,
  headingLevel = 2,
  linkComponent,
  className,
}: ProfileCompletenessProps) {
  const Link = useLinkComponent(linkComponent);
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  const value = clampPercent(percent);
  const done = value >= 100;
  const text = labels.percent(value);
  return (
    <section
      className={cx('minui-completeness', className)}
      data-complete={done ? 'true' : undefined}
    >
      <Heading className="minui-completeness__title">{labels.title}</Heading>
      <ProgressBar value={value} label={labels.progress} valueText={text} caption={text} />
      {done ? (
        <p className="minui-completeness__step">{labels.complete}</p>
      ) : nextStep ? (
        <p className="minui-completeness__step">
          <span className="minui-completeness__step-label">{labels.nextStep}</span>{' '}
          {nextStep.onSelect ? (
            <button
              type="button"
              className="minui-completeness__step-action"
              onClick={nextStep.onSelect}
            >
              {nextStep.label}
            </button>
          ) : nextStep.href ? (
            <Link href={nextStep.href} className="minui-completeness__step-action">
              {nextStep.label}
            </Link>
          ) : (
            <span>{nextStep.label}</span>
          )}
        </p>
      ) : null}
    </section>
  );
}
