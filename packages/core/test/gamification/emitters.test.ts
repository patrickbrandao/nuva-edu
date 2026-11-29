import { randomUUID } from 'node:crypto';
import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applyForumModerationAction,
  applyGamificationAward,
  closeDatabase,
  createAccount,
  createDatabase,
  createForumCategory,
  createForumPost,
  createForumReport,
  createForumTopic,
  type Database,
  deleteForumPost,
  deleteForumTopic,
  enqueueCourseCompletions,
  type GamificationAwardJobPayload,
  moderateForumTopic,
  type Role,
  saveLessonProgress,
  setForumReaction,
  setForumSolution,
} from '../../src/index.ts';

// Emissores de pontos (tarefa 912; spec 020, "Processamento"): cada fato do aprendizado, do
// fórum e da moderação enfileira uma tarefa `gamification.award` com a ação e o objeto certos, e
// o desfazer enfileira o estorno. O reembolso está em `test/subscriptions/refunds.test.ts`.
vi.setConfig({ testTimeout: 30_000 });

let testDb: TestDatabase;
let db: Database;
let admin: TestUser;

interface TestUser {
  id: string;
  role: Role;
}

async function makeUser(role: Role = 'student'): Promise<TestUser> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `pontos-${randomUUID()}@example.test`,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      password: null,
      role,
      emailVerified: true,
    }),
  );
  return { id, role };
}

type Emitted = Pick<GamificationAwardJobPayload, 'action' | 'refType' | 'refId'> & {
  reverse?: true;
};

async function queued(
  user: TestUser,
): Promise<{ id: string; payload: GamificationAwardJobPayload }[]> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'payload'])
    .where('type', '=', 'gamification.award')
    .where(sql<boolean>`payload->>'userId' = ${user.id}`)
    .orderBy('createdAt')
    .orderBy('id')
    .execute();
  return rows.map((row) => ({ id: row.id, payload: row.payload as never }));
}

/** As tarefas de pontos do usuário, na ordem em que nasceram, sem o instante do fato. */
async function emitted(user: TestUser): Promise<Emitted[]> {
  return (await queued(user)).map(({ payload }) => {
    expect(payload.userId).toBe(user.id);
    expect(Number.isNaN(Date.parse(payload.occurredAt))).toBe(false);
    const { action, refType, refId, reverse } = payload;
    return { action, refType, refId, ...(reverse ? { reverse } : {}) };
  });
}

/** Faz o papel do worker: aplica as tarefas do usuário e as tira da fila. */
async function drain(user: TestUser): Promise<number> {
  for (const job of await queued(user)) {
    await applyGamificationAward(db, job.payload);
    await db.deleteFrom('jobs').where('id', '=', job.id).execute();
  }
  const row = await db
    .selectFrom('profiles')
    .select('pointsTotal')
    .where('userId', '=', user.id)
    .executeTakeFirstOrThrow();
  return row.pointsTotal;
}

