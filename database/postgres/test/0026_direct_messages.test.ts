import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { defaultMigrationsDir } from '../src/config.ts';
import { migrateDown, migrateUp } from '../src/migrator.ts';
import { createScratchDatabase, type Scratch, tableExists, unique } from './helpers.ts';

const dir = defaultMigrationsDir;

type Row = Record<string, unknown>;

const MISSING = '01890000-0000-7000-8000-000000000000';
const TABLES = ['conversations', 'conversation_members', 'messages'];
const FUNCTIONS = ['conversation_members_guard_participant', 'messages_guard_sender'];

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
      email: `dm${unique()}${unique()}@example.com`,
      name: 'Pessoa',
      role,
    });
    return user.id as string;
  }

  /** Dois usuários novos, já na ordem do par (a < b). */
  async function pair(): Promise<[string, string]> {
    const ids = [await insertUser(), await insertUser()].sort();
    return [ids[0] as string, ids[1] as string];
  }

  /** Conversa entre dois usuários, com as duas participações, como o núcleo cria. */
  async function conversation(users?: [string, string], overrides: Row = {}): Promise<Row> {
    const [a, b] = users ?? (await pair());
    const row = await insertRow('conversations', {
      user_a_id: a,
      user_b_id: b,
      started_by: a,
      ...overrides,
    });
    for (const user of [a, b]) {
      await insertRow('conversation_members', { conversation_id: row.id, user_id: user });
    }
    return row;
  }

  const message = (conversationId: unknown, senderId: unknown, overrides: Row = {}) =>
    insertRow('messages', {
      conversation_id: conversationId,
      sender_id: senderId,
      body: 'texto de teste',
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
    pair,
    conversation,
    message,
    fails,
    columns,
    indexes,
    foreignKeys,
    plan,
    functionsPresent,
  };
}

