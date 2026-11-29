import { randomUUID } from 'node:crypto';
import {
  type Database,
  type JobOf,
  type JobType,
  type NotificationType,
  notify,
  setNotificationPrefs,
} from '@nuva-edu/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OutgoingEmail } from '../../src/email/smtp.ts';
import { createHandlers } from '../../src/handlers.ts';
import { captureLogger, handlerDependencies, memoryMailer, openDatabase } from '../helpers.ts';

// Notificações dos grupos `messages` e `community` (spec 024): central sempre, e-mail só com a
// preferência ligada (padrão desligado), alvo conferido na entrega e no envio.

vi.setConfig({ testTimeout: 30_000 });

const CLASSROOM = 'http://classroom.localhost:8080';
/** Corpo de uma mensagem direta: nunca pode aparecer em e-mail, central ou log. */
const DM_BODY = 'segredo-da-conversa-7f3a91';

let db: Database;
const signal = new AbortController().signal;

beforeAll(() => {
  db = openDatabase();
});
afterAll(() => db.destroy());

async function user(name = 'Aluna de teste') {
  return db
    .insertInto('users')
    .values({ email: `${randomUUID()}@escola.test`, name, emailVerifiedAt: new Date() })
    .returning(['id', 'email', 'name'])
    .executeTakeFirstOrThrow();
}

async function conversation(a: string, b: string): Promise<string> {
  const [userAId, userBId] = a < b ? [a, b] : [b, a];
  const row = await db
    .insertInto('conversations')
    // Nomes do banco: o plugin de nomes do Kysely converteria `userAId` em `user_aid`.
    .values({ user_a_id: userAId, user_b_id: userBId, startedBy: a } as never)
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('conversationMembers')
    .values([
      { conversationId: row.id, userId: a },
      { conversationId: row.id, userId: b },
    ])
    .execute();
  return row.id;
}

async function publishedCase(authorId: string) {
  return db
    .insertInto('cases')
    .values({
      authorId,
      slug: `meu-case-${randomUUID().slice(0, 8)}`,
      title: 'Loja <virtual>',
      stage: 'building',
      status: 'published',
      consentAt: new Date(),
      consentVersion: 1,
      publishedAt: new Date(),
    })
    .returning(['id', 'slug'])
    .executeTakeFirstOrThrow();
}

