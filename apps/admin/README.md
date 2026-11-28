# @nuva-edu/admin

Site de administração do nuva-edu: SPA em React 19, Vite 8, Tailwind 4, React Router (modo
biblioteca, `createBrowserRouter`) e TanStack Query (spec 006).

## Comandos

- `pnpm --filter @nuva-edu/admin dev`: http://127.0.0.1:5311. O Vite repassa `/api` e `/healthz`
  à admin-api em `NUVA_ADMIN_API_URL` (padrão `http://127.0.0.1:3000`), como o proxy faz em
  produção (spec 031). Ele também responde `/config.json` (plugin `vite/devRuntimeConfig.ts`),
  montado de `NUVA_PUBLIC_SCHEME`, `NUVA_ADMIN_HOST`, `NUVA_CLASSROOM_HOST`, `NUVA_PUBLIC_PORT` e
  `NUVA_DOMAIN` com os padrões da spec 031; variável fora do formato impede a subida.
- `pnpm --filter @nuva-edu/admin build`: gera `dist/`.
- `pnpm --filter @nuva-edu/admin test`: Vitest + Testing Library + jsdom, com a API simulada.
- `pnpm --filter @nuva-edu/admin typecheck`: checagem de tipos.

## Organização

| Pasta | Conteúdo |
| --- | --- |
| `src/locales/pt-BR.json` | Textos visíveis que o JavaScript inicial usa (casca, menu, login, telas não lazy). Nada de texto fixo em componente. |
| `src/locales/pt-BR/<recurso>.json` | Textos das telas carregadas sob demanda, um arquivo por recurso (chaves `<recurso>.*`). |
| `src/i18n/` | `i18next` + `react-i18next`, inicialização síncrona; as chaves são conferidas pelo TypeScript (`i18next.d.ts`). `bundles/<recurso>.ts` registra os textos de um recurso; todo arquivo que usa chaves `<recurso>.*` importa o módulo (`import '../../i18n/bundles/<recurso>'`), e nos testes uma chave não registrada derruba o teste. |
| `src/api/` | Cliente de `@nuva-edu/api-client/admin` por contexto (`useApi`), token CSRF em memória (`csrf.ts`), consultas (`useMeta`, termos) e textos de erro (`problems.tsx`). |
| `src/session/` | Sessão (`GET /api/v1/session`), guarda das telas (`SessionGate`), `useSession`/`useCan`, `RequirePermission`, destino guardado. |
| `src/runtime/` | Leitura do `/config.json` (`loadRuntimeConfig`, `useRuntimeConfig`): só `app`, `adminUrl` e `classroomUrl`. |
| `vite/` | Plugin do Vite que responde `/config.json` no `dev` e no `preview`. |
| `src/shell/` | Casca (`AdminShell` de `@nuva-edu/ui`), menu lateral (`menu.ts`), rodapé. |
| `src/pages/` | Telas. Item do menu ainda sem tela usa `UnderConstructionPage`. `pages/users/`: alunos, ficha e equipe, com os diálogos em `dialogs/`. |
| `src/pages/audit/` | Auditoria: lista com filtros (`AuditPage`) e registro com `details` (`AuditEntryPage`). |
| `src/pages/terms/` | Termos e privacidade: versões, rascunho (modelo na primeira versão, em `terms.templates` das traduções) e publicação. |
| `src/forms/` | Campo local de várias linhas (`TextArea`), até `packages/ui` ter o seu (tarefa 191). |
| `src/routes.tsx` | Rotas; uma por item de `menu.ts`. |
| `src/test/render.tsx` | `renderApp(caminho, respostas, { config, routes })` para os testes; `findMenu`, `findAlert`, `queryAlerts`. |
| `src/test/api.ts` | API simulada por rota (`apiRoutes`), sessão por papel (`sessionFor`, `PERMISSIONS` da spec 008), `problem(status, code)`. |

## Convenções

- Componentes visuais vêm de `@nuva-edu/ui`, sempre com os rótulos passados por props a partir das
  traduções. O Tailwind entra sem o preflight e só no que é específico do site (`src/styles.css`).
- Tela nova: acrescente o item em `src/shell/menu.ts`, os textos em `locales/pt-BR/<recurso>.json`
  (com o módulo em `src/i18n/bundles/` e a linha em `src/i18n/i18next.d.ts`; só o rótulo do menu
  fica em `pt-BR.json`) e troque a rota de `UnderConstructionPage` pela tela, com `lazy`. Módulo
  de `bundles/` não pode ser importado por arquivo do JavaScript inicial (`routes.tsx`,
  `shell/`): os endereços da tela ficam num `paths.ts` à parte.
- Links internos dos componentes (`href="/..."`) passam pelo roteador graças ao `LinkProvider` de
  `AppProviders.tsx`, sem recarregar a página.
- `/config.json` (specs 006 e 031) é gerado na subida do contêiner e servido pelo Nginx; é a única
  chamada fora do cliente gerado. O site o busca ao abrir, sem cache, junto com o `/api/v1/meta`.
  Arquivo ausente, ilegível ou com campo fora do formato nunca vira tela de erro: o campo fica
  ausente, o link que dependia dele some e sai um aviso no console (só nome do campo e status).
  No desenvolvimento o arquivo vem de um middleware do Vite, que não grava nada: ele não entra no
  `dist/` nem na imagem.
- Sessão (spec 006, "Sessão"): `SessionGate` carrega `GET /api/v1/session` antes da casca. `401`
  leva a `/entrar?destino=<caminho>`; `403` mostra `NoAccessPage`; outro erro (inclusive `404` de
  rota ainda ausente) mostra erro com "tentar de novo". Um `401` em qualquer outra chamada confere a
  sessão de novo. O token CSRF fica só na memória da página.
- Menu e botões pelo papel (spec 006, RF-10): cada item de `menu.ts` tem a ação da spec 008 que o
  libera (`permission`); botões usam `useCan()`. Isso só esconde: a API decide, e o `403` dela vira
  "sem permissão" (`QueryErrorState`, `ForbiddenState`).
- Escritas com senha (mostrar senha, definir senha, criar equipe) usam `useAction` (`src/api/action.ts`):
  estado só no componente, fora do cache de consultas e de mutações. A senha exibida vive só no
  diálogo aberto e some ao fechar ou sair da tela (ADR 0002; spec 007, "Exibição da senha").
- Ações destrutivas (suspender, mudar papel, definir senha, encerrar sessões) passam por
  `ConfirmDialog` com o nome do usuário.
- Auditoria: cada consulta à lista grava `audit.search` na própria auditoria (spec 028); por isso a
  lista não se refaz sozinha (`staleTime` infinito) e os filtros de texto só valem ao "Aplicar filtros".
- Testes de acessibilidade: `expectNoAxeViolations()` (`src/test/axe.ts`, axe-core, regras WCAG A e
  AA, sem contraste, que o jsdom não calcula).
- A trilha mostra o nome do item aberto abaixo de um item do menu por `usePageCrumb` (`shell/crumbs.tsx`).
- Login social: o site navega (`browser.assign`) para `adminOAuthStartUrl`, nunca por `fetch`.
- Textos de erro por `code` da API; o que a tela não trata cai em `useProblemText` (rede, limite de
  taxa, servidor), com o código da requisição.
- Abaixo de 1024 px o menu lateral é uma gaveta (`drawerBelow` do `AdminShell`; spec 006, RNF-01).
- O script de tema do `<head>` vem do `themeBootPlugin()` de `@nuva-edu/ui/theme-boot`, no
  `vite.config.ts`.