describe('0026: mensagens diretas', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 26 });
  });
  after(async () => {
    await db.drop();
  });

  test('as três tabelas nascem com as colunas da spec 021', async () => {
    const tz = 'timestamp with time zone';
    assert.deepEqual(await h.columns('conversations'), [
      ['id', 'uuid', 'NO'],
      ['user_a_id', 'uuid', 'NO'],
      ['user_b_id', 'uuid', 'NO'],
      ['started_by', 'uuid', 'NO'],
      ['last_message_at', tz, 'YES'],
      ['created_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('conversation_members'), [
      ['conversation_id', 'uuid', 'NO'],
      ['user_id', 'uuid', 'NO'],
      ['last_read_at', tz, 'YES'],
      ['muted', 'boolean', 'NO'],
      ['archived_at', tz, 'YES'],
      ['last_notified_at', tz, 'YES'],
    ]);
    assert.deepEqual(await h.columns('messages'), [
      ['id', 'uuid', 'NO'],
      ['conversation_id', 'uuid', 'NO'],
      ['sender_id', 'uuid', 'NO'],
      ['body', 'text', 'NO'],
      ['created_at', tz, 'NO'],
      ['read_at', tz, 'YES'],
      ['deleted_at', tz, 'YES'],
      ['hidden_at', tz, 'YES'],
      ['hidden_by', 'uuid', 'YES'],
    ]);
  });

  test('nenhuma chave estrangeira para users tem cascata; só a conversa leva o que é dela', async () => {
    assert.deepEqual(await h.foreignKeys('conversations'), [
      'conversations_started_by_fkey -> users (a)',
      'conversations_user_a_id_fkey -> users (a)',
      'conversations_user_b_id_fkey -> users (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('conversation_members'), [
      'conversation_members_conversation_id_fkey -> conversations (c)',
      'conversation_members_user_id_fkey -> users (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('messages'), [
      'messages_conversation_id_fkey -> conversations (c)',
      'messages_hidden_by_fkey -> users (a)',
      'messages_sender_id_fkey -> users (a)',
    ]);
  });

  test('par de usuários tem no máximo uma conversa, em qualquer ordem', async () => {
    const [a, b] = await h.pair();
    const first = await h.conversation([a, b]);
    assert.match(first.id as string, /^[0-9a-f-]{36}$/);
    assert.equal(first.last_message_at, null);
    assert.ok(first.created_at instanceof Date);

    const insert = (userA: string, userB: string, startedBy: string) =>
      h.insertRow('conversations', { user_a_id: userA, user_b_id: userB, started_by: startedBy });
    // A mesma ordem repete o par; a ordem inversa não é aceita: quem grava ordena.
    await h.fails(insert(a, b, b), '23505', 'conversations_pair_unique');
    await h.fails(insert(b, a, b), '23514', 'conversations_pair_ordered');
    await h.fails(insert(a, a, a), '23514', 'conversations_pair_ordered');

    // "Abrir conversa" devolve a existente: ordena o par e não cria outra.
    const { rows } = await h.query(
      `INSERT INTO conversations (user_a_id, user_b_id, started_by)
       VALUES (least($1::uuid, $2::uuid), greatest($1::uuid, $2::uuid), $1)
       ON CONFLICT (user_a_id, user_b_id) DO NOTHING RETURNING id`,
      [b, a],
    );
    assert.deepEqual(rows, []);
    const { rows: found } = await h.query(
      `SELECT id FROM conversations
        WHERE user_a_id = least($1::uuid, $2::uuid) AND user_b_id = greatest($1::uuid, $2::uuid)`,
      [b, a],
    );
    assert.deepEqual(found, [{ id: first.id }]);

    const other = await h.insertUser();
    const [low, high] = [a, other].sort() as [string, string];
    await h.fails(insert(low, high, b), '23514', 'conversations_started_by_is_participant');
    await h.fails(insert(MISSING, a, a), '23503', 'conversations_user_a_id_fkey');
    await h.fails(
      h.insertRow('conversations', {
        user_a_id: a,
        user_b_id: 'ffffffff-ffff-7fff-8fff-ffffffffffff',
        started_by: a,
      }),
      '23503',
      'conversations_user_b_id_fkey',
    );
    // Cada um conversa com vários; só o par não se repete.
    await insert(low, high, other);
  });

  test('participações: uma por participante, só de quem é do par', async () => {
    const [a, b] = await h.pair();
    const conversation = await h.conversation([a, b]);
    const { rows } = await h.query(
      'SELECT * FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
      [conversation.id, a],
    );
    assert.deepEqual(
      [rows[0].last_read_at, rows[0].muted, rows[0].archived_at, rows[0].last_notified_at],
      [null, false, null, null],
    );

    const member = (conversationId: unknown, userId: string) =>
      h.insertRow('conversation_members', { conversation_id: conversationId, user_id: userId });
    await h.fails(member(conversation.id, a), '23505', 'conversation_members_pkey');
    const outsider = await h.insertUser();
    await h.fails(
      member(conversation.id, outsider),
      '23514',
      'conversation_members_user_is_participant',
    );
    await h.fails(member(MISSING, a), '23514', 'conversation_members_user_is_participant');
    await h.fails(
      h.query('UPDATE conversation_members SET user_id = $1 WHERE conversation_id = $2', [
        outsider,
        conversation.id,
      ]),
      '23514',
      'conversation_members_user_is_participant',
    );

    // Silenciar, arquivar, ler e notificar valem só para quem fez.
    await h.query(
      `UPDATE conversation_members
          SET muted = true, archived_at = now(), last_read_at = now(), last_notified_at = now()
        WHERE conversation_id = $1 AND user_id = $2`,
      [conversation.id, a],
    );
    const { rows: states } = await h.query(
      `SELECT user_id, muted, archived_at IS NOT NULL AS archived
         FROM conversation_members WHERE conversation_id = $1 ORDER BY muted DESC`,
      [conversation.id],
    );
    assert.deepEqual(states, [
      { user_id: a, muted: true, archived: true },
      { user_id: b, muted: false, archived: false },
    ]);
  });

  test('mensagem vazia ou acima de 5.000 caracteres é recusada', async () => {
    const [a, b] = await h.pair();
    const conversation = await h.conversation([a, b]);

    const sent = await h.message(conversation.id, a);
    assert.match(sent.id as string, /^[0-9a-f-]{36}$/);
    for (const column of ['read_at', 'deleted_at', 'hidden_at', 'hidden_by']) {
      assert.equal(sent[column], null, column);
    }
    await h.message(conversation.id, b, { body: 'a' });
    await h.message(conversation.id, b, { body: 'ç'.repeat(5000) });
    await h.message(conversation.id, a, { body: 'linha 1\nlinha 2' });

    for (const body of ['', ' ', '\n\t \r\n']) {
      await h.fails(h.message(conversation.id, a, { body }), '23514', 'messages_body_length');
    }
    await h.fails(
      h.message(conversation.id, a, { body: 'a'.repeat(5001) }),
      '23514',
      'messages_body_length',
    );
    await assert.rejects(h.message(conversation.id, a, { body: null }), {
      code: '23502',
      column: 'body',
    });
  });

  test('só participante envia; conversa e remetente precisam existir', async () => {
    const [a, b] = await h.pair();
    const conversation = await h.conversation([a, b]);
    const outsider = await h.insertUser();
    await h.fails(h.message(conversation.id, outsider), '23514', 'messages_sender_is_participant');
    await h.fails(h.message(MISSING, a), '23514', 'messages_sender_is_participant');
    const sent = await h.message(conversation.id, b);
    await h.fails(
      h.query('UPDATE messages SET sender_id = $1 WHERE id = $2', [outsider, sent.id]),
      '23514',
      'messages_sender_is_participant',
    );
  });

  test('leitura, exclusão pelo autor e ocultação pela moderação', async () => {
    const [a, b] = await h.pair();
    const manager = await h.insertUser('manager');
    const conversation = await h.conversation([a, b]);
    const first = await h.message(conversation.id, a);
    const second = await h.message(conversation.id, a);
    const reply = await h.message(conversation.id, b);

    const unread = async (reader: string) =>
      (
        await h.query(
          `SELECT count(*)::int AS n FROM messages
            WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL`,
          [conversation.id, reader],
        )
      ).rows[0].n;
    assert.equal(await unread(b), 2);
    assert.equal(await unread(a), 1);
    // Abrir a conversa marca como lidas as mensagens do outro.
    const { rowCount } = await h.query(
      `UPDATE messages SET read_at = now()
        WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL`,
      [conversation.id, b],
    );
    assert.equal(rowCount, 2);
    assert.equal(await unread(b), 0);
    assert.equal(await unread(a), 1);

    const past = new Date(Date.now() - 3_600_000).toISOString();
    await h.fails(
      h.query('UPDATE messages SET read_at = $1 WHERE id = $2', [past, reply.id]),
      '23514',
      'messages_read_after_created',
    );
    await h.fails(
      h.query('UPDATE messages SET deleted_at = $1 WHERE id = $2', [past, reply.id]),
      '23514',
      'messages_deleted_after_created',
    );

    // Apagada pelo autor: a linha fica; o corpo pode ser esvaziado, e só nesse caso.
    await h.fails(
      h.query(`UPDATE messages SET body = '' WHERE id = $1`, [first.id]),
      '23514',
      'messages_body_length',
    );
    const { rows: deleted } = await h.query(
      `UPDATE messages SET deleted_at = now(), body = '' WHERE id = $1
       RETURNING body, deleted_at IS NOT NULL AS deleted`,
      [first.id],
    );
    assert.deepEqual(deleted, [{ body: '', deleted: true }]);
    await h.query('UPDATE messages SET deleted_at = now() WHERE id = $1', [second.id]);

    // Ocultada: moderador só com a data; a data sem moderador continua aceita (molde da 0022).
    await h.fails(
      h.query('UPDATE messages SET hidden_by = $1 WHERE id = $2', [manager, reply.id]),
      '23514',
      'messages_hidden_matches_by',
    );
    await h.fails(
      h.query('UPDATE messages SET hidden_at = now(), hidden_by = $1 WHERE id = $2', [
        MISSING,
        reply.id,
      ]),
      '23503',
      'messages_hidden_by_fkey',
    );
    await h.query('UPDATE messages SET hidden_at = now(), hidden_by = $1 WHERE id = $2', [
      manager,
      reply.id,
    ]);
    await h.query('UPDATE messages SET hidden_at = now() WHERE id = $1', [second.id]);
    // Reexibir limpa os dois.
    const { rows: shown } = await h.query(
      `UPDATE messages SET hidden_at = NULL, hidden_by = NULL WHERE id = $1
       RETURNING hidden_at, hidden_by`,
      [reply.id],
    );
    assert.deepEqual(shown, [{ hidden_at: null, hidden_by: null }]);
  });

  test('last_message_at acompanha o envio e não antecede a conversa', async () => {
    const conversation = await h.conversation();
    const sent = await h.message(conversation.id, conversation.user_a_id);
    const { rows } = await h.query(
      'UPDATE conversations SET last_message_at = $1 WHERE id = $2 RETURNING last_message_at',
      [sent.created_at, conversation.id],
    );
    assert.deepEqual(rows[0].last_message_at, sent.created_at);
    await h.fails(
      h.query(
        `UPDATE conversations SET last_message_at = created_at - interval '1 second'
          WHERE id = $1`,
        [conversation.id],
      ),
      '23514',
      'conversations_last_message_after_created',
    );
  });

  test('exclusão de conta não apaga a conversa: o usuário com mensagens não sai do banco', async () => {
    const [a, b] = await h.pair();
    const manager = await h.insertUser('manager');
    const conversation = await h.conversation([a, b]);
    const sent = await h.message(conversation.id, a);
    await h.query('UPDATE messages SET hidden_at = now(), hidden_by = $1 WHERE id = $2', [
      manager,
      sent.id,
    ]);

    await assert.rejects(
      h.query('DELETE FROM users WHERE id = $1', [a]),
      (error: { code?: string; constraint?: string }) => {
        assert.equal(error.code, '23503');
        assert.match(error.constraint ?? '', /^(conversations|conversation_members|messages)_/);
        return true;
      },
    );
    await h.fails(
      h.query('DELETE FROM users WHERE id = $1', [manager]),
      '23503',
      'messages_hidden_by_fkey',
    );
    // A mensagem continua para o outro participante.
    const { rows } = await h.query(
      'SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1',
      [conversation.id],
    );
    assert.equal(rows[0].n, 1);

    // Quando a conversa sai (os dois sem conta, Fase 7), leva participações e mensagens.
    await h.query('DELETE FROM conversations WHERE id = $1', [conversation.id]);
    for (const table of ['conversation_members', 'messages']) {
      const { rows: left } = await h.query(
        `SELECT count(*)::int AS n FROM ${table} WHERE conversation_id = $1`,
        [conversation.id],
      );
      assert.equal(left[0].n, 0, table);
    }
    await h.query('DELETE FROM users WHERE id = ANY($1)', [[a, b, manager]]);
  });

  test('índices do histórico, da lista de conversas, das não lidas e dos limites', async () => {
    assert.deepEqual(await h.indexes('conversations'), [
      'conversations_pair_unique: btree (user_a_id, user_b_id)',
      'conversations_pkey: btree (id)',
      'conversations_user_a_last_message_idx: btree (user_a_id, last_message_at DESC NULLS LAST, id DESC)',
      'conversations_user_b_last_message_idx: btree (user_b_id, last_message_at DESC NULLS LAST, id DESC)',
    ]);
    assert.deepEqual(await h.indexes('conversation_members'), [
      'conversation_members_pkey: btree (conversation_id, user_id)',
      'conversation_members_user_idx: btree (user_id, conversation_id)',
    ]);
    assert.deepEqual(await h.indexes('messages'), [
      'messages_conversation_created_idx: btree (conversation_id, created_at DESC, id DESC)',
      'messages_conversation_sender_created_idx: btree (conversation_id, sender_id, created_at)',
      'messages_pkey: btree (id)',
      'messages_sender_created_idx: btree (sender_id, created_at DESC)',
      'messages_unread_idx: btree (conversation_id, sender_id) WHERE (read_at IS NULL)',
    ]);

    const user = await h.insertUser();
    const cases: [string, unknown[], RegExp][] = [
      [
        `SELECT id FROM messages WHERE conversation_id = $1
            AND (created_at, id) < (now(), $1)
          ORDER BY created_at DESC, id DESC LIMIT 51`,
        [MISSING],
        /messages_conversation_created_idx/,
      ],
      [
        `SELECT id FROM conversations WHERE user_a_id = $1
          ORDER BY last_message_at DESC NULLS LAST, id DESC LIMIT 31`,
        [user],
        /conversations_user_a_last_message_idx/,
      ],
      [
        `SELECT id FROM conversations WHERE user_b_id = $1
          ORDER BY last_message_at DESC NULLS LAST, id DESC LIMIT 31`,
        [user],
        /conversations_user_b_last_message_idx/,
      ],
      [
        `SELECT conversation_id FROM conversation_members
          WHERE user_id = $1 AND archived_at IS NULL AND NOT muted`,
        [user],
        /conversation_members_user_idx/,
      ],
      [
        `SELECT count(*) FROM messages
          WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL`,
        [MISSING, user],
        /messages_unread_idx/,
      ],
      [
        `SELECT count(*) FROM messages
          WHERE sender_id = $1 AND created_at > now() - interval '1 minute'`,
        [user],
        /messages_sender_created_idx/,
      ],
      [
        `SELECT 1 FROM messages
          WHERE conversation_id = $1 AND sender_id = $2 AND created_at < now() - interval '1 day'`,
        [MISSING, user],
        /messages_conversation_sender_created_idx/,
      ],
      [
        `SELECT id FROM conversations WHERE user_a_id = $1 AND user_b_id = $2`,
        [user, MISSING],
        /conversations_pair_unique/,
      ],
    ];
    for (const [sql, values, expected] of cases) {
      assert.match(await h.plan(sql, values), expected, sql);
    }
  });

  test('RNF-03: página do histórico (50) e lista de conversas respondem abaixo de 300 ms', async (t) => {
    const me = await h.insertUser();
    // 200 conversas do usuário, uma delas com 20.000 mensagens.
    await h.query(
      `INSERT INTO users (email, name)
       SELECT 'dmcarga' || g || '@example.com', 'Carga ' || g FROM generate_series(1, 200) AS g`,
    );
    await h.query(
      `INSERT INTO conversations (user_a_id, user_b_id, started_by, last_message_at)
       SELECT least(u.id, $1::uuid), greatest(u.id, $1::uuid), $1, now() + (random() * interval '1 hour')
         FROM users u WHERE u.email LIKE 'dmcarga%'`,
      [me],
    );
    await h.query(
      `INSERT INTO conversation_members (conversation_id, user_id)
       SELECT c.id, m.user_id FROM conversations c
        CROSS JOIN LATERAL (VALUES (c.user_a_id), (c.user_b_id)) AS m(user_id)
        WHERE $1 IN (c.user_a_id, c.user_b_id)`,
      [me],
    );
    const { rows: busy } = await h.query(
      `SELECT id, user_a_id, user_b_id FROM conversations
        WHERE $1 IN (user_a_id, user_b_id) LIMIT 1`,
      [me],
    );
    await h.query(
      `INSERT INTO messages (conversation_id, sender_id, body, created_at)
       SELECT $1, CASE WHEN g % 2 = 0 THEN $2::uuid ELSE $3::uuid END, 'mensagem ' || g,
              now() + (g * interval '1 second')
         FROM generate_series(1, 20000) AS g`,
      [busy[0].id, busy[0].user_a_id, busy[0].user_b_id],
    );
    await h.query('ANALYZE conversations');
    await h.query('ANALYZE conversation_members');
    await h.query('ANALYZE messages');

    async function p95(sql: string, values: unknown[], runs = 40): Promise<number> {
      await h.query(sql, values);
      const times: number[] = [];
      for (let run = 0; run < runs; run += 1) {
        const start = performance.now();
        await h.query(sql, values);
        times.push(performance.now() - start);
      }
      times.sort((x, y) => x - y);
      return times[Math.ceil(runs * 0.95) - 1] as number;
    }

    const history = `
      SELECT id, sender_id, body, created_at, read_at, deleted_at, hidden_at
        FROM messages
       WHERE conversation_id = $1 AND (created_at, id) < (now() + interval '3 hours', $1)
       ORDER BY created_at DESC, id DESC LIMIT 51`;
    assert.equal((await h.query(history, [busy[0].id])).rows.length, 51);

    const list = `
      SELECT c.id, c.last_message_at, m.muted, m.archived_at,
             (SELECT count(*) FROM messages x
               WHERE x.conversation_id = c.id AND x.sender_id <> $1 AND x.read_at IS NULL) AS unread
        FROM conversation_members m
        JOIN conversations c ON c.id = m.conversation_id
       WHERE m.user_id = $1 AND m.archived_at IS NULL
       ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC LIMIT 31`;
    assert.equal((await h.query(list, [me])).rows.length, 31);

    const measured = {
      history: await p95(history, [busy[0].id]),
      list: await p95(list, [me]),
    };
    for (const [name, value] of Object.entries(measured)) {
      t.diagnostic(`p95 ${name}: ${value.toFixed(1)} ms`);
      assert.ok(value < 300, `${name}: p95 de ${value.toFixed(1)} ms`);
    }
  });
});