async function badgeOf(userId: string): Promise<string> {
  const badge = await db
    .insertInto('badges')
    .values({ name: 'Primeiro passo', icon: 'star', color: 'blue', ruleType: 'manual' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db.insertInto('userBadges').values({ userId, badgeId: badge.id }).execute();
  return badge.id;
}

interface Sample {
  type: NotificationType;
  group: 'messages' | 'community';
  actorId: string | null;
  targetType: string | null;
  targetId: string | null;
  data: Record<string, string | number | boolean | null>;
  /** O que o e-mail precisa trazer. */
  subject: string;
  text: string;
  link: string;
  /** Tira o alvo do alcance do destinatário. */
  revoke(): Promise<unknown>;
}

type SampleBuilder = (recipientId: string, actor: { id: string; name: string }) => Promise<Sample>;

const samples: Record<string, SampleBuilder> = {
  'dm.received': async (recipientId, actor) => {
    const id = await conversation(actor.id, recipientId);
    return {
      type: 'dm.received',
      group: 'messages',
      actorId: actor.id,
      targetType: 'conversation',
      targetId: id,
      data: { senderName: actor.name, senderHandle: 'bia-souza' },
      subject: 'Nova mensagem direta',
      text: `${actor.name} enviou uma mensagem direta para você.`,
      link: `${CLASSROOM}/mensagens/${id}`,
      revoke: () =>
        db
          .insertInto('userBlocks')
          .values({ blockerId: recipientId, blockedId: actor.id })
          .execute(),
    };
  },
  'follow.created': async (recipientId, actor) => ({
    type: 'follow.created',
    group: 'community',
    actorId: actor.id,
    targetType: 'profile',
    targetId: actor.id,
    data: { followerName: actor.name, followerHandle: 'bia-souza' },
    subject: 'Novo seguidor',
    text: `${actor.name} começou a seguir você.`,
    link: `${CLASSROOM}/membros/bia-souza`,
    revoke: () =>
      db.insertInto('userBlocks').values({ blockerId: actor.id, blockedId: recipientId }).execute(),
  }),
  'case.liked': async (recipientId, actor) => {
    const found = await publishedCase(recipientId);
    return {
      type: 'case.liked',
      group: 'community',
      actorId: actor.id,
      targetType: 'case',
      targetId: found.id,
      data: {
        caseId: found.id,
        caseSlug: found.slug,
        caseTitle: 'Loja <virtual>',
        actorName: actor.name,
        count: 3,
      },
      subject: 'Curtiram seu case',
      text: `${actor.name} e mais 2 pessoas curtiram o seu case "Loja <virtual>".`,
      link: `${CLASSROOM}/cases/${found.slug}`,
      revoke: () =>
        db
          .updateTable('cases')
          .set({ status: 'hidden', hiddenAt: new Date() })
          .where('id', '=', found.id)
          .execute(),
    };
  },
  'case.commented': async (recipientId, actor) => {
    const found = await publishedCase(recipientId);
    return {
      type: 'case.commented',
      group: 'community',
      actorId: actor.id,
      targetType: 'case',
      targetId: found.id,
      data: {
        caseId: found.id,
        caseSlug: found.slug,
        caseTitle: 'Loja <virtual>',
        commentId: randomUUID(),
        actorName: actor.name,
        reply: false,
      },
      subject: 'Novo comentário no seu case',
      text: `${actor.name} comentou no seu case "Loja <virtual>".`,
      link: `${CLASSROOM}/cases/${found.slug}`,
      revoke: () => db.deleteFrom('cases').where('id', '=', found.id).execute(),
    };
  },
  'badge.awarded': async (recipientId) => {
    const badgeId = await badgeOf(recipientId);
    return {
      type: 'badge.awarded',
      group: 'community',
      actorId: null,
      targetType: 'badge',
      targetId: badgeId,
      data: { badgeName: 'Primeiro passo', badgeIcon: 'star', badgeColor: 'blue' },
      subject: 'Você ganhou uma medalha',
      text: 'Você ganhou a medalha "Primeiro passo".',
      link: `${CLASSROOM}/notificacoes`,
      revoke: () =>
        db
          .deleteFrom('userBadges')
          .where('userId', '=', recipientId)
          .where('badgeId', '=', badgeId)
          .execute(),
    };
  },
  'level.up': async () => ({
    type: 'level.up',
    group: 'community',
    actorId: null,
    targetType: null,
    targetId: null,
    data: { levelPosition: 3, levelName: 'Explorador', pointsTotal: 320 },
    subject: 'Você subiu de nível',
    text: 'Você chegou ao nível 3: Explorador.',
    link: `${CLASSROOM}/ranking`,
    // Sem alvo: nada a conferir.
    revoke: async () => undefined,
  }),
};

function job<T extends JobType>(type: T, payload: JobOf<T>['payload']): JobOf<T> {
  return { id: randomUUID(), type, payload, attempts: 1, maxAttempts: 5 } as JobOf<T>;
}

async function notifyJob(recipientId: string, sample: Sample): Promise<JobOf<'notify'>> {
  const input = {
    actorId: sample.actorId,
    targetType: sample.targetType,
    targetId: sample.targetId,
    data: sample.data,
  };
  const result = await db
    .transaction()
    .execute((trx) => notify(trx, sample.type, recipientId, input));
  const id = result.queued[0]?.jobId;
  if (!id) throw new Error('Notificação não foi enfileirada.');
  return { ...job('notify', { ...input, type: sample.type, userId: recipientId }), id };
}

function central(userId: string) {
  return db
    .selectFrom('notifications')
    .select(['type', 'actorId', 'targetType', 'targetId', 'data'])
    .where('userId', '=', userId)
    .execute();
}

function outbox(userId: string) {
  return db
    .selectFrom('emailOutbox')
    .select(['id', 'type', 'status', 'lastError'])
    .where('userId', '=', userId)
    .orderBy('id')
    .execute();
}

function setup() {
  const { logger, lines } = captureLogger();
  const mailer = memoryMailer();
  const handlers = createHandlers(handlerDependencies(db, logger, { mailer }));
  return { lines, mailer, handlers };
}

async function sendOnly(
  handlers: ReturnType<typeof setup>['handlers'],
  userId: string,
): Promise<void> {
  const [email, ...others] = await outbox(userId);
  expect(others).toEqual([]);
  if (!email) throw new Error('E-mail não foi enfileirado.');
  await handlers['email.send'](job('email.send', { outboxId: email.id }), { signal });
}

/** O botão principal do e-mail: o primeiro endereço do texto. */
function firstLink(message: OutgoingEmail | undefined): string | undefined {
  return /^https?:\/\/\S+$/m.exec(message?.text ?? '')?.[0];
}

describe.each(Object.keys(samples))('%s', (type) => {
  const build = samples[type] as SampleBuilder;

  it('com o padrão das preferências chega só à central, com o alvo e os dados do aviso', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const sample = await build(recipient.id, actor);
    const { handlers, mailer } = setup();
    await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });

    expect(await central(recipient.id)).toEqual([
      {
        type: sample.type,
        actorId: sample.actorId,
        targetType: sample.targetType,
        targetId: sample.targetId,
        data: sample.data,
      },
    ]);
    // E-mail desligado por padrão nos dois grupos (spec 024).
    expect(await outbox(recipient.id)).toEqual([]);
    expect(mailer.sent).toEqual([]);
  });

  it('com o e-mail ligado sai com assunto, texto e link do alvo, e descadastro do grupo', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const sample = await build(recipient.id, actor);
    await setNotificationPrefs(db, recipient.id, { [sample.group]: { email: true } });
    const { handlers, mailer } = setup();
    await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });
    expect(await central(recipient.id)).toHaveLength(1);
    await sendOnly(handlers, recipient.id);

    expect(mailer.sent).toHaveLength(1);
    const message = mailer.sent[0];
    expect(message?.to).toBe(recipient.email);
    expect(message?.subject.startsWith(`${sample.subject} · `)).toBe(true);
    expect(message?.text).toContain(sample.text);
    expect(firstLink(message)).toBe(sample.link);
    expect(message?.html).toContain(`href="${sample.link}"`);
    expect(message?.html).not.toContain('<virtual>');
    expect(message?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(await outbox(recipient.id)).toEqual([
      expect.objectContaining({ type: sample.type, status: 'sent', lastError: null }),
    ]);
  });

  it('com a central desligada e o e-mail ligado, só o e-mail', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const sample = await build(recipient.id, actor);
    await setNotificationPrefs(db, recipient.id, {
      [sample.group]: { inApp: false, email: true },
    });
    const { handlers, mailer } = setup();
    await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });
    expect(await central(recipient.id)).toEqual([]);
    await sendOnly(handlers, recipient.id);
    expect(mailer.sent).toHaveLength(1);
  });

  it('preferência desligada depois do enfileiramento: o e-mail não sai', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const sample = await build(recipient.id, actor);
    await setNotificationPrefs(db, recipient.id, { [sample.group]: { email: true } });
    const { handlers, mailer } = setup();
    await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });
    await setNotificationPrefs(db, recipient.id, { [sample.group]: { email: false } });
    await sendOnly(handlers, recipient.id);
    expect(mailer.sent).toEqual([]);
    expect(await outbox(recipient.id)).toEqual([
      expect.objectContaining({ status: 'sent', lastError: 'skipped: preference_disabled' }),
    ]);
  });

  if (type !== 'level.up') {
    it('alvo fora do alcance na entrega: nem central nem e-mail', async () => {
      const recipient = await user();
      const actor = await user('Bia Souza');
      const sample = await build(recipient.id, actor);
      await setNotificationPrefs(db, recipient.id, { [sample.group]: { email: true } });
      const queued = await notifyJob(recipient.id, sample);
      await sample.revoke();
      const { handlers, mailer } = setup();
      await handlers.notify?.(queued, { signal });
      expect(await central(recipient.id)).toEqual([]);
      expect(await outbox(recipient.id)).toEqual([]);
      expect(mailer.sent).toEqual([]);
    });

    it('alvo fora do alcance entre a entrega e o envio: o e-mail é descartado', async () => {
      const recipient = await user();
      const actor = await user('Bia Souza');
      const sample = await build(recipient.id, actor);
      await setNotificationPrefs(db, recipient.id, { [sample.group]: { email: true } });
      const { handlers, mailer } = setup();
      await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });
      await sample.revoke();
      await sendOnly(handlers, recipient.id);
      expect(mailer.sent).toEqual([]);
      expect(await outbox(recipient.id)).toEqual([
        expect.objectContaining({ status: 'sent', lastError: 'skipped: target_unavailable' }),
      ]);
    });

    it('alvo de outro tipo ou inexistente é descartado', async () => {
      const recipient = await user();
      const actor = await user('Bia Souza');
      const sample = await build(recipient.id, actor);
      const { handlers } = setup();
      await handlers.notify?.(await notifyJob(recipient.id, { ...sample, targetType: 'order' }), {
        signal,
      });
      await handlers.notify?.(
        await notifyJob(recipient.id, { ...sample, targetId: randomUUID() }),
        { signal },
      );
      expect(await central(recipient.id)).toEqual([]);
    });
  }
});

