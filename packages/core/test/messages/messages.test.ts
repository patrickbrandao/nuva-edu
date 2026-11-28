import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  blockMember,
  type CatalogRequest,
  type ChannelListener,
  closeDatabase,
  countDmCharacters,
  createAccount,
  createCourse,
  createDatabase,
  createLogger,
  type Database,
  DM_BODY_MAX_LENGTH,
  DM_HISTORY_PAGE_SIZE,
  type DmParty,
  deleteDirectMessage,
  dmSendBlock,
  getDmConversation,
  getDmUnreadCount,
  grantEntitlement,
  isPrivateTextKey,
  listDmConversations,
  listDmMessages,
  listenChannel,
  markDmConversationRead,
  openDmConversation,
  REDACTED,
  type Role,
  redact,
  searchDmRecipients,
  sendDirectMessage,
  touchLastSeen,
  USER_EVENTS_CHANNEL,
  unblockMember,
  updateDmConversation,
  updateMyProfile,
} from '../../src/index.ts';

// Cada cenário cria contas, direitos e conversas: com a máquina carregada passa dos 5 s.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let db: Database;
let admin: CatalogRequest;
let courseId: string;
let listener: ChannelListener;
const events: { userId: string; kind: string; id: number; data: Record<string, unknown> }[] = [];
/** Marca única da execução, para nomes e para a busca de destinatários. */
const RUN = randomUUID().slice(0, 8);
let counter = 0;

interface TestUser {
  id: string;
  handle: string;
  name: string;
}

async function member(
  options: { role?: Role; name?: string; verified?: boolean; access?: boolean } = {},
): Promise<TestUser> {
  counter += 1;
  const name = options.name ?? `Pessoa ${RUN} n${counter}x`;
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `dm-${randomUUID()}@example.test`,
      name,
      password: null,
      role: options.role ?? 'student',
      emailVerified: options.verified ?? true,
    }),
  );
  const profile = await db
    .selectFrom('profiles')
    .select('handle')
    .where('userId', '=', id)
    .executeTakeFirstOrThrow();
  if (options.access) await grantAccess(id);
  return { id, handle: profile.handle, name };
}

/** Aluno com acesso ativo (direito a um curso pago). */
const student = (name?: string) =>
  member(name === undefined ? { access: true } : { access: true, name });
const staff = (role: Role = 'instructor') => member({ role });

async function grantAccess(userId: string): Promise<void> {
  await db.transaction().execute((trx) =>
    grantEntitlement(trx, {
      userId,
      productType: 'course',
      productId: courseId,
      source: 'grant',
      sourceId: admin.actor.id,
      grantedReason: 'Teste das mensagens',
    }),
  );
}

async function loseAccess(userId: string): Promise<void> {
  await sql`UPDATE entitlements SET expires_at = clock_timestamp() WHERE user_id = ${userId}`.execute(
    db,
  );
}

async function suspend(userId: string, kind: 'posting' | 'full'): Promise<void> {
  await sql`
    UPDATE users
       SET suspended_kind = ${kind}, suspended_at = now(), suspended_reason = 'Teste'
     WHERE id = ${userId}`.execute(db);
}

/** Abre a conversa de `a` com `b` e devolve o id. */
async function open(a: TestUser, b: TestUser): Promise<string> {
  return (await openDmConversation(db, a.id, b.handle)).conversation.id;
}

const send = (from: TestUser, conversationId: string, body = 'Olá!') =>
  sendDirectMessage(db, from.id, conversationId, { body });

/** Envelhece as mensagens de um remetente (para os limites e para o prazo de apagar). */
async function age(senderId: string, minutes: number): Promise<void> {
  await sql`
    UPDATE conversations c SET created_at = c.created_at - make_interval(mins => ${minutes})
     WHERE c.id IN (SELECT conversation_id FROM messages WHERE sender_id = ${senderId})`.execute(
    db,
  );
  await sql`
    UPDATE messages SET created_at = created_at - make_interval(mins => ${minutes})
     WHERE sender_id = ${senderId}`.execute(db);
}

async function notifyJobs(userId: string) {
  return db
    .selectFrom('jobs')
    .select(['id', 'payload'])
    .where('type', '=', 'notify')
    .where(sql<boolean>`payload->>'userId' = ${userId}`)
    .where(sql<boolean>`payload->>'type' = 'dm.received'`)
    .execute();
}

async function eventsOf(messageId: string, kind: string, count: number) {
  const pick = () => events.filter((e) => e.kind === kind && e.data.messageId === messageId);
  await vi.waitFor(() => expect(pick().length).toBeGreaterThanOrEqual(count), { timeout: 10_000 });
  return pick();
}

beforeAll(async () => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 4 });
  const boss = await member({ role: 'admin', name: `Diretora ${RUN}` });
  admin = { actor: { id: boss.id, role: 'admin' }, context: { ip: '127.0.0.1' } };
  const course = await createCourse(db, admin, {
    title: `Curso pago das mensagens ${randomUUID()}`,
    accessMode: 'paid',
    priceCents: 900,
  });
  courseId = course.id;
  listener = listenChannel({
    connectionString: inject('databaseUrl'),
    channel: USER_EVENTS_CHANNEL,
    onNotification: (payload) => {
      events.push(JSON.parse(payload));
    },
  });
  await listener.whenConnected();
});

