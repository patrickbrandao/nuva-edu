import { randomUUID } from 'node:crypto';
import type { Database, JobContext, JobOf } from '@nuva-edu/core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHandlers } from '../src/handlers.ts';
import { purgeRetention, type RetentionSettings } from '../src/retention.ts';
import { captureLogger, handlerDependencies, openDatabase } from './helpers.ts';

// Expurgo de `case_views` no `retention.purge` (specs 022 e 033): 90 dias, mantendo o contador.

vi.setConfig({ testTimeout: 30_000 });

let db: Database;

beforeAll(() => {
  db = openDatabase();
});
afterAll(() => db.destroy());

const SETTINGS: RetentionSettings = {
  sessionDays: 30,
  emailTokenHours: 24,
  loginAttemptDays: 30,
  emailSentDays: 30,
  emailFailedDays: 90,
  auditDays: 730,
  jobDoneDays: 7,
  jobFailedDays: 30,
};

async function publishedCase(viewsCount: number): Promise<string> {
  const author = await db
    .insertInto('users')
    .values({ email: `autora-${randomUUID()}@escola.test`, name: 'Autora do case' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const row = await db
    .insertInto('cases')
    .values({
      authorId: author.id,
      slug: `case-${randomUUID()}`,
      title: 'Case de teste',
      stage: 'building',
      status: 'published',
      consentAt: new Date(),
      consentVersion: 1,
      publishedAt: new Date(),
      viewsCount,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Uma visualização de `days` dias atrás, pela data UTC (a mesma conta do expurgo). */
async function view(caseId: string, days: number): Promise<string> {
  const viewerKey = randomUUID();
  const day = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  await db.insertInto('caseViews').values({ caseId, viewerKey, day }).execute();
  return viewerKey;
}

async function viewers(caseId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('caseViews')
    .select('viewerKey')
    .where('caseId', '=', caseId)
    .execute();
  return rows.map((row) => row.viewerKey);
}

async function viewsCount(caseId: string): Promise<number> {
  const row = await db
    .selectFrom('cases')
    .select('viewsCount')
    .where('id', '=', caseId)
    .executeTakeFirstOrThrow();
  return row.viewsCount;
}

it('visualização de 91 dias some, a de 90 e a de hoje ficam, e o contador do case não muda', async () => {
  const caseId = await publishedCase(3);
  await view(caseId, 91);
  const onLimit = await view(caseId, 90);
  const today = await view(caseId, 0);

  const report = await purgeRetention(db, SETTINGS);
  expect(report.caseViews).toBeGreaterThanOrEqual(1);
  expect((await viewers(caseId)).sort()).toEqual([onLimit, today].sort());
  expect(await viewsCount(caseId)).toBe(3);

  // Repetir não apaga mais nada (idempotente).
  expect((await purgeRetention(db, SETTINGS)).caseViews).toBe(0);
  expect(await viewers(caseId)).toHaveLength(2);
});

it('apaga em lotes até não sobrar visualização vencida', async () => {
  const caseId = await publishedCase(5);
  for (let index = 0; index < 5; index += 1) {
    await view(caseId, 100 + index);
  }
  const kept = await view(caseId, 1);
  const report = await purgeRetention(db, SETTINGS, { batchSize: 2 });
  expect(report.caseViews).toBeGreaterThanOrEqual(5);
  expect(await viewers(caseId)).toEqual([kept]);
  expect(await viewsCount(caseId)).toBe(5);
});

it('o manipulador registra a contagem com o nome caseViews, sem máscara e sem a chave de quem viu', async () => {
  const caseId = await publishedCase(1);
  const viewerKey = await view(caseId, 120);
  const { logger, lines } = captureLogger();
  const handlers = createHandlers(handlerDependencies(db, logger));
  const job = {
    id: randomUUID(),
    type: 'retention.purge',
    payload: {},
    attempts: 1,
    maxAttempts: 5,
    uniqueKey: null,
  } as unknown as JobOf<'retention.purge'>;
  await handlers['retention.purge'](job, { signal: new AbortController().signal } as JobContext);
  expect(await viewers(caseId)).toEqual([]);
  expect(await viewsCount(caseId)).toBe(1);
  const line = lines.find((entry) => entry.msg === 'Expurgo diário executado');
  expect(line?.deleted).toMatchObject({ caseViews: expect.any(Number) });
  expect(JSON.stringify(lines)).not.toContain(viewerKey);
});
