import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_PERMISSION_DENIED_TEXT } from '../../src/mcp/execute.ts';
import { CATALOG_TOOLS } from '../../src/mcp/tools/catalog.ts';
import { type Actor, callAs, createActor } from '../actors.ts';
import { createTestApp, createUser, type TestApp } from '../helpers.ts';
import {
  ADMIN_ONLY_TOOLS,
  callTool,
  issueKey,
  keyIdOf,
  listToolNames,
  rpc,
  type ToolResult,
  toolCallsOf,
} from './client.ts';

// Ferramentas de catálogo do MCP (spec 027, domínio "Catálogo"; spec 009): cada uma espelha a
// operação da admin-api. Sucesso, permissão, conflito de versão e erros de regra com o `code`
// da API; `products_set_price` e `products_delete` escolhem a operação pelo `type`.

let test: TestApp;
let admin: Actor;
let manager: Actor;
let adminKey: string;
let managerKey: string;
let adminKeyId: string;
let managerKeyId: string;

beforeAll(async () => {
  test = createTestApp();
  [admin, manager] = await Promise.all([createActor(test, 'admin'), createActor(test, 'manager')]);
  await test.app.ready();
  adminKey = await issueKey(test, admin);
  managerKey = await issueKey(test, manager);
  [adminKeyId, managerKeyId] = await Promise.all([
    keyIdOf(test, adminKey),
    keyIdOf(test, managerKey),
  ]);
}, 30_000);
afterAll(async () => test?.close());

const unique = (prefix: string) => `${prefix} ${crypto.randomUUID()}`;

/** Chama como gerente e exige sucesso; devolve o `structuredContent`. */
async function ok(name: string, args: Record<string, unknown>, key = managerKey) {
  const result = await callTool(test, key, name, args);
  expect(result.isError, `${name}: ${result.text}`).toBe(false);
  expect(result.protocolError, name).toBeUndefined();
  called.add(name);
  return result.structuredContent as Record<string, unknown> & { id: string; version: number };
}

/** Chama e exige erro de ferramenta com o `code` da API. */
async function fails(
  name: string,
  args: Record<string, unknown>,
  code: string,
  key = managerKey,
): Promise<ToolResult> {
  const result = await callTool(test, key, name, args);
  expect(result.isError, `${name}: ${result.text}`).toBe(true);
  expect(result.json?.code, `${name}: ${result.text}`).toBe(code);
  return result;
}

/** Ferramentas chamadas com sucesso: o último teste confere que nenhuma ficou de fora. */
const called = new Set<string>();

const lastCall = async (keyId: string) => (await toolCallsOf(test, keyId)).at(-1);