describe('0026: up e down sobre banco com dados', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 25 });
  });
  after(async () => {
    await db.drop();
  });

  test('up não toca contas, perfis nem bloqueios; down leva as tabelas e as funções', async () => {
    const [a, b] = await h.pair();
    await h.query('INSERT INTO profiles (user_id) VALUES ($1), ($2)', [a, b]);
    await h.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [a, b]);
    const snapshot = async () =>
      (
        await h.query(
          `SELECT 'user' AS kind, id::text AS key, xmin::text AS xmin FROM users
           UNION ALL SELECT 'profile', user_id::text, xmin::text FROM profiles
           UNION ALL SELECT 'block', blocker_id::text, xmin::text FROM user_blocks
           ORDER BY 1, 2`,
        )
      ).rows;
    const before = await snapshot();

    await migrateUp(db.client, { dir, to: 26 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), true, table);
    }
    assert.deepEqual(await h.functionsPresent(), FUNCTIONS);
    assert.deepEqual(await snapshot(), before);

    const conversation = await h.conversation([a, b]);
    await h.message(conversation.id, a);
    await h.message(conversation.id, b);

    await migrateDown(db.client, { dir, to: 25 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), false, table);
    }
    assert.deepEqual(await h.functionsPresent(), []);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(
      (
        await h.query(
          `SELECT indexname FROM pg_indexes
            WHERE indexname LIKE 'messages%' OR indexname LIKE 'conversation%'`,
        )
      ).rows,
      [],
    );

    await migrateUp(db.client, { dir, to: 26 });
    const { rows } = await h.query(
      `SELECT (SELECT count(*)::int FROM conversations) AS conversations,
              (SELECT count(*)::int FROM messages) AS messages`,
    );
    assert.deepEqual(rows, [{ conversations: 0, messages: 0 }]);
    // Sem conversa, a conta volta a poder ser apagada (bloqueio e perfil caem em cascata).
    await h.query('DELETE FROM users WHERE id = ANY($1)', [[a, b]]);
  });
});