afterAll(async () => {
  await listener.close();
  await closeDatabase(db);
});

describe('quem fala com quem (regra pura)', () => {
  const party = (over: Partial<DmParty> = {}): DmParty => ({
    id: randomUUID(),
    role: 'student',
    staff: false,
    name: 'Fulana',
    handle: 'fulana',
    deleted: false,
    suspendedKind: null,
    acceptsDm: true,
    activeAccess: true,
    ...over,
  });
  const team = (over: Partial<DmParty> = {}) => party({ role: 'instructor', staff: true, ...over });
  const fresh = { blocked: false, startedByPeer: false };

  it('segue a tabela da spec 021', () => {
    expect(dmSendBlock(party(), party(), fresh)).toBeNull();
    expect(dmSendBlock(party(), team({ activeAccess: false }), fresh)).toBeNull();
    expect(
      dmSendBlock(team({ activeAccess: false }), party({ activeAccess: false }), fresh),
    ).toBeNull();
    expect(dmSendBlock(party({ activeAccess: false }), party(), fresh)).toBe('requires_access');
    expect(dmSendBlock(party({ activeAccess: false }), team(), fresh)).toBe('requires_access');
    expect(
      dmSendBlock(party({ activeAccess: false }), team(), { blocked: false, startedByPeer: true }),
    ).toBeNull();
    // Conversa iniciada por outro aluno não dispensa o acesso.
    expect(
      dmSendBlock(party({ activeAccess: false }), party(), { blocked: false, startedByPeer: true }),
    ).toBe('requires_access');
    expect(dmSendBlock(party(), party({ activeAccess: false }), fresh)).toBe('unavailable');
    expect(dmSendBlock(party(), party({ acceptsDm: false }), fresh)).toBe('unavailable');
    expect(dmSendBlock(team(), party({ acceptsDm: false }), fresh)).toBeNull();
    expect(dmSendBlock(party(), party(), { blocked: true, startedByPeer: false })).toBe(
      'unavailable',
    );
    expect(dmSendBlock(team(), party(), { blocked: true, startedByPeer: false })).toBeNull();
    expect(dmSendBlock(party(), team(), { blocked: true, startedByPeer: false })).toBeNull();
    expect(dmSendBlock(party({ suspendedKind: 'posting' }), party(), fresh)).toBe('suspended');
    expect(dmSendBlock(team({ suspendedKind: 'posting' }), party(), fresh)).toBe('suspended');
    expect(dmSendBlock(team(), party({ deleted: true }), fresh)).toBe('unavailable');
    expect(dmSendBlock(team(), party({ suspendedKind: 'full' }), fresh)).toBe('unavailable');
    expect(dmSendBlock(party(), party({ suspendedKind: 'posting' }), fresh)).toBeNull();
    expect(dmSendBlock(party(), undefined, fresh)).toBe('unavailable');
  });
});

