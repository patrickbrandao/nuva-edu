import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, expectTypeOf, inject, it } from 'vitest';
import {
  closeDatabase,
  createDatabase,
  type Database,
  enqueueGamificationAward,
  enqueueGamificationRelevel,
  enqueueGamificationWeekly,
  type GamificationAwardJobPayload,
  gamificationWeeklyKey,
  isJobType,
  JOB_DEFINITIONS,
  type JobPayloads,
} from '../../src/index.ts';
import { inRollback } from '../notifications/central/helpers.ts';

// Tarefas da gamificação (tarefa 906; specs 005 e 020). Cada teste roda numa transação desfeita:
// o banco é compartilhado, e nenhum worker pode pegar estas tarefas.

let db: Database;

beforeAll(() => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 3 });
});

afterAll(async () => {
  await closeDatabase(db);
});

const USER = '019aa3f2-7b1c-7e55-9a10-5299822472aa';
const LESSON = '019aa3f2-7b1c-7e55-9a10-5299822472ab';

describe('registro', () => {
  it('os três tipos seguem as tentativas e a prioridade da spec 005', () => {
    expect(JOB_DEFINITIONS['gamification.award']).toEqual({ maxAttempts: 5, priority: 0 });
    expect(JOB_DEFINITIONS['gamification.weekly']).toEqual({ maxAttempts: 5, priority: 0 });
    expect(JOB_DEFINITIONS['gamification.relevel']).toEqual({ maxAttempts: 3, priority: 0 });
    expect(isJobType('gamification.award')).toBe(true);
    expectTypeOf<JobPayloads['gamification.award']>().toEqualTypeOf<GamificationAwardJobPayload>();
  });
});

describe('gamification.award', () => {
  it('enfileira o fato com identificadores e a hora do fato; desfeita a transação, some', async () => {
    const occurredAt = new Date('2026-11-27T12:34:56.000Z');
    const job = await inRollback(db, (trx) =>
      enqueueGamificationAward(trx, {
        userId: USER,
        action: 'lesson.completed',
        refType: 'lesson',
        refId: LESSON,
        occurredAt,
      }),
    );
    expect(job).toMatchObject({
      type: 'gamification.award',
      status: 'queued',
      maxAttempts: 5,
      priority: 0,
      uniqueKey: null,
      payload: {
        userId: USER,
        action: 'lesson.completed',
        refType: 'lesson',
        refId: LESSON,
        occurredAt: '2026-11-27T12:34:56.000Z',
      },
    });
    expect(job.payload).not.toHaveProperty('reverse');
    const left = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM jobs WHERE id = ${job.id}`.execute(db);
    expect(left.rows[0]?.count).toBe(0);
  });

  it('o estorno leva reverse; o mesmo fato pode ser enfileirado de novo (quem deduplica é o extrato)', async () => {
    await inRollback(db, async (trx) => {
      const input = {
        userId: USER,
        action: 'forum.post.created',
        refType: 'forum_post',
        refId: LESSON,
      } as const;
      const before = Date.now();
      const first = await enqueueGamificationAward(trx, input);
      const again = await enqueueGamificationAward(trx, input);
      const reverse = await enqueueGamificationAward(trx, { ...input, reverse: true });
      expect(again.id).not.toBe(first.id);
      expect(reverse.payload.reverse).toBe(true);
      expect(first.payload).not.toHaveProperty('reverse');
      // Sem `occurredAt`, vale agora.
      const at = Date.parse(first.payload.occurredAt);
      expect(at).toBeGreaterThanOrEqual(before - 1000);
      expect(at).toBeLessThanOrEqual(Date.now() + 1000);
    });
  });
});

describe('gamification.weekly e gamification.relevel', () => {
  it('a virada é enfileirada uma vez por semana, com a chave da segunda-feira', async () => {
    await inRollback(db, async (trx) => {
      const window = '2099-11-23';
      expect(gamificationWeeklyKey(window)).toBe('gamification.weekly:2099-11-23');
      const runAt = new Date('2099-11-23T03:00:00.000Z');
      const first = await enqueueGamificationWeekly(trx, window, runAt);
      expect(first).toMatchObject({
        type: 'gamification.weekly',
        uniqueKey: 'gamification.weekly:2099-11-23',
        maxAttempts: 5,
        payload: {},
      });
      expect(first?.runAt.toISOString()).toBe(runAt.toISOString());
      expect(await enqueueGamificationWeekly(trx, window)).toBeNull();
      // Mesmo depois de concluída, a janela não volta.
      await sql`UPDATE jobs SET status = 'done', finished_at = now() WHERE id = ${first?.id}`.execute(
        trx,
      );
      expect(await enqueueGamificationWeekly(trx, window)).toBeNull();
      expect(await enqueueGamificationWeekly(trx, '2099-11-30')).not.toBeNull();
    });
  });

  it('o recálculo de níveis entra a cada chamada, com 3 tentativas', async () => {
    await inRollback(db, async (trx) => {
      const first = await enqueueGamificationRelevel(trx);
      const second = await enqueueGamificationRelevel(trx);
      expect(first).toMatchObject({ type: 'gamification.relevel', maxAttempts: 3, payload: {} });
      expect(second.id).not.toBe(first.id);
    });
  });
});
