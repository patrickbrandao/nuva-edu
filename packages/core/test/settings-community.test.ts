import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  CASES_CONSENT_VERSION_SETTING_KEY,
  closeDatabase,
  createDatabase,
  type Database,
  DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY,
  DM_RATE_PER_MIN_SETTING_KEY,
  GAMIFICATION_ACTIONS_SETTING_KEY,
  GAMIFICATION_DEFAULT_ACTIONS,
  getCasesConsentVersion,
  getDmLimits,
  getGamificationActionOverrides,
  getGamificationActions,
  isDomainError,
  SETTING_KEYS,
  setCasesConsentVersion,
  setDmLimits,
  setGamificationActions,
} from '../src/index.ts';
import { inRollback } from './notifications/central/helpers.ts';

// Chaves da comunidade em `settings` (tarefa 906). Tudo em transação desfeita: a tabela é
// compartilhada com os outros arquivos.

let db: Database;

beforeAll(() => {
  db = createDatabase({ connectionString: inject('databaseUrl'), maxConnections: 3 });
});

afterAll(async () => {
  await closeDatabase(db);
});

const KEYS = [
  GAMIFICATION_ACTIONS_SETTING_KEY,
  DM_RATE_PER_MIN_SETTING_KEY,
  DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY,
  CASES_CONSENT_VERSION_SETTING_KEY,
];

/** Transação desfeita, começando sem nenhuma das chaves. */
function clean<T>(fn: (trx: Database) => Promise<T>): Promise<T> {
  return inRollback(db, async (trx) => {
    await trx.deleteFrom('settings').where('key', 'in', KEYS).execute();
    return fn(trx);
  });
}

async function store(trx: Database, key: string, value: unknown): Promise<void> {
  await sql`
    INSERT INTO settings (key, value) VALUES (${key}, ${JSON.stringify(value)}::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`.execute(trx);
}

async function stored(trx: Database, key: string): Promise<unknown> {
  const row = await trx
    .selectFrom('settings')
    .select('value')
    .where('key', '=', key)
    .executeTakeFirst();
  return row?.value;
}

function warnings() {
  const keys: unknown[] = [];
  return { keys, logger: { warn: (fields: unknown) => keys.push(fields) } as never };
}

async function fieldPaths(promise: Promise<unknown>): Promise<string[]> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!isDomainError(error)) throw new Error('esperava erro de domínio');
  expect({ status: error.status, code: error.code }).toEqual({
    status: 400,
    code: 'validation_failed',
  });
  return (error.errors ?? []).map((item) => item.path);
}

describe('chaves', () => {
  it('seguem o formato da tabela e ficam fora do registro geral', () => {
    expect(KEYS).toEqual([
      'gamification.actions',
      'dm.rate_per_min',
      'dm.new_conversations_per_day',
      'cases.consent_version',
    ]);
    for (const key of KEYS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
      expect(SETTING_KEYS as string[]).not.toContain(key);
    }
  });
});

