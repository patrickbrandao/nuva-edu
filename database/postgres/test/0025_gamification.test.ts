import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { defaultMigrationsDir } from '../src/config.ts';
import { migrateDown, migrateUp } from '../src/migrator.ts';
import { createScratchDatabase, type Scratch, tableExists, unique } from './helpers.ts';

const dir = defaultMigrationsDir;

type Row = Record<string, unknown>;

const MISSING = '01890000-0000-7000-8000-000000000000';
const TABLES = ['points_ledger', 'levels', 'badges', 'user_badges'];
const FUNCTIONS = [
  'levels_check_sequence',
  'points_ledger_guard_delete',
  'points_ledger_guard_truncate',
  'points_ledger_guard_update',
  'points_ledger_purge_user',
];
const IMMUTABLE = { code: 'P0001', message: 'points_ledger é imutável' };

function helpers(db: () => Scratch) {
  const query = (text: string, values: unknown[] = []) => db().client.query(text, values);

  async function insertRow(table: string, row: Row): Promise<Row> {
    const names = Object.keys(row);
    const { rows } = await query(
      `INSERT INTO ${table} (${names.join(', ')})
       VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING *`,
      Object.values(row),
    );
    return rows[0] as Row;
  }

  async function insertUser(role = 'student'): Promise<string> {
    const user = await insertRow('users', {
      email: `g${unique()}${unique()}@example.com`,
      name: 'Pessoa',
      role,
    });
    return user.id as string;
  }

  const entry = (userId: string, overrides: Row = {}) =>
    insertRow('points_ledger', {
      user_id: userId,
      action: 'lesson.completed',
      points: 10,
      ref_type: 'lesson',
      ref_id: `aula-${unique()}`,
      idempotency_key: `lesson.completed:${unique()}${unique()}:${userId}`,
      ...overrides,
    });

  const badge = (overrides: Row = {}) =>
    insertRow('badges', {
      name: 'Medalha',
      icon: 'award',
      color: 'blue',
      rule_type: 'manual',
      ...overrides,
    });

  function fails(promise: Promise<unknown>, code: string, constraint: string) {
    return assert.rejects(promise, (error: { code?: string; constraint?: string }) => {
      assert.equal(error.code, code);
      assert.equal(error.constraint, constraint);
      return true;
    });
  }

  async function columns(table: string): Promise<string[][]> {
    const { rows } = await query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
      [table],
    );
    return rows.map((row) => [row.column_name, row.data_type, row.is_nullable]);
  }

  async function indexes(table: string): Promise<string[]> {
    const { rows } = await query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 ORDER BY indexname`,
      [table],
    );
    return rows.map((row) => `${row.indexname}: ${row.indexdef.replace(/^.* USING /, '')}`);
  }

  async function foreignKeys(table: string): Promise<string[]> {
    const { rows } = await query(
      `SELECT conname, confrelid::regclass::text AS target, confdeltype
         FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' ORDER BY conname`,
      [table],
    );
    return rows.map((row) => `${row.conname} -> ${row.target} (${row.confdeltype})`);
  }

  async function plan(sql: string, values: unknown[] = []): Promise<string> {
    await query('BEGIN');
    try {
      await query('SET LOCAL enable_seqscan = off');
      await query('SET LOCAL enable_sort = off');
      const { rows } = await query(`EXPLAIN ${sql}`, values);
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    } finally {
      await query('ROLLBACK');
    }
  }

  /** Roda `statements` numa transação; devolve o erro do COMMIT ou de um dos comandos. */
  async function transaction(statements: string[]): Promise<void> {
    await query('BEGIN');
    try {
      for (const statement of statements) {
        await query(statement);
      }
      await query('COMMIT');
    } catch (error) {
      await query('ROLLBACK').catch(() => {});
      throw error;
    }
  }

  async function functionsPresent(): Promise<string[]> {
    const { rows } = await query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ANY($1) ORDER BY p.proname`,
      [FUNCTIONS],
    );
    return rows.map((row) => row.proname as string);
  }

  return {
    query,
    insertRow,
    insertUser,
    entry,
    badge,
    fails,
    columns,
    indexes,
    foreignKeys,
    plan,
    transaction,
    functionsPresent,
  };
}

describe('0025: gamificação', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 25 });
  });
  after(async () => {
    await db.drop();
  });

  test('as quatro tabelas nascem com as colunas da spec 020', async () => {
    const tz = 'timestamp with time zone';
    assert.deepEqual(await h.columns('points_ledger'), [
      ['id', 'uuid', 'NO'],
      ['user_id', 'uuid', 'NO'],
      ['action', 'text', 'NO'],
      ['points', 'integer', 'NO'],
      ['ref_type', 'text', 'YES'],
      ['ref_id', 'text', 'YES'],
      ['idempotency_key', 'text', 'NO'],
      ['note', 'text', 'YES'],
      ['created_by', 'uuid', 'YES'],
      ['created_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('levels'), [
      ['id', 'uuid', 'NO'],
      ['position', 'smallint', 'NO'],
      ['name', 'text', 'NO'],
      ['min_points', 'integer', 'NO'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('badges'), [
      ['id', 'uuid', 'NO'],
      ['name', 'text', 'NO'],
      ['description', 'text', 'NO'],
      ['icon', 'text', 'NO'],
      ['color', 'text', 'NO'],
      ['rule_type', 'text', 'NO'],
      ['rule_params', 'jsonb', 'NO'],
      ['active', 'boolean', 'NO'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('user_badges'), [
      ['user_id', 'uuid', 'NO'],
      ['badge_id', 'uuid', 'NO'],
      ['awarded_at', tz, 'NO'],
      ['awarded_by', 'uuid', 'YES'],
      ['note', 'text', 'YES'],
      ['featured', 'boolean', 'NO'],
    ]);
  });

  test('chaves estrangeiras: cascata só nas tabelas do próprio usuário', async () => {
    assert.deepEqual(await h.foreignKeys('points_ledger'), [
      'points_ledger_created_by_fkey -> users (a)',
      'points_ledger_user_id_fkey -> users (c)',
    ]);
    assert.deepEqual(await h.foreignKeys('user_badges'), [
      'user_badges_awarded_by_fkey -> users (a)',
      'user_badges_badge_id_fkey -> badges (a)',
      'user_badges_user_id_fkey -> users (c)',
    ]);
  });

  test('instalação nova vem com os sete níveis e as seis medalhas de fábrica', async () => {
    const { rows: levels } = await h.query(
      'SELECT position, name, min_points FROM levels ORDER BY position',
    );
    assert.deepEqual(levels, [
      { position: 1, name: 'Semente', min_points: 0 },
      { position: 2, name: 'Broto', min_points: 100 },
      { position: 3, name: 'Raiz', min_points: 300 },
      { position: 4, name: 'Tronco', min_points: 700 },
      { position: 5, name: 'Copa', min_points: 1500 },
      { position: 6, name: 'Floresta', min_points: 3000 },
      { position: 7, name: 'Farol', min_points: 6000 },
    ]);
    const { rows: badges } = await h.query(
      `SELECT name, icon, color, rule_type, rule_params, active, description <> '' AS described
         FROM badges ORDER BY created_at, id`,
    );
    assert.deepEqual(badges, [
      {
        name: 'Destaque da equipe',
        icon: 'star',
        color: 'accent',
        rule_type: 'manual',
        rule_params: {},
        active: true,
        described: true,
      },
      {
        name: 'Mil pontos',
        icon: 'trophy',
        color: 'blue',
        rule_type: 'points',
        rule_params: { points: 1000 },
        active: true,
        described: true,
      },
      {
        name: 'Primeiro curso concluído',
        icon: 'graduation-cap',
        color: 'green',
        rule_type: 'course_completed',
        rule_params: {},
        active: true,
        described: true,
      },
      {
        name: 'Solucionador',
        icon: 'lightbulb',
        color: 'mint',
        rule_type: 'action_count',
        rule_params: { action: 'forum.solution.accepted', count: 10 },
        active: true,
        described: true,
      },
      {
        name: 'Autor de case',
        icon: 'briefcase',
        color: 'blue',
        rule_type: 'action_count',
        rule_params: { action: 'case.published', count: 1 },
        active: true,
        described: true,
      },
      {
        name: 'Sete dias seguidos',
        icon: 'flame',
        color: 'red',
        rule_type: 'streak',
        rule_params: { days: 7 },
        active: true,
        described: true,
      },
    ]);
    // A tabela de pontos não é semeada: settings só guarda o que o admin alterar.
    const { rows: settings } = await h.query(
      `SELECT count(*)::int AS n FROM settings WHERE key = 'gamification.actions'`,
    );
    assert.equal(settings[0].n, 0);
  });

  test('extrato: lançamento, estorno e chave de idempotência única', async () => {
    const user = await h.insertUser();
    const key = `lesson.completed:aula-1:${user}`;
    const first = await h.entry(user, { idempotency_key: key });
    assert.match(first.id as string, /^[0-9a-f-]{36}$/);
    assert.equal(first.created_by, null);
    assert.equal(first.note, null);
    assert.ok(first.created_at instanceof Date);

    await h.fails(
      h.entry(user, { idempotency_key: key }),
      '23505',
      'points_ledger_idempotency_key_unique',
    );
    // A repetição da tarefa usa ON CONFLICT na chave e não lança de novo.
    const { rowCount } = await h.query(
      `INSERT INTO points_ledger (user_id, action, points, ref_type, ref_id, idempotency_key)
       VALUES ($1, 'lesson.completed', 10, 'lesson', 'aula-1', $2)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [user, key],
    );
    assert.equal(rowCount, 0);

    await h.entry(user, { points: -10, idempotency_key: `${key}:reverse` });
    // A data do fato vem de quem grava (occurredAt da tarefa).
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const old = await h.entry(user, { created_at: past });
    assert.equal((old.created_at as Date).toISOString(), past);

    const { rows } = await h.query(
      'SELECT coalesce(sum(points), 0)::int AS total FROM points_ledger WHERE user_id = $1',
      [user],
    );
    assert.equal(rows[0].total, 10);
  });

  test('extrato: restrições de ação, pontos, objeto, nota e ajuste manual', async () => {
    const user = await h.insertUser();
    const admin = await h.insertUser('admin');

    for (const action of ['lesson', 'Lesson.completed', 'lesson..completed', 'lesson.', '']) {
      await h.fails(h.entry(user, { action }), '23514', 'points_ledger_action_format');
    }
    await h.fails(h.entry(user, { points: 0 }), '23514', 'points_ledger_points_not_zero');
    await h.fails(
      h.entry(user, { idempotency_key: ' ' }),
      '23514',
      'points_ledger_idempotency_key_not_empty',
    );
    await h.fails(h.entry(user, { ref_id: null }), '23514', 'points_ledger_ref_pair');
    await h.fails(h.entry(user, { ref_type: null }), '23514', 'points_ledger_ref_pair');
    await h.fails(h.entry(user, { ref_type: '' }), '23514', 'points_ledger_ref_pair');
    await h.fails(h.entry(user, { note: '  ' }), '23514', 'points_ledger_note_length');
    await h.fails(h.entry(user, { note: 'a'.repeat(501) }), '23514', 'points_ledger_note_length');
    await h.fails(h.entry(MISSING), '23503', 'points_ledger_user_id_fkey');

    const manual = (overrides: Row = {}) =>
      h.entry(user, {
        action: 'manual.adjust',
        points: -40,
        ref_type: null,
        ref_id: null,
        idempotency_key: `manual.adjust:${unique()}${unique()}`,
        note: 'Correção de pontos lançados em dobro',
        created_by: admin,
        ...overrides,
      });
    const adjusted = await manual();
    assert.equal(adjusted.points, -40);
    assert.equal(adjusted.created_by, admin);
    await manual({ points: 25, note: 'Bônus' });

    // Ajuste manual exige autor e justificativa de ao menos 5 caracteres; lançamento automático
    // não tem autor.
    await h.fails(manual({ created_by: null }), '23514', 'points_ledger_manual_matches_created_by');
    await h.fails(manual({ note: null }), '23514', 'points_ledger_manual_matches_created_by');
    await h.fails(manual({ note: 'abc ' }), '23514', 'points_ledger_manual_matches_created_by');
    await h.fails(
      h.entry(user, { created_by: admin }),
      '23514',
      'points_ledger_manual_matches_created_by',
    );
    await h.fails(manual({ created_by: MISSING }), '23503', 'points_ledger_created_by_fkey');
  });

  test('points_ledger recusa UPDATE, DELETE e TRUNCATE', async () => {
    const user = await h.insertUser();
    const row = await h.entry(user);
    await assert.rejects(
      h.query('UPDATE points_ledger SET points = 999 WHERE id = $1', [row.id]),
      IMMUTABLE,
    );
    await assert.rejects(
      h.query(`UPDATE points_ledger SET note = 'x' WHERE id = $1`, [row.id]),
      IMMUTABLE,
    );
    await assert.rejects(h.query('DELETE FROM points_ledger WHERE id = $1', [row.id]), IMMUTABLE);
    await assert.rejects(h.query('DELETE FROM points_ledger'), IMMUTABLE);
    await assert.rejects(h.query('TRUNCATE points_ledger'), IMMUTABLE);
    // Um SET avulso da marca fora da função só vale na transação; fora dela não abre nada.
    await h.query(`SELECT set_config('nuva.points_ledger_purge', 'on', true)`);
    await assert.rejects(h.query('DELETE FROM points_ledger WHERE id = $1', [row.id]), IMMUTABLE);
    const { rows } = await h.query('SELECT points FROM points_ledger WHERE id = $1', [row.id]);
    assert.deepEqual(rows, [{ points: 10 }]);
  });

  test('exclusão de conta: a função apaga só o extrato do usuário e fecha a marca', async () => {
    const [ana, bia] = [await h.insertUser(), await h.insertUser()];
    await h.entry(ana);
    await h.entry(ana, { points: -10 });
    const kept = await h.entry(bia);

    await assert.rejects(h.query('SELECT points_ledger_purge_user(NULL)'), { code: '22023' });
    await h.query('BEGIN');
    const { rows } = await h.query('SELECT points_ledger_purge_user($1) AS n', [ana]);
    assert.equal(rows[0].n, '2');
    // Na mesma transação, depois da função, a tabela volta a recusar.
    await h.query('SAVEPOINT after_purge');
    await assert.rejects(h.query('DELETE FROM points_ledger WHERE id = $1', [kept.id]), IMMUTABLE);
    await h.query('ROLLBACK TO SAVEPOINT after_purge');
    await h.query('COMMIT');

    const count = async (id: string) =>
      (await h.query('SELECT count(*)::int AS n FROM points_ledger WHERE user_id = $1', [id]))
        .rows[0].n;
    assert.equal(await count(ana), 0);
    assert.equal(await count(bia), 1);
    assert.equal((await h.query('SELECT points_ledger_purge_user($1) AS n', [ana])).rows[0].n, '0');
  });

  test('apagar o usuário leva extrato e medalhas; autor de ajuste e de concessão não sai', async () => {
    const user = await h.insertUser();
    const admin = await h.insertUser('admin');
    const medal = await h.badge();
    await h.entry(user);
    await h.entry(user, {
      action: 'manual.adjust',
      ref_type: null,
      ref_id: null,
      note: 'Ajuste de teste',
      created_by: admin,
    });
    await h.insertRow('user_badges', { user_id: user, badge_id: medal.id, awarded_by: admin });

    await h.fails(
      h.query('DELETE FROM users WHERE id = $1', [admin]),
      '23503',
      'points_ledger_created_by_fkey',
    );
    await h.query('DELETE FROM users WHERE id = $1', [user]);
    for (const table of ['points_ledger', 'user_badges']) {
      const { rows } = await h.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [
        user,
      ]);
      assert.equal(rows[0].n, 0, table);
    }
    await h.query('DELETE FROM users WHERE id = $1', [admin]);
  });

  test('níveis: faixa, nome, unicidade e o primeiro em zero', async () => {
    const level = (position: number, min: number, name = 'Nível') =>
      h.query('INSERT INTO levels (position, name, min_points) VALUES ($1, $2, $3)', [
        position,
        name,
        min,
      ]);
    await h.fails(level(0, 5), '23514', 'levels_position_range');
    await h.fails(level(21, 99999), '23514', 'levels_position_range');
    await h.fails(level(8, 9000, ' '), '23514', 'levels_name_length');
    await h.fails(level(8, 9000, 'a'.repeat(61)), '23514', 'levels_name_length');
    await h.fails(level(8, -1), '23514', 'levels_min_points_not_negative');
    await h.fails(level(8, 0), '23514', 'levels_first_is_zero');
    await h.fails(level(7, 9000), '23505', 'levels_position_unique');
    await h.fails(level(8, 6000), '23505', 'levels_min_points_unique');
    await h.fails(
      h.query('UPDATE levels SET min_points = 50 WHERE position = 1'),
      '23514',
      'levels_first_is_zero',
    );

    const { rows } = await h.query(
      `UPDATE levels SET name = 'Muda' WHERE position = 2
       RETURNING name, updated_at >= created_at AS touched`,
    );
    assert.deepEqual(rows, [{ name: 'Muda', touched: true }]);
    await h.query(`UPDATE levels SET name = 'Broto' WHERE position = 2`);
  });

  test('níveis: sequência contígua e crescente, conferida no fim da transação', async () => {
    const sequence = { code: '23514', constraint: 'levels_sequence_valid' };
    const reject = (statements: string[]) =>
      assert.rejects(h.transaction(statements), (error: { code?: string; constraint?: string }) => {
        assert.deepEqual({ code: error.code, constraint: error.constraint }, sequence);
        return true;
      });

    // Buraco na sequência, mínimo fora de ordem e nível 1 apagado com os outros no lugar.
    await reject([`INSERT INTO levels (position, name, min_points) VALUES (9, 'Salto', 9000)`]);
    await reject([`INSERT INTO levels (position, name, min_points) VALUES (8, 'Baixo', 5000)`]);
    await reject(['UPDATE levels SET min_points = 250 WHERE position = 4']);
    await reject(['DELETE FROM levels WHERE position = 3']);
    await reject(['DELETE FROM levels WHERE position = 1']);
    assert.equal((await h.query('SELECT count(*)::int AS n FROM levels')).rows[0].n, 7);

    // O admin salva a tabela inteira: apagar e inserir, com estado intermediário inválido.
    await h.transaction([
      'DELETE FROM levels',
      `INSERT INTO levels (position, name, min_points) VALUES (3, 'Ouro', 500)`,
      `INSERT INTO levels (position, name, min_points) VALUES (1, 'Bronze', 0)`,
      `INSERT INTO levels (position, name, min_points) VALUES (2, 'Prata', 200)`,
    ]);
    // Ou atualizar linha a linha, trocando os limites de lugar.
    await h.transaction([
      'UPDATE levels SET min_points = 900 WHERE position = 3',
      'UPDATE levels SET min_points = 600 WHERE position = 2',
    ]);
    // Vinte níveis cabem; o vigésimo primeiro não.
    await h.query(
      `INSERT INTO levels (position, name, min_points)
       SELECT g, 'Nível ' || g, g * 1000 FROM generate_series(4, 20) AS g`,
    );
    assert.equal((await h.query('SELECT count(*)::int AS n FROM levels')).rows[0].n, 20);
    await h.fails(
      h.query(`INSERT INTO levels (position, name, min_points) VALUES (21, 'Demais', 99000)`),
      '23514',
      'levels_position_range',
    );
    // Tabela vazia é aceita pelo banco.
    await h.transaction(['DELETE FROM levels']);
    await h.query(
      `INSERT INTO levels (position, name, min_points)
       VALUES (1, 'Semente', 0), (2, 'Broto', 100)`,
    );
  });

  test('medalhas: tipo de regra, parâmetros por tipo, ícone, cor e textos', async () => {
    const created = await h.badge();
    assert.deepEqual([created.description, created.rule_params, created.active], ['', {}, true]);
    await h.fails(h.badge({ rule_type: 'level' }), '23514', 'badges_rule_type_valid');
    await h.fails(h.badge({ name: ' ' }), '23514', 'badges_name_length');
    await h.fails(h.badge({ name: 'a'.repeat(61) }), '23514', 'badges_name_length');
    await h.fails(h.badge({ description: 'a'.repeat(501) }), '23514', 'badges_description_length');
    for (const icon of ['', 'Star', 'graduation_cap', '-star', 'star-', 'a b']) {
      await h.fails(h.badge({ icon }), '23514', 'badges_icon_format');
    }
    await h.fails(h.badge({ color: '#ff0000' }), '23514', 'badges_color_format');

    const params = (rule_type: string, rule_params: unknown) =>
      h.badge({ rule_type, rule_params: JSON.stringify(rule_params) });
    await params('points', { points: 500 });
    await params('action_count', { action: 'forum.post.created', count: 50 });
    await params('streak', { days: 30 });
    await params('course_completed', {});
    await params('course_completed', { courseId: MISSING });
    await params('manual', {});

    const invalid: [string, unknown][] = [
      ['points', {}],
      ['points', { points: '1000' }],
      ['action_count', { action: 'case.published' }],
      ['action_count', { count: 3 }],
      ['action_count', { action: 7, count: 3 }],
      ['streak', { days: 'sete' }],
      ['streak', {}],
      ['course_completed', { courseId: 12 }],
      ['manual', []],
      ['manual', 'texto'],
    ];
    for (const [rule_type, rule_params] of invalid) {
      await h.fails(params(rule_type, rule_params), '23514', 'badges_rule_params_matches_type');
    }

    // Desativar não mexe nas concedidas e mantém a linha.
    const { rows } = await h.query(
      'UPDATE badges SET active = false WHERE id = $1 RETURNING active, updated_at >= created_at AS ok',
      [created.id],
    );
    assert.deepEqual(rows, [{ active: false, ok: true }]);
  });

  test('medalhas do usuário: uma por medalha, nota, destaque e medalha concedida não é apagada', async () => {
    const user = await h.insertUser();
    const manager = await h.insertUser('manager');
    const [manual, auto] = [await h.badge(), await h.badge({ rule_type: 'course_completed' })];

    const first = await h.insertRow('user_badges', {
      user_id: user,
      badge_id: manual.id,
      awarded_by: manager,
      note: 'Ajudou a turma inteira',
    });
    assert.equal(first.featured, false);
    assert.ok(first.awarded_at instanceof Date);
    const automatic = await h.insertRow('user_badges', { user_id: user, badge_id: auto.id });
    assert.equal(automatic.awarded_by, null);

    await h.fails(
      h.insertRow('user_badges', { user_id: user, badge_id: manual.id }),
      '23505',
      'user_badges_pkey',
    );
    // Concessão automática repetida não duplica.
    const { rowCount } = await h.query(
      `INSERT INTO user_badges (user_id, badge_id) VALUES ($1, $2)
       ON CONFLICT (user_id, badge_id) DO NOTHING`,
      [user, auto.id],
    );
    assert.equal(rowCount, 0);
    await h.fails(
      h.insertRow('user_badges', { user_id: user, badge_id: MISSING }),
      '23503',
      'user_badges_badge_id_fkey',
    );
    await h.fails(
      h.insertRow('user_badges', { user_id: MISSING, badge_id: manual.id }),
      '23503',
      'user_badges_user_id_fkey',
    );
    const other = await h.insertUser();
    await h.fails(
      h.insertRow('user_badges', { user_id: other, badge_id: manual.id, awarded_by: MISSING }),
      '23503',
      'user_badges_awarded_by_fkey',
    );
    await h.fails(
      h.insertRow('user_badges', { user_id: other, badge_id: manual.id, note: '' }),
      '23514',
      'user_badges_note_length',
    );

    await h.query('UPDATE user_badges SET featured = true WHERE user_id = $1', [user]);
    const { rows } = await h.query(
      'SELECT count(*)::int AS n FROM user_badges WHERE user_id = $1 AND featured',
      [user],
    );
    assert.equal(rows[0].n, 2);

    await h.fails(
      h.query('DELETE FROM badges WHERE id = $1', [manual.id]),
      '23503',
      'user_badges_badge_id_fkey',
    );
    // Retirada da medalha manual: a linha sai, e então a medalha pode ser apagada.
    await h.query('DELETE FROM user_badges WHERE user_id = $1 AND badge_id = $2', [
      user,
      manual.id,
    ]);
    await h.query('DELETE FROM badges WHERE id = $1', [manual.id]);
  });

  test('índices do extrato, das medalhas e dos níveis', async () => {
    assert.deepEqual(await h.indexes('points_ledger'), [
      'points_ledger_idempotency_key_unique: btree (idempotency_key)',
      'points_ledger_pkey: btree (id)',
      'points_ledger_user_action_created_idx: btree (user_id, action, created_at)',
      'points_ledger_user_created_idx: btree (user_id, created_at DESC, id DESC)',
    ]);
    assert.deepEqual(await h.indexes('levels'), [
      'levels_min_points_unique: btree (min_points)',
      'levels_pkey: btree (id)',
      'levels_position_unique: btree ("position")',
    ]);
    assert.deepEqual(await h.indexes('badges'), [
      'badges_active_rule_type_idx: btree (rule_type) WHERE active',
      'badges_pkey: btree (id)',
    ]);
    assert.deepEqual(await h.indexes('user_badges'), [
      'user_badges_badge_awarded_idx: btree (badge_id, awarded_at DESC)',
      'user_badges_featured_idx: btree (user_id) WHERE featured',
      'user_badges_pkey: btree (user_id, badge_id)',
    ]);

    const user = await h.insertUser();
    const cases: [string, unknown[], RegExp][] = [
      [
        `SELECT id FROM points_ledger WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 31`,
        [user],
        /points_ledger_user_created_idx/,
      ],
      [
        `SELECT count(*) FROM points_ledger
          WHERE user_id = $1 AND action = 'forum.post.created'
            AND created_at >= now() - interval '1 day' AND created_at < now()`,
        [user],
        /points_ledger_user_action_created_idx/,
      ],
      [
        `SELECT 1 FROM points_ledger WHERE idempotency_key = 'x'`,
        [],
        /points_ledger_idempotency_key_unique/,
      ],
      [
        `SELECT id FROM badges WHERE active AND rule_type = 'points'`,
        [],
        /badges_active_rule_type_idx/,
      ],
      [
        `SELECT badge_id FROM user_badges WHERE user_id = ANY($1) AND featured`,
        [[user]],
        /user_badges_featured_idx/,
      ],
      [
        `SELECT user_id FROM user_badges WHERE badge_id = $1 ORDER BY awarded_at DESC`,
        [MISSING],
        /user_badges_badge_awarded_idx/,
      ],
      [
        `SELECT position FROM levels WHERE min_points <= 450 ORDER BY min_points DESC LIMIT 1`,
        [],
        /levels_min_points_unique/,
      ],
    ];
    for (const [sql, values, expected] of cases) {
      assert.match(await h.plan(sql, values), expected, sql);
    }
  });
});

