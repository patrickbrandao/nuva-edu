import { defineConfig, devices } from '@playwright/test';

const CI = Boolean(process.env.CI);

// Relatórios em `tmp/` da raiz, fora do Git (spec 032, seção Dados).
export default defineConfig({
  testDir: './tests',
  outputDir: '../tmp/playwright/results',
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: [['list'], ['html', { outputFolder: '../tmp/playwright/report', open: 'never' }]],
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    colorScheme: 'light',
    // Sem prazo próprio, um clique em elemento que não aparece esperaria o teste inteiro.
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Sessão do admin inicial, guardada para os testes do painel (tests/admin.setup.ts).
    { name: 'setup', testMatch: /.*\.setup\.ts$/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'chromium',
      dependencies: ['setup'],
      testIgnore: /fase[12]\/|fase4\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Fluxos do critério de saída da Fase 1. Esperam a vez das operações de autenticação
    // (support/pacing.ts), por isso o prazo maior. Os termos publicam versão nova, que vale
    // para todo cadastro e toda sessão do classroom: rodam depois dos demais (`fase1-termos`).
    {
      name: 'fase1',
      dependencies: ['setup'],
      testMatch: /fase1\/.*\.spec\.ts$/,
      testIgnore: /fase1\/termos\.spec\.ts$/,
      timeout: 300_000,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'fase1-termos',
      dependencies: ['fase1', 'fase2', 'fase4'],
      testMatch: /fase1\/termos\.spec\.ts$/,
      timeout: 300_000,
      use: { ...devices['Desktop Chrome'] },
    },
    // Fluxos do critério de saída da Fase 4 (fórum, moderação, chamados, eventos, novidades,
    // notificações). Rodam depois dos demais: junto deles, os pedidos sem sessão (aluno suspenso,
    // descadastro) e o preparo pelo admin inicial estouram os limites de taxa por IP e por sessão
    // que os outros projetos dividem. Os termos da Fase 1 esperam por eles, pelas sessões de aluno.
    {
      name: 'fase4',
      dependencies: ['setup', 'chromium', 'fase1', 'fase2'],
      testMatch: /fase4\.spec\.ts$/,
      timeout: 240_000,
      use: { ...devices['Desktop Chrome'] },
    },
    // Fluxos do critério de saída da Fase 2 (catálogo, aprendizado, certificados). Esperam o
    // worker (e-mail, PDF do certificado), por isso o prazo maior. Os termos da Fase 1 esperam
    // por eles: versão nova no meio prenderia as sessões dos alunos na tela de aceite.
    {
      name: 'fase2',
      dependencies: ['setup'],
      testMatch: /fase2\/.*\.spec\.ts$/,
      // Um teste por vez: a CSP dos players faz várias aulas de uma vez e deixa a API quieta
      // antes da seguinte, para o limite de taxa por IP não misturar os testes.
      workers: 1,
      timeout: 300_000,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
