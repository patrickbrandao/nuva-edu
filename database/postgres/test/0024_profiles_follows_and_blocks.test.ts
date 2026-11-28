import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { defaultMigrationsDir } from '../src/config.ts';
import { migrateDown, migrateUp } from '../src/migrator.ts';
import { createScratchDatabase, type Scratch, tableExists, unique } from './helpers.ts';

const dir = defaultMigrationsDir;

type Row = Record<string, unknown>;

const PROVISIONAL = /^membro-[0-9a-f]{12}$/;
const MISSING = '01890000-0000-7000-8000-000000000000';

const NEW_COLUMNS = [
  ['handle', 'text', 'NO'],
  ['handle_changed_at', 'timestamp with time zone', 'YES'],
  ['headline', 'text', 'YES'],
  ['city', 'text', 'YES'],
  ['about_md', 'text', 'YES'],
  ['about_html', 'text', 'YES'],
  ['links', 'jsonb', 'NO'],
  ['skills', 'ARRAY', 'NO'],
  ['cover_image_id', 'uuid', 'YES'],
  ['available', 'boolean', 'NO'],
  ['accepts_dm', 'boolean', 'NO'],
  ['directory_visible', 'boolean', 'NO'],
  ['presence_hidden', 'boolean', 'NO'],
  ['journey_hidden', 'boolean', 'NO'],
  ['timezone', 'text', 'YES'],
  ['last_seen_at', 'timestamp with time zone', 'YES'],
  ['completeness', 'smallint', 'NO'],
  ['points_total', 'integer', 'NO'],
  ['points_total_at', 'timestamp with time zone', 'YES'],
  ['points_week', 'integer', 'NO'],
  ['points_week_at', 'timestamp with time zone', 'YES'],
  ['level_position', 'smallint', 'NO'],
];

