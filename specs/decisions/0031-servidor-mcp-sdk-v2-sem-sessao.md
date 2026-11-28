# 0031 — Servidor MCP: SDK oficial v2, sem sessão, ferramenta como operação do contrato

Status: aceita (complementa a [0012](0012-mcp-chaves-herdam-papel.md); não a substitui)
Data: 2026-11-28

## Contexto

A [0012](0012-mcp-chaves-herdam-papel.md) decidiu que o MCP é servido pela `admin-api` por Streamable HTTP, com chave no cabeçalho de autorização, e a [001](../001-arquitetura.md) fixou "SDK oficial em TypeScript". Faltava decidir, para a Fase 5:

- qual geração do SDK e quais pacotes;
- se o transporte guarda sessão;
- onde a rota `/mcp` fica em relação ao contrato OpenAPI, já que a `admin-api` sobe em modo estrito ([003](../003-admin-api.md), RF-04);
- como uma ferramenta executa a regra de negócio sem duplicar o que as rotas já fazem.

Fatos conferidos em 2026-11-28 (documentação do SDK e registro do npm):

- O SDK oficial tem duas gerações publicadas como estáveis: a v1, pacote único `@modelcontextprotocol/sdk` (1.32.2, MIT), e a v2, dividida em `@modelcontextprotocol/server` (2.4.0), `@modelcontextprotocol/node` (2.1.2), `@modelcontextprotocol/client` (2.4.0) e adaptadores por framework (`@modelcontextprotocol/fastify` 2.0.1), todos Apache-2.0, com Node 20 ou mais novo.
- Na v2, `createMcpHandler(fábrica)` cria um servidor por requisição, sem sessão, e `toNodeHandler` o liga a `(req, res)` do Node; numa rota do Fastify passa-se `request.raw`, `reply.raw` e o corpo já lido. O que a rota anexar em `request.raw.auth` chega à fábrica (`ctx.authInfo`) e aos tratadores (`ctx.http.authInfo`), o que permite registrar um conjunto de ferramentas diferente por chamador.
- A v2 aceita esquema de entrada e de saída em JSON Schema puro, por `fromJsonSchema` (validação com AJV no Node), além de Zod 4. O `zod` é dependência do próprio SDK.
- Na `admin-api`, 47 rotas montam o pedido ao núcleo por um único ponto (`managementRequest`), e o núcleo já aceita `mcpKeyId` nesse pedido para gravar a auditoria com `origin = mcp`. Toda operação do contrato já declara a permissão exigida em `x-permission`. O `api-kit` já tem a lista de rotas internas, fora do contrato (`internalRoutes`, hoje só `GET /metrics`).

## Decisão

1. **SDK:** a v2 do SDK oficial. Na `admin-api`, `@modelcontextprotocol/server` e `@modelcontextprotocol/node`; no `e2e/`, `@modelcontextprotocol/client`. Versões fixas, as mais novas publicadas há mais de 24 horas no momento da tarefa. O adaptador `@modelcontextprotocol/fastify` não é usado: ele cria a própria instância do Fastify, e a rota precisa viver na instância do `api-kit` (log, métricas, IP real, encerramento).
2. **Transporte sem sessão:** Streamable HTTP em `POST /mcp`, um servidor MCP por requisição, sem `Mcp-Session-Id` e sem fluxo iniciado pelo servidor. `GET /mcp` e `DELETE /mcp` respondem o que o SDK responde nesse modo (método não permitido). Nenhum estado de autorização sobrevive entre requisições: cada uma repete a verificação da chave e relê o papel do emissor.
3. **Rota fora do contrato OpenAPI:** `/mcp` é rota interna da `admin-api`, ao lado de `/metrics`. O contrato dela é o protocolo MCP mais o catálogo da [027](../027-mcp.md), não o `openapi.yaml`. As rotas de gestão de chaves (`/api/v1/mcp-keys`) são operações normais do contrato.
4. **Ferramenta = operação do contrato:** cada ferramenta é um descritor que aponta para uma operação do `apps/admin-api/openapi.yaml` (ou escolhe entre poucas, por um argumento, como `products_set_price`), com argumentos fixos quando for uma especialização (`jobs_failed_list` é `listOpsJobs` com o estado de falha). A chamada passa pelo mesmo caminho da rota: validação de entrada do contrato, conferência do `x-permission` com `can()` e o papel atual do emissor, o tratador da rota, a validação da resposta. O que muda é só quem autentica: a chave MCP no lugar de sessão e CSRF, com `mcpKeyId` no pedido ao núcleo. O esquema de entrada da ferramenta é derivado do contrato (parâmetros de caminho, de consulta e corpo); a saída é o corpo da resposta da operação.
5. **Despacho interno no `api-kit`:** a base HTTP ganha um modo de executar uma operação por dentro do processo, com um principal já autenticado. Esse modo não é alcançável pela rede: nenhuma requisição externa, com qualquer cabeçalho, é tratada como chamada interna, e isso é coberto por teste. O mecanismo (injeção de requisição com segredo aleatório do processo ou chamada direta do tratador) é escolha do `api-admin`, dentro dessa regra.
6. **Esquemas em JSON Schema:** as ferramentas usam `fromJsonSchema` com os esquemas do contrato. O código do projeto não importa `zod`; ele entra só como dependência do SDK.
7. **O que não vira ferramenta por construção:** só entra no catálogo a operação listada na [027](../027-mcp.md). `revealUserPassword`, `setUserPassword`, as rotas de chaves MCP, de sessão, de login, de envio de imagem e de fluxo SSE nunca são descritas como ferramenta, e um teste percorre o catálogo conferindo isso ([0002](0002-senha-em-texto-legivel.md)).

