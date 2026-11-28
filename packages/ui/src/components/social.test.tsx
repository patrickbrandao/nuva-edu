import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdminScope,
  BADGE_COLORS,
  BADGE_ICON_NAMES,
  type BadgeData,
  BadgeMedal,
  BadgeRow,
  type CaseCardLabels,
  CaseGallery,
  CaseGalleryEditor,
  type CaseGalleryEditorLabels,
  type CaseImage,
  CaseShowcaseCard,
  ConsentField,
  ConversationList,
  type ConversationListLabels,
  countMessageCharacters,
  isBadgeColor,
  isBadgeIconName,
  LevelBadge,
  MESSAGE_MAX_LENGTH,
  type MemberCardData,
  type MemberCardLabels,
  MemberList,
  MessageBubble,
  type MessageBubbleLabels,
  MessageComposer,
  type MessageComposerLabels,
  MessageThread,
  PresenceIndicator,
  type PresenceLabels,
  ProfileCompleteness,
  ProfileHeader,
  presenceOf,
  type RankingEntry,
  type RankingLabels,
  RankingList,
  splitMessageText,
  TagPicker,
  type TagPickerLabels,
} from '../index';
import { expectNoAxeViolations } from '../test/axe';

/*
 * Componentes da Fase 6 (specs 019 a 022): renderização, rótulos, foco, teclado na
 * ordenação da galeria e texto perigoso nas mensagens. O axe confere cada montagem.
 */

const NOW = '2026-11-28T12:00:00Z';

const wrap = (node: React.ReactNode) =>
  render(
    <AdminScope>
      <h1 className="minui-sr-only">Comunidade</h1>
      <h2 className="minui-sr-only">Exemplo</h2>
      {node}
    </AdminScope>,
  );

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const presenceLabels: PresenceLabels = {
  online: 'Online agora',
  away: (value, unit) =>
    `Ativo há ${value} ${{ minute: 'min', hour: 'h', day: value === 1 ? 'dia' : 'dias' }[unit]}`,
};

const roles = { student: 'Aluno', instructor: 'Instrutor', staff: 'Equipe' };

describe('presença', () => {
  it('é online até 2 minutos, depois minutos, horas e dias, e some após 30 dias', () => {
    expect(presenceOf('2026-11-28T11:58:01Z', NOW)).toEqual({ state: 'online' });
    expect(presenceOf('2026-11-28T11:58:00Z', NOW)).toEqual({
      state: 'away',
      value: 2,
      unit: 'minute',
    });
    expect(presenceOf('2026-11-28T09:30:00Z', NOW)).toEqual({
      state: 'away',
      value: 2,
      unit: 'hour',
    });
    expect(presenceOf('2026-10-29T12:00:00Z', NOW)).toEqual({
      state: 'away',
      value: 30,
      unit: 'day',
    });
    expect(presenceOf('2026-10-28T11:00:00Z', NOW)).toBeNull();
    expect(presenceOf(null, NOW)).toBeNull();
    expect(presenceOf('não é data', NOW)).toBeNull();
    // relógio do navegador atrasado em relação ao servidor
    expect(presenceOf('2026-11-28T12:00:30Z', NOW)).toEqual({ state: 'online' });
  });

  it('mostra o texto, ou só o ponto com o texto para o leitor de tela', async () => {
    const { container } = wrap(
      <>
        <PresenceIndicator lastSeenAt="2026-11-28T11:59:30Z" now={NOW} labels={presenceLabels} />
        <PresenceIndicator
          lastSeenAt="2026-11-25T12:00:00Z"
          now={NOW}
          labels={presenceLabels}
          compact
        />
        <PresenceIndicator lastSeenAt={null} now={NOW} labels={presenceLabels} />
      </>,
    );
    expect(
      screen.getByText('Online agora').closest('[data-state]')?.getAttribute('data-state'),
    ).toBe('online');
    expect(screen.getByText('Ativo há 3 dias').className).toBe('minui-sr-only');
    expect(container.querySelectorAll('.minui-presence')).toHaveLength(2);
    await expectNoAxeViolations(container);
  });
});

const memberLabels: MemberCardLabels & { region: string; empty: string } = {
  roles,
  presence: presenceLabels,
  points: (points) => `${points} pontos`,
  viewProfile: 'Ver perfil',
  viewProfileOf: (name) => `Ver perfil de ${name}`,
  message: 'Mensagem',
  messageTo: (name) => `Enviar mensagem para ${name}`,
  available: 'Disponível para conversar',
  region: 'Membros',
  empty: 'Nenhum membro encontrado',
};

const members: MemberCardData[] = [
  {
    handle: 'ana-souza',
    name: 'Ana Souza',
    role: 'student',
    headline: 'Automação com n8n',
    city: 'Recife',
    points: 120,
    lastSeenAt: '2026-11-28T11:59:50Z',
    available: true,
    href: '/membros/ana-souza',
    canMessage: true,
  },
  {
    handle: 'bruno',
    name: 'Bruno Lima',
    role: 'staff',
    href: '/membros/bruno',
    canMessage: false,
  },
];