function helpers(db: () => Scratch) {
  const query = (text: string, values: unknown[] = []) => db().client.query(text, values);

  async function insertUser(fields: Row = {}): Promise<string> {
    const row: Row = { email: `p${unique()}${unique()}@example.com`, name: 'Pessoa', ...fields };
    const names = Object.keys(row);
    const { rows } = await query(
      `INSERT INTO users (${names.join(', ')})
       VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`,
      Object.values(row),
    );
    return rows[0].id as string;
  }

  async function insertProfile(fields: Row = {}): Promise<Row> {
    const row: Row = { user_id: fields.user_id ?? (await insertUser()), ...fields };
    const names = Object.keys(row);
    const { rows } = await query(
      `INSERT INTO profiles (${names.join(', ')})
       VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING *`,
      Object.values(row),
    );
    return rows[0] as Row;
  }

  async function insertImage(owner: string): Promise<string> {
    const { rows } = await query(
      `INSERT INTO images (purpose, owner_user_id, original_width, original_height)
       VALUES ('profile_cover', $1, 1600, 400) RETURNING id`,
      [owner],
    );
    return rows[0].id as string;
  }

  function fails(promise: Promise<unknown>, code: string, constraint: string) {
    return assert.rejects(promise, (error: { code?: string; constraint?: string }) => {
      assert.equal(error.code, code);
      assert.equal(error.constraint, constraint);
      return true;
    });
  }

  async function profileColumns(): Promise<string[][]> {
    const { rows } = await query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' ORDER BY ordinal_position`,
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

  return { query, insertUser, insertProfile, insertImage, fails, profileColumns, indexes, plan };
}

describe('0024: perfil, seguir e bloqueio', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 24 });
  });
  after(async () => {
    await db.drop();
  });

  test('profiles ganha as colunas da spec 019 e não ganha display_name', async () => {
    const columns = await h.profileColumns();
    assert.deepEqual(columns, [
      ['user_id', 'uuid', 'NO'],
      ['avatar_image_id', 'uuid', 'YES'],
      ['created_at', 'timestamp with time zone', 'NO'],
      ['updated_at', 'timestamp with time zone', 'NO'],
      ['announcements_seen_at', 'timestamp with time zone', 'YES'],
      ...NEW_COLUMNS,
    ]);
    assert.equal(
      columns.some(([name]) => name === 'display_name'),
      false,
    );
  });

  test('inserção sem handle continua funcionando e recebe um provisório único', async () => {
    const first = await h.insertProfile();
    const second = await h.insertProfile();
    assert.match(first.handle as string, PROVISIONAL);
    assert.match(second.handle as string, PROVISIONAL);
    assert.notEqual(first.handle, second.handle);
    assert.deepEqual(
      {
        handle_changed_at: first.handle_changed_at,
        headline: first.headline,
        city: first.city,
        about_md: first.about_md,
        about_html: first.about_html,
        links: first.links,
        skills: first.skills,
        cover_image_id: first.cover_image_id,
        available: first.available,
        accepts_dm: first.accepts_dm,
        directory_visible: first.directory_visible,
        presence_hidden: first.presence_hidden,
        journey_hidden: first.journey_hidden,
        timezone: first.timezone,
        last_seen_at: first.last_seen_at,
        completeness: first.completeness,
        points_total: first.points_total,
        points_total_at: first.points_total_at,
        points_week: first.points_week,
        points_week_at: first.points_week_at,
        level_position: first.level_position,
      },
      {
        handle_changed_at: null,
        headline: null,
        city: null,
        about_md: null,
        about_html: null,
        links: [],
        skills: [],
        cover_image_id: null,
        available: false,
        accepts_dm: true,
        directory_visible: true,
        presence_hidden: false,
        journey_hidden: false,
        timezone: null,
        last_seen_at: null,
        completeness: 0,
        points_total: 0,
        points_total_at: null,
        points_week: 0,
        points_week_at: null,
        level_position: 1,
      },
    );
  });

  test('handle: formato de 3 a 30 com a-z, 0-9 e hífen, e unicidade', async () => {
    for (const handle of ['ab', 'a'.repeat(31), 'Maria', 'joão', 'a_b', 'a b', 'a.b', '']) {
      await h.fails(h.insertProfile({ handle }), '23514', 'profiles_handle_format');
    }
    for (const handle of ['abc', 'a'.repeat(30), 'maria-silva-2', '123']) {
      await h.insertProfile({ handle });
    }
    await h.fails(h.insertProfile({ handle: 'abc' }), '23505', 'profiles_handle_unique');
    const other = await h.insertProfile();
    await h.fails(
      h.query('UPDATE profiles SET handle = $1 WHERE user_id = $2', ['abc', other.user_id]),
      '23505',
      'profiles_handle_unique',
    );
    await assert.rejects(
      h.query('UPDATE profiles SET handle = NULL WHERE user_id = $1', [other.user_id]),
      { code: '23502', column: 'handle' },
    );
    const { rows } = await h.query(
      `UPDATE profiles SET handle = 'novo-handle', handle_changed_at = now()
        WHERE user_id = $1 RETURNING handle, handle_changed_at`,
      [other.user_id],
    );
    assert.equal(rows[0].handle, 'novo-handle');
    assert.ok(rows[0].handle_changed_at instanceof Date);
  });

  test('links até 5 em array JSON e habilidades até 10', async () => {
    const link = (n: number) => ({ label: `Site ${n}`, url: `https://example.com/${n}` });
    const five = JSON.stringify([1, 2, 3, 4, 5].map(link));
    const six = JSON.stringify([1, 2, 3, 4, 5, 6].map(link));
    const profile = await h.insertProfile({ links: five });
    assert.equal((profile.links as unknown[]).length, 5);
    await h.fails(h.insertProfile({ links: six }), '23514', 'profiles_links_limit');
    await h.fails(h.insertProfile({ links: '{"a": 1}' }), '23514', 'profiles_links_limit');
    await h.fails(h.insertProfile({ links: '"texto"' }), '23514', 'profiles_links_limit');

    const skills = (n: number) => Array.from({ length: n }, (_, index) => `habilidade ${index}`);
    const full = await h.insertProfile({ skills: skills(10) });
    assert.equal((full.skills as string[]).length, 10);
    await h.fails(h.insertProfile({ skills: skills(11) }), '23514', 'profiles_skills_limit');
    await h.fails(
      h.query(`INSERT INTO profiles (user_id, skills) VALUES ($1, '{{a,b},{c,d}}')`, [
        await h.insertUser(),
      ]),
      '23514',
      'profiles_skills_limit',
    );
  });

  test('textos: nulos ou com conteúdo, sobre com os dois formatos, faixas dos números', async () => {
    await h.insertProfile({
      headline: 'Engenheira de dados',
      city: 'São Paulo',
      about_md: '**Olá**',
      about_html: '<p><strong>Olá</strong></p>',
      timezone: 'America/Sao_Paulo',
      completeness: 100,
      points_total: 1500,
      points_week: -10,
      level_position: 5,
    });
    await h.fails(h.insertProfile({ headline: '  ' }), '23514', 'profiles_headline_length');
    await h.fails(
      h.insertProfile({ headline: 'a'.repeat(201) }),
      '23514',
      'profiles_headline_length',
    );
    await h.fails(h.insertProfile({ city: '' }), '23514', 'profiles_city_length');
    await h.fails(h.insertProfile({ city: 'a'.repeat(201) }), '23514', 'profiles_city_length');
    await h.fails(
      h.insertProfile({ about_md: ' ', about_html: '<p></p>' }),
      '23514',
      'profiles_about_length',
    );
    await h.fails(
      h.insertProfile({ about_md: 'a'.repeat(20001), about_html: '<p>a</p>' }),
      '23514',
      'profiles_about_length',
    );
    await h.fails(h.insertProfile({ about_md: 'Olá' }), '23514', 'profiles_about_html_matches_md');
    await h.fails(
      h.insertProfile({ about_html: '<p>Olá</p>' }),
      '23514',
      'profiles_about_html_matches_md',
    );
    await h.fails(h.insertProfile({ timezone: ' ' }), '23514', 'profiles_timezone_not_empty');
    for (const completeness of [-1, 101]) {
      await h.fails(h.insertProfile({ completeness }), '23514', 'profiles_completeness_range');
    }
    await h.fails(
      h.insertProfile({ points_total: -1 }),
      '23514',
      'profiles_points_total_not_negative',
    );
    await h.fails(
      h.insertProfile({ level_position: 0 }),
      '23514',
      'profiles_level_position_positive',
    );
  });

  test('capa: precisa existir em images e é anulada quando a imagem some', async () => {
    const user = await h.insertUser();
    const image = await h.insertImage(user);
    await h.fails(
      h.insertProfile({ cover_image_id: MISSING }),
      '23503',
      'profiles_cover_image_id_fkey',
    );
    await h.insertProfile({ user_id: user, cover_image_id: image });
    await h.query('DELETE FROM images WHERE id = $1', [image]);
    const { rows } = await h.query('SELECT cover_image_id FROM profiles WHERE user_id = $1', [
      user,
    ]);
    assert.deepEqual(rows, [{ cover_image_id: null }]);
  });

  test('follows: par único, sem seguir a si mesmo, cascata nas duas pontas', async () => {
    const [ana, bia, caio] = [await h.insertUser(), await h.insertUser(), await h.insertUser()];
    const follow = (follower: string, followed: string) =>
      h.query('INSERT INTO follows (follower_id, followed_id) VALUES ($1, $2) RETURNING *', [
        follower,
        followed,
      ]);
    const { rows } = await follow(ana, bia);
    assert.ok(rows[0].created_at instanceof Date);
    await follow(bia, ana);
    await follow(caio, bia);
    await h.fails(follow(ana, bia), '23505', 'follows_pkey');
    await h.fails(follow(ana, ana), '23514', 'follows_not_self');
    await h.fails(follow(MISSING, ana), '23503', 'follows_follower_id_fkey');
    await h.fails(follow(ana, MISSING), '23503', 'follows_followed_id_fkey');

    const count = async (where: string, id: string) =>
      (await h.query(`SELECT count(*)::int AS n FROM follows WHERE ${where} = $1`, [id])).rows[0].n;
    assert.equal(await count('followed_id', bia), 2);
    await h.query('DELETE FROM users WHERE id = $1', [ana]);
    assert.equal(await count('follower_id', ana), 0);
    assert.equal(await count('followed_id', ana), 0);
    assert.equal(await count('followed_id', bia), 1);
  });

  test('user_blocks: par único, sem bloquear a si mesmo, cascata nas duas pontas', async () => {
    const [ana, bia] = [await h.insertUser(), await h.insertUser()];
    const block = (blocker: string, blocked: string) =>
      h.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) RETURNING *', [
        blocker,
        blocked,
      ]);
    const { rows } = await block(ana, bia);
    assert.ok(rows[0].created_at instanceof Date);
    // O sentido inverso é outro bloqueio.
    await block(bia, ana);
    await h.fails(block(ana, bia), '23505', 'user_blocks_pkey');
    await h.fails(block(ana, ana), '23514', 'user_blocks_not_self');
    await h.fails(block(MISSING, ana), '23503', 'user_blocks_blocker_id_fkey');
    await h.fails(block(ana, MISSING), '23503', 'user_blocks_blocked_id_fkey');
    await h.query('DELETE FROM users WHERE id = $1', [bia]);
    const { rows: left } = await h.query(
      'SELECT count(*)::int AS n FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1',
      [ana],
    );
    assert.equal(left[0].n, 0);
  });

  test('search_normalize tira acento e caixa, é imutável e estrita', async () => {
    const { rows } = await h.query(
      `SELECT search_normalize('João D''Ávila Conceição') AS name, search_normalize(NULL) AS nil,
              (SELECT provolatile FROM pg_proc WHERE proname = 'search_normalize') AS volatility`,
    );
    assert.deepEqual(rows, [{ name: "joao d'avila conceicao", nil: null, volatility: 'i' }]);
  });

  test('índices de profiles, follows, user_blocks e a busca por nome em users', async () => {
    assert.deepEqual(await h.indexes('profiles'), [
      'profiles_available_idx: btree (points_week DESC, user_id) WHERE (directory_visible AND available)',
      'profiles_avatar_image_idx: btree (avatar_image_id)',
      'profiles_cover_image_idx: btree (cover_image_id)',
      'profiles_handle_trgm_idx: gin (handle gin_trgm_ops)',
      'profiles_handle_unique: btree (handle)',
      'profiles_online_idx: btree (last_seen_at DESC) WHERE (directory_visible AND (NOT presence_hidden))',
      'profiles_pkey: btree (user_id)',
      'profiles_ranking_total_idx: btree (points_total DESC, points_total_at, user_id)',
      'profiles_ranking_week_idx: btree (points_week DESC, points_week_at, user_id)',
    ]);
    assert.deepEqual(await h.indexes('follows'), [
      'follows_followed_created_idx: btree (followed_id, created_at DESC, follower_id)',
      'follows_follower_created_idx: btree (follower_id, created_at DESC, followed_id)',
      'follows_pkey: btree (follower_id, followed_id)',
    ]);
    assert.deepEqual(await h.indexes('user_blocks'), [
      'user_blocks_blocked_idx: btree (blocked_id, blocker_id)',
      'user_blocks_pkey: btree (blocker_id, blocked_id)',
    ]);
    assert.ok(
      (await h.indexes('users')).includes(
        'users_name_search_trgm_idx: gin (search_normalize(name) gin_trgm_ops)',
      ),
    );

    const user = await h.insertUser();
    const cases: [string, unknown[], RegExp][] = [
      [`SELECT user_id FROM profiles WHERE handle = 'maria-silva'`, [], /profiles_handle_unique/],
      [
        `SELECT user_id FROM profiles WHERE handle LIKE '%' || 'silva' || '%'`,
        [],
        /profiles_handle_trgm_idx/,
      ],
      [
        `SELECT id FROM users
          WHERE search_normalize(name) LIKE '%' || search_normalize('Conceição') || '%'`,
        [],
        /users_name_search_trgm_idx/,
      ],
      [
        `SELECT user_id FROM profiles
          WHERE directory_visible AND NOT presence_hidden
            AND last_seen_at > now() - interval '2 minutes'`,
        [],
        /profiles_online_idx/,
      ],
      [
        `SELECT user_id FROM profiles WHERE directory_visible AND available
          ORDER BY points_week DESC, user_id LIMIT 31`,
        [],
        /profiles_available_idx/,
      ],
      [
        `SELECT user_id FROM profiles
          ORDER BY points_week DESC, points_week_at, user_id LIMIT 100`,
        [],
        /profiles_ranking_week_idx/,
      ],
      [
        `SELECT user_id FROM profiles
          ORDER BY points_total DESC, points_total_at, user_id LIMIT 100`,
        [],
        /profiles_ranking_total_idx/,
      ],
      [
        `SELECT followed_id FROM follows WHERE follower_id = $1
          ORDER BY created_at DESC, followed_id LIMIT 31`,
        [user],
        /follows_follower_created_idx/,
      ],
      [
        `SELECT follower_id FROM follows WHERE followed_id = $1
          ORDER BY created_at DESC, follower_id LIMIT 31`,
        [user],
        /follows_followed_created_idx/,
      ],
      [`SELECT 1 FROM user_blocks WHERE blocked_id = $1`, [user], /user_blocks_blocked_idx/],
      [
        `SELECT id FROM images i
          WHERE NOT EXISTS (SELECT 1 FROM profiles p WHERE p.cover_image_id = i.id)`,
        [],
        /profiles_cover_image_idx/,
      ],
    ];
    for (const [sql, values, expected] of cases) {
      assert.match(await h.plan(sql, values), expected, sql);
    }
  });
});