describe('dm.received', () => {
  it('quem não participa da conversa não recebe', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const outsider = await user('Caio Lima');
    const sample = await (samples['dm.received'] as SampleBuilder)(recipient.id, actor);
    const { handlers } = setup();
    await handlers.notify?.(await notifyJob(outsider.id, sample), { signal });
    expect(await central(outsider.id)).toEqual([]);
  });

  it('o corpo da mensagem nunca vai ao e-mail, à central nem ao log, mesmo se vier nos dados', async () => {
    const recipient = await user();
    const actor = await user('Bia Souza');
    const base = await (samples['dm.received'] as SampleBuilder)(recipient.id, actor);
    // O núcleo não manda o texto; se um dia mandar, o modelo do e-mail continua sem usá-lo.
    const sample = { ...base, data: { ...base.data, body: DM_BODY, preview: DM_BODY } };
    await db
      .insertInto('messages')
      .values({ conversationId: base.targetId as string, senderId: actor.id, body: DM_BODY })
      .execute();
    await setNotificationPrefs(db, recipient.id, { messages: { email: true } });
    const { handlers, mailer, lines } = setup();
    await handlers.notify?.(await notifyJob(recipient.id, sample), { signal });
    await sendOnly(handlers, recipient.id);

    expect(mailer.sent).toHaveLength(1);
    const message = mailer.sent[0];
    expect(message?.text).toContain('Bia Souza enviou uma mensagem direta para você.');
    expect(JSON.stringify(message)).not.toContain(DM_BODY);
    expect(JSON.stringify(lines)).not.toContain(DM_BODY);
  });
});