describe('0025: up e down sobre banco com dados', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 24 });
  });
  after(async () => {
    await db.drop();
  });

  test('up não toca contas nem perfis; down leva tabelas e funções; up de novo ressemeia', async () => {
    const user = await h.insertUser();
    await h.query(
      `INSERT INTO profiles (user_id, handle, points_total, points_week, level_position)
       VALUES ($1, 'aluna-antiga', 120, 30, 2)`,
      [user],
    );
    await h.query(
      `INSERT INTO settings (key, value)
       VALUES ('gamification.actions', '{"forum.post.created": {"points": 4}}')`,
    );
    const snapshot = async () =>
      (
        await h.query(
          `SELECT p.user_id, p.handle, p.points_total, p.points_week, p.level_position,
                  p.xmin::text AS xmin, u.xmin::text AS user_xmin
             FROM profiles p JOIN users u ON u.id = p.user_id`,
        )
      ).rows;
    const before = await snapshot();

    await migrateUp(db.client, { dir, to: 25 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), true, table);
    }
    assert.deepEqual(await h.functionsPresent(), FUNCTIONS);
    assert.deepEqual(await snapshot(), before);

    // Dados da fase: extrato, nível novo, medalha nova e concessão.
    await h.entry(user);
    await h.query(`INSERT INTO levels (position, name, min_points) VALUES (8, 'Estrela', 12000)`);
    const medal = await h.badge({ name: 'Da escola' });
    await h.insertRow('user_badges', { user_id: user, badge_id: medal.id });

    await migrateDown(db.client, { dir, to: 24 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), false, table);
    }
    assert.deepEqual(await h.functionsPresent(), []);
    assert.deepEqual(await snapshot(), before);
    // O que o admin alterou em settings não é da migration e fica.
    const { rows: settings } = await h.query(
      `SELECT value FROM settings WHERE key = 'gamification.actions'`,
    );
    assert.deepEqual(settings, [{ value: { 'forum.post.created': { points: 4 } } }]);

    await migrateUp(db.client, { dir, to: 25 });
    const { rows } = await h.query(
      `SELECT (SELECT count(*)::int FROM levels) AS levels,
              (SELECT count(*)::int FROM badges) AS badges,
              (SELECT count(*)::int FROM points_ledger) AS ledger,
              (SELECT count(*)::int FROM user_badges) AS awarded`,
    );
    assert.deepEqual(rows, [{ levels: 7, badges: 6, ledger: 0, awarded: 0 }]);
    assert.deepEqual(await snapshot(), before);
  });
});
