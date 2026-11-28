import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { defaultMigrationsDir } from '../src/config.ts';
import { migrateDown, migrateUp } from '../src/migrator.ts';
import { createScratchDatabase, type Scratch, tableExists, unique } from './helpers.ts';

const dir = defaultMigrationsDir;

type Row = Record<string, unknown>;

const MISSING = '01890000-0000-7000-8000-000000000000';
const TABLES = [
  'case_categories',
  'case_tools',
  'cases',
  'case_images',
  'case_category_links',
  'case_tool_links',
  'case_comments',
  'case_likes',
  'case_saves',
  'case_views',
];
const FUNCTIONS = ['case_comments_single_level', 'case_likes_guard_author', 'cases_guard_slug'];
const DEFAULT_CATEGORIES = [
  ['Sistema interno', 'sistema-interno'],
  ['Agente de IA', 'agente-de-ia'],
  ['App e ferramenta', 'app-e-ferramenta'],
  ['Dados e análises', 'dados-e-analises'],
  ['Automação', 'automacao'],
  ['Site e conteúdo', 'site-e-conteudo'],
];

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
      email: `case${unique()}${unique()}@example.com`,
      name: 'Pessoa',
      role,
    });
    return user.id as string;
  }

  async function insertImage(owner: string, purpose = 'case_image'): Promise<string> {
    const image = await insertRow('images', {
      owner_user_id: owner,
      purpose,
      original_width: 1600,
      original_height: 900,
    });
    return image.id as string;
  }

  /** Rascunho como o núcleo cria em POST /cases. */
  const draft = (author: string, overrides: Row = {}) =>
    insertRow('cases', { author_id: author, ...overrides });

  /** Campos que a publicação grava. */
  const publishedFields = (): Row => ({
    title: 'Meu primeiro agente',
    stage: 'running',
    status: 'published',
    slug: `meu-primeiro-agente-${unique()}`,
    published_at: new Date(),
    consent_at: new Date(),
    consent_version: 1,
  });

  const published = (author: string, overrides: Row = {}) =>
    insertRow('cases', { author_id: author, ...publishedFields(), ...overrides });

  const comment = (caseId: unknown, author: string, overrides: Row = {}) =>
    insertRow('case_comments', {
      case_id: caseId,
      author_id: author,
      body_md: 'Muito bom',
      body_html: '<p>Muito bom</p>',
      ...overrides,
    });

  function fails(promise: Promise<unknown>, code: string, constraint: string) {
    return assert.rejects(promise, (error: { code?: string; constraint?: string }) => {
      assert.equal(error.code, code);
      assert.equal(error.constraint, constraint);
      return true;
    });
  }

  const update = (table: string, set: string, id: unknown, values: unknown[] = []) =>
    query(`UPDATE ${table} SET ${set} WHERE id = $1`, [id, ...values]);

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

  async function count(table: string, caseId: unknown): Promise<number> {
    const { rows } = await query(`SELECT count(*)::int AS n FROM ${table} WHERE case_id = $1`, [
      caseId,
    ]);
    return rows[0].n as number;
  }

  return {
    query,
    insertRow,
    insertUser,
    insertImage,
    draft,
    published,
    publishedFields,
    comment,
    fails,
    update,
    columns,
    indexes,
    foreignKeys,
    plan,
    functionsPresent,
    count,
  };
}