describe('abrir conversa', () => {
  it('cria com as duas participações, devolve a existente e não aparece na lista sem mensagem', async () => {
    const [ana, bia] = [await student(), await student()];
    const first = await openDmConversation(db, ana.id, bia.handle);
    expect(first.created).toBe(true);
    expect(first.conversation).toMatchObject({
      peer: {
        userId: bia.id,
        handle: bia.handle,
        name: bia.name,
        removed: false,
        badge: 'student',
      },
      preview: null,
      previewState: null,
      previewMine: null,
      lastMessageAt: null,
      unread: 0,
      muted: false,
      archived: false,
      startedByMe: true,
      canSend: true,
      sendBlock: null,
    });
    const members = await db
      .selectFrom('conversationMembers')
      .select('userId')
      .where('conversationId', '=', first.conversation.id)
      .execute();
    expect(members.map(({ userId }) => userId).sort()).toEqual([ana.id, bia.id].sort());

    // O outro lado, com `@` e maiúsculas, recebe a mesma conversa (o par é único).
    const again = await openDmConversation(db, bia.id, `@${ana.handle.toUpperCase()}`);
    expect(again).toMatchObject({ created: false, conversation: { id: first.conversation.id } });
    expect(again.conversation.startedByMe).toBe(false);
    expect((await listDmConversations(db, ana.id)).items).toEqual([]);
  });

  it('recusa a si mesmo, handle inexistente e e-mail não confirmado', async () => {
    const ana = await student();
    await expect(openDmConversation(db, ana.id, ana.handle)).rejects.toMatchObject({
      code: 'dm_self',
      status: 422,
    });
    for (const handle of ['nao-existe-esse-handle-xyz', 'Inválido!', 42, undefined]) {
      await expect(openDmConversation(db, ana.id, handle)).rejects.toMatchObject({ status: 404 });
    }
    const unverified = await member({ verified: false, access: true });
    await expect(openDmConversation(db, unverified.id, ana.handle)).rejects.toMatchObject({
      code: 'email_not_verified',
      status: 403,
    });
    await expect(getDmUnreadCount(db, unverified.id)).rejects.toMatchObject({ status: 403 });
  });

  it('aluno sem acesso ativo recebe 403 ao iniciar e responde à conversa aberta pela equipe', async () => {
    const [semAcesso, colega, professora] = [await member(), await student(), await staff()];
    for (const target of [colega, professora]) {
      await expect(openDmConversation(db, semAcesso.id, target.handle)).rejects.toMatchObject({
        code: 'dm_requires_access',
        status: 403,
      });
    }
    // Aluno com acesso também não alcança quem não tem.
    await expect(openDmConversation(db, colega.id, semAcesso.handle)).rejects.toMatchObject({
      code: 'dm_unavailable',
      status: 403,
    });

    const conversationId = await open(professora, semAcesso);
    await send(professora, conversationId, 'Podemos falar?');
    const seen = await getDmConversation(db, semAcesso.id, conversationId);
    expect(seen).toMatchObject({ canSend: true, sendBlock: null, unread: 1, startedByMe: false });
    const reply = await send(semAcesso, conversationId, 'Claro!');
    expect(reply).toMatchObject({ mine: true, body: 'Claro!', state: 'sent' });
  });

  it('quem perde o acesso fica somente leitura, salvo com a equipe que iniciou', async () => {
    const [ana, bia, professora] = [await student(), await student(), await staff()];
    const comColega = await open(ana, bia);
    await send(ana, comColega);
    const comEquipe = await open(professora, ana);
    await send(professora, comEquipe);
    await loseAccess(ana.id);
    await expect(send(ana, comColega)).rejects.toMatchObject({ code: 'dm_requires_access' });
    expect(await getDmConversation(db, ana.id, comColega)).toMatchObject({
      canSend: false,
      sendBlock: 'requires_access',
    });
    expect((await listDmMessages(db, ana.id, comColega)).items).toHaveLength(1);
    // Bia continua com acesso, mas Ana deixou de estar disponível.
    await expect(send(bia, comColega)).rejects.toMatchObject({ code: 'dm_unavailable' });
    await expect(send(ana, comEquipe)).resolves.toMatchObject({ mine: true });
  });
});

