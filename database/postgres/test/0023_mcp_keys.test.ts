import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { defaultMigrationsDir } from '../src/config.ts';
import { migrateDown, migrateUp } from '../src/migrator.ts';
import { createScratchDatabase, type Scratch, tableExists, unique } from './helpers.ts';

const dir = defaultMigrationsDir;

type Row = Record<string, unknown>;

const AUDIT_FK = 'audit_log_mcp_key_id_fkey';

describe('0023: chaves MCP e a chave estrangeira da auditoria', () => {
  let db: Scratch;

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 23 });
  });
  after(async () => {
    await db.drop();
  });

  const query = (text: string, values: unknown[] = []) => db.client.query(text, values);

  async function insertRow(table: string, row: Row): Promise<Row> {
    const names = Object.keys(row);
    const placeholders = names.map((_, index) => `$${index + 1}`).join(', ');
    const { rows } = await query(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${placeholders}) RETURNING *`,
      Object.values(row),
    );
    return rows[0] as Row;
  }

  function fails(promise: Promise<unknown>, code: string, constraint: string) {
    return assert.rejects(promise, (error: { code?: string; constraint?: string }) => {
      assert.equal(error.code, code);
      assert.equal(error.constraint, constraint);
      return true;
    });
  }

  async function insertUser(role = 'manager'): Promise<string> {
    const user = await insertRow('users', {
      email: `mcp-${unique()}@example.com`,
      name: 'Pessoa',
      role,
    });
    return user.id as string;
  }

  /** Hash de um valor de teste: a tabela nunca recebe o valor, só o SHA-256 em hexadecimal. */
  function hashOf(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  function keyRow(userId: string, overrides: Row = {}): Row {
    return {
      user_id: userId,
      name: 'Agente de suporte',
      key_prefix: 'Ab12Cd34',
      key_hash: hashOf(`valor-${unique()}-${unique()}`),
      ...overrides,
    };
  }

  const insertKey = (userId: string, overrides: Row = {}) =>
    insertRow('mcp_keys', keyRow(userId, overrides));

  /** Registro de auditoria de uma chamada MCP, com `age` de idade (intervalo do Postgres). */
  async function insertAudit(userId: string, keyId: string, age = '0 seconds'): Promise<string> {
    const { rows } = await query(
      `INSERT INTO audit_log (created_at, origin, action, outcome, actor_user_id, actor_role,
                              mcp_key_id)
       VALUES (now() - $1::interval, 'mcp', 'mcp.tool_call', 'ok', $2, 'manager', $3)
       RETURNING id`,
      [age, userId, keyId],
    );
    return rows[0].id as string;
  }

  async function countRows(table: string, where = 'true', values: unknown[] = []): Promise<number> {
    const { rows } = await query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values);
    return rows[0].n as number;
  }

  async function catalog() {
    const { rows } = await query(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mcp_keys'
        ORDER BY ordinal_position`,
    );
    return (
      rows as {
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    ).map((row) => [row.column_name, row.data_type, row.is_nullable, row.column_default]);
  }

  async function indexes(): Promise<string[]> {
    const { rows } = await query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'mcp_keys'
        ORDER BY indexname`,
    );
    return (rows as { indexname: string; indexdef: string }[]).map(
      (row) => `${row.indexname}: ${row.indexdef.replace(/^.* USING /, '')}`,
    );
  }

  /** Restrições de `table` cujo nome começa por `prefix`, com tipo e ações. */
  async function constraints(table: string, prefix: string) {
    const { rows } = await query(
      `SELECT conname, contype, confdeltype, confupdtype, convalidated,
              confrelid::regclass::text AS target
         FROM pg_constraint
        WHERE conrelid = $1::regclass AND starts_with(conname, $2)
        ORDER BY conname`,
      [table, prefix],
    );
    return rows as {
      conname: string;
      contype: string;
      confdeltype: string;
      confupdtype: string;
      convalidated: boolean;
      target: string;
    }[];
  }

  async function plan(sql: string, values: unknown[] = []): Promise<string> {
    await query('BEGIN');
    try {
      await query('SET LOCAL enable_seqscan = off');
      const { rows } = await query(`EXPLAIN ${sql}`, values);
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    } finally {
      await query('ROLLBACK');
    }
  }

  test('a tabela nasce com as onze colunas da spec 027 e nenhuma guarda o valor da chave', async () => {
    assert.equal(await tableExists(db.client, 'mcp_keys'), true);
    assert.deepEqual(await catalog(), [
      ['id', 'uuid', 'NO', 'uuidv7()'],
      ['user_id', 'uuid', 'NO', null],
      ['name', 'text', 'NO', null],
      ['key_prefix', 'text', 'NO', null],
      ['key_hash', 'text', 'NO', null],
      ['created_at', 'timestamp with time zone', 'NO', 'now()'],
      ['expires_at', 'timestamp with time zone', 'YES', null],
      ['revoked_at', 'timestamp with time zone', 'YES', null],
      ['revoked_by', 'uuid', 'YES', null],
      ['last_used_at', 'timestamp with time zone', 'YES', null],
      ['last_used_ip', 'inet', 'YES', null],
    ]);
  });

  test('índices: listagem por usuário, ativas, autenticação pelo hash e os dois do expurgo', async () => {
    assert.deepEqual(await indexes(), [
      'mcp_keys_expires_at_idx: btree (expires_at) WHERE (expires_at IS NOT NULL)',
      'mcp_keys_key_hash_unique: btree (key_hash)',
      'mcp_keys_pkey: btree (id)',
      'mcp_keys_revoked_at_idx: btree (revoked_at) WHERE (revoked_at IS NOT NULL)',
      'mcp_keys_user_active_idx: btree (user_id, expires_at) WHERE (revoked_at IS NULL)',
      'mcp_keys_user_created_idx: btree (user_id, created_at DESC, id DESC)',
    ]);

    const user = await insertUser();
    assert.match(
      await plan('SELECT id FROM mcp_keys WHERE user_id = $1 ORDER BY created_at DESC, id DESC', [
        user,
      ]),
      /mcp_keys_user_created_idx/,
    );
    assert.match(
      await plan(
        `SELECT count(*) FROM mcp_keys
          WHERE user_id = $1 AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > now())`,
        [user],
      ),
      /mcp_keys_user_active_idx/,
    );
    assert.match(
      await plan('SELECT id FROM mcp_keys WHERE key_hash = $1', [hashOf('x')]),
      /mcp_keys_key_hash_unique/,
    );
    const purge = await plan(
      `SELECT id FROM mcp_keys
        WHERE revoked_at < now() - interval '730 days'
           OR expires_at < now() - interval '730 days'`,
    );
    assert.match(purge, /mcp_keys_revoked_at_idx/);
    assert.match(purge, /mcp_keys_expires_at_idx/);
  });

  test('chaves estrangeiras para users e a da auditoria, todas sem ação na exclusão', async () => {
    const keyFks = (await constraints('mcp_keys', 'mcp_keys_')).filter(
      (row) => row.contype === 'f',
    );
    assert.deepEqual(
      keyFks.map((row) => [row.conname, row.target, row.confdeltype]),
      [
        ['mcp_keys_revoked_by_fkey', 'users', 'a'],
        ['mcp_keys_user_id_fkey', 'users', 'a'],
      ],
    );
    // confdeltype 'a' é NO ACTION: nem SET NULL ('n') nem CASCADE ('c'), que exigiriam UPDATE
    // ou DELETE em audit_log, recusados pelos gatilhos de imutabilidade.
    assert.deepEqual(await constraints('audit_log', AUDIT_FK), [
      {
        conname: AUDIT_FK,
        contype: 'f',
        confdeltype: 'a',
        confupdtype: 'a',
        convalidated: true,
        target: 'mcp_keys',
      },
    ]);

    await fails(
      insertRow('mcp_keys', keyRow('01890000-0000-7000-8000-000000000000')),
      '23503',
      'mcp_keys_user_id_fkey',
    );
    const user = await insertUser();
    await fails(
      insertKey(user, {
        revoked_at: new Date(Date.now() + 1000).toISOString(),
        revoked_by: '01890000-0000-7000-8000-000000000000',
      }),
      '23503',
      'mcp_keys_revoked_by_fkey',
    );
  });

  test('o hash é único; nome e prefixo repetidos são aceitos', async () => {
    const user = await insertUser();
    const other = await insertUser('admin');
    const hash = hashOf(`valor-${unique()}`);
    const first = await insertKey(user, { key_hash: hash });
    assert.match(first.id as string, /^[0-9a-f-]{36}$/);
    assert.ok(first.created_at instanceof Date);
    for (const column of ['expires_at', 'revoked_at', 'revoked_by', 'last_used_at']) {
      assert.equal(first[column], null);
    }
    assert.equal(first.last_used_ip, null);

    await fails(insertKey(user, { key_hash: hash }), '23505', 'mcp_keys_key_hash_unique');
    await fails(insertKey(other, { key_hash: hash }), '23505', 'mcp_keys_key_hash_unique');

    // Várias chaves ativas por usuário (RF-03), com o mesmo nome e o mesmo prefixo.
    await insertKey(user);
    await insertKey(user);
    assert.equal(await countRows('mcp_keys', 'user_id = $1', [user]), 3);
  });

  test('os CHECKs recusam nome, prefixo e hash fora do formato', async () => {
    const user = await insertUser();
    for (const name of ['', 'a'.repeat(61), ' com espaço', 'com espaço ']) {
      await fails(insertKey(user, { name }), '23514', 'mcp_keys_name_length');
    }
    await insertKey(user, { name: 'a' });
    await insertKey(user, { name: 'ç'.repeat(60) });

    for (const prefix of ['Ab12Cd3', 'Ab12Cd345', 'Ab12Cd3_', 'Ab12 d34']) {
      await fails(insertKey(user, { key_prefix: prefix }), '23514', 'mcp_keys_key_prefix_format');
    }

    const valid = hashOf('formato');
    for (const hash of [
      valid.toUpperCase(),
      valid.slice(1),
      `${valid}0`,
      `g${valid.slice(1)}`,
      // O valor completo de uma chave não passa por hash: o formato o recusa.
      `nuva_mcp_${'a'.repeat(40)}`,
    ]) {
      await fails(insertKey(user, { key_hash: hash }), '23514', 'mcp_keys_key_hash_format');
    }

    await assert.rejects(
      insertRow('mcp_keys', { user_id: user, name: 'Sem hash', key_prefix: 'Ab12Cd34' }),
      (error: { code?: string; column?: string }) => {
        assert.equal(error.code, '23502');
        assert.equal(error.column, 'key_hash');
        return true;
      },
    );
  });

  test('ciclo de vida: validade no futuro, revoked_by só com revoked_at, IP só com o uso', async () => {
    const user = await insertUser();
    const admin = await insertUser('admin');
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();

    await fails(insertKey(user, { expires_at: past }), '23514', 'mcp_keys_expires_after_created');
    await fails(insertKey(user, { revoked_at: past }), '23514', 'mcp_keys_revoked_after_created');
    await fails(
      insertKey(user, { revoked_by: admin }),
      '23514',
      'mcp_keys_revoked_by_matches_revoked_at',
    );
    await fails(
      insertKey(user, { last_used_ip: '203.0.113.9' }),
      '23514',
      'mcp_keys_last_used_ip_matches_last_used_at',
    );

    const key = await insertKey(user, { expires_at: future });
    assert.ok(key.expires_at instanceof Date);

    // Último uso: data e IP, sem tocar no resto.
    const { rows: used } = await query(
      `UPDATE mcp_keys SET last_used_at = now(), last_used_ip = '2001:db8::1'
        WHERE id = $1 RETURNING last_used_at, last_used_ip`,
      [key.id],
    );
    assert.ok(used[0].last_used_at instanceof Date);
    assert.equal(used[0].last_used_ip, '2001:db8::1');

    // Revogação pelo admin: a linha fica, como histórico.
    await fails(
      query('UPDATE mcp_keys SET revoked_by = $2 WHERE id = $1', [key.id, admin]),
      '23514',
      'mcp_keys_revoked_by_matches_revoked_at',
    );
    const { rows: revoked } = await query(
      `UPDATE mcp_keys SET revoked_at = now(), revoked_by = $2 WHERE id = $1
       RETURNING revoked_at, revoked_by`,
      [key.id, admin],
    );
    assert.ok(revoked[0].revoked_at instanceof Date);
    assert.equal(revoked[0].revoked_by, admin);

    // Revogação sem pessoa por trás continua possível.
    const system = await insertKey(user);
    await query('UPDATE mcp_keys SET revoked_at = now() WHERE id = $1', [system.id]);
    assert.equal(await countRows('mcp_keys', 'user_id = $1 AND revoked_at IS NOT NULL', [user]), 2);
  });

  test('o emissor e quem revogou não podem ser apagados enquanto a chave existir', async () => {
    const user = await insertUser();
    const admin = await insertUser('admin');
    const key = await insertKey(user);
    await query('UPDATE mcp_keys SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [
      key.id,
      admin,
    ]);
    await fails(query('DELETE FROM users WHERE id = $1', [user]), '23503', 'mcp_keys_user_id_fkey');
    await fails(
      query('DELETE FROM users WHERE id = $1', [admin]),
      '23503',
      'mcp_keys_revoked_by_fkey',
    );
    await query('DELETE FROM mcp_keys WHERE id = $1', [key.id]);
    await query('DELETE FROM users WHERE id = ANY($1)', [[user, admin]]);
  });

  test('auditoria: mcp_key_id tem de existir, e a chave citada segue utilizável', async () => {
    const user = await insertUser();
    await fails(insertAudit(user, '01890000-0000-7000-8000-000000000000'), '23503', AUDIT_FK);

    const key = await insertKey(user);
    const entry = await insertAudit(user, key.id as string);
    // Registro sem chave continua valendo, e a regra da origem (0006) também.
    await query(
      `INSERT INTO audit_log (origin, action, outcome, actor_user_id, actor_role)
       VALUES ('admin_panel', 'mcp_key.create', 'ok', $1, 'manager')`,
      [user],
    );
    await fails(
      query(
        `INSERT INTO audit_log (origin, action, outcome, mcp_key_id)
         VALUES ('admin_panel', 'mcp.tool_call', 'ok', $1)`,
        [key.id],
      ),
      '23514',
      'audit_log_mcp_key_matches_origin',
    );

    // Último uso e revogação de uma chave citada não esbarram na FK nem tocam audit_log.
    await query(
      `UPDATE mcp_keys SET last_used_at = now(), last_used_ip = '203.0.113.9',
                           revoked_at = now(), revoked_by = $2
        WHERE id = $1`,
      [key.id, user],
    );
    assert.deepEqual(
      (await query('SELECT mcp_key_id FROM audit_log WHERE id = $1', [entry])).rows,
      [{ mcp_key_id: key.id }],
    );

    // A imutabilidade segue inteira: trocar ou anular a chave do registro é recusado, e a
    // anonimização de ip e user_agent continua aceita.
    const immutable = { code: 'P0001', message: 'audit_log é imutável' };
    const other = await insertKey(user);
    await assert.rejects(
      query('UPDATE audit_log SET mcp_key_id = $2 WHERE id = $1', [entry, other.id]),
      immutable,
    );
    await assert.rejects(
      query('UPDATE audit_log SET mcp_key_id = NULL WHERE id = $1', [entry]),
      immutable,
    );
    await query('UPDATE audit_log SET ip = NULL, user_agent = NULL WHERE id = $1', [entry]);
    await assert.rejects(query('DELETE FROM audit_log WHERE id = $1', [entry]), immutable);
  });

  test('expurgo: a chave citada pela auditoria fica; sem citação, a linha sai', async () => {
    const user = await insertUser();
    const cited = await insertKey(user);
    const stale = await insertKey(user);
    const free = await insertKey(user);
    const recent = await insertAudit(user, cited.id as string);
    await insertAudit(user, stale.id as string, '800 days');
    await insertAudit(user, stale.id as string, '731 days');

    // Sem citação, sai.
    assert.equal((await query('DELETE FROM mcp_keys WHERE id = $1', [free.id])).rowCount, 1);

    // Citadas: a FK barra, a chave e os registros ficam como estavam.
    for (const key of [cited, stale]) {
      await fails(query('DELETE FROM mcp_keys WHERE id = $1', [key.id]), '23503', AUDIT_FK);
    }
    assert.equal(await countRows('mcp_keys', 'id = ANY($1)', [[cited.id, stale.id]]), 2);
    assert.equal(await countRows('audit_log', 'mcp_key_id = $1', [stale.id]), 2);

    // O lote do expurgo que inclui uma chave citada falha inteiro: o código apaga só as que
    // nenhum registro cita (NOT EXISTS), como abaixo.
    const lone = await insertKey(user);
    await fails(
      query('DELETE FROM mcp_keys WHERE id = ANY($1)', [[lone.id, cited.id]]),
      '23503',
      AUDIT_FK,
    );
    const { rows: purgeable } = await query(
      `DELETE FROM mcp_keys k
        WHERE k.user_id = $1
          AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.mcp_key_id = k.id)
        RETURNING k.id`,
      [user],
    );
    assert.deepEqual(purgeable, [{ id: lone.id }]);

    // Depois do expurgo da auditoria no mesmo dia, a chave que só tinha registros vencidos sai;
    // a que ainda é citada por registro recente continua.
    assert.equal((await query('SELECT audit_log_purge(730) AS n')).rows[0].n, '2');
    assert.equal((await query('DELETE FROM mcp_keys WHERE id = $1', [stale.id])).rowCount, 1);
    await fails(query('DELETE FROM mcp_keys WHERE id = $1', [cited.id]), '23503', AUDIT_FK);
    assert.equal(await countRows('audit_log', 'id = $1', [recent]), 1);
  });
});

describe('0023: up e down sobre banco com dados', () => {
  let db: Scratch;

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 22 });
  });
  after(async () => {
    await db.drop();
  });

  const query = (text: string, values: unknown[] = []) => db.client.query(text, values);

  async function auditSnapshot() {
    const { rows } = await query(
      `SELECT id, created_at, origin, action, mcp_key_id, ip::text AS ip, xmin::text AS xmin
         FROM audit_log ORDER BY id`,
    );
    return rows;
  }

  async function hasAuditFk(): Promise<boolean> {
    const { rows } = await query(
      `SELECT 1 FROM pg_constraint
        WHERE conname = 'audit_log_mcp_key_id_fkey' AND conrelid = 'audit_log'::regclass`,
    );
    return rows.length === 1;
  }

  test('up sobre auditoria já preenchida não reescreve linha nem dispara os gatilhos', async () => {
    const { rows: users } = await query(
      `INSERT INTO users (email, name, role) VALUES ('antigo@example.com', 'Antigo', 'admin')
       RETURNING id`,
    );
    const user = users[0].id as string;
    await query(
      `INSERT INTO audit_log (created_at, origin, action, outcome, actor_user_id, actor_role, ip)
       VALUES (now() - interval '10 days', 'admin_panel', 'user.update', 'ok', $1, 'admin',
               '203.0.113.9'),
              (now() - interval '400 days', 'worker', 'retention.purge', 'ok', NULL, NULL, NULL),
              (now(), 'mcp', 'mcp.tool_call', 'denied', $1, 'admin', NULL)`,
      [user],
    );
    const before = await auditSnapshot();
    assert.equal(before.length, 3);

    await migrateUp(db.client, { dir, to: 23 });
    assert.equal(await hasAuditFk(), true);
    // xmin igual: nenhuma linha de audit_log foi regravada pela migration.
    assert.deepEqual(await auditSnapshot(), before);

    await migrateDown(db.client, { dir, to: 22 });
    assert.equal(await hasAuditFk(), false);
    assert.equal(await tableExists(db.client, 'mcp_keys'), false);
    assert.deepEqual(await auditSnapshot(), before);
    assert.deepEqual(
      (await query(`SELECT indexname FROM pg_indexes WHERE indexname LIKE 'mcp_keys%'`)).rows,
      [],
    );
  });

  test('linha antiga com mcp_key_id preenchido faz o up falhar inteiro, sem deixar a tabela', async () => {
    const scratch = await createScratchDatabase();
    try {
      await migrateUp(scratch.client, { dir, to: 22 });
      await scratch.client.query(
        `INSERT INTO audit_log (origin, action, outcome, mcp_key_id)
         VALUES ('mcp', 'mcp.tool_call', 'ok', uuidv7())`,
      );
      await assert.rejects(
        migrateUp(scratch.client, { dir, to: 23 }),
        (error: { code?: string; constraint?: string; cause?: { code?: string } }) => {
          assert.equal(error.code ?? error.cause?.code, '23503');
          return true;
        },
      );
      assert.equal(await tableExists(scratch.client, 'mcp_keys'), false);
      const { rows } = await scratch.client.query(
        'SELECT max(version)::int AS version FROM schema_migrations',
      );
      assert.equal(rows[0].version, 22);
    } finally {
      await scratch.drop();
    }
  });

  test('down recusa com chave citada pela auditoria e passa quando nenhuma é citada', async () => {
    await migrateUp(db.client, { dir, to: 23 });
    const { rows: users } = await query(
      `INSERT INTO users (email, name, role) VALUES ('emissor@example.com', 'Emissor', 'manager')
       RETURNING id`,
    );
    const user = users[0].id as string;
    const hash = createHash('sha256').update(`valor-${unique()}`).digest('hex');
    const { rows: keys } = await query(
      `INSERT INTO mcp_keys (user_id, name, key_prefix, key_hash)
       VALUES ($1, 'Agente', 'Ab12Cd34', $2) RETURNING id`,
      [user, hash],
    );
    const key = keys[0].id as string;
    await query(
      `INSERT INTO audit_log (created_at, origin, action, outcome, actor_user_id, actor_role,
                              mcp_key_id)
       VALUES (now() - interval '800 days', 'mcp', 'mcp.tool_call', 'ok', $1, 'manager', $2)`,
      [user, key],
    );

    await assert.rejects(
      migrateDown(db.client, { dir, to: 22 }),
      (error: { code?: string; message?: string; cause?: { code?: string } }) => {
        assert.equal(error.code ?? error.cause?.code, '55000');
        return true;
      },
    );
    // Nada mudou: tabela, chave, FK e versão continuam.
    assert.equal(await hasAuditFk(), true);
    assert.equal((await query('SELECT count(*)::int AS n FROM mcp_keys')).rows[0].n, 1);
    assert.equal(
      (await query('SELECT max(version)::int AS version FROM schema_migrations')).rows[0].version,
      23,
    );

    // Vencido o prazo, a auditoria expurga o registro e o down passa, levando a chave.
    assert.equal((await query('SELECT audit_log_purge(730) AS n')).rows[0].n, '1');
    await migrateDown(db.client, { dir, to: 22 });
    assert.equal(await tableExists(db.client, 'mcp_keys'), false);
    assert.equal(await hasAuditFk(), false);

    // E o up seguinte recria a tabela vazia.
    await migrateUp(db.client, { dir, to: 23 });
    assert.equal((await query('SELECT count(*)::int AS n FROM mcp_keys')).rows[0].n, 0);
    assert.equal(await hasAuditFk(), true);
  });
});
