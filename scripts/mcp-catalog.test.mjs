import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  CATALOG_FILE,
  checkCatalog,
  firstDifference,
  GENERATOR_DIR,
  GENERATOR_ENTRY,
  generateCatalog,
} from './mcp-catalog.mjs';

const root = resolve(import.meta.dirname, '..');
const installed = existsSync(join(root, GENERATOR_DIR, 'node_modules'));

describe('catálogo MCP: comparação', () => {
  test('textos iguais não têm diferença', () => {
    assert.equal(firstDifference('a\nb\n', 'a\nb\n'), null);
  });

  test('aponta a primeira linha diferente, inclusive linha a mais ou a menos', () => {
    assert.deepEqual(firstDifference('a\nb\nc', 'a\nx\nc'), {
      line: 2,
      expected: 'b',
      actual: 'x',
    });
    assert.deepEqual(firstDifference('a\nb', 'a'), { line: 2, expected: 'b', actual: null });
    assert.deepEqual(firstDifference('a', 'a\nb'), { line: 2, expected: null, actual: 'b' });
  });

  test('arquivo em dia passa; desatualizado ou ausente reprova e ensina a regenerar', () => {
    assert.deepEqual(checkCatalog('| `users_list` |\n', '| `users_list` |\n'), { code: 0 });
    const stale = checkCatalog('| `users_list` |\n| `users_get` |\n', '| `users_list` |\n');
    assert.equal(stale.code, 1);
    assert.match(stale.message, /desatualizado \(primeira diferença na linha 2\)/);
    assert.match(stale.message, /pnpm mcp:catalog/);
    const missing = checkCatalog('x\n', null);
    assert.equal(missing.code, 1);
    assert.match(missing.message, /não existe/);
  });
});

describe('catálogo MCP: gerador', () => {
  test('sem dependências instaladas é ambiente (2), sem rodar nada', () => {
    let ran = false;
    const result = generateCatalog({
      exists: () => false,
      spawn: () => {
        ran = true;
        return { status: 0, stdout: 'x' };
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.equal(ran, false);
  });

  test('roda o gerador da admin-api com o Node atual; falha dele reprova com a mensagem', () => {
    const calls = [];
    const spawn = (outcome) => (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd });
      return outcome;
    };
    const ok = generateCatalog({
      cwd: '/repo',
      exists: () => true,
      spawn: spawn({ status: 0, stdout: '# Catálogo\n', stderr: '' }),
    });
    assert.deepEqual(ok, { ok: true, text: '# Catálogo\n' });
    assert.deepEqual(calls[0], {
      command: process.execPath,
      args: [GENERATOR_ENTRY],
      cwd: join('/repo', GENERATOR_DIR),
    });
    const failed = generateCatalog({
      exists: () => true,
      spawn: spawn({ status: 1, stdout: '', stderr: 'operação sem rota' }),
    });
    assert.equal(failed.code, 1);
    assert.match(failed.message, /operação sem rota/);
  });
});

describe('catálogo MCP: arquivo versionado', { skip: !installed && 'sem pnpm install' }, () => {
  test(`${CATALOG_FILE} confere com o que o servidor MCP gera`, () => {
    const generated = generateCatalog();
    assert.equal(generated.ok, true, generated.message);
    const result = checkCatalog(generated.text, readFileSync(join(root, CATALOG_FILE), 'utf8'));
    assert.equal(result.code, 0, result.message);
  });

  test('o arquivo traz o aviso de gerado e nenhuma chave', () => {
    const text = readFileSync(join(root, CATALOG_FILE), 'utf8');
    assert.match(text, /Não edite à mão/);
    assert.doesNotMatch(text, /nuva_mcp_[0-9A-Za-z]{40}/);
  });

  test('`--check` pela linha de comando sai com 0; opção desconhecida, com 1', () => {
    const run = (...args) =>
      spawnSync(process.execPath, ['scripts/mcp-catalog.mjs', ...args], {
        cwd: root,
        encoding: 'utf8',
      });
    const check = run('--check');
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /em dia/);
    assert.equal(run('--tudo').status, 1);
  });
});
