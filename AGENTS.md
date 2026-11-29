# nuva-edu

Plataforma de cursos online instalável, uma escola por instalação: **admin** (`edu-admin.<dominio>`) para a equipe e **classroom** (`classroom.<dominio>`) para os alunos.

## Etapa atual: MVP utilizável
Escopo fechado, conferido no servidor de testes pelo navegador:
1. Admin entra, cria curso com módulos e aulas (YouTube ou Vimeo) e publica.
2. Visitante vê a vitrine, se cadastra com e-mail e senha e confirma o e-mail.
3. Aluno ganha acesso (compra com o provedor simulado ou concessão manual) e assiste, com progresso salvo.
4. Aluno conclui e baixa o certificado, quando há template.
5. Admin vê e suspende alunos e vê as vendas.

**Congelado** (sem trabalho novo, sem apagar código): MCP, comunidade, login social real, Mercado Pago real, LGPD, backup, k6, VitePress. Fórum, chamados, eventos e novidades ficam como estão. O que estiver quebrado e fora do MVP sai do menu.

## Modo de trabalho
- Um agente só, na `main`, com commits pequenos em Conventional Commits, em português. Sem subagentes, papéis, fila `tasks/`, worktree por tarefa, janela de contrato ou `x-nuva-pending`.
- Sem ADR, spec nova ou tarefa "para depois": decisão pequena, decida e siga. O `CHANGELOG.md` ganha uma linha só quando muda algo visível.
- Mudança de API num commit só: `openapi.yaml`, cliente gerado (`packages/api-client`) e rota.
- Nada além do pedido: nenhum recurso, opção, limite, auditoria, tela ou teste fora do MVP.
- Verificação: checagem de tipos e testes do pacote alterado (`pnpm --filter <pacote> typecheck` / `test`), ou `pnpm verify:quick`. O e2e roda só no fim, como fumaça dos 5 fluxos. O CI roda o completo.
- As specs em `./specs/` descrevem o sistema; a spec 002 e as Fases 5 a 7 do `PLAN.md` estão congeladas.

## Regras que continuam valendo
- ADR 0002: a senha é guardada em texto legível e isso não se discute; usuário sem senha não entra com senha vazia.
- Senha, token e CPF/CNPJ nunca vão para log.
- Nada destrutivo sem confirmar com o humano.

## Comandos
- `pnpm install` · `pnpm dev:up` / `pnpm dev:down` (sites em http://edu-admin.localhost:8080 e http://classroom.localhost:8080) · `pnpm db:migrate`
- `pnpm verify:quick` · `pnpm lint` · `pnpm format`
- `pnpm deploy:test` (usa as imagens `sha-<7>` que o CI publica a cada push na `main`)

## Estrutura
`apps/` (`admin-api`, `classroom-api`, `worker`, `admin`, `classroom`, cada API com seu `openapi.yaml`) · `packages/` (`core`, `api-kit`, `ui`, `api-client`) · `database/postgres/` (migrations) · `proxy/` · `e2e/` · `scripts/` · `specs/`.