describe('0024: RNF-01 da spec 019 com 10.000 cadastrados', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 24 });
    await h.query(
      `INSERT INTO users (email, name, role)
       SELECT 'membro' || g || '@example.com',
              (ARRAY['Ana', 'João', 'Conceição', 'Íris', 'Zé'])[1 + g % 5] || ' Membro ' || g,
              CASE WHEN g % 50 = 0 THEN 'instructor' ELSE 'student' END
         FROM generate_series(1, 10000) AS g`,
    );
    await h.query(
      `INSERT INTO profiles (user_id, handle, last_seen_at, points_week, points_week_at,
                             points_total, points_total_at, available, directory_visible,
                             presence_hidden)
       SELECT id, 'membro-' || row_number() OVER (ORDER BY id),
              now() - (random() * interval '3 days'),
              (random() * 500)::int, now() - (random() * interval '6 days'),
              (random() * 9000)::int, now() - (random() * interval '300 days'),
              random() < 0.2, random() < 0.95, random() < 0.05
         FROM users`,
    );
    await h.query('ANALYZE users');
    await h.query('ANALYZE profiles');
  });
  after(async () => {
    await db.drop();
  });

  /** p95 em milissegundos de `runs` execuções, depois de uma de aquecimento. */
  async function p95(sql: string, values: unknown[], runs = 40): Promise<number> {
    await h.query(sql, values);
    const times: number[] = [];
    for (let run = 0; run < runs; run += 1) {
      const start = performance.now();
      await h.query(sql, values);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return times[Math.ceil(runs * 0.95) - 1] as number;
  }

  test('página do diretório (30 membros), busca e ranking respondem abaixo de 300 ms', async (t) => {
    const viewer = (await h.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0].id;
    const cutoff = new Date(Date.now() - 120_000).toISOString();
    const directory = `
      SELECT u.id, u.name, u.role, p.handle, p.headline, p.city, p.points_week, p.avatar_image_id,
             (NOT p.presence_hidden AND p.last_seen_at > $2) AS online
        FROM profiles p
        JOIN users u ON u.id = p.user_id
       WHERE p.directory_visible
         AND u.deleted_at IS NULL
         AND u.suspended_kind IS DISTINCT FROM 'full'
         AND u.role = 'student'
         AND NOT EXISTS (SELECT 1 FROM user_blocks b
                          WHERE b.blocker_id = p.user_id AND b.blocked_id = $1)
       ORDER BY (NOT p.presence_hidden AND p.last_seen_at > $2) DESC NULLS LAST,
                p.points_week DESC, u.name, u.id
       LIMIT 31`;
    const { rows } = await h.query(directory, [viewer, cutoff]);
    assert.equal(rows.length, 31);

    const search = `
      SELECT u.id, u.name, p.handle
        FROM profiles p
        JOIN users u ON u.id = p.user_id
       WHERE p.directory_visible AND u.deleted_at IS NULL
         AND (search_normalize(u.name) LIKE '%' || search_normalize($1) || '%'
              OR p.handle LIKE '%' || $2 || '%')
       ORDER BY p.points_week DESC, u.name, u.id
       LIMIT 31`;
    assert.ok((await h.query(search, ['conceicao membro 12', 'membro-12'])).rows.length > 0);

    const ranking = `
      SELECT u.id, u.name, p.points_week, p.level_position
        FROM profiles p
        JOIN users u ON u.id = p.user_id
       WHERE p.directory_visible AND u.role = 'student' AND u.deleted_at IS NULL
         AND u.suspended_at IS NULL AND p.points_week > 0
       ORDER BY p.points_week DESC, p.points_week_at, p.user_id
       LIMIT 100`;

    const measured = {
      directory: await p95(directory, [viewer, cutoff]),
      search: await p95(search, ['conceicao membro 12', 'membro-12']),
      ranking: await p95(ranking, []),
    };
    for (const [name, value] of Object.entries(measured)) {
      t.diagnostic(`p95 ${name}: ${value.toFixed(1)} ms`);
      assert.ok(value < 300, `${name}: p95 de ${value.toFixed(1)} ms`);
    }
  });
});