describe('cursos, módulos e aulas', () => {
  it('cria, lista, lê e edita um curso; versão antiga é version_conflict', async () => {
    const title = unique('Curso MCP');
    const created = await ok('courses_create', { title });
    expect(created).toMatchObject({ title, status: 'draft' });
    expect(await lastCall(managerKeyId)).toMatchObject({ outcome: 'ok', origin: 'mcp' });
    const own = await test.db
      .selectFrom('auditLog')
      .select(['action', 'origin', 'mcpKeyId'])
      .where('targetId', '=', created.id)
      .where('action', '!=', 'mcp.tool_call')
      .execute();
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((row) => row.origin === 'mcp' && row.mcpKeyId === managerKeyId)).toBe(true);

    const list = await ok('courses_list', { q: title, limit: 5 });
    expect((list.items as { id: string }[]).map((item) => item.id)).toEqual([created.id]);
    expect(list).toHaveProperty('nextCursor');

    const detail = await ok('courses_get', { id: created.id });
    const viaApi = await callAs(test, {
      method: 'GET',
      url: `/api/v1/courses/${created.id}`,
      as: manager,
    });
    expect(detail).toEqual(viaApi.json());

    const renamed = await ok('courses_update', {
      id: created.id,
      title: `${title} (editado)`,
      version: detail.version,
    });
    expect(renamed.title).toBe(`${title} (editado)`);
    expect(renamed.version).toBeGreaterThan(detail.version);
    expect(await lastCall(managerKeyId)).toMatchObject({
      targetType: 'course',
      targetId: created.id,
    });

    await fails(
      'courses_update',
      { id: created.id, title: 'Atrasado', version: detail.version },
      'version_conflict',
    );
    expect(await lastCall(managerKeyId)).toMatchObject({ outcome: 'error' });
    expect((await lastCall(managerKeyId))?.details).toMatchObject({ result: 'version_conflict' });
    // Sem `version`, o contrato recusa.
    await fails('courses_update', { id: created.id, title: 'Sem versão' }, 'validation_failed');
  });

  it('módulos e aulas: cria, edita, reordena, publica e despublica o curso', async () => {
    const course = await ok('courses_create', { title: unique('Curso com aulas') });
    // Regra do núcleo: sem aula publicada não publica.
    await fails('courses_publish', { id: course.id }, 'course_has_no_published_lesson');

    const module = await ok('modules_create', { id: course.id, title: 'Módulo 1' });
    expect(module).toMatchObject({ title: 'Módulo 1' });
    const renamed = await ok('modules_update', {
      id: module.id,
      title: 'Módulo um',
      version: module.version,
    });
    expect(renamed.title).toBe('Módulo um');
    await fails(
      'modules_update',
      { id: module.id, title: 'Atrasado', version: module.version },
      'version_conflict',
    );

    const first = await ok('lessons_create', { id: module.id, title: 'Aula A' });
    const second = await ok('lessons_create', { id: module.id, title: 'Aula B' });
    expect(first).toMatchObject({ title: 'Aula A', status: 'draft' });

    const read = await ok('lessons_get', { id: first.id });
    expect(read).toMatchObject({ id: first.id, title: 'Aula A' });
    const published = await ok('lessons_update', {
      id: first.id,
      status: 'published',
      version: read.version,
    });
    expect(published.status).toBe('published');
    await fails(
      'lessons_update',
      { id: first.id, title: 'Atrasada', version: read.version },
      'version_conflict',
    );

    const reordered = await ok('lessons_reorder', {
      id: module.id,
      lessonIds: [second.id, first.id],
    });
    expect((reordered.lessons as { id: string }[]).map((lesson) => lesson.id)).toEqual([
      second.id,
      first.id,
    ]);
    await fails('lessons_reorder', { id: module.id, lessonIds: [second.id] }, 'order_mismatch');

    const live = await ok('courses_publish', { id: course.id });
    expect(live.status).toBe('published');
    const back = await ok('courses_unpublish', { id: course.id });
    expect(back.status).toBe('draft');
  });

  it('alvo inexistente é not_found, com o code da API', async () => {
    const id = '018f0000-0000-7000-8000-000000000000';
    for (const [name, args] of [
      ['courses_get', { id }],
      ['lessons_get', { id }],
      ['modules_create', { id, title: 'x' }],
      ['ebooks_get', { id }],
      ['bundles_get', { id }],
      ['products_delete', { type: 'course', id }],
    ] as const) {
      await fails(name, args, 'not_found');
    }
  });
});