describe('MemberList e MemberCard', () => {
  it('mostra foto, nome, handle, selo, título, cidade, pontos, presença e ações', async () => {
    const onMessage = vi.fn();
    const { container } = wrap(
      <MemberList members={members} labels={memberLabels} now={NOW} onMessage={onMessage} />,
    );
    const list = screen.getByRole('list', { name: 'Membros' });
    const [ana, bruno] = within(list).getAllByRole('listitem');
    if (!ana || !bruno) throw new Error('cartões ausentes');
    expect(within(ana).getByRole('heading', { level: 3, name: 'Ana Souza' })).toBeTruthy();
    expect(within(ana).getByText('@ana-souza')).toBeTruthy();
    expect(within(ana).getByText('Aluno')).toBeTruthy();
    expect(within(ana).getByText('Automação com n8n')).toBeTruthy();
    expect(within(ana).getByText('Recife')).toBeTruthy();
    expect(within(ana).getByText('120 pontos')).toBeTruthy();
    expect(within(ana).getByText('Online agora')).toBeTruthy();
    expect(within(ana).getByText('Disponível para conversar')).toBeTruthy();
    expect(
      within(ana).getByRole('link', { name: 'Ver perfil de Ana Souza' }).getAttribute('href'),
    ).toBe('/membros/ana-souza');

    fireEvent.click(within(ana).getByRole('button', { name: 'Enviar mensagem para Ana Souza' }));
    expect(onMessage).toHaveBeenCalledWith(members[0]);

    // sem permissão de mensagem (spec 021), o botão não existe
    expect(within(bruno).getByText('Equipe')).toBeTruthy();
    expect(within(bruno).queryByRole('button')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('em lista, e vazio', async () => {
    const { container, rerender } = wrap(
      <MemberList members={members} labels={memberLabels} now={NOW} view="list" />,
    );
    expect(screen.getByRole('list', { name: 'Membros' }).getAttribute('data-view')).toBe('list');
    await expectNoAxeViolations(container);
    rerender(
      <AdminScope>
        <MemberList members={[]} labels={memberLabels} now={NOW} />
      </AdminScope>,
    );
    expect(screen.getByText('Nenhum membro encontrado')).toBeTruthy();
  });
});

const badges: BadgeData[] = [
  {
    id: 'b1',
    name: 'Mil pontos',
    description: 'Chegou a 1.000 pontos',
    icon: 'trophy',
    color: 'accent',
  },
  { id: 'b2', name: 'Solucionador', icon: 'lightbulb', color: 'green' },
  { id: 'b3', name: 'Sete dias seguidos', icon: 'flame', color: 'red', disabled: true },
  { id: 'b4', name: 'Autor de case', icon: 'rocket', color: 'blue' },
];

describe('ProfileHeader e ProfileCompleteness', () => {
  it('mostra capa, nome, handle, selo, contagens, nível, medalhas e ações', async () => {
    const { container } = wrap(
      <ProfileHeader
        profile={{
          handle: 'ana-souza',
          name: 'Ana Souza',
          coverUrl: '/img/capa.webp',
          role: 'instructor',
          headline: 'Automação com n8n',
          city: 'Recife',
          lastSeenAt: '2026-11-28T10:00:00Z',
          followers: 12,
          following: 8,
        }}
        labels={{
          roles,
          presence: presenceLabels,
          followers: (count) => `${count} seguidores`,
          following: (count) => `seguindo ${count}`,
          available: 'Disponível para conversar',
        }}
        now={NOW}
        followersHref="/membros/ana-souza/seguidores"
        level={<LevelBadge position={2} name="Broto" label={(p, n) => `Nível ${p}: ${n}`} />}
        badges={<BadgeRow badges={badges} label="Medalhas em destaque" />}
        actions={<button type="button">Seguir</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Ana Souza' })).toBeTruthy();
    expect(screen.getByText('@ana-souza')).toBeTruthy();
    expect(screen.getByText('Instrutor')).toBeTruthy();
    expect(screen.getByText('Ativo há 2 h')).toBeTruthy();
    expect(screen.getByRole('link', { name: '12 seguidores' }).getAttribute('href')).toBe(
      '/membros/ana-souza/seguidores',
    );
    expect(screen.getByText('seguindo 8').tagName).toBe('SPAN');
    expect(screen.getByText('Nível 2: Broto')).toBeTruthy();
    expect(container.querySelector('.minui-profile-head__cover img')?.getAttribute('alt')).toBe('');
    // só 3 medalhas ao lado do nome
    const row = screen.getByRole('list', { name: 'Medalhas em destaque' });
    expect(within(row).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Seguir' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('o quadro de completude mostra o percentual e o próximo passo', async () => {
    const onSelect = vi.fn();
    const labels = {
      title: 'Complete seu perfil',
      progress: 'Completude do perfil',
      percent: (percent: number) => `${percent}% completo`,
      nextStep: 'Próximo passo:',
      complete: 'Seu perfil está completo.',
    };
    const { container, rerender } = wrap(
      <ProfileCompleteness
        percent={70}
        nextStep={{ label: 'Adicione um título', onSelect }}
        labels={labels}
      />,
    );
    const bar = screen.getByRole('progressbar', { name: 'Completude do perfil' });
    expect(bar.getAttribute('aria-valuenow')).toBe('70');
    expect(bar.getAttribute('aria-valuetext')).toBe('70% completo');
    fireEvent.click(screen.getByRole('button', { name: 'Adicione um título' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    await expectNoAxeViolations(container);

    rerender(
      <AdminScope>
        <ProfileCompleteness
          percent={100}
          nextStep={{ label: 'Adicione um título', href: '/perfil' }}
          labels={labels}
        />
      </AdminScope>,
    );
    expect(screen.getByText('Seu perfil está completo.')).toBeTruthy();
    expect(screen.queryByText('Adicione um título')).toBeNull();
  });
});

describe('medalhas e nível', () => {
  it('as listas são cópia fiel das do núcleo (gamification/badges.ts)', () => {
    // BADGE_ICONS e BADGE_COLORS de packages/core/src/modules/gamification/badges.ts, na
    // mesma ordem: se o núcleo mudar a lista, mude aqui e em Gamification.tsx
    expect([...BADGE_ICON_NAMES]).toEqual([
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
    ]);
    expect([...BADGE_COLORS]).toEqual(['accent', 'blue', 'green', 'mint', 'red']);
    expect(isBadgeIconName('trophy')).toBe(true);
    expect(isBadgeIconName('skull')).toBe(false);
    expect(isBadgeColor('mint')).toBe(true);
    expect(isBadgeColor('#ff0000')).toBe(false);
  });

  it('cada ícone da lista desenha um svg', () => {
    const { container } = wrap(
      <div>
        {BADGE_ICON_NAMES.map((icon) => (
          <BadgeMedal key={icon} badge={{ id: icon, name: icon, icon, color: 'blue' }} />
        ))}
      </div>,
    );
    expect(container.querySelectorAll('.minui-medal svg')).toHaveLength(BADGE_ICON_NAMES.length);
  });

  it('mostra nome, descrição, cor dos tokens e o estado desativada', async () => {
    const { container } = wrap(
      <>
        <BadgeMedal badge={badges[0] as BadgeData} size="lg" />
        <BadgeMedal badge={badges[2] as BadgeData} disabledLabel="desativada" />
        <BadgeMedal badge={{ id: 'x', name: 'Antiga', icon: 'não-existe', color: 'magenta' }} />
      </>,
    );
    const first = screen.getByText('Mil pontos').closest('.minui-medal');
    expect(first?.getAttribute('data-color')).toBe('accent');
    expect(screen.getByText('Chegou a 1.000 pontos')).toBeTruthy();
    const off = screen.getByText('Sete dias seguidos (desativada)').closest('.minui-medal');
    expect(off?.getAttribute('data-disabled')).toBe('true');
    // ícone e cor fora da lista caem no padrão, sem quebrar
    const old = screen.getByText('Antiga').closest('.minui-medal');
    expect(old?.getAttribute('data-color')).toBeNull();
    expect(old?.querySelector('svg')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('a fileira sem medalhas não desenha nada', () => {
    const { container } = render(<BadgeRow badges={[]} label="Medalhas" />);
    expect(container.innerHTML).toBe('');
  });
});

const rankingLabels: RankingLabels = {
  region: 'Ranking da semana',
  position: (position) => `${position}º lugar`,
  points: (points) => `${points} pontos`,
  level: (position, name) => `Nível ${position}: ${name}`,
  you: 'Você',
  ownPosition: 'Sua posição',
  empty: 'Ninguém pontuou ainda',
};

const ranking: RankingEntry[] = [
  {
    position: 1,
    handle: 'ana',
    name: 'Ana',
    points: 320,
    level: { position: 3, name: 'Raiz' },
    href: '/membros/ana',
  },
  { position: 2, handle: 'bia', name: 'Bia', points: 300 },
];

describe('RankingList', () => {
  it('destaca a própria linha quando ela está na lista', async () => {
    const { container } = wrap(
      <RankingList entries={ranking} own={ranking[1]} labels={rankingLabels} />,
    );
    const rows = within(screen.getByRole('list', { name: 'Ranking da semana' })).getAllByRole(
      'listitem',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute('data-own')).toBeNull();
    expect(rows[1]?.getAttribute('data-own')).toBe('true');
    expect(rows[1]?.getAttribute('aria-current')).toBe('true');
    expect(within(rows[1] as HTMLElement).getByText('Você')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText('1º lugar')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText('320 pontos')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Ana' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Sua posição' })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('mostra a própria posição à parte quando está fora das primeiras', async () => {
    const { container } = wrap(
      <RankingList
        entries={ranking}
        own={{ position: 142, handle: 'caio', name: 'Caio', points: 12 }}
        labels={rankingLabels}
      />,
    );
    const own = screen.getByRole('region', { name: 'Sua posição' });
    expect(within(own).getByText('142º lugar')).toBeTruthy();
    expect(within(own).getByText('Caio')).toBeTruthy();
    expect(own.querySelector('.minui-rank-row')?.getAttribute('data-own')).toBe('true');
    await expectNoAxeViolations(container);
  });

  it('vazio', () => {
    wrap(<RankingList entries={[]} labels={rankingLabels} />);
    expect(screen.getByText('Ninguém pontuou ainda')).toBeTruthy();
  });
});

const bubbleLabels: MessageBubbleLabels = {
  time: (at) => at.slice(11, 16),
  sent: 'Enviada',
  read: 'Lida',
  deleted: 'Mensagem apagada',
  hidden: 'Mensagem ocultada pela moderação',
  you: 'Você',
  newTab: '(abre em nova aba)',
};

describe('texto da mensagem', () => {
  it('separa os endereços http(s) e deixa a pontuação de fora', () => {
    expect(splitMessageText('veja https://exemplo.com/a?b=1, depois (http://x.io/y).')).toEqual([
      { type: 'text', value: 'veja ' },
      { type: 'link', value: 'https://exemplo.com/a?b=1' },
      { type: 'text', value: ', depois (' },
      { type: 'link', value: 'http://x.io/y' },
      { type: 'text', value: ').' },
    ]);
    expect(splitMessageText('https://pt.wikipedia.org/wiki/Rio_(filme)')).toEqual([
      { type: 'link', value: 'https://pt.wikipedia.org/wiki/Rio_(filme)' },
    ]);
    expect(splitMessageText('javascript:alert(1) e ftp://x.io')).toEqual([
      { type: 'text', value: 'javascript:alert(1) e ftp://x.io' },
    ]);
    expect(splitMessageText('')).toEqual([]);
  });

  it('conta caracteres como a pessoa conta', () => {
    expect(countMessageCharacters('olá')).toBe(3);
    expect(countMessageCharacters('🎉🎉')).toBe(2);
  });

  it('<script> aparece como texto, quebras de linha ficam e link leva rel nofollow noopener', async () => {
    const body =
      'Oi <script>alert(1)</script>\n<img src=x onerror=alert(2)>\nveja https://exemplo.com/a.';
    const { container } = wrap(
      <MessageThread label="Conversa com Ana">
        <MessageBubble
          message={{ id: 'm1', body, sentAt: '2026-11-28T11:00:00Z', mine: false, state: 'sent' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
      </MessageThread>,
    );
    const text = container.querySelector('.minui-dm-text');
    expect(text?.textContent).toBe(`${body.slice(0, -1)} (abre em nova aba).`);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('.minui-dm-text img')).toBeNull();
    expect(text?.innerHTML).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    // as quebras de linha continuam no nó de texto (o CSS as mostra com pre-wrap)
    expect(text?.firstChild?.textContent).toContain('</script>\n<img');
    const link = within(text as HTMLElement).getByRole('link');
    expect(link.getAttribute('href')).toBe('https://exemplo.com/a');
    expect(link.getAttribute('rel')).toBe('nofollow noopener');
    expect(link.getAttribute('target')).toBe('_blank');
    await expectNoAxeViolations(container);
  });
});

describe('MessageBubble', () => {
  const at = '2026-11-28T11:05:00Z';
  it('mostra enviada e lida só nas próprias mensagens', async () => {
    const { container } = wrap(
      <MessageThread label="Conversa com Ana">
        <MessageBubble
          message={{ id: '1', body: 'oi', sentAt: at, mine: true, state: 'sent' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
        <MessageBubble
          message={{ id: '2', body: 'tudo bem?', sentAt: at, mine: true, state: 'read' }}
          peerName="Ana"
          labels={bubbleLabels}
          actions={<button type="button">Apagar</button>}
        />
        <MessageBubble
          message={{ id: '3', body: 'tudo!', sentAt: at, mine: false, state: 'read' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
      </MessageThread>,
    );
    const log = screen.getByRole('log', { name: 'Conversa com Ana' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(log.getAttribute('tabindex')).toBe('0');
    const items = within(log).getAllByRole('listitem');
    expect(within(items[0] as HTMLElement).getByText('Enviada')).toBeTruthy();
    expect(within(items[1] as HTMLElement).getByText('Lida')).toBeTruthy();
    expect(within(items[1] as HTMLElement).getByRole('button', { name: 'Apagar' })).toBeTruthy();
    expect(within(items[2] as HTMLElement).queryByText('Lida')).toBeNull();
    expect(items[0]?.textContent).toContain('Você: ');
    expect(items[2]?.textContent).toContain('Ana: ');
    expect(
      within(items[0] as HTMLElement)
        .getByText('11:05')
        .getAttribute('datetime'),
    ).toBe(at);
    await expectNoAxeViolations(container);
  });

  it('apagada e ocultada: sem o corpo para quem lê; o autor vê o texto com o aviso', async () => {
    const { container } = wrap(
      <MessageThread label="Conversa com Ana">
        <MessageBubble
          message={{ id: '1', body: 'segredo', sentAt: at, mine: true, state: 'deleted' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
        <MessageBubble
          message={{ id: '2', body: null, sentAt: at, mine: false, state: 'hidden' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
        <MessageBubble
          message={{ id: '3', body: 'meu texto', sentAt: at, mine: true, state: 'hidden' }}
          peerName="Ana"
          labels={bubbleLabels}
        />
      </MessageThread>,
    );
    const items = screen.getAllByRole('listitem');
    expect(within(items[0] as HTMLElement).getByText('Mensagem apagada')).toBeTruthy();
    expect(screen.queryByText('segredo')).toBeNull();
    expect(
      within(items[1] as HTMLElement).getByText('Mensagem ocultada pela moderação'),
    ).toBeTruthy();
    expect(items[1]?.querySelector('.minui-dm-text')).toBeNull();
    expect(within(items[2] as HTMLElement).getByText('meu texto')).toBeTruthy();
    expect(
      within(items[2] as HTMLElement).getByText('Mensagem ocultada pela moderação'),
    ).toBeTruthy();
    // sem confirmação de leitura em mensagem apagada ou ocultada
    expect(screen.queryByText('Enviada')).toBeNull();
    await expectNoAxeViolations(container);
  });
});

const conversationLabels: ConversationListLabels = {
  region: 'Conversas',
  time: (at) => at.slice(11, 16),
  unread: (count) => `${count} não lidas`,
  muted: 'Silenciada',
  removedUser: 'Usuário removido',
  you: 'Você:',
  deleted: 'Mensagem apagada',
  hidden: 'Mensagem ocultada pela moderação',
  presence: presenceLabels,
  empty: 'Nenhuma conversa',
};

describe('ConversationList', () => {
  it('mostra prévia, hora, não lidas, silenciada, presença e a conversa aberta', async () => {
    const onSelect = vi.fn();
    const { container } = wrap(
      <ConversationList
        activeId="c2"
        onSelect={onSelect}
        now={NOW}
        labels={conversationLabels}
        conversations={[
          {
            id: 'c1',
            peer: { name: 'Ana Souza', lastSeenAt: '2026-11-28T11:59:40Z' },
            preview: 'Oi <b>tudo</b> bem?',
            lastMessageAt: '2026-11-28T11:40:00Z',
            unread: 3,
          },
          {
            id: 'c2',
            peer: { name: 'Bruno Lima' },
            preview: 'Combinado',
            previewMine: true,
            lastMessageAt: '2026-11-28T10:00:00Z',
            unread: 0,
            muted: true,
          },
          {
            id: 'c3',
            peer: { name: 'Carla', removed: true },
            preview: null,
            previewState: 'deleted',
            unread: 120,
            href: '/mensagens/c3',
          },
        ]}
      />,
    );
    const list = screen.getByRole('list', { name: 'Conversas' });
    const [first, second, third] = within(list).getAllByRole('listitem') as HTMLElement[];
    if (!first || !second || !third) throw new Error('linhas ausentes');
    expect(within(first).getByText('Oi <b>tudo</b> bem?')).toBeTruthy();
    expect(first.querySelector('b')).toBeNull();
    expect(within(first).getByText('11:40')).toBeTruthy();
    expect(within(first).getByText('3 não lidas')).toBeTruthy();
    expect(within(first).getByText('Online agora').className).toBe('minui-sr-only');
    fireEvent.click(within(first).getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith('c1');

    expect(within(second).getByRole('button').getAttribute('aria-current')).toBe('true');
    expect(within(second).getByText('Você: Combinado')).toBeTruthy();
    expect(within(second).getByText('Silenciada')).toBeTruthy();

    expect(within(third).getByRole('link').getAttribute('href')).toBe('/mensagens/c3');
    expect(within(third).getByText('Usuário removido')).toBeTruthy();
    expect(within(third).queryByText('Carla')).toBeNull();
    expect(within(third).getByText('Mensagem apagada')).toBeTruthy();
    expect(within(third).getByText('99+')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('vazia', () => {
    wrap(<ConversationList conversations={[]} labels={conversationLabels} />);
    expect(screen.getByText('Nenhuma conversa')).toBeTruthy();
  });
});

const composerLabels: MessageComposerLabels = {
  label: 'Mensagem',
  send: 'Enviar',
  counter: (used, max) => `${used} de ${max} caracteres`,
  overLimit: (max) => `A mensagem passa de ${max} caracteres.`,
  hint: 'Enter envia; Shift+Enter quebra a linha.',
};

function ComposerHarness({
  initial = '',
  onSubmit,
  disabled = false,
}: {
  initial?: string;
  onSubmit: (value: string) => void;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <MessageComposer
      value={value}
      onChange={setValue}
      onSubmit={onSubmit}
      labels={composerLabels}
      disabled={disabled}
      notice={disabled ? 'Esta conversa é somente leitura.' : undefined}
    />
  );
}

describe('MessageComposer', () => {
  it('tem rótulo, contador de 5.000 e envia com Enter (Shift+Enter não envia)', async () => {
    const onSubmit = vi.fn();
    const { container } = wrap(<ComposerHarness onSubmit={onSubmit} />);
    const field = screen.getByRole('textbox', { name: 'Mensagem' });
    const send = screen.getByRole('button', { name: 'Enviar' });
    expect(MESSAGE_MAX_LENGTH).toBe(5000);
    expect(screen.getByText('0 de 5000 caracteres')).toBeTruthy();
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'Olá\nAna' } });
    expect(screen.getByText('7 de 5000 caracteres')).toBeTruthy();
    expect(field.getAttribute('aria-describedby')).toContain(
      screen.getByText('7 de 5000 caracteres').id,
    );
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('Olá\nAna');
    fireEvent.click(send);
    expect(onSubmit).toHaveBeenCalledTimes(2);
    await expectNoAxeViolations(container);
  });

  it('acima do limite marca o campo, avisa e não envia', async () => {
    const onSubmit = vi.fn();
    const { container } = wrap(<ComposerHarness initial={'a'.repeat(5001)} onSubmit={onSubmit} />);
    const field = screen.getByRole('textbox', { name: 'Mensagem' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe('A mensagem passa de 5000 caracteres.');
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });

  it('somente leitura: campo desabilitado com o motivo ligado a ele', async () => {
    const { container } = wrap(<ComposerHarness initial="oi" onSubmit={() => {}} disabled />);
    const field = screen.getByRole('textbox', { name: 'Mensagem' }) as HTMLTextAreaElement;
    expect(field.disabled).toBe(true);
    const notice = screen.getByText('Esta conversa é somente leitura.');
    expect(field.getAttribute('aria-describedby')).toContain(notice.id);
    await expectNoAxeViolations(container);
  });
});

const caseLabels: CaseCardLabels = {
  stages: {
    first_project: 'Primeiro projeto',
    building: 'Em construção',
    running: 'Rodando de verdade',
  },
  statuses: { draft: 'Rascunho', published: 'Publicado', hidden: 'Ocultado' },
  featured: 'Destaque',
  likes: (count) => `${count} curtidas`,
  comments: (count) => `${count} comentários`,
  views: (count) => `${count} visualizações`,
  author: (name) => `por ${name}`,
};

describe('CaseShowcaseCard', () => {
  it('mostra capa, título com link, resumo, autor, etiquetas, estágio e contadores', async () => {
    const { container } = wrap(
      <CaseShowcaseCard
        labels={caseLabels}
        actions={<button type="button">Salvar</button>}
        item={{
          id: 'k1',
          title: 'Agente de atendimento',
          summary: 'Responde clientes pelo WhatsApp.',
          href: '/cases/agente-de-atendimento-1a2b3c4d',
          coverUrl: '/img/k1.webp',
          author: { name: 'Ana Souza', href: '/membros/ana-souza' },
          categories: ['Agente de IA'],
          tools: ['n8n', 'Agente de IA'],
          stage: 'running',
          status: 'hidden',
          featured: true,
          likes: 12,
          comments: 3,
          views: 240,
        }}
      />,
    );
    const title = screen.getByRole('heading', { level: 3, name: 'Agente de atendimento' });
    expect(within(title).getByRole('link').getAttribute('href')).toBe(
      '/cases/agente-de-atendimento-1a2b3c4d',
    );
    expect(screen.getByText('Responde clientes pelo WhatsApp.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'por Ana Souza' })).toBeTruthy();
    expect(screen.getAllByText('Agente de IA')).toHaveLength(2);
    expect(screen.getByText('n8n')).toBeTruthy();
    expect(screen.getByText('Rodando de verdade')).toBeTruthy();
    expect(screen.getByText('Ocultado')).toBeTruthy();
    expect(screen.getByText('Destaque')).toBeTruthy();
    expect(screen.getByText('12 curtidas')).toBeTruthy();
    expect(screen.getByText('3 comentários')).toBeTruthy();
    expect(screen.getByText('240 visualizações')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Salvar' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('para o visitante, o autor é texto (sem link de perfil)', () => {
    wrap(
      <CaseShowcaseCard
        labels={caseLabels}
        item={{ id: 'k2', title: 'Painel de vendas', href: '/cases/x', author: { name: 'Bia' } }}
      />,
    );
    expect(screen.getByText('por Bia').tagName).toBe('SPAN');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });
});

const images: CaseImage[] = [
  { id: 'i1', url: '/img/1.webp', alt: 'Tela inicial' },
  { id: 'i2', url: '/img/2.webp' },
  { id: 'i3', url: '/img/3.webp' },
];

describe('CaseGallery', () => {
  it('troca a imagem pela miniatura, com nome e estado em cada botão', async () => {
    const onSelect = vi.fn();
    const { container } = wrap(
      <CaseGallery
        images={images}
        onSelect={onSelect}
        labels={{
          region: 'Imagens do case',
          image: (position, total) => `Imagem ${position} de ${total}`,
          show: (position, total) => `Mostrar a imagem ${position} de ${total}`,
        }}
      />,
    );
    const gallery = screen.getByRole('region', { name: 'Imagens do case' });
    expect(within(gallery).getByRole('img', { name: 'Tela inicial' })).toBeTruthy();
    const second = screen.getByRole('button', { name: 'Mostrar a imagem 2 de 3' });
    expect(second.getAttribute('aria-current')).toBeNull();
    fireEvent.click(second);
    expect(onSelect).toHaveBeenCalledWith('i2');
    expect(second.getAttribute('aria-current')).toBe('true');
    expect(within(gallery).getByRole('img', { name: 'Imagem 2 de 3' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('com uma imagem não há miniaturas; sem imagem, nada', () => {
    const labels = {
      region: 'Imagens',
      image: (p: number, t: number) => `Imagem ${p} de ${t}`,
      show: (p: number, t: number) => `Mostrar ${p} de ${t}`,
    };
    const { container, rerender } = render(
      <CaseGallery images={images.slice(0, 1)} labels={labels} />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<CaseGallery images={[]} labels={labels} />);
    expect(container.innerHTML).toBe('');
  });
});

const editorLabels: CaseGalleryEditorLabels = {
  region: 'Imagens do case, na ordem de exibição',
  instructions: 'Para mover, aperte espaço, use as setas e aperte espaço de novo. Esc cancela.',
  roleDescription: 'imagem reordenável',
  image: (position, total) => `Imagem ${position} de ${total}`,
  cover: 'Capa',
  handle: (position) => `Mover a imagem ${position}`,
  remove: (position) => `Remover a imagem ${position}`,
  pickedUp: (position, total) => `Imagem ${position} de ${total} pega.`,
  movedTo: (from, position, total) => `Imagem ${from} na posição ${position} de ${total}.`,
  dropped: (from, position, total) => `Imagem ${from} solta na posição ${position} de ${total}.`,
  cancelled: (position, total) => `Cancelado. A imagem voltou à posição ${position} de ${total}.`,
  count: (used, max) => `${used} de ${max} imagens`,
};

function EditorHarness({
  onReorder,
  onRemove,
  initial = images,
}: {
  onReorder: (images: CaseImage[]) => void;
  onRemove?: (id: string) => void;
  initial?: CaseImage[];
}) {
  const [items, setItems] = useState(initial);
  return (
    <CaseGalleryEditor
      images={items}
      labels={editorLabels}
      onReorder={(next) => {
        setItems(next);
        onReorder(next);
      }}
      onRemove={onRemove}
      addSlot={<button type="button">Adicionar imagem</button>}
    />
  );
}

describe('CaseGalleryEditor', () => {
  const original = Element.prototype.getBoundingClientRect;
  beforeEach(() => {
    // o jsdom não calcula layout: cada miniatura ocupa 100 px, uma ao lado da outra
    Element.prototype.getBoundingClientRect = function rect(this: Element) {
      const item = this.closest('[data-sortable-id]');
      const index = item?.parentElement ? [...item.parentElement.children].indexOf(item) : 0;
      const left = index * 110;
      return {
        x: left,
        y: 0,
        top: 0,
        left,
        width: 100,
        height: 75,
        right: left + 100,
        bottom: 75,
        toJSON: () => ({}),
      } as DOMRect;
    };
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = original;
  });

  const liveRegion = () => document.querySelector('[id^="DndLiveRegion"]');
  const order = () =>
    [...document.querySelectorAll('[data-sortable-id]')].map((item) =>
      item.getAttribute('data-sortable-id'),
    );

  it('desenha as miniaturas com capa, alça, remover, contagem e o botão de adicionar', async () => {
    const onRemove = vi.fn();
    const { container } = wrap(<EditorHarness onReorder={() => {}} onRemove={onRemove} />);
    const list = screen.getByRole('list', { name: 'Imagens do case, na ordem de exibição' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0] as HTMLElement).getByText('Capa')).toBeTruthy();
    expect(within(items[1] as HTMLElement).queryByText('Capa')).toBeNull();
    expect(within(items[0] as HTMLElement).getByRole('img', { name: 'Tela inicial' })).toBeTruthy();
    expect(
      within(items[1] as HTMLElement).getByRole('img', { name: 'Imagem 2 de 3' }),
    ).toBeTruthy();
    const handle = screen.getByRole('button', { name: 'Mover a imagem 1' });
    expect(handle.getAttribute('aria-roledescription')).toBe('imagem reordenável');
    const describedBy = handle.getAttribute('aria-describedby');
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
      editorLabels.instructions,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remover a imagem 2' }));
    expect(onRemove).toHaveBeenCalledWith('i2');
    expect(screen.getByText('3 de 8 imagens')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Adicionar imagem' })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('reordena por teclado (espaço, seta, espaço) e anuncia a posição', async () => {
    const onReorder = vi.fn();
    wrap(<EditorHarness onReorder={onReorder} />);
    const handle = screen.getByRole('button', { name: 'Mover a imagem 1' });
    handle.focus();
    expect(document.activeElement).toBe(handle);

    fireEvent.keyDown(handle, { code: 'Space', key: ' ' });
    await tick();
    expect(liveRegion()?.textContent).toBe('Imagem 1 de 3 pega.');

    fireEvent.keyDown(handle, { code: 'ArrowRight', key: 'ArrowRight' });
    await tick();
    expect(liveRegion()?.textContent).toBe('Imagem 1 na posição 2 de 3.');

    fireEvent.keyDown(handle, { code: 'Space', key: ' ' });
    await tick();
    expect(liveRegion()?.textContent).toBe('Imagem 1 solta na posição 2 de 3.');

    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder.mock.calls[0]?.[0].map((image: CaseImage) => image.id)).toEqual([
      'i2',
      'i1',
      'i3',
    ]);
    expect(order()).toEqual(['i2', 'i1', 'i3']);
    // a capa acompanha a primeira posição
    const first = document.querySelector('[data-sortable-id="i2"]') as HTMLElement;
    expect(within(first).getByText('Capa')).toBeTruthy();
  });

  it('Esc cancela o arrasto sem mudar a ordem', async () => {
    const onReorder = vi.fn();
    wrap(<EditorHarness onReorder={onReorder} />);
    const handle = screen.getByRole('button', { name: 'Mover a imagem 2' });
    handle.focus();
    fireEvent.keyDown(handle, { code: 'Space', key: ' ' });
    await tick();
    fireEvent.keyDown(handle, { code: 'ArrowRight', key: 'ArrowRight' });
    await tick();
    fireEvent.keyDown(handle, { code: 'Escape', key: 'Escape' });
    await tick();
    expect(liveRegion()?.textContent).toBe('Cancelado. A imagem voltou à posição 2 de 3.');
    expect(onReorder).not.toHaveBeenCalled();
    expect(order()).toEqual(['i1', 'i2', 'i3']);
  });

  it('no máximo de imagens, o botão de adicionar some', () => {
    const eight = Array.from({ length: 8 }, (_, index) => ({
      id: `n${index}`,
      url: `/img/${index}.webp`,
    }));
    wrap(<EditorHarness onReorder={() => {}} initial={eight} />);
    expect(screen.getByText('8 de 8 imagens')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adicionar imagem' })).toBeNull();
  });
});

const tagLabels: TagPickerLabels = {
  label: 'Ferramentas',
  selected: 'Ferramentas escolhidas',
  options: 'Ferramentas disponíveis',
  remove: (tag) => `Remover ${tag}`,
  suggest: (text) => `Sugerir “${text}”`,
  suggested: 'sugestão',
  count: (used, max) => `${used} de ${max}`,
  limit: (max) => `Limite de ${max} ferramentas atingido.`,
  noOptions: 'Nada encontrado',
  hint: 'Até 10 ferramentas.',
};

const TOOLS = ['n8n', 'Supabase', 'Automação com IA', 'Make'];

function TagHarness({
  initial = [],
  max,
  allowNew = true,
  onChange,
}: {
  initial?: string[];
  max?: number;
  allowNew?: boolean;
  onChange?: (value: string[]) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <TagPicker
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      options={TOOLS}
      labels={tagLabels}
      allowNew={allowNew}
      {...(max ? { max } : {})}
    />
  );
}

describe('TagPicker', () => {
  it('filtra sem acento nem maiúsculas e escolhe pelo teclado', async () => {
    const onChange = vi.fn();
    const { container } = wrap(<TagHarness onChange={onChange} />);
    const field = screen.getByRole('combobox', { name: 'Ferramentas' });
    expect(field.getAttribute('aria-expanded')).toBe('false');
    fireEvent.focus(field);
    expect(field.getAttribute('aria-expanded')).toBe('true');
    const listbox = screen.getByRole('listbox', { name: 'Ferramentas disponíveis' });
    expect(within(listbox).getAllByRole('option')).toHaveLength(4);
    await expectNoAxeViolations(container);

    fireEvent.change(field, { target: { value: 'automacao' } });
    const options = within(listbox).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Automação com IA',
      'Sugerir “automacao”',
    ]);
    expect(field.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(field.getAttribute('aria-activedescendant')).toBe(options[1]?.id);
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['Automação com IA']);
    expect((field as HTMLInputElement).value).toBe('');
    const chosen = screen.getByRole('list', { name: 'Ferramentas escolhidas' });
    expect(within(chosen).getByText('Automação com IA')).toBeTruthy();
    // a escolhida sai das sugestões
    expect(within(listbox).getAllByRole('option')).toHaveLength(3);
    expect(screen.getByText('1 de 10')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('sugere etiqueta nova, marcada como sugestão; Esc fecha; Backspace retira a última', () => {
    const onChange = vi.fn();
    wrap(<TagHarness initial={['n8n']} onChange={onChange} />);
    const field = screen.getByRole('combobox', { name: 'Ferramentas' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '  Zapier   Pro ' } });
    const option = screen.getByRole('option', { name: 'Sugerir “Zapier Pro”' });
    fireEvent.click(option);
    expect(onChange).toHaveBeenLastCalledWith(['n8n', 'Zapier Pro']);
    const chip = screen.getByText('Zapier Pro').closest('li');
    expect(chip?.getAttribute('data-pending')).toBe('true');
    expect(within(chip as HTMLElement).getByText('sugestão')).toBeTruthy();
    expect(screen.getByText('n8n').closest('li')?.getAttribute('data-pending')).toBeNull();

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field.getAttribute('aria-expanded')).toBe('false');

    fireEvent.keyDown(field, { key: 'Backspace' });
    expect(onChange).toHaveBeenLastCalledWith(['n8n']);
    fireEvent.click(screen.getByRole('button', { name: 'Remover n8n' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(document.activeElement).toBe(field);
  });

  it('sem allowNew não sugere; texto já escolhido ou já na lista não vira sugestão', () => {
    const { unmount } = wrap(<TagHarness allowNew={false} />);
    const field = screen.getByRole('combobox', { name: 'Ferramentas' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'zapier' } });
    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.getByText('Nada encontrado')).toBeTruthy();
    unmount();

    wrap(<TagHarness initial={['Zapier']} />);
    const again = screen.getByRole('combobox', { name: 'Ferramentas' });
    fireEvent.focus(again);
    fireEvent.change(again, { target: { value: 'ZAPIER' } });
    expect(screen.queryByRole('option')).toBeNull();
    fireEvent.change(again, { target: { value: 'make' } });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Make']);
  });

  it('no limite, o campo é desabilitado e o aviso aparece', async () => {
    const { container } = wrap(<TagHarness initial={['n8n', 'Make']} max={2} />);
    const field = screen.getByRole('combobox', { name: 'Ferramentas' }) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(screen.getByText('Limite de 2 ferramentas atingido.')).toBeTruthy();
    await expectNoAxeViolations(container);
  });
});

function ConsentHarness({ error }: { error?: string }) {
  const [checked, setChecked] = useState(false);
  return (
    <ConsentField
      checked={checked}
      onChange={setChecked}
      title="Exibição pública"
      text={
        <p>
          O case, seu nome de exibição e sua foto ficarão visíveis publicamente, inclusive a quem
          não tem conta.
        </p>
      }
      label="Li e concordo com a exibição pública do meu case"
      error={error}
    />
  );
}

describe('ConsentField', () => {
  it('liga o texto de consentimento à caixa e alterna', async () => {
    const { container } = wrap(<ConsentHarness />);
    expect(screen.getByRole('group', { name: 'Exibição pública' })).toBeTruthy();
    const box = screen.getByRole('checkbox', {
      name: 'Li e concordo com a exibição pública do meu case',
    }) as HTMLInputElement;
    expect(box.required).toBe(true);
    const describedBy = box.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toContain('visíveis publicamente');
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    await expectNoAxeViolations(container);
  });

  it('mostra o erro como alerta, ligado à caixa', async () => {
    const { container } = wrap(<ConsentHarness error="Marque o consentimento para publicar." />);
    const box = screen.getByRole('checkbox');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Marque o consentimento para publicar.');
    expect(box.getAttribute('aria-describedby')).toContain(alert.id);
    await expectNoAxeViolations(container);
  });
});