describe('gamification.actions', () => {
  it('sem a chave, vale a tabela de fábrica', async () => {
    await clean(async (trx) => {
      expect(await getGamificationActionOverrides(trx)).toEqual({});
      const table = await getGamificationActions(trx);
      expect(table['lesson.completed']).toEqual(GAMIFICATION_DEFAULT_ACTIONS['lesson.completed']);
      expect(table['forum.post.created']).toMatchObject({ points: 3, max: 10 });
    });
  });

  it('grava só as diferenças e devolve a tabela em vigor; voltar à fábrica esvazia', async () => {
    await clean(async (trx) => {
      const full = await getGamificationActions(trx);
      const table = await setGamificationActions(trx, {
        ...full,
        'forum.post.created': { points: 4, max: 12 },
        'course.completed': { points: 150 },
      });
      expect(table['forum.post.created']).toMatchObject({ points: 4, max: 12 });
      expect(table['course.completed']).toMatchObject({ points: 150, period: 'ref', max: 1 });
      expect(await stored(trx, GAMIFICATION_ACTIONS_SETTING_KEY)).toEqual({
        'forum.post.created': { points: 4, max: 12 },
        'course.completed': { points: 150 },
      });
      expect(await getGamificationActions(trx)).toEqual(table);

      await setGamificationActions(trx, full);
      expect(await stored(trx, GAMIFICATION_ACTIONS_SETTING_KEY)).toEqual({});
      expect(await getGamificationActions(trx)).toEqual(full);
    });
  });

  it('recusa tabela inválida com o campo, sem gravar', async () => {
    await clean(async (trx) => {
      expect(
        await fieldPaths(
          setGamificationActions(trx, {
            'lesson.completed': { max: 3 },
            'case.liked': { points: -2 },
            'manual.adjust': { points: 1 },
          }),
        ),
      ).toEqual(['body.lesson.completed.max', 'body.case.liked.points', 'body.manual.adjust']);
      expect(await fieldPaths(setGamificationActions(trx, 'nada'))).toEqual(['body']);
      expect(await stored(trx, GAMIFICATION_ACTIONS_SETTING_KEY)).toBeUndefined();
    });
  });

  it('valor inválido no banco: aproveita o que é válido e avisa só com a chave', async () => {
    await clean(async (trx) => {
      await store(trx, GAMIFICATION_ACTIONS_SETTING_KEY, {
        'case.liked': { points: 3 },
        'lesson.completed': { points: 'muitos' },
      });
      const log = warnings();
      expect(await getGamificationActionOverrides(trx, { logger: log.logger })).toEqual({
        'case.liked': { points: 3 },
      });
      expect(log.keys).toEqual([{ setting_key: 'gamification.actions' }]);
      await store(trx, GAMIFICATION_ACTIONS_SETTING_KEY, 'quebrado');
      expect((await getGamificationActions(trx))['case.liked'].points).toBe(2);
    });
  });
});

describe('limites das mensagens diretas', () => {
  it('padrão de 30 por minuto e 10 conversas novas por dia', async () => {
    await clean(async (trx) => {
      expect(await getDmLimits(trx)).toEqual({ ratePerMin: 30, newConversationsPerDay: 10 });
    });
  });

  it('grava e lê; valor inválido no banco cai no padrão com aviso', async () => {
    await clean(async (trx) => {
      expect(await setDmLimits(trx, { ratePerMin: 5, newConversationsPerDay: 2 })).toEqual({
        ratePerMin: 5,
        newConversationsPerDay: 2,
      });
      expect(await getDmLimits(trx)).toEqual({ ratePerMin: 5, newConversationsPerDay: 2 });
      await store(trx, DM_RATE_PER_MIN_SETTING_KEY, 0);
      await store(trx, DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY, '10');
      const log = warnings();
      expect(await getDmLimits(trx, { logger: log.logger })).toEqual({
        ratePerMin: 30,
        newConversationsPerDay: 10,
      });
      expect(log.keys).toEqual([
        { setting_key: 'dm.rate_per_min' },
        { setting_key: 'dm.new_conversations_per_day' },
      ]);
    });
  });

  it('recusa limite fora de 1 a 10.000', async () => {
    await clean(async (trx) => {
      expect(
        await fieldPaths(setDmLimits(trx, { ratePerMin: 0, newConversationsPerDay: 1 })),
      ).toEqual(['body.ratePerMin']);
    });
    await clean(async (trx) => {
      expect(
        await fieldPaths(setDmLimits(trx, { ratePerMin: 1, newConversationsPerDay: 10_001 })),
      ).toEqual(['body.newConversationsPerDay']);
    });
  });
});

describe('cases.consent_version', () => {
  it('começa em 1, grava a nova versão e ignora valor inválido no banco', async () => {
    await clean(async (trx) => {
      expect(await getCasesConsentVersion(trx)).toBe(1);
      expect(await setCasesConsentVersion(trx, 2)).toBe(2);
      expect(await getCasesConsentVersion(trx)).toBe(2);
      await store(trx, CASES_CONSENT_VERSION_SETTING_KEY, 1.5);
      const log = warnings();
      expect(await getCasesConsentVersion(trx, { logger: log.logger })).toBe(1);
      expect(log.keys).toEqual([{ setting_key: 'cases.consent_version' }]);
    });
    await clean(async (trx) => {
      expect(await fieldPaths(setCasesConsentVersion(trx, 0))).toEqual(['body.version']);
    });
  });
});
