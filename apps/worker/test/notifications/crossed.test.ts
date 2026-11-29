import { randomUUID } from 'node:crypto';
import { type Database, type JobOf, notify } from '@nuva-edu/core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHandlers } from '../../src/handlers.ts';
import { captureLogger, handlerDependencies, openDatabase } from '../helpers.ts';

// Entregas `notify` cruzadas (tarefa 784): A notifica B enquanto B notifica A. Cada entrega trava
// o próprio destinatário e grava `notifications.actor_id`, chave estrangeira para o destinatário
// da outra. Com `FOR UPDATE` em `users` as duas se esperavam e o Postgres abortava uma (`40P01`).
vi.setConfig({ testTimeout: 30_000 });

let db: Database;
const signal = new AbortController().signal;
const ROUNDS = 25;

beforeAll(() => {
  db = openDatabase(16);
});
afterAll(() => db.destroy());

async function user() {
  return db
    .insertInto('users')
    .values({
      email: `${randomUUID()}@escola.test`,
      name: 'Pessoa de teste',
      emailVerifiedAt: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Aviso de `actorId` para `userId`, sobre um alvo novo (não agrupa com os anteriores). */
async function notifyJob(userId: string, actorId: string): Promise<JobOf<'notify'>> {
  const input = {
    type: 'order.approved' as const,
    userId,
    actorId,
    targetType: 'order',
    targetId: randomUUID(),
    data: { title: 'Aviso cruzado' },
  };
  const result = await db.transaction().execute((trx) => notify(trx, input.type, userId, input));
  const id = result.queued[0]?.jobId;
  if (!id) throw new Error('Notificação não foi enfileirada.');
  return {
    id,
    type: 'notify',
    payload: input,
    attempts: 1,
    maxAttempts: 5,
  } as unknown as JobOf<'notify'>;
}

it('duas entregas em sentidos opostos, em paralelo, não entram em deadlock', async () => {
  const [a, b] = await Promise.all([user(), user()]);
  const { logger } = captureLogger();
  const handlers = createHandlers(handlerDependencies(db, logger));
  const failures: unknown[] = [];

  for (let round = 0; round < ROUNDS; round += 1) {
    // Quatro de cada lado por rodada: mais chance de as transações se cruzarem.
    const jobs = await Promise.all(
      Array.from({ length: 4 }, () => [notifyJob(b.id, a.id), notifyJob(a.id, b.id)]).flat(),
    );
    const results = await Promise.allSettled(
      jobs.map((queued) => handlers.notify(queued, { signal })),
    );
    for (const result of results) {
      if (result.status === 'rejected') failures.push(result.reason);
    }
  }

  expect(failures.map((error) => (error as { code?: string }).code ?? String(error))).toEqual([]);
  for (const [recipient, actor] of [
    [a, b],
    [b, a],
  ] as const) {
    const delivered = await db
      .selectFrom('notifications')
      .select(['actorId'])
      .where('userId', '=', recipient.id)
      .where('type', '=', 'order.approved')
      .execute();
    expect(delivered).toHaveLength(ROUNDS * 4);
    expect(new Set(delivered.map((row) => row.actorId))).toEqual(new Set([actor.id]));
  }
});
