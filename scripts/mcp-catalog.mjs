#!/usr/bin/env node
// Catálogo de ferramentas do MCP versionado em `docs/mcp-ferramentas.md` (spec 027, "Interfaces e
// contratos"; task 840).
//
//   pnpm mcp:catalog         regenera o arquivo
//   pnpm mcp:catalog:check   confere se o arquivo está em dia (passo `catalogo-mcp` do verify:quick)
//
// O texto vem do `mcp:catalog` da admin-api (`apps/admin-api/src/mcp/print-catalog.ts`), que lê
// só o código do servidor MCP e o `openapi.yaml`: não usa banco, serviço nem variável de ambiente.
// Saída: 0 em dia (ou regenerado); 1 arquivo desatualizado ou gerador com erro; 2 sem dependências
// instaladas.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

/** Arquivo gerado, relativo à raiz. Não se edita à mão. */
export const CATALOG_FILE = 'docs/mcp-ferramentas.md';
/** Pasta do pacote que tem o gerador. */
export const GENERATOR_DIR = 'apps/admin-api';
/** Gerador, relativo a `GENERATOR_DIR` (o mesmo do script `mcp:catalog` do pacote). */
export const GENERATOR_ENTRY = 'src/mcp/print-catalog.ts';
export const REGENERATE_COMMAND = 'pnpm mcp:catalog';

/**
 * Primeira linha em que os dois textos diferem (a partir de 1), ou `null` se são iguais.
 * Serve só para a mensagem: quem decide é a igualdade exata.
 */
export function firstDifference(expected, actual) {
  if (expected === actual) {
    return null;
  }
  const left = expected.split('\n');
  const right = actual.split('\n');
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    if (left[i] !== right[i]) {
      return { line: i + 1, expected: left[i] ?? null, actual: right[i] ?? null };
    }
  }
  return null;
}

/** Roda o gerador. Devolve `{ ok: true, text }` ou `{ ok: false, code, message }`. */
export function generateCatalog({ cwd = root, spawn = spawnSync, exists = existsSync } = {}) {
  const dir = join(cwd, GENERATOR_DIR);
  if (!exists(join(dir, 'node_modules'))) {
    return {
      ok: false,
      code: 2,
      message: `Sem dependências instaladas em ${GENERATOR_DIR}. Rode: pnpm install`,
    };
  }
  const result = spawn(process.execPath, [GENERATOR_ENTRY], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout) {
    const detail = (result.stderr || result.error?.message || '').trim();
    return {
      ok: false,
      code: 1,
      message: `O gerador do catálogo falhou (${GENERATOR_DIR}/${GENERATOR_ENTRY}).${detail ? `\n${detail}` : ''}`,
    };
  }
  return { ok: true, text: result.stdout };
}

/**
 * Confere o arquivo versionado contra o texto gerado.
 * @returns `{ code: 0 }` ou `{ code: 1, message }`
 */
export function checkCatalog(generated, current) {
  if (current === null) {
    return {
      code: 1,
      message: `${CATALOG_FILE} não existe. Gere com: ${REGENERATE_COMMAND}`,
    };
  }
  const difference = firstDifference(generated, current);
  if (!difference) {
    return { code: 0 };
  }
  const show = (line) => (line === null ? '(fim do arquivo)' : line.slice(0, 160));
  return {
    code: 1,
    message: [
      `${CATALOG_FILE} está desatualizado (primeira diferença na linha ${difference.line}).`,
      `  gerado:   ${show(difference.expected)}`,
      `  arquivo:  ${show(difference.actual)}`,
      `O arquivo é gerado e não se edita à mão. Regenere com: ${REGENERATE_COMMAND}`,
    ].join('\n'),
  };
}

function main(argv) {
  const check = argv.includes('--check');
  const unknown = argv.filter((arg) => arg !== '--check');
  if (unknown.length > 0) {
    console.error(`Opção desconhecida: ${unknown.join(' ')}\nUso: ${REGENERATE_COMMAND} [--check]`);
    return 1;
  }
  const generated = generateCatalog();
  if (!generated.ok) {
    console.error(generated.message);
    return generated.code;
  }
  const path = join(root, CATALOG_FILE);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (check) {
    const result = checkCatalog(generated.text, current);
    if (result.code !== 0) {
      console.error(result.message);
    } else {
      console.log(`${CATALOG_FILE} em dia com o servidor MCP e o contrato.`);
    }
    return result.code;
  }
  if (current === generated.text) {
    console.log(`${CATALOG_FILE} já está em dia.`);
    return 0;
  }
  writeFileSync(path, generated.text);
  console.log(`${CATALOG_FILE} regenerado.`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
