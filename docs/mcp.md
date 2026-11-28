# Servidor MCP da administração

A `admin-api` expõe a API administrativa como ferramentas MCP, para um agente de IA operar a
escola: consultar alunos, conceder acesso, cadastrar conteúdo, responder chamados. Este documento
é derivado da [spec 027](../specs/027-mcp.md); a lista de ferramentas, com o esquema de cada uma,
está em [mcp-ferramentas.md](mcp-ferramentas.md), gerada do código.

## Resumo

| Item | Valor |
| --- | --- |
| Endereço | `https://<host do admin>/mcp` (em desenvolvimento, `http://edu-admin.localhost:8080/mcp`) |
| Transporte | MCP Streamable HTTP, sem sessão: só `POST /mcp` (`GET` e `DELETE` respondem método não permitido) |
| Autenticação | Cabeçalho `Authorization: Bearer <chave>` em toda requisição |
| Quem emite chave | Usuários com papel `admin` ou `manager` |
| O que a chave pode | O que o papel **atual** do emissor pode, relido a cada requisição |
| Recursos do MCP | Só ferramentas (`tools/list`, `tools/call`); sem recursos, prompts, OAuth ou stdio |

O host do admin é `edu-admin.<NUVA_DOMAIN>`, ou o valor de `NUVA_ADMIN_HOST` quando definido. É o
mesmo endereço do painel, com o caminho `/mcp`.

## Emitir uma chave

1. Entre no painel (`https://<host do admin>`) com um usuário `admin` ou `manager`.
2. Abra **Chaves MCP** (`/chaves-mcp`) e clique em **Emitir chave**.
3. Dê um nome (1 a 60 caracteres; use o nome do agente que vai usá-la) e, se quiser, uma validade.
4. Copie o valor na janela que aparece. **Ele é mostrado uma única vez**: o banco guarda só o
   hash, e nenhuma tela, rota ou ferramenta o devolve depois. Perdeu o valor, revogue a chave e
   emita outra.

A chave tem o formato `nuva_mcp_` seguido de 40 caracteres. A lista mostra apenas os 8 primeiros
depois do prefixo, para reconhecê-la. Trate o valor como uma senha: guarde-o no cofre de segredos
do cliente MCP, nunca em repositório, chamado ou conversa.

Cada usuário pode ter até 20 chaves ativas (`NUVA_MCP_MAX_KEYS`). Emita uma chave por agente:
assim a auditoria distingue quem fez o quê e revogar uma não derruba as outras.

## Configurar o cliente

Qualquer cliente MCP com transporte Streamable HTTP serve. Os exemplos usam `<host do admin>` e
`<chave>` como marcadores; troque pelos seus valores.

Arquivo de configuração no formato `mcpServers` (Claude Code em `.mcp.json`, e outros clientes
que seguem o mesmo formato):

```json
{
  "mcpServers": {
    "nuva-edu": {
      "type": "http",
      "url": "https://<host do admin>/mcp",
      "headers": {
        "Authorization": "Bearer ${NUVA_MCP_KEY}"
      }
    }
  }
}
```

Com a chave na variável de ambiente `NUVA_MCP_KEY` do cliente, o arquivo pode ir para o Git sem
segredo. Pela linha de comando do Claude Code, o equivalente é:

```bash
claude mcp add --transport http nuva-edu https://<host do admin>/mcp \
  --header "Authorization: Bearer $NUVA_MCP_KEY"
```

Para conferir sem cliente, liste as ferramentas com `curl`:

```bash
curl -sS https://<host do admin>/mcp \
  -H "Authorization: Bearer $NUVA_MCP_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Observações:

- O servidor não guarda sessão: não há `Mcp-Session-Id` e nenhum aviso parte do servidor. Cada
  requisição é autenticada de novo.
- A rota não envia cabeçalhos de CORS. Página de navegador em outra origem não a chama; o cliente
  MCP roda fora do navegador.
- Cliente que só fala stdio ou o SSE legado precisa de uma ponte para Streamable HTTP; o nuva-edu
  não traz uma.

## O que a chave pode fazer

A chave não tem poderes próprios: ela age como o usuário que a emitiu, com o papel que ele tem
**no momento de cada chamada**.

- `tools/list` mostra só as ferramentas que o papel atual alcança. Chave de `manager` não vê, por
  exemplo, `orders_refund`, `users_set_role`, `audit_search` nem `settings_update`.
- Ferramenta fora do papel, chamada mesmo assim, devolve "permissão insuficiente para o papel
  atual", e a negação vai para a auditoria.
- Rebaixar o emissor de `admin` para `manager` mantém as chaves, agora com os poderes de
  `manager`. Rebaixar para `instructor` ou `student` **revoga** as chaves dele.
- Suspender o emissor faz as chaves responderem `403` até o fim da suspensão; elas não são
  revogadas.
- Não existem escopos por chave: uma chave sempre herda o papel inteiro do emissor.

As ferramentas de leitura declaram `readOnlyHint`, e as que desfazem ou tiram algo
(`products_delete`, `orders_refund`, `entitlements_revoke`, `users_suspend`, `users_set_role`)
declaram `destructiveHint`. São dicas para o cliente pedir confirmação; quem autoriza é a
permissão. A coluna "Papel" e a coluna "Tipo" de [mcp-ferramentas.md](mcp-ferramentas.md) trazem
isso por ferramenta.

Listagens aceitam `limit` de 1 a 100 e o `cursor` devolvido pela chamada anterior.

## O que não existe por MCP

Estas ações só existem no painel, de propósito:

- ver ou definir a senha de um usuário. Nenhuma ferramenta devolve senha: `users_list` e
  `users_get` trazem os campos da API sem `password`, e a exibição de senha do painel não é
  espelhada;
- emitir, listar ou revogar chaves MCP. Nenhuma ferramenta, recurso ou mensagem de erro devolve o
  valor ou o hash de uma chave;
- criar usuário de equipe ou promover alguém a `admin` (`users_set_role` recusa `role = admin`);
- encerrar sessões, enviar imagem (capas por MCP aceitam só o `id` de imagem já enviada pelo
  painel), editar template de certificado, exportar CSV e operar a central de notificações;
- alterar integrações: segredos de pagamento, login social e SMTP. `settings_get` devolve só a
  identidade da escola e os dados de quem assina o certificado, sem segredo algum.

## Limites

| Limite | Padrão | Ajuste | Resposta ao exceder |
| --- | --- | --- | --- |
| Chamadas por minuto, por chave | 120 | `NUVA_MCP_RATE_PER_MIN` | `429` com `Retry-After` e o tempo de espera no corpo |
| Requisições por minuto, por IP, com chave ausente ou recusada | 20 | fixo | `429` com `Retry-After` |
| Chaves ativas por usuário | 20 | `NUVA_MCP_MAX_KEYS` | a emissão é recusada (`mcp_key_limit_reached`) |
| Itens por página de listagem | 100 | fixo | validação recusa `limit` maior |

Toda requisição autenticada a `/mcp` conta no limite por chave, inclusive `initialize` e
`tools/list`. Chave revogada ou expirada não conta para o limite de chaves ativas.

As duas variáveis são opcionais e não são segredos. Para mudá-las, defina-as no `.env.local` da
instalação (há um exemplo comentado no `.env.example`) e recrie o contêiner da `admin-api`; ela
as lê na subida, dos arquivos de ambiente que o Compose já entrega ao serviço.

O limite por IP usa o endereço real do cliente, lido do `X-Forwarded-For` do proxy
(`TRUSTED_PROXIES`, em [instalacao.md](instalacao.md)).

## Respostas de erro

| Situação | Resposta |
| --- | --- |
| Cabeçalho ausente, formato errado, chave inexistente, revogada ou expirada | `401` com `WWW-Authenticate: Bearer`; o corpo não diz qual dos casos |
| Emissor suspenso, excluído ou sem papel `admin`/`manager` | `403` |
| Limite por chave ou por IP excedido | `429` com `Retry-After` |
| Ferramenta fora do papel atual | resultado com `isError` e o texto "permissão insuficiente para o papel atual" |
| Erro da operação (validação, não encontrado, conflito) | resultado com `isError`, o `code` e o `detail` do erro e, na validação, `errors[]` |

Nenhum erro repete os argumentos recebidos nem o valor da chave.

## Auditoria

Tudo o que passa pelo MCP fica na auditoria do painel (**Auditoria**, só para o `admin`), com a
chave usada:

- `mcp_key.create` e `mcp_key.revoke`: emissão e revogação, com o `id`, o nome e os 8 caracteres
  de identificação da chave. Revogação por rebaixamento do emissor sai com
  `details.reason = role_changed`.
- `mcp.tool_call`: um registro por chamada de ferramenta, de leitura ou de escrita, aceita, negada
  ou com erro. Leva o nome da ferramenta, o resultado (`ok` ou o código do erro), os argumentos e,
  quando há, o alvo da operação. Na negação, a permissão que faltou.
- Os registros da própria ação (`user.suspend`, `entitlement.grant` e os demais) saem com origem
  `mcp` e a mesma chave, além do `mcp.tool_call`.

O que **não** entra: o valor da chave, o hash dela, o cabeçalho `Authorization` e o corpo da
resposta da ferramenta. Nos argumentos, campos sensíveis (senha, token, segredo, CPF e afins) são
mascarados, e texto com mais de 500 caracteres é trocado pelo tamanho. O valor da chave também
não aparece em log nem em métrica; onde é preciso identificá-la, usa-se o `id` ou o prefixo.

Na lista de chaves, **Ver na auditoria** abre os registros daquela chave; a tela de auditoria
filtra por chave e exporta o resultado em CSV. A lista de chaves mostra ainda o último uso (data
e IP), atualizado no máximo uma vez por minuto.

A métrica `mcp_tool_calls_total{tool,outcome}` (`ok`, `denied`, `error`) fica em `/metrics`, só
na rede interna.

## Revogar

- O emissor revoga as próprias chaves em **Chaves MCP**; o `admin` revoga a de qualquer usuário
  na ficha dele.
- A revogação vale na requisição seguinte: a chamada passa a responder `401`.
- A chave revogada continua na lista como histórico (quando e por quem) e não pode ser reativada.
- Chaves revogadas ou expiradas são apagadas pelo expurgo diário depois do prazo da auditoria
  (`NUVA_RETENTION_AUDIT_DAYS`, 2 anos por padrão), e só quando nenhum registro de auditoria ainda
  as cita.

Suspeita de vazamento: revogue a chave na hora, confira na auditoria o que ela fez e emita outra.

## Proxy

O Traefik entrega `/mcp` do host do admin à `admin-api` pelo mesmo roteador de `/api/`, sem
middleware: o cabeçalho `Authorization` chega intacto, e a resposta (JSON ou, conforme o cliente,
`text/event-stream`) não é comprimida nem retida pelo proxy. O lighttpd do site admin responde
`404` em `/mcp`, para um erro de roteamento não devolver o `index.html`. Com um Traefik já
existente, valem os mesmos rótulos; não acrescente ao roteador middleware que retire
`Authorization`, exija outra autenticação ou segure a resposta.

Em produção use sempre `https`: a chave viaja no cabeçalho.

## Manter o catálogo em dia

[mcp-ferramentas.md](mcp-ferramentas.md) é gerado e não se edita à mão.

```bash
pnpm mcp:catalog         # regenera docs/mcp-ferramentas.md
pnpm mcp:catalog:check   # confere; sai com 1 se o arquivo estiver desatualizado
```

O `pnpm verify:quick` roda a conferência no passo `catalogo-mcp` quando a tarefa altera
`apps/admin-api/src/mcp/`, `apps/admin-api/src/contract.ts`, `apps/admin-api/openapi.yaml`, a
matriz de permissões (`packages/core/src/modules/permissions/`), o `scripts/mcp-catalog.mjs` ou
o próprio arquivo. Quem muda uma ferramenta, ou o contrato que ela espelha, regenera o catálogo
na mesma tarefa; sem isso o `task:finish` para. O gerador não usa banco, serviço nem variável de
ambiente, e o JSON equivalente sai de `pnpm --silent --filter @nuva-edu/admin-api mcp:catalog --json`.
