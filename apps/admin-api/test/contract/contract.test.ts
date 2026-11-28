import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  formatContractReport,
  formatContractWarnings,
  requiredErrorResponses,
} from '@nuva-edu/api-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { CSRF_EXCEPTIONS } from '../../src/contract.ts';
import { createTestApp } from '../helpers.ts';

describe('contrato da admin-api', () => {
  const test = createTestApp();
  afterAll(() => test.close());

  // A mesma conferência cobre a tabela "Respostas de erro declaradas" da spec 003: operação que
  // não declara um erro exigido sai no relatório como `resposta de erro não declarada: ...`.
  it('rotas e openapi.yaml coincidem, toda escrita exige csrfToken e toda operação declara seus erros', () => {
    const report = test.app.checkContract({ csrfExceptions: CSRF_EXCEPTIONS });
    // Operação com `x-nuva-pending` não reprova o teste, mas aparece na saída (spec 003).
    for (const warning of formatContractWarnings(report)) {
      console.warn(`contrato da admin-api: ${warning}`);
    }
    // A mensagem lista cada divergência; vazia quando não há nenhuma.
    expect(formatContractReport(report)).toBe('');
    expect(report.missingErrorResponses).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('GET /api/v1/meta declara as respostas de erro de operação pública, sem corpo e sem parâmetro', () => {
    const meta = test.app.contract.operation('getMeta');
    expect(requiredErrorResponses(meta)).toEqual(['400', '429', '500', '503']);
    expect(meta.responses.map((response) => response.status)).toEqual([
      '200',
      '400',
      '429',
      '500',
      '503',
    ]);
  });

  // `/mcp` é rota interna como `/metrics`: o contrato dela é o protocolo MCP (ADR 0031).
  it('só /metrics e /mcp ficam fora do contrato', () => {
    const declared = new Set(test.app.contract.operations.map((operation) => operation.routePath));
    const outside = test.app
      .registeredRoutes()
      .filter((route) => !declared.has(route.path))
      .map((route) => `${route.method} ${route.path}`);
    expect(outside.sort()).toEqual(['DELETE /mcp', 'GET /mcp', 'GET /metrics', 'POST /mcp']);
  });

  it('o serviço sobe com o contrato atual', async () => {
    await expect(test.app.ready()).resolves.toBeDefined();
  });

  it('o comando check-contract confere o mesmo, sem banco e sem subir o servidor', async () => {
    // Sem `--no-pending`: operação pendente é esperada durante uma janela de contrato.
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL('../../src/check-contract.ts', import.meta.url))],
      // Banco inalcançável de propósito: o comando não pode depender dele.
      { env: { PATH: process.env.PATH, DATABASE_URL: 'postgres://x@127.0.0.1:1/x' } },
    );
    expect(stdout).toMatch(/^check-contract admin-api: contrato e rotas conferem \(\d+ operações/);
    expect(stderr.split('\n').filter((line) => line !== '' && !line.includes('aviso:'))).toEqual(
      [],
    );
  });
});
