import { createTestDatabase, loadEnvFiles, type TestDatabase } from '@nuva-edu/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeDatabase,
  createAccount,
  createDatabase,
  createLogger,
  type Database,
  deliverNotification,
  type ManagementRequest,
  type Role,
  suspendUser,
} from '../src/index.ts';

// Tarefa 783: a suspensão travava a linha do aluno com `FOR UPDATE` e depois gravava a chave
// estrangeira para o gerente (`user_suspensions.created_by`); a entrega de uma notificação ao
// gerente, com o aluno como autor, trava o gerente e grava a chave estrangeira para o aluno
// (`notifications.actor_id`). Com `FOR UPDATE` nas duas pontas, uma esperava a outra (`40P01`).
// A trava de linha de `users` no núcleo passou a ser `FOR NO KEY UPDATE`, que não barra chave
// estrangeira; o `FOR UPDATE` do worker, reproduzido aqui como ele é, deixa de fechar o ciclo.

const PASSWORD = 'Senha-Deadlock-de-Teste-7Qx';
const ITERATIONS = 12;

let testDb: TestDatabase;
let db: Database;

beforeAll(async () => {
  loadEnvFiles();
  testDb = await createTestDatabase();
  const logger = createLogger({ service: 'admin-api', level: 'error', write: () => {} });
  db = createDatabase({ connectionString: testDb.url, maxConnections: 8, logger });
});

afterAll(async () => {
  await closeDatabase(db);
  await testDb.drop();
});

async function makeUser(role: Role): Promise<{ id: string; role: Role }> {
  const id = await db.transaction().execute((trx) =>
    createAccount(trx, {
      email: `${role}-${crypto.randomUUID()}@example.com`,
      name: `Pessoa ${role}`,
      password: PASSWORD,
      role,
      emailVerified: true,
    }),
  );
  return { id, role };
}

function as(user: { id: string; role: Role }): ManagementRequest {
  return {
    actor: { id: user.id, role: user.role },
    context: { ip: '10.7.8.3', userAgent: 'vitest', requestId: 'req-783' },
  };
}

/**
 * A transação do worker da tarefa `notify` (apps/worker): trava o destinatário com `FOR UPDATE`
 * e entrega. `afterLock` roda com a trava tomada, para o teste encaixar a suspensão no meio.
 */
async function deliverLikeWorker(
  recipientId: string,
  actorId: string,
  afterLock: () => Promise<void> = async () => {},
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .selectFrom('users')
      .select('email')
      .where('id', '=', recipientId)
      .forUpdate()
      .executeTakeFirst();
    await afterLock();
    const delivered = await deliverNotification(trx, {
      userId: recipientId,
      type: 'ticket.opened',
      actorId,
      targetType: 'ticket',
      targetId: crypto.randomUUID(),
      data: {},
    });
    expect(delivered.skipped).toBeNull();
  });
}

/** Espera a suspensão parar numa trava (a chave estrangeira para o gerente) ou terminar. */
async function waitUntilBlockedOrDone(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done() && Date.now() < deadline) {
    const waiting = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
         AND query ILIKE 'insert into "user_suspensions"%'
    `.execute(db);
    if ((waiting.rows[0]?.count ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('suspensão em concorrência com a entrega de notificação (tarefa 783)', () => {
  it('não entra em deadlock na ordem que o e2e flagrou', { timeout: 30_000 }, async () => {
    const manager = await makeUser('manager');
    for (let i = 0; i < ITERATIONS; i += 1) {
      const student = await makeUser('student');
      let suspended = false;
      let suspension: Promise<unknown> = Promise.resolve();
      const delivery = deliverLikeWorker(manager.id, student.id, async () => {
        // O worker já trava o gerente; a suspensão trava o aluno e para na chave estrangeira
        // `created_by`. Só então o worker grava `actor_id`, a ordem exata do deadlock.
        suspension = suspendUser(db, as(manager), student.id, {
          kind: 'posting',
          reason: 'concorrência',
          durationDays: 1,
        }).finally(() => {
          suspended = true;
        });
        suspension.catch(() => {});
        await waitUntilBlockedOrDone(() => suspended);
      });
      const results = await Promise.allSettled([delivery, suspension]);
      await suspension;
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    }
    const rows = await db
      .selectFrom('userSuspensions')
      .select(sql<number>`count(*)::int`.as('count'))
      .where('createdBy', '=', manager.id)
      .executeTakeFirstOrThrow();
    expect(rows.count).toBe(ITERATIONS);
  });

  it('suspensões e notificações em paralelo, sem ordem combinada', {
    timeout: 30_000,
  }, async () => {
    const manager = await makeUser('manager');
    for (let round = 0; round < 6; round += 1) {
      const students = await Promise.all([makeUser('student'), makeUser('student')]);
      const work = students.flatMap((student) => [
        suspendUser(db, as(manager), student.id, {
          kind: 'full',
          reason: 'concorrência',
          durationDays: null,
        }),
        deliverLikeWorker(manager.id, student.id),
      ]);
      const results = await Promise.allSettled(work);
      const failures = results.filter((result) => result.status === 'rejected');
      expect(failures).toEqual([]);
    }
  });
});