describe('0027: cases', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 27 });
  });
  after(async () => {
    await db.drop();
  });

  test('as tabelas nascem com as colunas da spec 022', async () => {
    const tz = 'timestamp with time zone';
    assert.deepEqual(await h.columns('cases'), [
      ['id', 'uuid', 'NO'],
      ['author_id', 'uuid', 'NO'],
      ['slug', 'text', 'YES'],
      ['title', 'text', 'NO'],
      ['summary', 'text', 'NO'],
      ['body_md', 'text', 'NO'],
      ['body_html', 'text', 'NO'],
      ['stage', 'text', 'YES'],
      ['result', 'text', 'YES'],
      ['external_url', 'text', 'YES'],
      ['status', 'text', 'NO'],
      ['consent_at', tz, 'YES'],
      ['consent_version', 'integer', 'YES'],
      ['featured_at', tz, 'YES'],
      ['published_at', tz, 'YES'],
      ['likes_count', 'integer', 'NO'],
      ['comments_count', 'integer', 'NO'],
      ['views_count', 'integer', 'NO'],
      ['hidden_at', tz, 'YES'],
      ['hidden_by', 'uuid', 'YES'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_images'), [
      ['case_id', 'uuid', 'NO'],
      ['image_id', 'uuid', 'NO'],
      ['position', 'integer', 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_comments'), [
      ['id', 'uuid', 'NO'],
      ['case_id', 'uuid', 'NO'],
      ['parent_comment_id', 'uuid', 'YES'],
      ['author_id', 'uuid', 'NO'],
      ['body_md', 'text', 'NO'],
      ['body_html', 'text', 'NO'],
      ['edited_at', tz, 'YES'],
      ['deleted_at', tz, 'YES'],
      ['hidden_at', tz, 'YES'],
      ['hidden_by', 'uuid', 'YES'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_categories'), [
      ['id', 'uuid', 'NO'],
      ['name', 'text', 'NO'],
      ['slug', 'text', 'NO'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_tools'), [
      ['id', 'uuid', 'NO'],
      ['name', 'text', 'NO'],
      ['slug', 'text', 'NO'],
      ['approved', 'boolean', 'NO'],
      ['suggested_by', 'uuid', 'YES'],
      ['created_at', tz, 'NO'],
      ['updated_at', tz, 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_category_links'), [
      ['case_id', 'uuid', 'NO'],
      ['category_id', 'uuid', 'NO'],
    ]);
    assert.deepEqual(await h.columns('case_tool_links'), [
      ['case_id', 'uuid', 'NO'],
      ['tool_id', 'uuid', 'NO'],
    ]);
    for (const table of ['case_likes', 'case_saves']) {
      assert.deepEqual(await h.columns(table), [
        ['case_id', 'uuid', 'NO'],
        ['user_id', 'uuid', 'NO'],
        ['created_at', tz, 'NO'],
      ]);
    }
    assert.deepEqual(await h.columns('case_views'), [
      ['case_id', 'uuid', 'NO'],
      ['viewer_key', 'text', 'NO'],
      ['day', 'date', 'NO'],
    ]);
  });

  test('chaves estrangeiras: sem cascata para users, images e categorias; o case leva o que é dele', async () => {
    assert.deepEqual(await h.foreignKeys('cases'), [
      'cases_author_id_fkey -> users (a)',
      'cases_hidden_by_fkey -> users (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_images'), [
      'case_images_case_id_fkey -> cases (c)',
      'case_images_image_id_fkey -> images (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_category_links'), [
      'case_category_links_case_id_fkey -> cases (c)',
      'case_category_links_category_id_fkey -> case_categories (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_tool_links'), [
      'case_tool_links_case_id_fkey -> cases (c)',
      'case_tool_links_tool_id_fkey -> case_tools (c)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_comments'), [
      'case_comments_author_id_fkey -> users (a)',
      'case_comments_case_id_fkey -> cases (c)',
      'case_comments_hidden_by_fkey -> users (a)',
      'case_comments_parent_comment_id_fkey -> case_comments (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_likes'), [
      'case_likes_case_id_fkey -> cases (c)',
      'case_likes_user_id_fkey -> users (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_saves'), [
      'case_saves_case_id_fkey -> cases (c)',
      'case_saves_user_id_fkey -> users (a)',
    ]);
    assert.deepEqual(await h.foreignKeys('case_views'), ['case_views_case_id_fkey -> cases (c)']);
    assert.deepEqual(await h.foreignKeys('case_tools'), [
      'case_tools_suggested_by_fkey -> users (a)',
    ]);
  });

  test('as seis categorias padrão são semeadas, na ordem da spec', async () => {
    const { rows } = await h.query('SELECT name, slug FROM case_categories ORDER BY id');
    assert.deepEqual(
      rows.map((row) => [row.name, row.slug]),
      DEFAULT_CATEGORIES,
    );
    await h.fails(
      h.insertRow('case_categories', { name: 'Outra', slug: 'automacao' }),
      '23505',
      'case_categories_slug_unique',
    );
    await h.fails(
      h.insertRow('case_categories', { name: ' ', slug: 'vazia' }),
      '23514',
      'case_categories_name_length',
    );
    await h.fails(
      h.insertRow('case_categories', { name: 'Ruim', slug: 'Com Espaço' }),
      '23514',
      'case_categories_slug_format',
    );
  });

  test('rascunho nasce vazio e sem consentimento', async () => {
    const author = await h.insertUser();
    const row = await h.draft(author);
    assert.match(row.id as string, /^[0-9a-f-]{36}$/);
    assert.deepEqual(
      [row.status, row.title, row.summary, row.body_md, row.body_html],
      ['draft', '', '', '', ''],
    );
    for (const column of [
      'slug',
      'stage',
      'result',
      'external_url',
      'consent_at',
      'consent_version',
      'featured_at',
      'published_at',
      'hidden_at',
      'hidden_by',
    ]) {
      assert.equal(row[column], null, column);
    }
    assert.deepEqual([row.likes_count, row.comments_count, row.views_count], [0, 0, 0]);
    await h.fails(h.draft(MISSING), '23503', 'cases_author_id_fkey');
  });

  test('case fora de draft sem consentimento é recusado', async () => {
    const author = await h.insertUser();
    for (const status of ['published', 'hidden']) {
      const hidden = status === 'hidden' ? { hidden_at: new Date() } : {};
      await h.fails(
        h.published(author, { status, ...hidden, consent_at: null, consent_version: null }),
        '23514',
        'cases_consent_required',
      );
    }
    // Publicar um rascunho sem marcar o consentimento.
    const row = await h.draft(author, { title: 'Um título válido', stage: 'building' });
    await h.fails(
      h.update(
        'cases',
        `status = 'published', slug = 'um-titulo-valido-${unique()}', published_at = now()`,
        row.id,
      ),
      '23514',
      'cases_consent_required',
    );
    // Data e versão andam juntas; a versão é inteiro de 1 a 32.767.
    await h.fails(
      h.update('cases', 'consent_at = now()', row.id),
      '23514',
      'cases_consent_matches_version',
    );
    await h.fails(
      h.update('cases', 'consent_version = 1', row.id),
      '23514',
      'cases_consent_matches_version',
    );
    for (const version of [0, 32768]) {
      await h.fails(
        h.update('cases', 'consent_at = now(), consent_version = $2', row.id, [version]),
        '23514',
        'cases_consent_version_range',
      );
    }
    await h.update(
      'cases',
      `status = 'published', slug = 'um-titulo-valido-${unique()}', published_at = now(),
       consent_at = now(), consent_version = 3`,
      row.id,
    );
    // Despublicar aceita manter ou limpar o consentimento.
    await h.update('cases', `status = 'draft'`, row.id);
    await h.update('cases', 'consent_at = NULL, consent_version = NULL', row.id);
  });

  test('publicar exige título, estágio, slug e data; os campos têm os limites da spec', async () => {
    const author = await h.insertUser();
    await h.published(author);
    for (const missing of [
      { slug: null },
      { published_at: null },
      { stage: null },
      { title: 'abcd' },
      { title: '   a   ' },
    ]) {
      await h.fails(h.published(author, missing), '23514', 'cases_published_fields');
    }
    const cases: [Row, string][] = [
      [{ title: 'a'.repeat(121) }, 'cases_title_length'],
      [{ summary: 'a'.repeat(281) }, 'cases_summary_length'],
      [{ body_md: 'a'.repeat(20001) }, 'cases_body_md_length'],
      [{ stage: 'done' }, 'cases_stage_valid'],
      [{ result: 'a'.repeat(121) }, 'cases_result_length'],
      [{ external_url: 'http://exemplo.com' }, 'cases_external_url_https'],
      [{ external_url: 'https://exemplo.com/a b' }, 'cases_external_url_https'],
      [{ external_url: 'javascript:alert(1)' }, 'cases_external_url_https'],
      [{ slug: 'Com Espaço' }, 'cases_slug_format'],
      [{ likes_count: -1 }, 'cases_likes_count_range'],
      [{ comments_count: -1 }, 'cases_comments_count_range'],
      [{ views_count: -1 }, 'cases_views_count_range'],
    ];
    for (const [overrides, constraint] of cases) {
      await h.fails(h.draft(author, overrides), '23514', constraint);
    }
    await h.fails(h.published(author, { status: 'archived' }), '23514', 'cases_status_valid');
    await h.draft(author, {
      title: 'ç'.repeat(120),
      summary: 'a'.repeat(280),
      body_md: 'a'.repeat(20000),
      result: 'a'.repeat(120),
      external_url: 'https://exemplo.com/projeto?x=1',
      stage: 'first_project',
    });
  });

  test('slug é único e não muda depois de gravado', async () => {
    const author = await h.insertUser();
    const first = await h.published(author);
    await h.fails(h.published(author, { slug: first.slug }), '23505', 'cases_slug_unique');
    await h.fails(
      h.update('cases', `slug = 'outro-endereco'`, first.id),
      '23514',
      'cases_slug_immutable',
    );
    await h.fails(
      h.update('cases', `status = 'draft', slug = NULL`, first.id),
      '23514',
      'cases_slug_immutable',
    );
    // Editar o título e despublicar mantêm o endereço.
    const { rows } = await h.query(
      `UPDATE cases SET title = 'Outro título', status = 'draft' WHERE id = $1 RETURNING slug`,
      [first.id],
    );
    assert.equal(rows[0].slug, first.slug);
    // Vários rascunhos sem slug convivem.
    await h.draft(author);
    await h.draft(author);
  });

  test('ocultação no molde do fórum: status hidden com data, moderador opcional', async () => {
    const author = await h.insertUser();
    const manager = await h.insertUser('manager');
    const row = await h.published(author);
    await h.fails(
      h.update('cases', `status = 'hidden'`, row.id),
      '23514',
      'cases_hidden_matches_status',
    );
    await h.fails(
      h.update('cases', 'hidden_at = now()', row.id),
      '23514',
      'cases_hidden_matches_status',
    );
    await h.fails(
      h.update('cases', 'hidden_by = $2', row.id, [manager]),
      '23514',
      'cases_hidden_matches_by',
    );
    await h.fails(
      h.update('cases', `status = 'hidden', hidden_at = now(), hidden_by = $2`, row.id, [MISSING]),
      '23503',
      'cases_hidden_by_fkey',
    );
    // Pela moderação.
    await h.update('cases', `status = 'hidden', hidden_at = now(), hidden_by = $2`, row.id, [
      manager,
    ]);
    // Reexibir volta a published e limpa os dois.
    await h.update('cases', `status = 'published', hidden_at = NULL, hidden_by = NULL`, row.id);
    // Automática por denúncias: sem moderador.
    await h.update('cases', `status = 'hidden', hidden_at = now()`, row.id);

    const posted = await h.comment(row.id, manager);
    await h.fails(
      h.update('case_comments', 'hidden_by = $2', posted.id, [manager]),
      '23514',
      'case_comments_hidden_matches_by',
    );
    await h.update('case_comments', 'hidden_at = now()', posted.id);
    await h.update('case_comments', 'hidden_by = $2', posted.id, [manager]);
    await h.update('case_comments', 'hidden_at = NULL, hidden_by = NULL', posted.id);
  });

  test('um destaque manual por vez', async () => {
    const author = await h.insertUser();
    const first = await h.published(author);
    const second = await h.published(author);
    await h.update('cases', 'featured_at = now()', first.id);
    await h.fails(
      h.update('cases', 'featured_at = now()', second.id),
      '23505',
      'cases_featured_unique',
    );
    await h.query('BEGIN');
    await h.query('UPDATE cases SET featured_at = NULL WHERE featured_at IS NOT NULL');
    await h.update('cases', 'featured_at = now()', second.id);
    await h.query('COMMIT');
    const { rows } = await h.query('SELECT id FROM cases WHERE featured_at IS NOT NULL');
    assert.deepEqual(rows, [{ id: second.id }]);
    await h.update('cases', 'featured_at = NULL', second.id);
  });

  test('a nona imagem de um case é recusada; a galeria reordena num comando', async () => {
    const author = await h.insertUser();
    const row = await h.draft(author);
    const images: string[] = [];
    for (let position = 0; position < 8; position += 1) {
      const image = await h.insertImage(author);
      images.push(image);
      await h.insertRow('case_images', { case_id: row.id, image_id: image, position });
    }
    const ninth = await h.insertImage(author);
    const add = (position: number, image = ninth, caseId: unknown = row.id) =>
      h.insertRow('case_images', { case_id: caseId, image_id: image, position });
    await h.fails(add(8), '23514', 'case_images_position_range');
    await h.fails(add(-1), '23514', 'case_images_position_range');
    for (let position = 0; position < 8; position += 1) {
      await h.fails(add(position), '23505', 'case_images_position_unique');
    }
    assert.equal(await h.count('case_images', row.id), 8);

    // A mesma imagem não entra duas vezes, nem em outro case.
    const other = await h.draft(author);
    await h.fails(add(0, images[0], other.id), '23505', 'case_images_image_unique');
    await h.fails(add(0, MISSING, other.id), '23503', 'case_images_image_id_fkey');
    await h.fails(add(0, ninth, MISSING), '23503', 'case_images_case_id_fkey');

    // Inverter a ordem com um só UPDATE.
    await h.query('UPDATE case_images SET position = 7 - position WHERE case_id = $1', [row.id]);
    const { rows } = await h.query(
      'SELECT image_id FROM case_images WHERE case_id = $1 ORDER BY position',
      [row.id],
    );
    assert.deepEqual(
      rows.map((item) => item.image_id),
      [...images].reverse(),
    );

    // Substituir a galeria (PUT /cases/{id}/images): apaga e regrava na mesma transação.
    await h.query('BEGIN');
    await h.query('DELETE FROM case_images WHERE case_id = $1', [row.id]);
    await add(0, ninth);
    await add(1, images[3]);
    await h.query('COMMIT');
    assert.equal(await h.count('case_images', row.id), 2);
  });

  test('imagem na galeria não pode ser apagada; fora dela, sim (expurgo)', async () => {
    const author = await h.insertUser();
    const row = await h.draft(author);
    const kept = await h.insertImage(author);
    const dropped = await h.insertImage(author);
    await h.insertRow('case_images', { case_id: row.id, image_id: kept, position: 0 });
    await h.insertRow('case_images', { case_id: row.id, image_id: dropped, position: 1 });

    const remove = (image: string) => h.query('DELETE FROM images WHERE id = $1', [image]);
    await h.fails(remove(kept), '23503', 'case_images_image_id_fkey');

    // A consulta do expurgo enxerga a referência pela galeria.
    const orphans = async () =>
      (
        await h.query(
          `SELECT id FROM images i
            WHERE i.id = ANY($1)
              AND NOT EXISTS (SELECT 1 FROM case_images ci WHERE ci.image_id = i.id)`,
          [[kept, dropped]],
        )
      ).rows.map((item) => item.id);
    assert.deepEqual(await orphans(), []);

    // Imagem que sai da lista perde a referência.
    await h.query('DELETE FROM case_images WHERE image_id = $1', [dropped]);
    assert.deepEqual(await orphans(), [dropped]);
    await remove(dropped);

    // Apagar o case solta as imagens, que ficam para o expurgo.
    await h.query('DELETE FROM cases WHERE id = $1', [row.id]);
    assert.deepEqual(await orphans(), [kept]);
    await remove(kept);
  });

  test('categorias e ferramentas: vínculo único, categoria em uso fica, ferramenta recusada some', async () => {
    const author = await h.insertUser();
    const row = await h.draft(author);
    const { rows: categories } = await h.query('SELECT id FROM case_categories ORDER BY id');
    const link = (categoryId: unknown) =>
      h.insertRow('case_category_links', { case_id: row.id, category_id: categoryId });
    await link(categories[0].id);
    await link(categories[1].id);
    await h.fails(link(categories[0].id), '23505', 'case_category_links_pkey');
    await h.fails(link(MISSING), '23503', 'case_category_links_category_id_fkey');
    await h.fails(
      h.query('DELETE FROM case_categories WHERE id = $1', [categories[0].id]),
      '23503',
      'case_category_links_category_id_fkey',
    );

    const suggested = await h.insertRow('case_tools', {
      name: 'n8n',
      slug: `n8n-${unique()}`,
      suggested_by: author,
    });
    assert.equal(suggested.approved, false);
    const approved = await h.insertRow('case_tools', {
      name: 'Claude Code',
      slug: `claude-code-${unique()}`,
      approved: true,
    });
    assert.equal(approved.suggested_by, null);
    await h.fails(
      h.insertRow('case_tools', { name: 'Outra', slug: suggested.slug }),
      '23505',
      'case_tools_slug_unique',
    );
    await h.fails(
      h.insertRow('case_tools', { name: '', slug: `vazia-${unique()}` }),
      '23514',
      'case_tools_name_length',
    );
    await h.fails(
      h.insertRow('case_tools', { name: 'a'.repeat(61), slug: `longa-${unique()}` }),
      '23514',
      'case_tools_name_length',
    );
    const tool = (toolId: unknown) =>
      h.insertRow('case_tool_links', { case_id: row.id, tool_id: toolId });
    await tool(suggested.id);
    await tool(approved.id);
    await h.fails(tool(suggested.id), '23505', 'case_tool_links_pkey');
    await h.fails(tool(MISSING), '23503', 'case_tool_links_tool_id_fkey');

    // Recusar a sugestão: some dos cases.
    await h.query('DELETE FROM case_tools WHERE id = $1', [suggested.id]);
    assert.equal(await h.count('case_tool_links', row.id), 1);
    await h.update('case_tools', 'approved = true', approved.id);
  });

  test('comentários: até 5.000 caracteres e um nível de resposta', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const row = await h.published(author);
    const other = await h.published(author);

    const top = await h.comment(row.id, reader);
    for (const column of ['parent_comment_id', 'edited_at', 'deleted_at', 'hidden_at']) {
      assert.equal(top[column], null, column);
    }
    await h.comment(row.id, reader, { body_md: 'ç'.repeat(5000) });
    for (const body of ['', '  \n ', 'a'.repeat(5001)]) {
      await h.fails(
        h.comment(row.id, reader, { body_md: body }),
        '23514',
        'case_comments_body_md_length',
      );
    }
    await h.fails(
      h.comment(row.id, reader, { body_html: '' }),
      '23514',
      'case_comments_body_html_not_empty',
    );
    await h.fails(h.comment(MISSING, reader), '23503', 'case_comments_case_id_fkey');
    await h.fails(h.comment(row.id, MISSING), '23503', 'case_comments_author_id_fkey');

    const reply = await h.comment(row.id, author, { parent_comment_id: top.id });
    await h.fails(
      h.comment(row.id, reader, { parent_comment_id: reply.id }),
      '23514',
      'case_comments_parent_single_level',
    );
    await h.fails(
      h.comment(other.id, reader, { parent_comment_id: top.id }),
      '23514',
      'case_comments_parent_same_case',
    );
    await h.fails(
      h.comment(row.id, reader, { parent_comment_id: MISSING }),
      '23503',
      'case_comments_parent_comment_id_fkey',
    );
    await h.fails(
      h.update('case_comments', 'parent_comment_id = id', top.id),
      '23514',
      'case_comments_self_parent',
    );

    // Com respostas, a linha fica (deleted_at); sem respostas, pode sair.
    await h.fails(
      h.query('DELETE FROM case_comments WHERE id = $1', [top.id]),
      '23503',
      'case_comments_parent_comment_id_fkey',
    );
    await h.update('case_comments', 'deleted_at = now(), edited_at = now()', top.id);
    await h.query('DELETE FROM case_comments WHERE id = $1', [reply.id]);
    await h.query('DELETE FROM case_comments WHERE id = $1', [top.id]);
  });

  test('curtir duas vezes conta uma; o autor não curte o próprio case; salvar é por usuário', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const row = await h.published(author);
    const like = (user: string) => h.insertRow('case_likes', { case_id: row.id, user_id: user });
    await like(reader);
    await h.fails(like(reader), '23505', 'case_likes_pkey');
    await h.fails(like(author), '23514', 'case_likes_not_author');
    await h.fails(like(MISSING), '23503', 'case_likes_user_id_fkey');
    const { rowCount } = await h.query(
      `INSERT INTO case_likes (case_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [row.id, reader],
    );
    assert.equal(rowCount, 0);
    assert.equal(await h.count('case_likes', row.id), 1);

    const save = (user: string) => h.insertRow('case_saves', { case_id: row.id, user_id: user });
    await save(reader);
    // O autor pode salvar o próprio case.
    await save(author);
    await h.fails(save(reader), '23505', 'case_saves_pkey');
    await h.fails(save(MISSING), '23503', 'case_saves_user_id_fkey');
  });

  test('visualização: uma por case, por quem viu e por dia', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const row = await h.published(author);
    const view = async (key: string, day: string) =>
      (
        await h.query(
          `INSERT INTO case_views (case_id, viewer_key, day) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [row.id, key, day],
        )
      ).rowCount;
    assert.equal(await view(reader, '2026-11-28'), 1);
    assert.equal(await view(reader, '2026-11-28'), 0);
    assert.equal(await view(reader, '2026-11-29'), 1);
    assert.equal(await view('anon:4f1c9a', '2026-11-28'), 1);
    await h.fails(
      h.insertRow('case_views', { case_id: row.id, viewer_key: reader, day: '2026-11-28' }),
      '23505',
      'case_views_pkey',
    );
    for (const key of ['', 'a'.repeat(129)]) {
      await h.fails(
        h.insertRow('case_views', { case_id: row.id, viewer_key: key, day: '2026-11-28' }),
        '23514',
        'case_views_viewer_key_length',
      );
    }
    // Expurgo de 90 dias: o contador do case não depende das linhas.
    await h.update('cases', 'views_count = 3', row.id);
    await view(reader, '2026-01-01');
    const { rowCount } = await h.query(`DELETE FROM case_views WHERE day < date '2026-11-28' - 90`);
    assert.equal(rowCount, 1);
    const { rows } = await h.query('SELECT views_count FROM cases WHERE id = $1', [row.id]);
    assert.equal(rows[0].views_count, 3);
  });

  test('apagar o case leva galeria, vínculos, comentários, curtidas, salvos e visualizações; a conta do autor fica', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const manager = await h.insertUser('manager');
    const row = await h.published(author);
    const image = await h.insertImage(author);
    await h.insertRow('case_images', { case_id: row.id, image_id: image, position: 0 });
    const { rows: categories } = await h.query('SELECT id FROM case_categories LIMIT 1');
    await h.insertRow('case_category_links', { case_id: row.id, category_id: categories[0].id });
    const tool = await h.insertRow('case_tools', { name: 'Postgres', slug: `pg-${unique()}` });
    await h.insertRow('case_tool_links', { case_id: row.id, tool_id: tool.id });
    const top = await h.comment(row.id, reader);
    await h.comment(row.id, author, { parent_comment_id: top.id });
    await h.insertRow('case_likes', { case_id: row.id, user_id: reader });
    await h.insertRow('case_saves', { case_id: row.id, user_id: reader });
    await h.insertRow('case_views', { case_id: row.id, viewer_key: reader, day: '2026-11-28' });
    await h.update('cases', `status = 'hidden', hidden_at = now(), hidden_by = $2`, row.id, [
      manager,
    ]);

    // Nenhuma chave para users tem cascata.
    await h.fails(
      h.query('DELETE FROM users WHERE id = $1', [manager]),
      '23503',
      'cases_hidden_by_fkey',
    );
    await assert.rejects(
      h.query('DELETE FROM users WHERE id = $1', [author]),
      (error: { code?: string; constraint?: string }) => {
        assert.equal(error.code, '23503');
        assert.match(error.constraint ?? '', /^(cases|case_comments|images)_/);
        return true;
      },
    );
    await assert.rejects(
      h.query('DELETE FROM users WHERE id = $1', [reader]),
      (error: { code?: string; constraint?: string }) => {
        assert.equal(error.code, '23503');
        assert.match(error.constraint ?? '', /^case_(comments|likes|saves)_/);
        return true;
      },
    );

    await h.query('DELETE FROM cases WHERE id = $1', [row.id]);
    for (const table of [
      'case_images',
      'case_category_links',
      'case_tool_links',
      'case_comments',
      'case_likes',
      'case_saves',
      'case_views',
    ]) {
      assert.equal(await h.count(table, row.id), 0, table);
    }
    // Categoria, ferramenta e imagem continuam.
    const { rows } = await h.query(
      `SELECT (SELECT count(*)::int FROM case_categories) AS categories,
              (SELECT count(*)::int FROM case_tools WHERE id = $1) AS tools,
              (SELECT count(*)::int FROM images WHERE id = $2) AS images`,
      [tool.id, image],
    );
    assert.deepEqual(rows, [{ categories: 6, tools: 1, images: 1 }]);
  });

  test('reports e moderation_actions já aceitam os alvos de case; reactions continua só do fórum', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const manager = await h.insertUser('manager');
    const row = await h.published(author);
    const posted = await h.comment(row.id, reader);
    for (const [type, id] of [
      ['case', row.id],
      ['case_comment', posted.id],
    ]) {
      await h.insertRow('reports', {
        reporter_id: reader,
        target_type: type,
        target_id: id,
        reason: 'spam',
      });
      await h.insertRow('moderation_actions', {
        moderator_id: manager,
        action: 'hide',
        target_type: type,
        target_id: id,
        target_user_id: author,
      });
    }
    await h.fails(
      h.insertRow('reactions', {
        target_type: 'case',
        target_id: row.id,
        user_id: reader,
        emoji: '👍',
      }),
      '23514',
      'reactions_target_type_valid',
    );
  });

  test('índices da listagem, dos filtros, da busca, de "meus cases", de "salvos" e do expurgo', async () => {
    assert.deepEqual(await h.indexes('cases'), [
      'cases_author_created_idx: btree (author_id, created_at DESC, id DESC)',
      'cases_created_idx: btree (created_at DESC, id DESC)',
      'cases_featured_unique: btree ((true)) WHERE (featured_at IS NOT NULL)',
      'cases_hidden_idx: btree (hidden_at DESC) WHERE (hidden_at IS NOT NULL)',
      'cases_pkey: btree (id)',
      "cases_published_likes_idx: btree (likes_count DESC, id DESC) WHERE (status = 'published'::text)",
      "cases_published_recent_idx: btree (published_at DESC, id DESC) WHERE (status = 'published'::text)",
      "cases_published_stage_idx: btree (stage, published_at DESC, id DESC) WHERE (status = 'published'::text)",
      "cases_published_views_idx: btree (views_count DESC, id DESC) WHERE (status = 'published'::text)",
      'cases_slug_unique: btree (slug)',
      'cases_title_search_trgm_idx: gin (search_normalize(title) gin_trgm_ops)',
    ]);
    assert.deepEqual(await h.indexes('case_images'), [
      'case_images_image_unique: btree (image_id)',
      'case_images_pkey: btree (case_id, image_id)',
      'case_images_position_unique: btree (case_id, "position")',
    ]);
    assert.deepEqual(await h.indexes('case_category_links'), [
      'case_category_links_category_idx: btree (category_id, case_id)',
      'case_category_links_pkey: btree (case_id, category_id)',
    ]);
    assert.deepEqual(await h.indexes('case_tool_links'), [
      'case_tool_links_pkey: btree (case_id, tool_id)',
      'case_tool_links_tool_idx: btree (tool_id, case_id)',
    ]);
    assert.deepEqual(await h.indexes('case_comments'), [
      'case_comments_author_created_idx: btree (author_id, created_at DESC)',
      'case_comments_case_created_idx: btree (case_id, created_at, id)',
      'case_comments_hidden_idx: btree (hidden_at DESC) WHERE (hidden_at IS NOT NULL)',
      'case_comments_parent_idx: btree (parent_comment_id) WHERE (parent_comment_id IS NOT NULL)',
      'case_comments_pkey: btree (id)',
    ]);
    assert.deepEqual(await h.indexes('case_likes'), [
      'case_likes_case_created_idx: btree (case_id, created_at DESC)',
      'case_likes_pkey: btree (case_id, user_id)',
      'case_likes_user_idx: btree (user_id, created_at DESC)',
    ]);
    assert.deepEqual(await h.indexes('case_saves'), [
      'case_saves_pkey: btree (case_id, user_id)',
      'case_saves_user_created_idx: btree (user_id, created_at DESC, case_id DESC)',
    ]);
    assert.deepEqual(await h.indexes('case_views'), [
      'case_views_day_idx: btree (day)',
      'case_views_pkey: btree (case_id, viewer_key, day)',
    ]);
    assert.deepEqual(await h.indexes('case_tools'), [
      'case_tools_name_search_trgm_idx: gin (search_normalize(name) gin_trgm_ops)',
      'case_tools_pending_idx: btree (created_at) WHERE (NOT approved)',
      'case_tools_pkey: btree (id)',
      'case_tools_slug_unique: btree (slug)',
    ]);
    assert.deepEqual(await h.indexes('case_categories'), [
      'case_categories_pkey: btree (id)',
      'case_categories_slug_unique: btree (slug)',
    ]);

    const user = await h.insertUser();
    const plans: [string, unknown[], RegExp][] = [
      [
        `SELECT id FROM cases WHERE status = 'published'
          ORDER BY published_at DESC, id DESC LIMIT 25`,
        [],
        /cases_published_recent_idx/,
      ],
      [
        `SELECT id FROM cases WHERE status = 'published'
          ORDER BY likes_count DESC, id DESC LIMIT 25`,
        [],
        /cases_published_likes_idx/,
      ],
      [
        `SELECT id FROM cases WHERE status = 'published'
          ORDER BY views_count DESC, id DESC LIMIT 25`,
        [],
        /cases_published_views_idx/,
      ],
      [
        `SELECT id FROM cases WHERE status = 'published' AND stage = 'running'
          ORDER BY published_at DESC, id DESC LIMIT 25`,
        [],
        /cases_published_stage_idx/,
      ],
      [
        `SELECT id FROM cases WHERE author_id = $1 ORDER BY created_at DESC, id DESC LIMIT 25`,
        [user],
        /cases_author_created_idx/,
      ],
      [
        `SELECT count(*) FROM cases
          WHERE author_id = $1 AND published_at > now() - interval '7 days'`,
        [user],
        /cases_author_created_idx/,
      ],
      [
        `SELECT id FROM cases
          WHERE search_normalize(title) LIKE '%' || search_normalize($1) || '%'`,
        ['automação'],
        /cases_title_search_trgm_idx/,
      ],
      [
        `SELECT id FROM case_tools
          WHERE search_normalize(name) LIKE '%' || search_normalize($1) || '%'`,
        ['claude'],
        /case_tools_name_search_trgm_idx/,
      ],
      [`SELECT slug FROM cases WHERE slug = $1`, ['um-case-abcdef12'], /cases_slug_unique/],
      [
        `SELECT case_id FROM case_category_links WHERE category_id = $1`,
        [MISSING],
        /case_category_links_category_idx/,
      ],
      [
        `SELECT case_id FROM case_tool_links WHERE tool_id = $1`,
        [MISSING],
        /case_tool_links_tool_idx/,
      ],
      [
        `SELECT case_id FROM case_saves WHERE user_id = $1
          ORDER BY created_at DESC, case_id DESC LIMIT 25`,
        [user],
        /case_saves_user_created_idx/,
      ],
      [
        `SELECT id FROM case_comments WHERE case_id = $1 ORDER BY created_at, id LIMIT 51`,
        [MISSING],
        /case_comments_case_created_idx/,
      ],
      [
        `SELECT count(*) FROM case_comments
          WHERE author_id = $1 AND created_at > now() - interval '1 hour'`,
        [user],
        /case_comments_author_created_idx/,
      ],
      [`SELECT 1 FROM case_images WHERE image_id = $1`, [MISSING], /case_images_image_unique/],
      [`DELETE FROM case_views WHERE day < current_date - 90`, [], /case_views_day_idx/],
    ];
    for (const [sql, values, expected] of plans) {
      assert.match(await h.plan(sql, values), expected, sql);
    }
  });

  test('RNF-01: listagem (24) com ordenações, filtros e contagens abaixo de 300 ms', async (t) => {
    // 20.000 cases publicados de 500 autores, com categorias, ferramentas e estágios.
    await h.query(
      `INSERT INTO users (email, name)
       SELECT 'casecarga' || g || '@example.com', 'Autora ' || g FROM generate_series(1, 500) AS g`,
    );
    await h.query(
      `INSERT INTO case_tools (name, slug, approved)
       SELECT 'Ferramenta ' || g, 'ferramenta-carga-' || g, true FROM generate_series(1, 40) AS g`,
    );
    await h.query(
      `WITH authors AS (
         SELECT array_agg(id) AS ids FROM users WHERE email LIKE 'casecarga%'
       )
       INSERT INTO cases (author_id, slug, title, summary, body_md, body_html, stage, status,
                          consent_at, consent_version, published_at, likes_count, views_count)
       SELECT ids[1 + g % 500], 'case-carga-' || g, 'Projeto de automação número ' || g,
              'Resumo ' || g, 'Descrição ' || g, '<p>Descrição ' || g || '</p>',
              (ARRAY['first_project', 'building', 'running'])[1 + g % 3], 'published',
              now(), 1, now() - (g * interval '1 minute'), (random() * 500)::int,
              (random() * 5000)::int
         FROM authors, generate_series(1, 20000) AS g`,
    );
    await h.query(
      `INSERT INTO case_category_links (case_id, category_id)
       SELECT c.id, k.id
         FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM cases
                WHERE slug LIKE 'case-carga-%') c
         JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM case_categories) k
           ON k.n IN (1 + c.n % 6, 1 + (c.n / 6) % 6)`,
    );
    await h.query(
      `INSERT INTO case_tool_links (case_id, tool_id)
       SELECT c.id, k.id
         FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM cases
                WHERE slug LIKE 'case-carga-%') c
         JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM case_tools
                WHERE slug LIKE 'ferramenta-carga-%') k
           ON k.n IN (1 + c.n % 40, 1 + (c.n / 40) % 40, 1 + (c.n / 7) % 40)`,
    );
    for (const table of ['cases', 'case_category_links', 'case_tool_links', 'case_tools']) {
      await h.query(`ANALYZE ${table}`);
    }
    const { rows: category } = await h.query('SELECT id FROM case_categories ORDER BY id LIMIT 1');
    const { rows: tool } = await h.query(
      `SELECT id FROM case_tools WHERE slug = 'ferramenta-carga-7'`,
    );

    async function p95(sql: string, values: unknown[], runs = 30): Promise<number> {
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

    const card = `c.id, c.slug, c.title, c.summary, c.stage, c.likes_count, c.comments_count,
                  c.views_count, c.published_at, u.name`;
    const queries: Record<string, [string, unknown[], number]> = {
      recentes: [
        `SELECT ${card} FROM cases c JOIN users u ON u.id = c.author_id
          WHERE c.status = 'published' ORDER BY c.published_at DESC, c.id DESC LIMIT 25`,
        [],
        25,
      ],
      maisCurtidos: [
        `SELECT ${card} FROM cases c JOIN users u ON u.id = c.author_id
          WHERE c.status = 'published' ORDER BY c.likes_count DESC, c.id DESC LIMIT 25`,
        [],
        25,
      ],
      maisVistos: [
        `SELECT ${card} FROM cases c JOIN users u ON u.id = c.author_id
          WHERE c.status = 'published' ORDER BY c.views_count DESC, c.id DESC LIMIT 25`,
        [],
        25,
      ],
      filtros: [
        `SELECT ${card} FROM cases c JOIN users u ON u.id = c.author_id
          WHERE c.status = 'published' AND c.stage = 'running'
            AND EXISTS (SELECT 1 FROM case_category_links l
                         WHERE l.case_id = c.id AND l.category_id = $1)
            AND EXISTS (SELECT 1 FROM case_tool_links l
                         WHERE l.case_id = c.id AND l.tool_id = $2)
          ORDER BY c.published_at DESC, c.id DESC LIMIT 25`,
        [category[0].id, tool[0].id],
        25,
      ],
      // UNION das três fontes, cada uma pelo seu índice de trigramas.
      busca: [
        `WITH hit AS (
           SELECT id FROM cases
            WHERE search_normalize(title) LIKE '%' || search_normalize($1) || '%'
           UNION
           SELECT x.id FROM users a JOIN cases x ON x.author_id = a.id
            WHERE search_normalize(a.name) LIKE '%' || search_normalize($1) || '%'
           UNION
           SELECT l.case_id FROM case_tools k JOIN case_tool_links l ON l.tool_id = k.id
            WHERE search_normalize(k.name) LIKE '%' || search_normalize($1) || '%'
         )
         SELECT ${card} FROM hit JOIN cases c ON c.id = hit.id JOIN users u ON u.id = c.author_id
          WHERE c.status = 'published' ORDER BY c.published_at DESC, c.id DESC LIMIT 25`,
        ['número 1999'],
        11,
      ],
      contagemPorCategoria: [
        `SELECT l.category_id, count(*)::int AS n FROM case_category_links l
           JOIN cases c ON c.id = l.case_id WHERE c.status = 'published' GROUP BY 1`,
        [],
        6,
      ],
      contagemPorFerramenta: [
        `SELECT l.tool_id, count(*)::int AS n FROM case_tool_links l
           JOIN cases c ON c.id = l.case_id WHERE c.status = 'published' GROUP BY 1`,
        [],
        40,
      ],
      contagemPorEstagio: [
        `SELECT stage, count(*)::int AS n FROM cases WHERE status = 'published' GROUP BY 1`,
        [],
        3,
      ],
    };
    for (const [name, [sql, values, expected]] of Object.entries(queries)) {
      assert.equal((await h.query(sql, values)).rows.length, expected, name);
      const value = await p95(sql, values);
      t.diagnostic(`p95 ${name}: ${value.toFixed(1)} ms`);
      // As contagens (GET /cases/facets) leem todos os publicados: fora da RNF-01, teto folgado.
      const limit = name.startsWith('contagem') ? 1000 : 300;
      assert.ok(value < limit, `${name}: p95 de ${value.toFixed(1)} ms`);
    }
  });
});