describe('ebooks e pacotes', () => {
  it('ebooks: cria, lista, lê e edita', async () => {
    const title = unique('Ebook MCP');
    const created = await ok('ebooks_create', { title });
    expect(created).toMatchObject({ title, status: 'draft' });
    const list = await ok('ebooks_list', { q: title });
    expect((list.items as { id: string }[]).map((item) => item.id)).toEqual([created.id]);
    const detail = await ok('ebooks_get', { id: created.id });
    const updated = await ok('ebooks_update', {
      id: created.id,
      authorName: 'Autora de Teste',
      version: detail.version,
    });
    expect(updated.authorName).toBe('Autora de Teste');
    await fails(
      'ebooks_update',
      { id: created.id, title: 'Atrasado', version: detail.version },
      'version_conflict',
    );
  });

  it('pacotes: cria, lista, lê e edita', async () => {
    const title = unique('Pacote MCP');
    const created = await ok('bundles_create', { title });
    expect(created).toMatchObject({ title, status: 'draft' });
    const list = await ok('bundles_list', { q: title });
    expect((list.items as { id: string }[]).map((item) => item.id)).toEqual([created.id]);
    const detail = await ok('bundles_get', { id: created.id });
    const updated = await ok('bundles_update', {
      id: created.id,
      summary: 'Resumo novo',
      version: detail.version,
    });
    expect(updated.summary).toBe('Resumo novo');
    await fails(
      'bundles_update',
      { id: created.id, title: 'Atrasado', version: detail.version },
      'version_conflict',
    );
  });

  it('capa só por id de imagem: não há argumento de arquivo, e id desconhecido é recusado', async () => {
    const response = await rpc(test, 'tools/list', {}, { key: managerKey });
    const tools = response.message?.result?.tools as {
      name: string;
      inputSchema: { properties: Record<string, unknown> };
    }[];
    for (const name of ['courses_create', 'courses_update', 'ebooks_create', 'bundles_create']) {
      const properties = tools.find((tool) => tool.name === name)?.inputSchema.properties ?? {};
      expect(Object.keys(properties), name).toContain('coverImageId');
      expect(
        Object.keys(properties).filter((key) => /file|upload|image/i.test(key)),
        name,
      ).toEqual(name.startsWith('ebooks') ? ['coverImageId', 'fileUrl'] : ['coverImageId']);
    }
    const result = await callTool(test, managerKey, 'courses_create', {
      title: unique('Curso com capa que não existe'),
      coverImageId: '018f0000-0000-7000-8000-000000000000',
    });
    expect(result.isError, result.text).toBe(true);
    expect(result.json?.code).toEqual(expect.any(String));
  });
});