## Alternativas consideradas

- **SDK v1 (`@modelcontextprotocol/sdk`):** estável e muito usado, mas é a geração anterior; o modo sem sessão exige montar transporte e servidor à mão a cada requisição, e a migração para a v2 viria depois de qualquer forma.
- **Sessão do Streamable HTTP (com `Mcp-Session-Id`):** permite avisos do servidor e retomada, que nenhuma ferramenta usa. Guardaria servidor e transporte em memória por cliente, e a [027](../027-mcp.md) já exige que a autorização não dependa de sessão.
- **Tratador próprio por ferramenta, chamando o núcleo direto:** explícito, mas repete em cerca de 70 ferramentas a leitura de argumentos, a chamada e a montagem da resposta que as rotas já fazem, com o risco de a ferramenta e a rota divergirem (campo a mais na resposta, validação diferente). O espelho pela operação elimina a divergência e reduz a ferramenta nova a um descritor.
- **Aceitar a chave MCP como autenticação em `/api/v1`:** mais simples de despachar, mas abriria a API REST inteira a chaves, inclusive operações fora do catálogo (a exibição de senha entre elas). Recusada.
- **Descrever `/mcp` no `openapi.yaml`:** o corpo é JSON-RPC e o cliente gerado não o usaria; a conferência de respostas do contrato não se aplica.
- **Esquemas das ferramentas em Zod:** segundo lugar para manter a mesma forma que o contrato já descreve.

## Consequências

- A rota `/mcp` não passa pela validação de requisição e de resposta do contrato; quem valida é o SDK (envelope) e, dentro da ferramenta, o contrato da operação espelhada. O limite de corpo, o log, as métricas e o IP real continuam os do `api-kit`.
- Ferramenta nova custa um descritor e um teste. Operação nova na `admin-api` continua precisando da decisão "vira ferramenta ou não", registrada na [027](../027-mcp.md) ([0012](0012-mcp-chaves-herdam-papel.md)).
- A permissão de cada ferramenta é a da operação espelhada, pela matriz da [008](../008-papeis-e-permissoes.md). Não existe segunda tabela de permissões para o MCP.
- O despacho interno é superfície sensível: fica no `api-kit`, com teste de que não há caminho externo até ele, e a revisão das ameaças da Fase 7 o inclui (ameaça 4 da [033](../033-observabilidade-retencao-backup.md)).
- Sem sessão, cliente MCP que dependa de avisos do servidor (`listChanged`) não os recebe; a lista de ferramentas muda quando o papel do emissor muda e o cliente a vê na próxima `tools/list`.
- Dependências novas passam pela conferência de licenças (Apache-2.0 e MIT já são aceitas).
- Detalhado em [027](../027-mcp.md), [003](../003-admin-api.md) e no [PLAN](../PLAN.md), Fase 5.