describe('enviar, ler e contar', () => {
  it('publica os eventos só com identificadores, mostra prévia e não lidas e confirma a leitura', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const text = 'Primeira linha\n\n  <script>alert(1)</script> https://example.test/x';
    const message = await send(ana, conversationId, text);
    expect(message).toMatchObject({
      conversationId,
      senderId: ana.id,
      mine: true,
      body: text,
      state: 'sent',
      readAt: null,
      canDelete: true,
    });

    const created = await eventsOf(message.id, 'dm.message.created', 2);
    expect(created.map((e) => e.userId).sort()).toEqual([ana.id, bia.id].sort());
    for (const event of created) {
      expect(event.data).toEqual({ conversationId, messageId: message.id });
    }

    const inbox = await listDmConversations(db, bia.id);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      id: conversationId,
      preview: 'Primeira linha <script>alert(1)</script> https://example.test/x',
      previewState: null,
      previewMine: false,
      unread: 1,
      peer: { userId: ana.id },
    });
    expect(inbox.items[0]?.lastMessageAt).toBeInstanceOf(Date);
    expect((await listDmConversations(db, ana.id)).items[0]).toMatchObject({
      previewMine: true,
      unread: 0,
    });
    expect(await getDmUnreadCount(db, bia.id)).toBe(1);
    expect(await getDmUnreadCount(db, ana.id)).toBe(0);

    // Ler o histórico não marca a leitura; abrir a conversa (POST read) marca.
    const history = await listDmMessages(db, bia.id, conversationId);
    expect(history.items[0]).toMatchObject({
      mine: false,
      body: text,
      state: 'sent',
      canDelete: false,
    });
    expect(await getDmUnreadCount(db, bia.id)).toBe(1);

    const second = await send(ana, conversationId, 'Segunda');
    const read = await markDmConversationRead(db, bia.id, conversationId);
    expect(read).toEqual({
      conversationId,
      marked: 2,
      lastReadMessageId: second.id,
      unreadCount: 0,
    });
    const readEvents = await eventsOf(second.id, 'dm.message.read', 1);
    expect(readEvents).toHaveLength(1);
    expect(readEvents[0]).toMatchObject({
      userId: ana.id,
      data: { conversationId, messageId: second.id },
    });
    expect(await getDmUnreadCount(db, bia.id)).toBe(0);
    const mine = await listDmMessages(db, ana.id, conversationId);
    expect(mine.items.map(({ state }) => state)).toEqual(['read', 'read']);
    expect(mine.items[0]?.readAt).toBeInstanceOf(Date);

    // Idempotente: sem não lidas, nada muda e nenhum evento sai.
    expect(await markDmConversationRead(db, bia.id, conversationId)).toMatchObject({
      marked: 0,
      lastReadMessageId: null,
    });
    const member = await db
      .selectFrom('conversationMembers')
      .select('lastReadAt')
      .where('conversationId', '=', conversationId)
      .where('userId', '=', bia.id)
      .executeTakeFirstOrThrow();
    expect(member.lastReadAt).toBeInstanceOf(Date);
  });

  it('conta o limite por ponto de código e recusa corpo vazio ou fora do formato', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const emojis = '😀'.repeat(DM_BODY_MAX_LENGTH);
    expect(emojis.length).toBe(DM_BODY_MAX_LENGTH * 2);
    expect(countDmCharacters(emojis)).toBe(DM_BODY_MAX_LENGTH);
    const sent = await send(ana, conversationId, emojis);
    expect(sent.body).toBe(emojis);
    for (const body of [`${emojis}a`, '', '  \n\t ', 'nulo\u0000aqui', 42, null, undefined]) {
      await expect(sendDirectMessage(db, ana.id, conversationId, { body })).rejects.toMatchObject({
        code: 'validation_failed',
        status: 400,
        errors: [{ path: 'body.body' }],
      });
    }
    // A prévia corta em pontos de código, sem partir o emoji.
    const preview = (await listDmConversations(db, bia.id)).items[0]?.preview ?? '';
    expect(countDmCharacters(preview)).toBe(140);
    expect(preview.endsWith('…')).toBe(true);
    expect(preview).not.toContain('�');
  });

  it('pagina o histórico por cursor, do mais novo ao mais antigo', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const ids: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      ids.push((await send(index % 2 ? ana : bia, conversationId, `Mensagem ${index}`)).id);
    }
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await listDmMessages(db, bia.id, conversationId, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...ids].reverse());
    for (const limit of [0, DM_HISTORY_PAGE_SIZE + 1, '2']) {
      await expect(listDmMessages(db, bia.id, conversationId, { limit })).rejects.toMatchObject({
        code: 'validation_failed',
      });
    }
    await expect(
      listDmMessages(db, bia.id, conversationId, { cursor: 'não é cursor' }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('conversa de terceiros não existe: 404 em toda operação', async () => {
    const [ana, bia, intrusa] = [await student(), await student(), await student()];
    const conversationId = await open(ana, bia);
    const message = await send(ana, conversationId);
    const calls = [
      () => getDmConversation(db, intrusa.id, conversationId),
      () => listDmMessages(db, intrusa.id, conversationId),
      () => sendDirectMessage(db, intrusa.id, conversationId, { body: 'Oi' }),
      () => markDmConversationRead(db, intrusa.id, conversationId),
      () => updateDmConversation(db, intrusa.id, conversationId, { muted: true }),
      () => deleteDirectMessage(db, intrusa.id, message.id),
      // O outro participante também não apaga a mensagem alheia.
      () => deleteDirectMessage(db, bia.id, message.id),
      () => getDmConversation(db, ana.id, randomUUID()),
      () => getDmConversation(db, ana.id, 'não-é-uuid'),
      () => deleteDirectMessage(db, ana.id, 'não-é-uuid'),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({ code: 'not_found', status: 404 });
    }
    expect((await listDmConversations(db, intrusa.id)).items).toEqual([]);
    expect(await getDmUnreadCount(db, intrusa.id)).toBe(0);
  });
});