describe('0024: up e down sobre contas existentes', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 23 });
  });
  after(async () => {
    await db.drop();
  });

  test('contas existentes ficam com handle único e válido, derivado do nome', async () => {
    // Idades diferentes: a conta mais antiga fica com o handle sem sufixo.
    const user = (name: string, days: number, fields: Row = {}) =>
      h.insertUser({
        name,
        created_at: new Date(Date.now() - days * 86_400_000).toISOString(),
        ...fields,
      });
    const maria = await user('Maria da Conceição', 90);
    const maria2 = await user('MARIA  DA CONCEICAO', 80);
    const maria3 = await user('maria-da-conceição', 70);
    const joao = await user('  João   D’Ávila!  ', 60);
    const short = await user('Zé', 50);
    const symbols = await user('李小龙', 49);
    const admin = await user('Admin', 48, { role: 'admin' });
    const forum = await user('Fórum', 47);
    const long = await user('Pedro de Alcântara Francisco Antônio João Carlos', 46);
    const long2 = await user('Pedro de Alcântara Francisco Antônio Xavier', 45);
    const digits = await user('Turma 2024', 44);
    const noProfile = await user('Sem Perfil', 43);
    const deleted = await user('Conta Removida', 42, { deleted_at: new Date().toISOString() });

    const { rows: images } = await h.query(
      `INSERT INTO images (purpose, owner_user_id, original_width, original_height)
       VALUES ('avatar', $1, 512, 512) RETURNING id`,
      [maria],
    );
    const avatar = images[0].id as string;
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    for (const id of [maria2, maria3, joao, short, symbols, admin, forum, long, long2, digits]) {
      await h.query('INSERT INTO profiles (user_id) VALUES ($1)', [id]);
    }
    await h.query(
      `INSERT INTO profiles (user_id, avatar_image_id, announcements_seen_at)
       VALUES ($1, $2, $3)`,
      [maria, avatar, old],
    );
    await h.query('INSERT INTO profiles (user_id) VALUES ($1)', [deleted]);
    // updated_at antigo, para conferir que o backfill não o toca.
    await h.query('ALTER TABLE profiles DISABLE TRIGGER profiles_set_updated_at');
    await h.query('UPDATE profiles SET created_at = $1, updated_at = $1', [old]);
    await h.query('ALTER TABLE profiles ENABLE TRIGGER profiles_set_updated_at');

    await migrateUp(db.client, { dir, to: 24 });

    const { rows } = await h.query(
      `SELECT user_id, handle, completeness, avatar_image_id, announcements_seen_at, updated_at
         FROM profiles`,
    );
    const byUser = new Map(rows.map((row) => [row.user_id as string, row]));
    const profile = (id: string): Row => {
      const row = byUser.get(id);
      assert.ok(row, id);
      return row;
    };
    const handle = (id: string) => profile(id).handle as string;

    assert.equal(rows.length, 13);
    assert.equal(handle(maria), 'maria-da-conceicao');
    assert.equal(handle(maria2), 'maria-da-conceicao-2');
    assert.equal(handle(maria3), 'maria-da-conceicao-3');
    assert.equal(handle(joao), 'joao-d-avila');
    assert.match(handle(short), PROVISIONAL);
    assert.match(handle(symbols), PROVISIONAL);
    // Reservados não são entregues a ninguém: saem com sufixo.
    assert.equal(handle(admin), 'admin-2');
    assert.equal(handle(forum), 'forum-2');
    // Cortado em 30, sem hífen na ponta; na colisão o sufixo cabe nos 30.
    assert.equal(handle(long), 'pedro-de-alcantara-francisco-a');
    assert.equal(handle(long2), 'pedro-de-alcantara-francisco-2');
    assert.equal(handle(digits), 'turma-2024');
    assert.equal(handle(noProfile), 'sem-perfil');
    assert.match(handle(deleted), PROVISIONAL);

    const handles = rows.map((row) => row.handle as string);
    assert.equal(new Set(handles).size, handles.length);
    for (const value of handles) {
      assert.match(value, /^[a-z0-9-]{3,30}$/);
    }

    // Completude avaliável pelo banco: nome 15, foto 15, handle sem sufixo 5.
    assert.equal(profile(maria).completeness, 35);
    assert.equal(profile(maria2).completeness, 15);
    assert.equal(profile(joao).completeness, 20);
    assert.equal(profile(short).completeness, 15);
    assert.equal(profile(admin).completeness, 15);
    assert.equal(profile(noProfile).completeness, 20);

    // O que já existia fica como estava, inclusive updated_at.
    assert.equal(profile(maria).avatar_image_id, avatar);
    assert.equal((profile(maria).announcements_seen_at as Date).toISOString(), old);
    for (const id of [maria, maria2, joao, short, deleted]) {
      assert.equal((profile(id).updated_at as Date).toISOString(), old, id);
    }

    // O gatilho de updated_at voltou a valer depois do backfill.
    const { rows: touched } = await h.query(
      `UPDATE profiles SET headline = 'Dev' WHERE user_id = $1 RETURNING updated_at`,
      [maria],
    );
    assert.ok((touched[0].updated_at as Date).toISOString() > old);

    // E quem se cadastra depois continua inserindo só o user_id.
    const late = await h.insertProfile();
    assert.match(late.handle as string, PROVISIONAL);
  });

  test('down devolve o esquema da 0023 sem perder o que já havia; up de novo refaz os handles', async () => {
    const { rows: before } = await h.query(
      `SELECT user_id, avatar_image_id, announcements_seen_at, created_at FROM profiles
        ORDER BY user_id`,
    );
    const [ana, bia] = [await h.insertUser(), await h.insertUser()];
    await h.query('INSERT INTO follows (follower_id, followed_id) VALUES ($1, $2)', [ana, bia]);
    await h.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [bia, ana]);

    await migrateDown(db.client, { dir, to: 23 });

    assert.equal(await tableExists(db.client, 'follows'), false);
    assert.equal(await tableExists(db.client, 'user_blocks'), false);
    assert.deepEqual(await h.profileColumns(), [
      ['user_id', 'uuid', 'NO'],
      ['avatar_image_id', 'uuid', 'YES'],
      ['created_at', 'timestamp with time zone', 'NO'],
      ['updated_at', 'timestamp with time zone', 'NO'],
      ['announcements_seen_at', 'timestamp with time zone', 'YES'],
    ]);
    assert.deepEqual(await h.indexes('profiles'), [
      'profiles_avatar_image_idx: btree (avatar_image_id)',
      'profiles_pkey: btree (user_id)',
    ]);
    const { rows: leftovers } = await h.query(
      `SELECT 'função ' || proname AS item FROM pg_proc WHERE proname = 'search_normalize'
       UNION ALL SELECT 'extensão ' || extname FROM pg_extension WHERE extname = 'unaccent'
       UNION ALL SELECT 'índice ' || indexname FROM pg_indexes
                  WHERE indexname = 'users_name_search_trgm_idx'`,
    );
    assert.deepEqual(leftovers, []);
    const { rows: after } = await h.query(
      `SELECT user_id, avatar_image_id, announcements_seen_at, created_at FROM profiles
        ORDER BY user_id`,
    );
    assert.deepEqual(after, before);

    await migrateUp(db.client, { dir, to: 24 });
    const { rows } = await h.query(
      `SELECT p.handle FROM profiles p JOIN users u ON u.id = p.user_id
        WHERE u.name IN ('Maria da Conceição', 'MARIA  DA CONCEICAO', 'Sem Perfil')
        ORDER BY u.created_at`,
    );
    assert.deepEqual(
      rows.map((row) => row.handle),
      ['maria-da-conceicao', 'maria-da-conceicao-2', 'sem-perfil'],
    );
    // As duas contas criadas entre o up e o down ganham o perfil que faltava.
    const { rows: created } = await h.query(
      'SELECT count(*)::int AS n FROM profiles WHERE user_id = ANY($1)',
      [[ana, bia]],
    );
    assert.equal(created[0].n, 2);
  });
});