describe('0027: up e down sobre banco com dados', () => {
  let db: Scratch;
  const h = helpers(() => db);

  before(async () => {
    db = await createScratchDatabase();
    await migrateUp(db.client, { dir, to: 26 });
  });
  after(async () => {
    await db.drop();
  });

  test('up não toca contas, imagens nem moderação; down leva tabelas, funções e sementes', async () => {
    const author = await h.insertUser();
    const reader = await h.insertUser();
    const avatar = await h.insertImage(author, 'avatar');
    const gallery = await h.insertImage(author);
    await h.query('INSERT INTO profiles (user_id, avatar_image_id) VALUES ($1, $2)', [
      author,
      avatar,
    ]);
    // Denúncia de case anterior à tabela: o alvo é polimórfico desde a 0017.
    await h.insertRow('reports', {
      reporter_id: reader,
      target_type: 'case',
      target_id: MISSING,
      reason: 'spam',
    });
    const snapshot = async () =>
      (
        await h.query(
          `SELECT 'user' AS kind, id::text AS key, xmin::text AS xmin FROM users
           UNION ALL SELECT 'profile', user_id::text, xmin::text FROM profiles
           UNION ALL SELECT 'image', id::text, xmin::text FROM images
           UNION ALL SELECT 'report', id::text, xmin::text FROM reports
           ORDER BY 1, 2`,
        )
      ).rows;
    const constraints = async () =>
      (
        await h.query(
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conrelid IN ('reports'::regclass, 'moderation_actions'::regclass,
                               'reactions'::regclass, 'images'::regclass)
            ORDER BY conname`,
        )
      ).rows;
    const before = await snapshot();
    const constraintsBefore = await constraints();

    await migrateUp(db.client, { dir, to: 27 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), true, table);
    }
    assert.deepEqual(await h.functionsPresent(), FUNCTIONS);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await constraints(), constraintsBefore);
    const { rows: seeded } = await h.query('SELECT count(*)::int AS n FROM case_categories');
    assert.equal(seeded[0].n, 6);

    // Dados nas tabelas novas antes de voltar.
    const row = await h.published(author);
    await h.insertRow('case_images', { case_id: row.id, image_id: gallery, position: 0 });
    const { rows: categories } = await h.query('SELECT id FROM case_categories LIMIT 1');
    await h.insertRow('case_category_links', { case_id: row.id, category_id: categories[0].id });
    await h.comment(row.id, reader);
    await h.insertRow('case_likes', { case_id: row.id, user_id: reader });
    await h.insertRow('case_views', { case_id: row.id, viewer_key: reader, day: '2026-11-28' });

    await migrateDown(db.client, { dir, to: 26 });
    for (const table of TABLES) {
      assert.equal(await tableExists(db.client, table), false, table);
    }
    assert.deepEqual(await h.functionsPresent(), []);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await constraints(), constraintsBefore);
    assert.deepEqual(
      (await h.query(`SELECT indexname FROM pg_indexes WHERE indexname LIKE 'case%'`)).rows,
      [],
    );
    // Sem a galeria, a imagem volta a poder ser apagada.
    await h.query('DELETE FROM images WHERE id = $1', [gallery]);

    await migrateUp(db.client, { dir, to: 27 });
    const { rows } = await h.query(
      `SELECT (SELECT count(*)::int FROM cases) AS cases,
              (SELECT count(*)::int FROM case_comments) AS comments,
              (SELECT count(*)::int FROM case_categories) AS categories`,
    );
    assert.deepEqual(rows, [{ cases: 0, comments: 0, categories: 6 }]);
  });
});