describe('bloqueio, recusa e indisponibilidade', () => {
  it('após o bloqueio nenhum dos dois envia, e a resposta não revela o motivo', async () => {
    const [ana, bia, cora] = [await student(), await student(), await student()];
    const conversationId = await open(ana, bia);
    await send(ana, conversationId);
    await blockMember(db, bia.id, ana.id);

    const blocked = await send(ana, conversationId).catch((error: unknown) => error);
    const blocker = await send(bia, conversationId).catch((error: unknown) => error);
    expect(blocked).toMatchObject({ code: 'dm_unavailable', status: 403 });
    expect(blocker).toMatchObject({ code: 'dm_unavailable', status: 403 });

    // A mesma resposta de quem só desligou "aceito mensagens de alunos".
    const withCora = await open(ana, cora);
    await updateMyProfile(db, cora.id, { acceptsDm: false });
    const refused = await send(ana, withCora).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'dm_unavailable' });
    const shape = (error: unknown) => {
      const { code, status, title, detail, extras } = error as Record<string, unknown>;
      return { code, status, title, detail, extras };
    };
    expect(shape(blocked)).toEqual(shape(refused));

    // O bloqueado continua lendo o histórico, vê a conversa como indisponível e sem presença.
    await touchLastSeen(db, bia.id);
    const seen = await getDmConversation(db, ana.id, conversationId);
    expect(seen).toMatchObject({ canSend: false, sendBlock: 'unavailable' });
    expect(seen.peer.presence).toBeNull();
    expect((await getDmConversation(db, bia.id, conversationId)).sendBlock).toBe('unavailable');

    // Sem conversa anterior, quem foi bloqueado recebe o mesmo 404 do perfil.
    const dora = await student();
    await blockMember(db, dora.id, ana.id);
    await expect(openDmConversation(db, ana.id, dora.handle)).rejects.toMatchObject({
      status: 404,
    });
    // E quem bloqueou não inicia conversa com o bloqueado.
    await expect(openDmConversation(db, dora.id, ana.handle)).rejects.toMatchObject({
      code: 'dm_unavailable',
    });

    await unblockMember(db, bia.id, ana.id);
    await expect(send(ana, conversationId)).resolves.toMatchObject({ mine: true });
  });

  it('quem não aceita mensagens de alunos ainda recebe da equipe', async () => {
    const [ana, bia, professora] = [await student(), await student(), await staff()];
    await updateMyProfile(db, bia.id, { acceptsDm: false });
    await expect(openDmConversation(db, ana.id, bia.handle)).rejects.toMatchObject({
      code: 'dm_unavailable',
    });
    const conversationId = await open(professora, bia);
    await expect(send(professora, conversationId)).resolves.toMatchObject({ mine: true });
    await expect(send(bia, conversationId)).resolves.toMatchObject({ mine: true });
  });

  it('suspenso não envia; removido e suspenso full deixam a conversa somente leitura', async () => {
    const [ana, bia, cora, dora] = [
      await student(),
      await student(),
      await student(),
      await student(),
    ];
    const withBia = await open(ana, bia);
    const withCora = await open(ana, cora);
    const withDora = await open(ana, dora);
    await send(ana, withBia);
    await send(bia, withBia, 'Resposta da Bia');

    await suspend(dora.id, 'posting');
    await expect(send(dora, withDora)).rejects.toMatchObject({ code: 'dm_suspended', status: 403 });
    await expect(openDmConversation(db, dora.id, bia.handle)).rejects.toMatchObject({
      code: 'dm_suspended',
    });
    // Quem está suspenso para publicar continua lendo e recebendo.
    await expect(send(ana, withDora)).resolves.toMatchObject({ mine: true });
    expect((await listDmMessages(db, dora.id, withDora)).items).toHaveLength(1);

    await suspend(cora.id, 'full');
    await expect(send(ana, withCora)).rejects.toMatchObject({ code: 'dm_unavailable' });
    await expect(getDmConversation(db, cora.id, withCora)).rejects.toMatchObject({ status: 404 });

    await sql`UPDATE users SET deleted_at = now() WHERE id = ${bia.id}`.execute(db);
    await expect(send(ana, withBia)).rejects.toMatchObject({ code: 'dm_unavailable' });
    const seen = await getDmConversation(db, ana.id, withBia);
    expect(seen.peer).toMatchObject({
      name: 'Usuário removido',
      handle: null,
      avatarUrl: null,
      removed: true,
      presence: null,
    });
    expect(seen).toMatchObject({ canSend: false, preview: 'Resposta da Bia' });
    expect((await listDmMessages(db, ana.id, withBia)).items).toHaveLength(2);
  });
});

describe('limites por remetente', () => {
  it('a 31ª mensagem do mesmo minuto é recusada com o tempo de espera', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    for (let index = 1; index <= 30; index += 1) {
      await send(ana, conversationId, `Mensagem ${index}`);
    }
    const refused = await send(ana, conversationId, 'A 31ª').catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'rate_limited', status: 429 });
    const retry = (refused as { extras: { retryAfterSeconds: number } }).extras.retryAfterSeconds;
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    // O limite é do remetente: a outra pessoa segue enviando.
    await expect(send(bia, conversationId)).resolves.toMatchObject({ mine: true });
    // Passado o minuto, volta a enviar.
    await age(ana.id, 2);
    await expect(send(ana, conversationId, 'De volta')).resolves.toMatchObject({ mine: true });
  });

  it('envios simultâneos não passam do limite', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    for (let index = 1; index <= 28; index += 1) await send(ana, conversationId);
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => send(ana, conversationId, 'Ao mesmo tempo')),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(2);
    for (const result of results) {
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ code: 'rate_limited' });
    }
  });

  it('10 conversas novas por dia para o aluno; a equipe não tem esse limite', async () => {
    const ana = await student();
    const peers: TestUser[] = [];
    for (let index = 0; index < 12; index += 1) peers.push(await staff());
    for (const peer of peers.slice(0, 10)) {
      await send(ana, await open(ana, peer));
      // Fora da janela do limite por minuto, dentro da do dia.
      await age(ana.id, 2);
    }
    // A 11ª: nem abre conversa nova, nem estreia numa aberta pelo outro lado.
    const refused = await openDmConversation(db, ana.id, peers[10]?.handle).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: 'rate_limited', status: 429 });
    const retry = (refused as { extras: { retryAfterSeconds: number } }).extras.retryAfterSeconds;
    expect(retry).toBeGreaterThan(23 * 3600);
    expect(retry).toBeLessThanOrEqual(24 * 3600);
    const invited = await open(peers[11] as TestUser, ana);
    await expect(send(ana, invited)).rejects.toMatchObject({ code: 'rate_limited' });
    // Conversa em que já escreveu não é nova.
    const old = await open(ana, peers[0] as TestUser);
    await expect(send(ana, old)).resolves.toMatchObject({ mine: true });
    // No dia seguinte o limite recomeça.
    await age(ana.id, 24 * 60);
    await expect(send(ana, invited)).resolves.toMatchObject({ mine: true });

    const professora = await staff();
    for (const peer of peers.slice(0, 11)) {
      await send(professora, await open(professora, peer));
      await age(professora.id, 2);
    }
  });
});

