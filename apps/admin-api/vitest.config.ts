import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // O banco é compartilhado entre os worktrees: com várias suítes rodando ao mesmo tempo, a
    // primeira requisição de um app (conexão com o banco) já passou dos 5 s do padrão em testes
    // de `/readyz`, `/meta`, envio de imagem e fluxo SSE, e derrubou o `task:finish`.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Banco da execução: cópia do modelo, com a URL em DATABASE_URL (specs/032).
    globalSetup: ['../../scripts/test-db.mjs'],
  },
});