describe('products_set_price', () => {
  it('admin define o preço de curso, ebook e pacote, só com priceCents e version', async () => {
    const products = {
      course: await ok('courses_create', { title: unique('Curso com preço') }),
      ebook: await ok('ebooks_create', { title: unique('Ebook com preço') }),
      bundle: await ok('bundles_create', { title: unique('Pacote com preço') }),
    };
    for (const [type, product] of Object.entries(products)) {
      const priced = await ok(
        'products_set_price',
        { type, id: product.id, priceCents: 19_900, version: product.version },
        adminKey,
      );
      expect(priced, type).toMatchObject({ id: product.id, priceCents: 19_900 });
      expect(await lastCall(adminKeyId), type).toMatchObject({
        outcome: 'ok',
        targetType: type,
        targetId: product.id,
      });
      await fails(
        'products_set_price',
        { type, id: product.id, priceCents: 100, version: product.version },
        'version_conflict',
        adminKey,
      );
    }
  });

  it('gerente não vê a ferramenta e, se a chamar, é recusado com auditoria denied', async () => {
    expect(await listToolNames(test, managerKey)).not.toContain('products_set_price');
    expect(await listToolNames(test, adminKey)).toContain('products_set_price');
    const course = await ok('courses_create', { title: unique('Curso sem preço') });
    const result = await callTool(test, managerKey, 'products_set_price', {
      type: 'course',
      id: course.id,
      priceCents: 100,
      version: course.version,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    const record = await lastCall(managerKeyId);
    expect(record).toMatchObject({ outcome: 'denied', targetType: 'course', targetId: course.id });
    expect(record?.details).toMatchObject({
      tool: 'products_set_price',
      permission: 'product.set_price',
    });
    const after = await ok('courses_get', { id: course.id });
    expect(after.priceCents).toBeNull();
    expect(after.version).toBe(course.version);

    // Pelo caminho da edição o núcleo também recusa o preço ao gerente: mesmo erro.
    const viaUpdate = await callTool(test, managerKey, 'courses_update', {
      id: course.id,
      priceCents: 100,
      version: course.version,
    });
    expect(viaUpdate.isError).toBe(true);
    expect(viaUpdate.text).toBe(MCP_PERMISSION_DENIED_TEXT);
    expect(await lastCall(managerKeyId)).toMatchObject({ outcome: 'denied' });
  });

  it('argumento fora da especialização, type inválido e preço ausente: validation_failed', async () => {
    const course = await ok('courses_create', { title: unique('Curso intocado') });
    const base = { type: 'course', id: course.id, version: course.version };
    const extra = await fails(
      'products_set_price',
      { ...base, priceCents: 100, title: 'Título trocado por tabela' },
      'validation_failed',
      adminKey,
    );
    expect(extra.json?.errors).toEqual([{ path: 'arguments.title', message: expect.any(String) }]);
    expect(extra.raw.body).not.toContain('Título trocado por tabela');
    await fails('products_set_price', base, 'validation_failed', adminKey);
    await fails(
      'products_set_price',
      { ...base, type: 'plan', priceCents: 100 },
      'validation_failed',
      adminKey,
    );
    await fails(
      'products_set_price',
      { id: course.id, priceCents: 100, version: course.version },
      'validation_failed',
      adminKey,
    );
    // Preço fora da regra do contrato: a validação é a da operação.
    await fails('products_set_price', { ...base, priceCents: -1 }, 'validation_failed', adminKey);
    expect(await lastCall(adminKeyId)).toMatchObject({ outcome: 'error' });
    const after = await ok('courses_get', { id: course.id });
    expect(after).toMatchObject({ title: course.title, priceCents: null, version: course.version });
  });
});

describe('products_delete', () => {
  it('exclui curso, ebook e pacote pelo type; resposta sem corpo vira { ok: true }', async () => {
    const products = {
      course: await ok('courses_create', { title: unique('Curso a excluir') }),
      ebook: await ok('ebooks_create', { title: unique('Ebook a excluir') }),
      bundle: await ok('bundles_create', { title: unique('Pacote a excluir') }),
    };
    for (const [type, product] of Object.entries(products)) {
      const result = await callTool(test, managerKey, 'products_delete', { type, id: product.id });
      expect(result.isError, `${type}: ${result.text}`).toBe(false);
      expect(result.structuredContent, type).toEqual({ ok: true });
      expect(result.json, type).toEqual({ ok: true });
      expect(await lastCall(managerKeyId), type).toMatchObject({
        outcome: 'ok',
        targetType: type,
        targetId: product.id,
      });
      await fails(`${type}s_get`, { id: product.id }, 'not_found');
    }
    called.add('products_delete');
  });

  it('produto com vínculo não é excluído: product_has_links', async () => {
    const course = await ok('courses_create', { title: unique('Curso com aluno') });
    const student = await createUser(test.db, { role: 'student' });
    await ok('entitlements_grant', {
      id: student.id,
      productType: 'course',
      productId: course.id,
      reason: 'Vínculo para o teste',
    });
    await fails('products_delete', { type: 'course', id: course.id }, 'product_has_links');
    await fails('products_delete', { type: 'curso', id: course.id }, 'validation_failed');
    await fails('products_delete', { id: course.id }, 'validation_failed');
    // O `type` errado não alcança outra tabela: o id de um curso não é um ebook.
    await fails('products_delete', { type: 'ebook', id: course.id }, 'not_found');
  });
});

describe('cobertura', () => {
  it('toda ferramenta de catálogo foi chamada com sucesso nesta suíte', () => {
    const names = CATALOG_TOOLS.map((descriptor) => descriptor.name).sort();
    expect([...called].filter((name) => names.includes(name)).sort()).toEqual(names);
  });

  it('as ferramentas de catálogo só de admin são as da spec', () => {
    const names = CATALOG_TOOLS.map((descriptor) => descriptor.name);
    expect(names.filter((name) => ADMIN_ONLY_TOOLS.includes(name))).toEqual(['products_set_price']);
  });
});