describe('apagar e ocultar', () => {
  it('o autor apaga em até 15 minutos; a mensagem vira "apagada" para os dois', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const secret = `apagar-${randomUUID()}`;
    const message = await send(ana, conversationId, secret);
    expect(await getDmUnreadCount(db, bia.id)).toBe(1);

    const deleted = await deleteDirectMessage(db, ana.id, message.id);
    expect(deleted).toMatchObject({
      id: message.id,
      body: null,
      state: 'deleted',
      canDelete: false,
    });
    const sent = await eventsOf(message.id, 'dm.message.deleted', 2);
    expect(sent.map((e) => e.userId).sort()).toEqual([ana.id, bia.id].sort());
    expect(sent[0]?.data).toEqual({ conversationId, messageId: message.id });

    for (const reader of [ana, bia]) {
      const page = await listDmMessages(db, reader.id, conversationId);
      expect(page.items[0]).toMatchObject({ body: null, state: 'deleted' });
      expect(JSON.stringify(page)).not.toContain(secret);
      const item = (await listDmConversations(db, reader.id)).items[0];
      expect(item).toMatchObject({ preview: null, previewState: 'deleted' });
    }
    expect(await getDmUnreadCount(db, bia.id)).toBe(0);
    // Idempotente, sem evento novo.
    await expect(deleteDirectMessage(db, ana.id, message.id)).resolves.toMatchObject({
      state: 'deleted',
    });
    expect(
      events.filter((e) => e.kind === 'dm.message.deleted' && e.data.messageId === message.id),
    ).toHaveLength(2);

    const old = await send(ana, conversationId, 'Mensagem antiga');
    await age(ana.id, 16);
    expect((await listDmMessages(db, ana.id, conversationId)).items[0]).toMatchObject({
      id: old.id,
      canDelete: false,
    });
    await expect(deleteDirectMessage(db, ana.id, old.id)).rejects.toMatchObject({
      code: 'dm_delete_window_expired',
      status: 422,
    });
  });

  it('mensagem ocultada pela moderação: o destinatário não recebe o corpo, o autor sim', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const secret = `ocultar-${randomUUID()}`;
    const message = await send(ana, conversationId, secret);
    await sql`
      UPDATE messages SET hidden_at = now(), hidden_by = ${admin.actor.id}
       WHERE id = ${message.id}`.execute(db);

    const forBia = await listDmMessages(db, bia.id, conversationId);
    expect(forBia.items[0]).toMatchObject({ body: null, state: 'hidden', mine: false });
    const inbox = await listDmConversations(db, bia.id);
    expect(inbox.items[0]).toMatchObject({ preview: null, previewState: 'hidden' });
    expect(JSON.stringify([forBia, inbox])).not.toContain(secret);

    const forAna = await listDmMessages(db, ana.id, conversationId);
    expect(forAna.items[0]).toMatchObject({ body: secret, state: 'hidden', mine: true });
    expect((await listDmConversations(db, ana.id)).items[0]).toMatchObject({
      preview: secret,
      previewState: null,
    });
  });
});