describe('case.commented', () => {
  it('a resposta a um comentário tem assunto e texto próprios', async () => {
    const owner = await user();
    const commenter = await user('Caio Lima');
    const actor = await user('Bia Souza');
    const base = await (samples['case.commented'] as SampleBuilder)(owner.id, actor);
    await setNotificationPrefs(db, commenter.id, { community: { email: true } });
    const { handlers, mailer } = setup();
    await handlers.notify?.(
      await notifyJob(commenter.id, { ...base, data: { ...base.data, reply: true } }),
      { signal },
    );
    await sendOnly(handlers, commenter.id);
    const message = mailer.sent[0];
    expect(message?.subject.startsWith('Responderam ao seu comentário · ')).toBe(true);
    expect(message?.text).toContain(
      'Bia Souza respondeu ao seu comentário no case "Loja <virtual>".',
    );
    expect(firstLink(message)).toBe(base.link);
  });
});

describe('case.liked', () => {
  it('uma curtida só é dita no singular', async () => {
    const owner = await user();
    const actor = await user('Bia Souza');
    const base = await (samples['case.liked'] as SampleBuilder)(owner.id, actor);
    await setNotificationPrefs(db, owner.id, { community: { email: true } });
    const { handlers, mailer } = setup();
    await handlers.notify?.(
      await notifyJob(owner.id, { ...base, data: { ...base.data, count: 1 } }),
      { signal },
    );
    await sendOnly(handlers, owner.id);
    expect(mailer.sent[0]?.text).toContain('Bia Souza curtiu o seu case "Loja <virtual>".');
  });
});