async function openCourse(lessonCount: number) {
  const course = await db
    .insertInto('courses')
    .values({
      slug: `curso-${randomUUID().slice(0, 13)}`,
      title: `Curso ${randomUUID().slice(0, 6)}`,
      accessMode: 'open',
      priceCents: null,
      status: 'published',
      publishedAt: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const module = await db
    .insertInto('modules')
    .values({ courseId: course.id, title: 'Módulo 1', position: 0 })
    .returning('id')
    .executeTakeFirstOrThrow();
  const lessons: string[] = [];
  for (let position = 0; position < lessonCount; position += 1) {
    const lesson = await db
      .insertInto('lessons')
      .values({
        moduleId: module.id,
        title: `Aula ${position + 1}`,
        videoUrl: 'https://youtu.be/abc12345678',
        videoProvider: 'youtube',
        durationSeconds: 600,
        status: 'published',
        position,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    lessons.push(lesson.id);
  }
  return { id: course.id, lessons };
}

function complete(user: TestUser, lessonId: string, completed = true) {
  return saveLessonProgress(
    db,
    user,
    lessonId,
    completed ? { completed: true, completedVia: 'manual' } : { completed: false },
  );
}

const lessonAward = (refId: string): Emitted => ({
  action: 'lesson.completed',
  refType: 'lesson',
  refId,
});

beforeAll(async () => {
  // Banco próprio: o fórum publica eventos no canal que outros testes escutam.
  loadEnvFiles();
  testDb = await createTestDatabase();
  db = createDatabase({ connectionString: testDb.url, maxConnections: 4 });
  admin = await makeUser('admin');
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

describe('aprendizado', () => {
  it('concluir, desmarcar e concluir o curso enfileiram uma tarefa cada; a equipe não', async () => {
    const student = await makeUser();
    const instructor = await makeUser('instructor');
    const course = await openCourse(2);
    const [first, second] = course.lessons as [string, string];

    await complete(student, first);
    expect(await emitted(student)).toEqual([lessonAward(first)]);
    // Concluir de novo é idempotente: nenhum fato novo, nenhuma tarefa.
    await complete(student, first);
    await saveLessonProgress(db, student, first, { positionSeconds: 30 });
    expect(await emitted(student)).toHaveLength(1);

    await complete(student, first, false);
    expect(await emitted(student)).toEqual([
      lessonAward(first),
      { ...lessonAward(first), reverse: true },
    ]);
    await complete(student, first, false);
    expect(await emitted(student)).toHaveLength(2);

    await complete(student, first);
    const last = await complete(student, second);
    expect(last.courseCompleted).toBe(true);
    expect((await emitted(student)).slice(2)).toEqual([
      lessonAward(first),
      lessonAward(second),
      { action: 'course.completed', refType: 'course', refId: course.id },
    ]);
    // 10 (aula, uma vez depois do estorno) + 10 + 100.
    expect(await drain(student)).toBe(120);

    await complete(instructor, first);
    await complete(instructor, second);
    await complete(admin, first);
    expect(await emitted(instructor)).toEqual([]);
    expect(await emitted(admin)).toEqual([]);
  });

  it('a conferência de conclusão em lote pontua só o aluno que ainda não tem o lançamento', async () => {
    const done = await makeUser();
    const fresh = await makeUser();
    const instructor = await makeUser('instructor');
    const course = await openCourse(1);
    const [lesson] = course.lessons as [string];
    await complete(done, lesson);
    expect(await drain(done)).toBe(110);
    // Os outros dois chegam a 100% sem passar pela API (aula despublicada, por exemplo).
    for (const user of [fresh, instructor]) {
      await sql`
        INSERT INTO lesson_progress (user_id, lesson_id, course_id, completed_at, completed_via)
        VALUES (${user.id}, ${lesson}, ${course.id}, now(), 'manual')`.execute(db);
    }
    await db
      .deleteFrom('jobs')
      .where('type', '=', 'course.completed')
      .where(sql<boolean>`payload->>'courseId' = ${course.id}`)
      .execute();

    expect(await enqueueCourseCompletions(db, course.id)).toEqual({ candidates: 3, enqueued: 3 });
    expect(await emitted(fresh)).toEqual([
      { action: 'course.completed', refType: 'course', refId: course.id },
    ]);
    expect(await emitted(done)).toEqual([]);
    expect(await emitted(instructor)).toEqual([]);
    // Com as `course.completed` ainda na fila, repetir não enfileira nada.
    expect(await enqueueCourseCompletions(db, course.id)).toEqual({ candidates: 3, enqueued: 0 });
    expect(await emitted(fresh)).toHaveLength(1);
    expect(await drain(fresh)).toBe(100);
  });
});

describe('fórum', () => {
  it('tópico, resposta, reação e solução pontuam; desfazer estorna', async () => {
    const alice = await makeUser();
    const bob = await makeUser();
    const category = await createForumCategory(db, admin.id, {
      name: `Pontos ${randomUUID().slice(0, 6)}`,
      audience: 'all',
    });
    const { topic } = await createForumTopic(db, alice.id, category.id, {
      title: 'Como ganhar pontos?',
      bodyMd: 'Pergunta.',
    });
    const topicAward: Emitted = {
      action: 'forum.topic.created',
      refType: 'forum_topic',
      refId: topic.id,
    };
    expect(await emitted(alice)).toEqual([topicAward]);

    const reply = await createForumPost(db, bob.id, topic.id, { bodyMd: 'Resposta do Bob.' });
    const replyAward: Emitted = {
      action: 'forum.post.created',
      refType: 'forum_post',
      refId: reply.id,
    };
    expect(await emitted(bob)).toEqual([replyAward]);
    // A equipe publica sem tarefa de pontos.
    await createForumPost(db, admin.id, topic.id, { bodyMd: 'Resposta da equipe.' });
    await createForumTopic(db, admin.id, category.id, { title: 'Aviso', bodyMd: 'Da equipe.' });
    expect(await emitted(admin)).toEqual([]);

    // Reação: pontua quem recebeu, uma vez por pessoa, alvo e emoji; nunca a própria.
    const reaction: Emitted = {
      action: 'reaction.received',
      refType: 'forum_reaction',
      refId: `forum_post:${reply.id}:${alice.id}:👍`,
    };
    await setForumReaction(db, alice.id, 'forum_post', reply.id, '👍', true);
    await setForumReaction(db, alice.id, 'forum_post', reply.id, '👍', true);
    await setForumReaction(db, bob.id, 'forum_post', reply.id, '🎉', true);
    expect(await emitted(bob)).toEqual([replyAward, reaction]);
    await setForumReaction(db, alice.id, 'forum_post', reply.id, '👍', false);
    await setForumReaction(db, alice.id, 'forum_post', reply.id, '👍', false);
    expect((await emitted(bob)).slice(2)).toEqual([{ ...reaction, reverse: true }]);
    await setForumReaction(db, bob.id, 'forum_topic', topic.id, '❤️', true);
    expect(await emitted(alice)).toEqual([
      topicAward,
      {
        action: 'reaction.received',
        refType: 'forum_reaction',
        refId: `forum_topic:${topic.id}:${bob.id}:❤️`,
      },
    ]);
    // 5 do tópico + 1 da reação; Bob: 3 da resposta (a reação foi retirada).
    expect(await drain(alice)).toBe(6);
    expect(await drain(bob)).toBe(3);

    // Solução: pontua o autor da resposta; trocar ou desmarcar estorna.
    const solution: Emitted = {
      action: 'forum.solution.accepted',
      refType: 'forum_post',
      refId: reply.id,
    };
    await setForumSolution(db, alice.id, topic.id, reply.id);
    await setForumSolution(db, alice.id, topic.id, reply.id);
    expect(await emitted(bob)).toEqual([solution]);
    const own = await createForumPost(db, alice.id, topic.id, { bodyMd: 'Achei sozinha.' });
    await drain(alice);
    // A autora marca a própria resposta: estorna a do Bob e ninguém se premia.
    await setForumSolution(db, alice.id, topic.id, own.id);
    expect(await emitted(bob)).toEqual([solution, { ...solution, reverse: true }]);
    expect(await emitted(alice)).toEqual([]);
    await setForumSolution(db, alice.id, topic.id, null);
    expect(await emitted(alice)).toEqual([
      { action: 'forum.solution.accepted', refType: 'forum_post', refId: own.id, reverse: true },
    ]);
    // A moderação também marca a solução, com o mesmo efeito.
    await moderateForumTopic(db, admin.id, topic.id, { solutionPostId: reply.id });
    expect((await emitted(bob)).slice(2)).toEqual([solution]);
    expect(await drain(bob)).toBe(28);
    await drain(alice);

    // Apagar a resposta que era a solução estorna a resposta e a solução.
    await deleteForumPost(db, bob.id, reply.id);
    await deleteForumPost(db, bob.id, reply.id).catch(() => undefined);
    expect(await emitted(bob)).toEqual([
      { ...replyAward, reverse: true },
      { ...solution, reverse: true },
    ]);
    expect(await drain(bob)).toBe(0);
    await deleteForumTopic(db, alice.id, topic.id);
    expect(await emitted(alice)).toEqual([{ ...topicAward, reverse: true }]);
  });
});

describe('moderação', () => {
  it('ocultar estorna (manual e automática); reexibir não devolve', async () => {
    const author = await makeUser();
    const category = await createForumCategory(db, admin.id, {
      name: `Moderação ${randomUUID().slice(0, 6)}`,
      audience: 'all',
    });
    const { topic } = await createForumTopic(db, author.id, category.id, {
      title: 'Tópico denunciado',
      bodyMd: 'Conteúdo.',
    });
    const other = await makeUser();
    const { topic: host } = await createForumTopic(db, other.id, category.id, {
      title: 'Outro tópico',
      bodyMd: 'Conteúdo.',
    });
    const reply = await createForumPost(db, author.id, host.id, { bodyMd: 'Resposta.' });
    await setForumSolution(db, other.id, host.id, reply.id);
    expect(await drain(author)).toBe(5 + 3 + 25);

    const hide = (action: 'hide' | 'unhide') =>
      applyForumModerationAction(db, admin.id, {
        action,
        targetType: 'forum_post',
        targetId: reply.id,
        reason: 'Revisão da moderação',
      });
    await hide('hide');
    expect(await emitted(author)).toEqual([
      { action: 'forum.post.created', refType: 'forum_post', refId: reply.id, reverse: true },
      {
        action: 'forum.solution.accepted',
        refType: 'forum_post',
        refId: reply.id,
        reverse: true,
      },
    ]);
    expect(await drain(author)).toBe(5);
    await hide('unhide');
    expect(await emitted(author)).toEqual([]);

    // Ocultação automática: cinco denunciantes distintos.
    const reporters = await Promise.all(Array.from({ length: 5 }, () => makeUser()));
    for (const reporter of reporters) {
      await createForumReport(db, reporter.id, {
        targetType: 'forum_topic',
        targetId: topic.id,
        reason: 'spam',
      });
    }
    expect(await emitted(author)).toEqual([
      { action: 'forum.topic.created', refType: 'forum_topic', refId: topic.id, reverse: true },
    ]);
    expect(await drain(author)).toBe(0);
    for (const reporter of reporters) expect(await emitted(reporter)).toEqual([]);
  });
});