describe('silenciar, arquivar e notificar', () => {
  it('arquivar tira da lista e do contador até a próxima mensagem; silenciar tira do contador', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    await send(ana, conversationId);
    expect(await getDmUnreadCount(db, bia.id)).toBe(1);

    const archived = await updateDmConversation(db, bia.id, conversationId, { archived: true });
    expect(archived).toMatchObject({ archived: true, muted: false, unread: 1 });
    expect((await listDmConversations(db, bia.id)).items).toEqual([]);
    expect((await listDmConversations(db, bia.id, { archived: true })).items).toHaveLength(1);
    expect(await getDmUnreadCount(db, bia.id)).toBe(0);
    // Vale só para quem arquivou.
    expect((await listDmConversations(db, ana.id)).items).toHaveLength(1);

    await send(ana, conversationId, 'Mensagem nova');
    expect((await listDmConversations(db, bia.id)).items[0]).toMatchObject({
      archived: false,
      unread: 2,
    });
    expect(await getDmUnreadCount(db, bia.id)).toBe(2);

    const muted = await updateDmConversation(db, bia.id, conversationId, { muted: true });
    expect(muted).toMatchObject({ muted: true, archived: false });
    expect(await getDmUnreadCount(db, bia.id)).toBe(0);
    // O contador da conversa continua, e o evento SSE também.
    const quiet = await send(ana, conversationId, 'Em silêncio');
    expect((await eventsOf(quiet.id, 'dm.message.created', 2)).map((e) => e.userId)).toContain(
      bia.id,
    );
    expect((await listDmConversations(db, bia.id)).items[0]).toMatchObject({
      muted: true,
      unread: 3,
    });
    expect(
      await updateDmConversation(db, bia.id, conversationId, { muted: false, archived: false }),
    ).toMatchObject({ muted: false, archived: false });

    for (const input of [{}, { muted: 'sim' }, { archived: 1 }]) {
      await expect(updateDmConversation(db, bia.id, conversationId, input)).rejects.toMatchObject({
        code: 'validation_failed',
      });
    }
    await expect(listDmConversations(db, bia.id, { archived: 'sim' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
  });

  it('pagina a lista de conversas pela última mensagem', async () => {
    const ana = await student();
    const order: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const peer = await staff();
      const conversationId = await open(peer, ana);
      await send(peer, conversationId);
      order.unshift(conversationId);
    }
    const first = await listDmConversations(db, ana.id, { limit: 2 });
    expect(first.items.map(({ id }) => id)).toEqual(order.slice(0, 2));
    expect(first.nextCursor).not.toBeNull();
    const second = await listDmConversations(db, ana.id, { limit: 2, cursor: first.nextCursor });
    expect(second.items.map(({ id }) => id)).toEqual(order.slice(2));
    expect(second.nextCursor).toBeNull();
    expect(await getDmUnreadCount(db, ana.id)).toBe(3);
  });

  it('dm.received só para desconectado, uma por conversa a cada 15 minutos, nunca silenciada', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const secret = `notificar-${randomUUID()}`;
    await send(ana, conversationId, secret);
    const first = await notifyJobs(bia.id);
    expect(first).toHaveLength(1);
    expect(first[0]?.payload).toMatchObject({
      type: 'dm.received',
      userId: bia.id,
      actorId: ana.id,
      targetType: 'conversation',
      targetId: conversationId,
      data: { senderName: ana.name, senderHandle: ana.handle },
    });
    expect(JSON.stringify(first)).not.toContain(secret);
    // O remetente não é notificado da própria mensagem.
    expect(await notifyJobs(ana.id)).toHaveLength(0);

    // Dentro dos 15 minutos: nada.
    await send(ana, conversationId);
    expect(await notifyJobs(bia.id)).toHaveLength(1);

    const rewind = (minutes: number) =>
      sql`
      UPDATE conversation_members
         SET last_notified_at = now() - make_interval(mins => ${minutes})
       WHERE conversation_id = ${conversationId} AND user_id = ${bia.id}`.execute(db);
    await rewind(16);
    await send(ana, conversationId);
    expect(await notifyJobs(bia.id)).toHaveLength(2);

    // Silenciada: não notifica, mesmo passado o intervalo.
    await rewind(16);
    await updateDmConversation(db, bia.id, conversationId, { muted: true });
    await send(ana, conversationId);
    expect(await notifyJobs(bia.id)).toHaveLength(2);
    await updateDmConversation(db, bia.id, conversationId, { muted: false });

    // Conectada (vista há menos de 2 minutos): não notifica.
    await touchLastSeen(db, bia.id);
    await send(ana, conversationId);
    expect(await notifyJobs(bia.id)).toHaveLength(2);

    // Vista há mais de 2 minutos: volta a notificar.
    await sql`
      UPDATE profiles SET last_seen_at = now() - interval '3 minutes'
       WHERE user_id = ${bia.id}`.execute(db);
    await send(ana, conversationId);
    expect(await notifyJobs(bia.id)).toHaveLength(3);
  });
});

describe('busca de destinatário', () => {
  it('devolve só quem o remetente pode iniciar conversa, online primeiro', async () => {
    const tag = `Busca${RUN}${randomUUID().slice(0, 6)}`;
    const ana = await student(`${tag} Ana`);
    const online = await student(`${tag} Zuleica`);
    const offline = await student(`${tag} Bruna`);
    const professora = await member({ role: 'instructor', name: `${tag} Professora` });
    const semAcesso = await member({ name: `${tag} Sem Acesso` });
    const recusa = await student(`${tag} Recusa`);
    const bloqueou = await student(`${tag} Bloqueou`);
    const bloqueada = await student(`${tag} Bloqueada`);
    const suspensa = await student(`${tag} Suspensa`);
    const oculta = await student(`${tag} Oculta`);
    await updateMyProfile(db, recusa.id, { acceptsDm: false });
    await updateMyProfile(db, oculta.id, { directoryVisible: false });
    await blockMember(db, bloqueou.id, ana.id);
    await blockMember(db, ana.id, bloqueada.id);
    await suspend(suspensa.id, 'full');
    await touchLastSeen(db, online.id);
    const existing = await open(ana, offline);

    const found = await searchDmRecipients(db, ana.id, { q: tag.toUpperCase() });
    expect(found.map(({ userId }) => userId)).toEqual([online.id, offline.id, professora.id]);
    expect(found[0]).toMatchObject({
      handle: online.handle,
      name: online.name,
      badge: 'student',
      presence: { online: true },
      conversationId: null,
    });
    expect(found[1]).toMatchObject({ conversationId: existing, presence: null });
    expect(found[2]?.badge).toBe('instructor');
    // Cada resultado pode mesmo ser iniciado.
    for (const item of found) {
      await expect(openDmConversation(db, ana.id, item.handle)).resolves.toBeTruthy();
    }

    // Por handle, com `@`; quem saiu do diretório só pelo handle exato.
    expect((await searchDmRecipients(db, ana.id, { q: `@${online.handle}` }))[0]?.userId).toBe(
      online.id,
    );
    expect((await searchDmRecipients(db, ana.id, { q: `@${oculta.handle}` }))[0]?.userId).toBe(
      oculta.id,
    );

    // A equipe vê todos os que existem; aluno sem acesso ou suspenso não vê ninguém.
    const forStaff = await searchDmRecipients(db, professora.id, { q: tag, limit: 20 });
    expect(forStaff.map(({ userId }) => userId).sort()).toEqual(
      [ana, online, offline, semAcesso, recusa, bloqueou, bloqueada, oculta]
        .map(({ id }) => id)
        .sort(),
    );
    expect(await searchDmRecipients(db, semAcesso.id, { q: tag })).toEqual([]);
    await suspend(offline.id, 'posting');
    expect(await searchDmRecipients(db, offline.id, { q: tag })).toEqual([]);

    for (const input of [
      {},
      { q: '  ' },
      { q: 'x'.repeat(101) },
      { q: tag, limit: 21 },
      { q: 7 },
    ]) {
      await expect(searchDmRecipients(db, ana.id, input)).rejects.toMatchObject({
        code: 'validation_failed',
      });
    }
    // Curingas do LIKE são texto.
    expect(await searchDmRecipients(db, ana.id, { q: '%_%' })).toEqual([]);
  });
});

