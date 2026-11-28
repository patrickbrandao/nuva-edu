import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  blockMember,
  type CatalogRequest,
  changeMyProfileHandle,
  closeDatabase,
  createAccount,
  createCourse,
  createDatabase,
  createForumCategory,
  createForumPost,
  createForumTopic,
  createLastSeenMemo,
  createLesson,
  createModule,
  type Database,
  findOrphanImageIds,
  followMember,
  getMemberProfile,
  getMyProfile,
  getUserProfileForStaff,
  grantEntitlement,
  isBlockedBetween,
  isProvisionalProfileHandle,
  isReservedProfileHandle,
  listMemberActivity,
  listMemberFollowers,
  listMemberFollowing,
  listMemberHighlights,
  listMembers,
  listMyBlocks,
  normalizeProfileHandle,
  PROFILE_COMPLETENESS_WEIGHTS,
  PROFILE_RESERVED_HANDLES,
  profileBadge,
  profileCompleteness,
  profileHandleHasSuffix,
  publishCourse,
  type Role,
  resolveUserTimezone,
  setAvatar,
  setProfileCover,
  touchLastSeen,
  unblockMember,
  unfollowMember,
  updateMyProfile,
} from '../../src/index.ts';

// Os cenários montam curso, fórum e várias contas: com a máquina carregada passam dos 5 s.
vi.setConfig({ testTimeout: 30_000 });

let db: Database;
let admin: CatalogRequest;
/** Prefixo único da execução: os nomes (e os handles derivados) não colidem entre testes. */
const RUN = randomUUID().slice(0, 8);
let counter = 0;

interface TestUser {
  id: string;
  handle: string;
  name: string;
  email: string;
}

async function member(
  options: { role?: Role; name?: string; verified?: boolean } = {},
): Promise<TestUser> {
  counter += 1;
  const name = options.name ?? `Membro ${RUN} n${counter}x`;
  const email = `perfil-${randomUUID()}@example.test`;
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email,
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
  return { id, handle: profile.handle, name, email };
}

async function suspend(userId: string, kind: 'posting' | 'full'): Promise<void> {
  await sql`
    UPDATE users
       SET suspended_kind = ${kind}, suspended_at = now(), suspended_reason = 'Teste'
     WHERE id = ${userId}`.execute(db);
}

async function image(ownerId: string, purpose: string, ageHours = 0): Promise<string> {
  const row = await sql<{ id: string }>`
    INSERT INTO images (owner_user_id, purpose, original_width, original_height, created_at)
    VALUES (${ownerId}, ${purpose}, 10, 10, now() - make_interval(secs => ${ageHours * 3600}))
    RETURNING id`.execute(db);
  return (row.rows[0] as { id: string }).id;
}

async function jobs(type: string, userId: string) {
  return db
    .selectFrom('jobs')
    .select(['id', 'payload'])
    .where('type', '=', type)
    .where(sql<boolean>`payload->>'userId' = ${userId}`)
    .execute();
}

const FULL_PROFILE = {
  headline: 'Desenvolvedora',
  city: 'Recife',
  aboutMd: 'Gosto de **ensinar**.',
  links: [{ label: 'Site', url: 'https://example.test/eu' }],
  skills: ['TypeScript'],
};

beforeAll(async () => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 4 });
  const boss = await member({ role: 'admin', name: `Diretora ${RUN}` });
  admin = { actor: { id: boss.id, role: 'admin' }, context: { ip: '127.0.0.1' } };
});

afterAll(async () => {
  await closeDatabase(db);
});