describe('o corpo da mensagem não vaza', () => {
  it('não aparece em evento, tarefa, notificação, auditoria, erro nem log', async () => {
    const [ana, bia] = [await student(), await student()];
    const conversationId = await open(ana, bia);
    const secret = `corpo-secreto-${randomUUID()}`;
    const before = events.length;
    const message = await send(ana, conversationId, `Texto ${secret} da mensagem`);
    await markDmConversationRead(db, bia.id, conversationId);
    await eventsOf(message.id, 'dm.message.read', 1);
    await deleteDirectMessage(db, ana.id, message.id);
    await eventsOf(message.id, 'dm.message.deleted', 2);

    const mine = events.slice(before);
    expect(mine.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(mine)).not.toContain(secret);
    for (const event of mine.filter((e) => e.data.conversationId === conversationId)) {
      expect(Object.keys(event.data).sort()).toEqual(['conversationId', 'messageId']);
    }

    const leaks = await sql<{ place: string }>`
      SELECT 'jobs' AS place FROM jobs WHERE payload::text LIKE ${`%${secret}%`}
      UNION ALL
      SELECT 'notifications' FROM notifications n WHERE to_jsonb(n)::text LIKE ${`%${secret}%`}
      UNION ALL
      SELECT 'audit_log' FROM audit_log a WHERE to_jsonb(a)::text LIKE ${`%${secret}%`}`.execute(
      db,
    );
    expect(leaks.rows).toEqual([]);

    // Erros de validação e de regra não citam o texto.
    const long = `${secret}${'x'.repeat(DM_BODY_MAX_LENGTH)}`;
    const invalid = await send(ana, conversationId, long).catch((error: unknown) => error);
    expect(invalid).toMatchObject({ code: 'validation_failed' });
    await blockMember(db, bia.id, ana.id);
    const refused = await send(ana, conversationId, secret).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'dm_unavailable' });
    for (const error of [invalid, refused] as Error[]) {
      const { message: text, stack, ...fields } = error;
      expect(JSON.stringify({ text, stack, ...fields })).not.toContain(secret);
    }
    await unblockMember(db, bia.id, ana.id);

    // Se uma mensagem ou uma conversa for parar num log, o texto sai mascarado.
    const fresh = await send(ana, conversationId, `Outra ${secret}`);
    const conversation = await getDmConversation(db, bia.id, conversationId);
    expect(conversation.preview).toContain(secret);
    const lines: string[] = [];
    const logger = createLogger({ service: 'teste', write: (line) => lines.push(line) });
    logger.info('mensagem enviada', { message: fresh, conversation, input: { body: fresh.body } });
    logger.error('falhou', { error: invalid, request: { body: { body: `x ${secret}` } } });
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain(secret);
    expect(lines[0]).toContain(fresh.id);
  });

  it('a redação cobre o corpo e a prévia, sem esconder o corpo de uma requisição', () => {
    for (const key of ['body', 'Body', 'message_body', 'messageBody', 'preview', 'last_body']) {
      expect(isPrivateTextKey(key)).toBe(true);
    }
    for (const key of ['bodyHtml', 'previewId', 'bodyMd', 'requestBody']) {
      expect(isPrivateTextKey(key)).toBe(false);
    }
    expect(
      redact({ body: 'texto privado', preview: 'trecho', other: { body: { email: 'a@b.test' } } }),
    ).toEqual({ body: REDACTED, preview: REDACTED, other: { body: { email: 'a@b.test' } } });
    expect(redact({ body: null, preview: undefined })).toEqual({ body: null });
  });
});