describe('completude', () => {
  it('os pesos somam 100 e só todos os itens dão 100%', () => {
    expect(Object.values(PROFILE_COMPLETENESS_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    const all = {
      name: 'Ana',
      avatarImageId: randomUUID(),
      headline: 'Dev',
      aboutMd: 'Olá',
      city: 'Natal',
      links: [{ label: 'a', url: 'https://a.test' }],
      skills: ['x'],
      handle: 'ana-lima',
    };
    expect(profileCompleteness(all)).toMatchObject({ percent: 100, nextStep: null });
    const keys = ['avatarImageId', 'headline', 'aboutMd', 'city'] as const;
    for (const key of keys) {
      expect(profileCompleteness({ ...all, [key]: null }).percent).toBeLessThan(100);
    }
    expect(profileCompleteness({ ...all, links: [] }).percent).toBe(90);
    expect(profileCompleteness({ ...all, skills: [] }).percent).toBe(95);
    expect(profileCompleteness({ ...all, headline: null })).toMatchObject({
      percent: 75,
      nextStep: 'headline',
    });
  });

  it('handle com sufixo numérico e handle provisório não contam', () => {
    const base = {
      name: 'Ana',
      avatarImageId: null,
      headline: null,
      aboutMd: null,
      city: null,
      links: [],
      skills: [],
    };
    expect(profileCompleteness({ ...base, handle: 'ana-lima' }).percent).toBe(20);
    expect(profileCompleteness({ ...base, handle: 'ana-lima-2' }).percent).toBe(15);
    expect(profileCompleteness({ ...base, handle: 'membro-0123456789ab' }).percent).toBe(15);
    expect(profileHandleHasSuffix('membro-abcdefabcdef')).toBe(true);
    expect(isProvisionalProfileHandle('membro-abcdefabcdef')).toBe(true);
    expect(profileHandleHasSuffix('ana')).toBe(false);
  });

  it('chegar a 100% enfileira profile.completed uma vez, na escrita que completa', async () => {
    const user = await member();
    expect((await getMyProfile(db, user.id)).completeness.percent).toBe(20);
    await updateMyProfile(db, user.id, FULL_PROFILE);
    const partial = await getMyProfile(db, user.id);
    expect(partial.completeness).toMatchObject({ percent: 85, nextStep: 'avatar' });
    expect(await jobs('gamification.award', user.id)).toHaveLength(0);

    const avatar = await image(user.id, 'avatar');
    await setAvatar(db, { userId: user.id, imageId: avatar });
    expect((await getMyProfile(db, user.id)).completeness.percent).toBe(100);
    const awards = await jobs('gamification.award', user.id);
    expect(awards).toHaveLength(1);
    expect(awards[0]?.payload).toMatchObject({
      action: 'profile.completed',
      refType: 'profile',
      refId: user.id,
    });
    // Outra escrita com 100% não enfileira de novo.
    await updateMyProfile(db, user.id, { city: 'Olinda' });
    expect(await jobs('gamification.award', user.id)).toHaveLength(1);
    const row = await db
      .selectFrom('profiles')
      .select('completeness')
      .where('userId', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row.completeness).toBe(100);
  });
});

describe('handle', () => {
  it('o cadastro deriva o handle do nome, com sufixo na colisão e nos reservados', async () => {
    const name = `José Antônio ${RUN}`;
    const first = await member({ name });
    const second = await member({ name });
    const third = await member({ name });
    expect(first.handle).toBe(`jose-antonio-${RUN}`);
    expect(second.handle).toBe(`jose-antonio-${RUN}-2`);
    expect(third.handle).toBe(`jose-antonio-${RUN}-3`);
    const rows = await db
      .selectFrom('profiles')
      .select(['handle', 'completeness', 'handleChangedAt'])
      .where('userId', 'in', [first.id, second.id])
      .orderBy('handle')
      .execute();
    expect(rows.map((row) => row.completeness)).toEqual([20, 15]);
    expect(rows[0]?.handleChangedAt).toBeNull();

    const reserved = await member({ name: 'Suporte' });
    expect(reserved.handle).toMatch(/^suporte-\d+$/);
    const short = await member({ name: 'Jô' });
    expect(isProvisionalProfileHandle(short.handle)).toBe(true);
    const long = await member({ name: `${'a'.repeat(40)} ${RUN}` });
    expect(long.handle.length).toBeLessThanOrEqual(30);
  });

  it('cadastros simultâneos com o mesmo nome não quebram nem repetem handle', async () => {
    const name = `Gêmeas ${RUN}`;
    const created = await Promise.all([member({ name }), member({ name }), member({ name })]);
    expect(new Set(created.map((user) => user.handle)).size).toBe(3);
  });

  it('formato, reservado e duplicado são recusados', async () => {
    const user = await member();
    const other = await member();
    for (const bad of ['ab', 'Com-Maiuscula', 'com espaço', 'a'.repeat(31), 'acentuação', 42]) {
      await expect(changeMyProfileHandle(db, user.id, bad)).rejects.toMatchObject({
        status: 422,
        code: 'handle_invalid',
      });
    }
    for (const reserved of ['admin', 'equipe', 'suporte', 'todos', 'membros', 'novidades']) {
      expect(isReservedProfileHandle(reserved)).toBe(true);
      await expect(changeMyProfileHandle(db, user.id, reserved)).rejects.toMatchObject({
        status: 422,
        code: 'handle_reserved',
      });
    }
    expect(PROFILE_RESERVED_HANDLES).toContain('meus-cursos');
    await expect(changeMyProfileHandle(db, user.id, other.handle)).rejects.toMatchObject({
      status: 409,
      code: 'handle_taken',
    });
    expect(normalizeProfileHandle(' @ana-lima ')).toBe('ana-lima');
  });

  it('a primeira troca é na hora; a segunda só depois de 30 dias', async () => {
    const user = await member();
    const wanted = `troca-${randomUUID().slice(0, 8)}`;
    // O mesmo handle de hoje não gasta a vez.
    expect(await changeMyProfileHandle(db, user.id, user.handle)).toMatchObject({
      handle: user.handle,
      handleChangedAt: null,
      nextChangeAt: null,
    });
    const changed = await changeMyProfileHandle(db, user.id, `@${wanted}`);
    expect(changed.handle).toBe(wanted);
    expect(changed.nextChangeAt).toBeInstanceOf(Date);
    const mine = await getMyProfile(db, user.id);
    expect(mine.handle).toBe(wanted);
    expect(mine.handleChange.nextChangeAt).toBeInstanceOf(Date);

    const again = `outra-${randomUUID().slice(0, 8)}`;
    const refused = await changeMyProfileHandle(db, user.id, again).catch((error) => error);
    expect(refused).toMatchObject({ status: 422, code: 'handle_change_too_soon' });
    expect(typeof refused.extras.nextChangeAt).toBe('string');

    await sql`UPDATE profiles SET handle_changed_at = now() - interval '31 days'
               WHERE user_id = ${user.id}`.execute(db);
    expect((await getMyProfile(db, user.id)).handleChange.nextChangeAt).toBeNull();
    expect((await changeMyProfileHandle(db, user.id, again)).handle).toBe(again);
    // O handle antigo fica livre.
    const other = await member();
    expect((await changeMyProfileHandle(db, other.id, wanted)).handle).toBe(wanted);
  });

  it('trocar o provisório por um handle sem sufixo completa o item da completude', async () => {
    const user = await member({ name: 'Jô' });
    expect((await getMyProfile(db, user.id)).completeness.percent).toBe(15);
    await changeMyProfileHandle(db, user.id, `jo-${randomUUID().slice(0, 8).replace(/\d/g, 'a')}x`);
    expect((await getMyProfile(db, user.id)).completeness.percent).toBe(20);
  });
});

describe('edição', () => {
  it('grava os campos, saneia o sobre e limpa com nulo ou vazio', async () => {
    const user = await member();
    await updateMyProfile(db, user.id, {
      name: '  Nome Novo  ',
      headline: ' Título ',
      city: 'Recife',
      aboutMd: 'Texto <script>alert(1)</script> com [link](javascript:alert(1)) e **negrito**.',
      links: [{ label: ' Portfólio ', url: 'https://example.test/p' }],
      skills: ['React', 'react', '  Node   JS '],
      available: true,
      acceptsDm: false,
      timezone: 'America/Recife',
    });
    const mine = await getMyProfile(db, user.id);
    expect(mine).toMatchObject({
      name: 'Nome Novo',
      headline: 'Título',
      city: 'Recife',
      links: [{ label: 'Portfólio', url: 'https://example.test/p' }],
      skills: ['React', 'Node JS'],
      available: true,
      acceptsDm: false,
      settings: { timezone: 'America/Recife' },
    });
    expect(mine.aboutMd).toContain('**negrito**');
    expect(mine.aboutHtml).toContain('<strong>negrito</strong>');
    expect(mine.aboutHtml).not.toContain('<script');
    expect(mine.aboutHtml).not.toContain('javascript:');
    expect(await resolveUserTimezone(db, user.id)).toBe('America/Recife');
    expect(mine.activity.timezone).toBe('America/Recife');

    await updateMyProfile(db, user.id, {
      headline: null,
      city: '   ',
      aboutMd: '',
      timezone: null,
    });
    const cleared = await getMyProfile(db, user.id);
    expect(cleared).toMatchObject({ headline: null, city: null, aboutMd: null, aboutHtml: null });
    expect(cleared.settings.timezone).toBeNull();
    expect(await resolveUserTimezone(db, user.id)).not.toBe('America/Recife');
  });

  it('recusa campo fora do formato com 400 e a lista de campos', async () => {
    const user = await member();
    const error = await updateMyProfile(db, user.id, {
      name: '',
      headline: 'x'.repeat(201),
      links: [{ label: 'Inseguro', url: 'http://example.test' }],
      skills: Array.from({ length: 11 }, (_, index) => `s${index}`),
      available: 'sim',
      timezone: 'Marte/Olimpo',
    }).catch((caught) => caught);
    expect(error).toMatchObject({ status: 400, code: 'validation_failed' });
    expect(error.errors.map((item: { path: string }) => item.path)).toEqual([
      'body.name',
      'body.headline',
      'body.links[0].url',
      'body.skills',
      'body.available',
      'body.timezone',
    ]);
    await expect(
      updateMyProfile(db, user.id, {
        links: Array.from({ length: 6 }, () => ({ label: 'a', url: 'https://a.test' })),
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      updateMyProfile(db, user.id, { aboutMd: 'x'.repeat(20_001) }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('suspensão posting impede os textos e o handle, mas não as opções nem seguir', async () => {
    const user = await member();
    const other = await member();
    await suspend(user.id, 'posting');
    for (const patch of [
      { name: 'Outro' },
      { headline: 'x' },
      { aboutMd: 'x' },
      { links: [] },
      { skills: [] },
    ]) {
      await expect(updateMyProfile(db, user.id, patch)).rejects.toMatchObject({
        status: 403,
        code: 'posting_suspended',
      });
    }
    await expect(changeMyProfileHandle(db, user.id, 'qualquer-coisa')).rejects.toMatchObject({
      status: 403,
      code: 'posting_suspended',
    });
    await updateMyProfile(db, user.id, { presenceHidden: true, timezone: 'UTC' });
    expect((await getMyProfile(db, user.id)).settings).toMatchObject({
      presenceHidden: true,
      timezone: 'UTC',
    });
    expect(await followMember(db, user.id, other.handle)).toMatchObject({ following: true });
    // O perfil de quem está com suspensão posting continua aparecendo.
    expect((await getMemberProfile(db, other.id, user.handle)).userId).toBe(user.id);
    expect(
      (await listMembers(db, other.id, { q: user.handle })).items.map((item) => item.userId),
    ).toContain(user.id);
  });

  it('a capa exige imagem profile_cover do próprio usuário e conta como referência', async () => {
    const user = await member();
    const other = await member();
    const cover = await image(user.id, 'profile_cover', 48);
    const avatar = await image(user.id, 'avatar', 48);
    const foreign = await image(other.id, 'profile_cover', 48);
    await expect(setProfileCover(db, { userId: user.id, imageId: avatar })).rejects.toMatchObject({
      status: 422,
      code: 'image_purpose_mismatch',
    });
    await expect(setProfileCover(db, { userId: user.id, imageId: foreign })).rejects.toMatchObject({
      status: 404,
    });
    await expect(setProfileCover(db, { userId: user.id, imageId: 'x' })).rejects.toMatchObject({
      status: 404,
    });
    expect(await findOrphanImageIds(db, { limit: 10_000 })).toContain(cover);
    const result = await setProfileCover(db, { userId: user.id, imageId: cover });
    expect(result.cover).toMatchObject({ imageId: cover });
    expect(result.cover?.largeUrl).toContain('1600');
    expect((await getMyProfile(db, user.id)).cover?.imageId).toBe(cover);
    const orphans = await findOrphanImageIds(db, { limit: 10_000 });
    expect(orphans).not.toContain(cover);
    expect(orphans).toContain(avatar);
    expect(await setProfileCover(db, { userId: user.id, imageId: null })).toEqual({ cover: null });
    expect(await findOrphanImageIds(db, { limit: 10_000 })).toContain(cover);
  });
});

describe('leitura do perfil', () => {
  it('terceiro não vê e-mail, documento, completude nem opções; o dono vê o quadro', async () => {
    const owner = await member();
    const viewer = await member();
    await sql`UPDATE users SET tax_id = '39053344705', tax_id_type = 'cpf',
                     full_name = 'Nome Civil Completo'
               WHERE id = ${owner.id}`.execute(db);
    await updateMyProfile(db, owner.id, FULL_PROFILE);

    const seen = await getMemberProfile(db, viewer.id, owner.handle);
    expect(seen).toMatchObject({
      userId: owner.id,
      handle: owner.handle,
      name: owner.name,
      badge: 'student',
      headline: 'Desenvolvedora',
      followers: 0,
      following: 0,
      viewer: { isSelf: false, following: false, followsYou: false, blocked: false },
    });
    expect(seen).not.toHaveProperty('completeness');
    expect(seen).not.toHaveProperty('settings');
    expect(seen).not.toHaveProperty('aboutMd');
    expect(seen.activity.days).toEqual([]);

    const mine = await getMyProfile(db, owner.id);
    expect(mine.completeness.percent).toBe(85);
    expect(mine.completeness.items).toHaveLength(8);
    const self = await getMemberProfile(db, owner.id, `@${owner.handle}`);
    expect(self.viewer.isSelf).toBe(true);
    const staff = await getUserProfileForStaff(db, admin.actor, owner.id);
    const directory = await listMembers(db, viewer.id, { q: owner.handle });
    const followers = await listMemberFollowers(db, viewer.id, owner.handle);

    for (const response of [seen, mine, self, staff, directory, followers]) {
      const text = JSON.stringify(response);
      expect(text).not.toContain(owner.email);
      expect(text).not.toContain('39053344705');
      expect(text).not.toContain('Nome Civil Completo');
      expect(text).not.toMatch(/"(email|taxId|taxIdType|fullName|password)"/);
    }
  });

  it('404 para handle inexistente, conta removida e suspensão full; 403 sem e-mail confirmado', async () => {
    const viewer = await member();
    const removed = await member();
    const suspended = await member();
    const unverified = await member({ verified: false });
    await sql`UPDATE users SET deleted_at = now() WHERE id = ${removed.id}`.execute(db);
    await suspend(suspended.id, 'full');
    for (const handle of [
      'nao-existe-ninguem',
      'Formato Inválido',
      removed.handle,
      suspended.handle,
    ]) {
      await expect(getMemberProfile(db, viewer.id, handle)).rejects.toMatchObject({ status: 404 });
    }
    await expect(getMemberProfile(db, unverified.id, viewer.handle)).rejects.toMatchObject({
      status: 403,
      code: 'email_not_verified',
    });
    await expect(listMembers(db, unverified.id)).rejects.toMatchObject({ status: 403 });
    // O próprio perfil abre mesmo sem confirmação: é a tela de edição da conta.
    expect((await getMyProfile(db, unverified.id)).userId).toBe(unverified.id);
    await expect(getMyProfile(db, randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('a ficha do admin exige users.view_private e mostra conta suspensa', async () => {
    const owner = await member();
    const manager = await member({ role: 'manager' });
    const instructor = await member({ role: 'instructor' });
    await updateMyProfile(db, owner.id, { journeyHidden: true, aboutMd: 'Sobre mim' });
    await suspend(owner.id, 'full');
    const view = await getUserProfileForStaff(db, { id: manager.id, role: 'manager' }, owner.id);
    expect(view).toMatchObject({
      handle: owner.handle,
      aboutMd: 'Sobre mim',
      settings: { journeyHidden: true },
      completenessPercent: 35,
      journey: [],
    });
    for (const actor of [
      { id: instructor.id, role: 'instructor' as const },
      { id: owner.id, role: 'student' as const },
    ]) {
      await expect(getUserProfileForStaff(db, actor, owner.id)).rejects.toMatchObject({
        status: 403,
        code: 'permission_denied',
      });
    }
    await expect(getUserProfileForStaff(db, admin.actor, randomUUID())).rejects.toMatchObject({
      status: 404,
    });
    await expect(getUserProfileForStaff(db, admin.actor, 'x')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('selo de papel: manager e admin aparecem como equipe', () => {
    expect(profileBadge('student')).toBe('student');
    expect(profileBadge('instructor')).toBe('instructor');
    expect(profileBadge('manager')).toBe('staff');
    expect(profileBadge('admin')).toBe('staff');
  });

  it('a jornada mostra só curso publicado com progresso e some quando oculta', async () => {
    const owner = await member();
    const viewer = await member();
    const course = await createCourse(db, admin, {
      title: `Curso da jornada ${randomUUID()}`,
      accessMode: 'open',
    });
    const module = await createModule(db, admin, course.id, { title: 'Módulo' });
    const lessons = [];
    for (const title of ['Aula 1', 'Aula 2']) {
      lessons.push(
        await createLesson(db, admin, module.id, {
          title,
          videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
          status: 'published',
        }),
      );
    }
    await publishCourse(db, admin, course.id);
    expect((await getMemberProfile(db, viewer.id, owner.handle)).journey).toEqual([]);
    await sql`
      INSERT INTO lesson_progress (user_id, lesson_id, course_id, last_opened_at, completed_at, completed_via)
      VALUES (${owner.id}, ${lessons[0]?.id}, ${course.id}, now(), now(), 'manual')`.execute(db);
    const seen = await getMemberProfile(db, viewer.id, owner.handle);
    expect(seen.journey).toHaveLength(1);
    expect(seen.journey?.[0]).toMatchObject({
      course: { id: course.id, title: course.title },
      progress: { percent: 50, state: 'in_progress' },
    });

    await updateMyProfile(db, owner.id, { journeyHidden: true });
    expect((await getMemberProfile(db, viewer.id, owner.handle)).journey).toBeNull();
    // O dono continua vendo a própria jornada.
    expect((await getMyProfile(db, owner.id)).journey).toHaveLength(1);
    expect((await getMemberProfile(db, owner.id, owner.handle)).journey).toHaveLength(1);

    await updateMyProfile(db, owner.id, { journeyHidden: false });
    await sql`UPDATE courses SET status = 'draft' WHERE id = ${course.id}`.execute(db);
    expect((await getMemberProfile(db, viewer.id, owner.handle)).journey).toEqual([]);
  });
});

describe('seguir', () => {
  it('segue uma vez, notifica o seguido, conta e lista; deixar de seguir desfaz', async () => {
    const a = await member();
    const b = await member();
    const c = await member();
    await expect(followMember(db, a.id, a.handle)).rejects.toMatchObject({
      status: 422,
      code: 'follow_self',
    });
    await expect(followMember(db, a.id, 'nao-existe-ninguem')).rejects.toMatchObject({
      status: 404,
    });
    expect(await followMember(db, a.id, b.handle)).toEqual({ following: true, followers: 1 });
    expect(await followMember(db, a.id, b.handle)).toEqual({ following: true, followers: 1 });
    expect(await followMember(db, c.id, b.handle)).toEqual({ following: true, followers: 2 });
    const notices = (await jobs('notify', b.id)).filter(
      (job) => (job.payload as { type?: string }).type === 'follow.created',
    );
    expect(notices).toHaveLength(2);
    expect(notices.map((job) => (job.payload as { actorId: string }).actorId).sort()).toEqual(
      [a.id, c.id].sort(),
    );
    expect(JSON.stringify(notices)).not.toContain(a.email);

    expect(await getMemberProfile(db, a.id, b.handle)).toMatchObject({
      followers: 2,
      following: 0,
      viewer: { following: true, followsYou: false },
    });
    expect(await getMemberProfile(db, b.id, a.handle)).toMatchObject({
      followers: 0,
      following: 1,
      viewer: { following: false, followsYou: true },
    });

    const first = await listMemberFollowers(db, a.id, b.handle, { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).toMatchObject({ userId: c.id, following: false });
    expect(first.nextCursor).not.toBeNull();
    const second = await listMemberFollowers(db, a.id, b.handle, {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.userId)).toEqual([a.id]);
    expect(second.nextCursor).toBeNull();
    expect((await listMemberFollowing(db, b.id, a.handle)).items[0]).toMatchObject({
      userId: b.id,
      handle: b.handle,
    });
    await expect(listMemberFollowers(db, a.id, b.handle, { cursor: 'lixo' })).rejects.toMatchObject(
      { status: 400 },
    );
    await expect(listMemberFollowers(db, a.id, b.handle, { limit: 0 })).rejects.toMatchObject({
      status: 400,
    });

    expect(await unfollowMember(db, a.id, b.handle)).toEqual({ following: false, followers: 1 });
    expect(await unfollowMember(db, a.id, b.handle)).toEqual({ following: false, followers: 1 });
  });
});

describe('bloqueio', () => {
  it('desfaz o seguir nos dois sentidos, esconde o perfil e o diretório do bloqueado', async () => {
    const blocker = await member();
    const blocked = await member();
    const third = await member();
    await followMember(db, blocker.id, blocked.handle);
    await followMember(db, blocked.id, blocker.handle);
    await followMember(db, third.id, blocker.handle);

    const result = await blockMember(db, blocker.id, blocked.id);
    expect(result).toMatchObject({ userId: blocked.id, handle: blocked.handle });
    await blockMember(db, blocker.id, blocked.id);
    const edges = await db
      .selectFrom('follows')
      .select(['followerId', 'followedId'])
      .where((eb) => eb.or([eb('followerId', '=', blocked.id), eb('followedId', '=', blocked.id)]))
      .execute();
    expect(edges).toEqual([]);
    expect(await isBlockedBetween(db, blocked.id, blocker.id)).toBe(true);
    expect(await isBlockedBetween(db, third.id, blocker.id)).toBe(false);

    // Para o bloqueado, o perfil de quem bloqueou é 404 e ele some das listas.
    await expect(getMemberProfile(db, blocked.id, blocker.handle)).rejects.toMatchObject({
      status: 404,
    });
    await expect(followMember(db, blocked.id, blocker.handle)).rejects.toMatchObject({
      status: 404,
    });
    await expect(listMemberFollowers(db, blocked.id, blocker.handle)).rejects.toMatchObject({
      status: 404,
    });
    const forBlocked = await listMembers(db, blocked.id, { q: blocker.handle });
    expect(forBlocked.items).toEqual([]);
    await followMember(db, blocker.id, third.handle);
    expect(
      (await listMemberFollowers(db, blocked.id, third.handle)).items.map((item) => item.userId),
    ).not.toContain(blocker.id);
    // Um terceiro continua vendo.
    expect((await listMembers(db, third.id, { q: blocker.handle })).items).toHaveLength(1);

    // Quem bloqueou ainda abre o perfil do bloqueado (para desbloquear), mas não o segue.
    expect((await getMemberProfile(db, blocker.id, blocked.handle)).viewer.blocked).toBe(true);
    await expect(followMember(db, blocker.id, blocked.handle)).rejects.toMatchObject({
      status: 422,
      code: 'member_blocked',
    });
    expect((await listMyBlocks(db, blocker.id)).items).toEqual([
      expect.objectContaining({ userId: blocked.id, name: blocked.name }),
    ]);

    await unblockMember(db, blocker.id, blocked.id);
    await unblockMember(db, blocker.id, blocked.id);
    expect((await listMyBlocks(db, blocker.id)).items).toEqual([]);
    expect((await getMemberProfile(db, blocked.id, blocker.handle)).viewer.following).toBe(false);
  });

  it('não mira a equipe, a si mesmo nem conta inexistente', async () => {
    const user = await member();
    for (const role of ['instructor', 'manager', 'admin'] as const) {
      const staff = await member({ role });
      await expect(blockMember(db, user.id, staff.id)).rejects.toMatchObject({
        status: 422,
        code: 'block_staff',
      });
    }
    await expect(blockMember(db, user.id, user.id)).rejects.toMatchObject({
      status: 422,
      code: 'block_self',
    });
    await expect(blockMember(db, user.id, randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(blockMember(db, user.id, 'x')).rejects.toMatchObject({ status: 404 });
    await expect(unblockMember(db, user.id, 'x')).rejects.toMatchObject({ status: 404 });
  });

  it('bloqueio antigo não esconde o perfil de quem virou equipe', async () => {
    const blocker = await member();
    const promoted = await member();
    await blockMember(db, blocker.id, promoted.id);
    await sql`UPDATE users SET role = 'manager' WHERE id = ${promoted.id}`.execute(db);
    expect((await getMemberProfile(db, promoted.id, blocker.handle)).userId).toBe(blocker.id);
  });

  it('a lista de bloqueados pagina por cursor', async () => {
    const user = await member();
    const targets = [await member(), await member(), await member()];
    for (const target of targets) await blockMember(db, user.id, target.id);
    const first = await listMyBlocks(db, user.id, { limit: 2 });
    expect(first.items.map((item) => item.userId)).toEqual([targets[2]?.id, targets[1]?.id]);
    const rest = await listMyBlocks(db, user.id, { limit: 2, cursor: first.nextCursor });
    expect(rest.items.map((item) => item.userId)).toEqual([targets[0]?.id]);
    expect(rest.nextCursor).toBeNull();
  });
});

describe('diretório e presença', () => {
  it('filtra por online, disponíveis e equipe; ordena online, pontos e nome; pagina', async () => {
    const tag = `dir${randomUUID().slice(0, 8)}`;
    const viewer = await member({ name: `Zeta ${tag}` });
    const online = await member({ name: `Bia ${tag}` });
    const rich = await member({ name: `Caio ${tag}` });
    const plain = await member({ name: `Ana ${tag}` });
    const hiddenPresence = await member({ name: `Davi ${tag}` });
    const invisible = await member({ name: `Eva ${tag}` });
    const instructor = await member({ name: `Fábio ${tag}`, role: 'instructor' });
    const unverified = await member({ name: `Gil ${tag}`, verified: false });
    const gone = await member({ name: `Hugo ${tag}` });
    await sql`UPDATE users SET deleted_at = now() WHERE id = ${gone.id}`.execute(db);
    await sql`UPDATE profiles SET last_seen_at = now() WHERE user_id IN (${online.id}, ${hiddenPresence.id}, ${invisible.id})`.execute(
      db,
    );
    await sql`UPDATE profiles SET last_seen_at = now() - interval '3 hours' WHERE user_id = ${plain.id}`.execute(
      db,
    );
    await sql`UPDATE profiles SET last_seen_at = now() - interval '40 days' WHERE user_id = ${rich.id}`.execute(
      db,
    );
    await sql`UPDATE profiles SET points_week = 50, points_week_at = now() WHERE user_id = ${rich.id}`.execute(
      db,
    );
    await updateMyProfile(db, hiddenPresence.id, { presenceHidden: true });
    await updateMyProfile(db, invisible.id, { directoryVisible: false, available: true });
    await updateMyProfile(db, plain.id, { available: true });

    const ids = async (query: Parameters<typeof listMembers>[2]) =>
      (await listMembers(db, viewer.id, { q: tag, ...query })).items.map((item) => item.userId);

    // Padrão: alunos. Online primeiro, depois pontos da semana, depois nome.
    expect(await ids({})).toEqual([online.id, rich.id, plain.id, hiddenPresence.id, viewer.id]);
    expect(await ids({ filter: 'online' })).toEqual([online.id]);
    expect(await ids({ filter: 'available' })).toEqual([plain.id]);
    expect(await ids({ filter: 'staff' })).toEqual([instructor.id]);
    const all = await ids({ filter: 'all' });
    expect(all).toContain(instructor.id);
    for (const absent of [invisible, unverified, gone]) expect(all).not.toContain(absent.id);

    // Presença: online, "ativo há", nada acima de 30 dias e nada para quem a oculta.
    const cards = new Map(
      (await listMembers(db, viewer.id, { q: tag })).items.map((item) => [item.userId, item]),
    );
    expect(cards.get(online.id)?.presence).toMatchObject({ online: true });
    expect(cards.get(plain.id)?.presence).toMatchObject({ online: false });
    expect(cards.get(plain.id)?.presence?.lastSeenAt).toBeInstanceOf(Date);
    expect(cards.get(rich.id)?.presence).toBeNull();
    expect(cards.get(hiddenPresence.id)?.presence).toBeNull();
    expect(cards.get(viewer.id)?.presence).toBeNull();
    expect((await getMemberProfile(db, viewer.id, hiddenPresence.handle)).presence).toBeNull();
    expect((await getMemberProfile(db, viewer.id, online.handle)).presence?.online).toBe(true);
    expect(cards.get(rich.id)).toMatchObject({ pointsWeek: 50, badge: 'student' });

    // Fora do diretório, o perfil abre pelo link.
    expect((await getMemberProfile(db, viewer.id, invisible.handle)).userId).toBe(invisible.id);

    // Paginação por cursor, sem repetir nem pular.
    const paged: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await listMembers(db, viewer.id, {
        q: tag,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      paged.push(...page.items.map((item) => item.userId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(paged).toEqual([online.id, rich.id, plain.id, hiddenPresence.id, viewer.id]);

    // O cursor é da listagem que o gerou.
    const first = await listMembers(db, viewer.id, { q: tag, limit: 2 });
    await expect(
      listMembers(db, viewer.id, { q: tag, filter: 'all', cursor: first.nextCursor }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(listMembers(db, viewer.id, { filter: 'amigos' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(listMembers(db, viewer.id, { q: '   ' })).rejects.toMatchObject({ status: 400 });
    await expect(listMembers(db, viewer.id, { limit: 101 })).rejects.toMatchObject({ status: 400 });
  });

  it('busca por nome sem acento e sem caixa, e por trecho do handle', async () => {
    const tag = randomUUID().slice(0, 8);
    const viewer = await member();
    const target = await member({ name: `João Conceição ${tag}` });
    const find = async (q: string) =>
      (await listMembers(db, viewer.id, { q })).items.map((item) => item.userId);
    expect(await find(`joao conceicao ${tag}`)).toEqual([target.id]);
    expect(await find(`JOÃO CONCEIÇÃO ${tag}`)).toEqual([target.id]);
    expect(await find(`ceição ${tag}`)).toEqual([target.id]);
    expect(await find(`@joao-conceicao-${tag}`)).toEqual([target.id]);
    expect(await find(`conceicao-${tag}`)).toEqual([target.id]);
    // Curingas do LIKE são texto.
    expect(await find(`%${tag}_`)).toEqual([]);
  });

  it('destaques da semana: os 5 alunos visíveis com mais pontos', async () => {
    const viewer = await member();
    const top = [];
    for (let index = 0; index < 6; index += 1) {
      const user = await member();
      await sql`UPDATE profiles SET points_week = ${1_000_000 + index}, points_week_at = now()
                 WHERE user_id = ${user.id}`.execute(db);
      top.push(user);
    }
    const staff = await member({ role: 'manager' });
    const hidden = await member();
    await sql`UPDATE profiles SET points_week = 9000000, points_week_at = now()
               WHERE user_id IN (${staff.id}, ${hidden.id})`.execute(db);
    await updateMyProfile(db, hidden.id, { directoryVisible: false });
    const highlights = await listMemberHighlights(db, viewer.id);
    expect(highlights.map((item) => item.userId)).toEqual(
      top
        .slice(1)
        .reverse()
        .map((user) => user.id),
    );
    await sql`UPDATE profiles SET points_week = 0 WHERE points_week >= 1000000`.execute(db);
  });

  it('touchLastSeen grava no máximo uma vez por minuto por usuário', async () => {
    const user = await member();
    const seen = async () =>
      (
        await db
          .selectFrom('profiles')
          .select('lastSeenAt')
          .where('userId', '=', user.id)
          .executeTakeFirstOrThrow()
      ).lastSeenAt;
    expect(await seen()).toBeNull();
    expect(await touchLastSeen(db, user.id)).toBe(true);
    const first = await seen();
    expect(first).toBeInstanceOf(Date);
    expect(await touchLastSeen(db, user.id)).toBe(false);
    expect((await seen())?.getTime()).toBe(first?.getTime());

    await sql`UPDATE profiles SET last_seen_at = now() - interval '61 seconds'
               WHERE user_id = ${user.id}`.execute(db);
    const memo = createLastSeenMemo();
    expect(await touchLastSeen(db, user.id, memo)).toBe(true);
    // Com a memória do processo, a segunda chamada nem vai ao banco.
    await sql`UPDATE profiles SET last_seen_at = now() - interval '5 minutes'
               WHERE user_id = ${user.id}`.execute(db);
    expect(await touchLastSeen(db, user.id, memo)).toBe(false);
    expect(memo.recent(user.id, Date.now())).toBe(true);
    expect(memo.recent(user.id, Date.now() + 60_001)).toBe(false);
    expect(await touchLastSeen(db, 'x')).toBe(false);
    expect(await touchLastSeen(db, randomUUID())).toBe(false);
  });
});

describe('atividade', () => {
  it('mostra só tópicos e respostas de categorias que o observador pode ler', async () => {
    const author = await member();
    const withAccess = await member();
    const without = await member();
    const open = await createForumCategory(db, admin.actor.id, {
      name: `Geral ${randomUUID()}`,
      audience: 'all',
    });
    const course = await createCourse(db, admin, {
      title: `Curso fechado ${randomUUID()}`,
      accessMode: 'paid',
      priceCents: 900,
    });
    const module = await createModule(db, admin, course.id, { title: 'Módulo' });
    await createLesson(db, admin, module.id, {
      title: 'Aula',
      videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
      status: 'published',
    });
    await publishCourse(db, admin, course.id);
    const restricted = await db
      .selectFrom('forumCategories')
      .select('id')
      .where('courseId', '=', course.id)
      .executeTakeFirstOrThrow();
    for (const user of [author, withAccess]) {
      await db.transaction().execute((trx) =>
        grantEntitlement(trx, {
          userId: user.id,
          productType: 'course',
          productId: course.id,
          source: 'grant',
          sourceId: admin.actor.id,
          grantedReason: 'Teste da atividade',
        }),
      );
    }
    const publicTopic = await createForumTopic(db, author.id, open.id, {
      title: 'Tópico aberto a todos',
      bodyMd: 'Texto do tópico aberto.',
    });
    const privateTopic = await createForumTopic(db, author.id, restricted.id, {
      title: 'Tópico só do curso',
      bodyMd: 'Texto do tópico restrito.',
    });
    const publicPost = await createForumPost(db, author.id, publicTopic.topic.id, {
      bodyMd: 'Resposta aberta.',
    });
    const privatePost = await createForumPost(db, author.id, privateTopic.topic.id, {
      bodyMd: 'Resposta restrita.',
    });

    const all = await listMemberActivity(db, withAccess.id, author.handle);
    expect(all.items.map((item) => item.id).sort()).toEqual(
      [publicTopic.topic.id, privateTopic.topic.id, publicPost.id, privatePost.id].sort(),
    );
    expect(all.items.find((item) => item.id === privatePost.id)).toMatchObject({
      kind: 'post',
      topicId: privateTopic.topic.id,
      topicTitle: 'Tópico só do curso',
      categoryId: restricted.id,
    });

    const limited = await listMemberActivity(db, without.id, author.handle);
    expect(limited.items.map((item) => item.id).sort()).toEqual(
      [publicTopic.topic.id, publicPost.id].sort(),
    );
    expect(JSON.stringify(limited)).not.toContain('só do curso');

    // Mais recente primeiro, com cursor.
    const first = await listMemberActivity(db, withAccess.id, author.handle, { limit: 3 });
    const rest = await listMemberActivity(db, withAccess.id, author.handle, {
      limit: 3,
      cursor: first.nextCursor,
    });
    expect([...first.items, ...rest.items].map((item) => item.id)).toEqual(
      all.items.map((item) => item.id),
    );
    expect(first.items[0]?.id).toBe(privatePost.id);
    expect(rest.nextCursor).toBeNull();

    // Publicação oculta pela moderação sai da atividade.
    await sql`UPDATE forum_posts SET hidden_at = now() WHERE id = ${publicPost.id}`.execute(db);
    expect(
      (await listMemberActivity(db, without.id, author.handle)).items.map((item) => item.id),
    ).toEqual([publicTopic.topic.id]);
    await expect(listMemberActivity(db, without.id, 'nao-existe-ninguem')).rejects.toMatchObject({
      status: 404,
    });
  });
});
