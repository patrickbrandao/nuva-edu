# 019 — Perfil e diretório de membros

Status: aprovada
Depende de: 000, 001, 004, 007, 008, 010, 020, 029

## Contexto

O perfil dá identidade ao aluno no fórum, nos cases e nas mensagens; o diretório permite descobrir quem estuda na mesma escola. São a base da comunidade (Fase 6 do plano). Um perfil básico (nome, foto, bio) já existe desde a Fase 1, criado junto com a conta.

## Requisitos

- RF-01: Todo usuário tem um perfil com nome de exibição, `@handle` único, foto, capa, título, cidade, texto "sobre", até 5 links e até 10 habilidades.
- RF-02: O perfil mostra a completude em percentual e o próximo passo sugerido; só o dono vê esse quadro.
- RF-03: Um usuário segue e deixa de seguir outro; o perfil mostra contagem de seguidores e de seguidos.
- RF-04: O perfil tem abas Visão geral, Atividade (tópicos e respostas), Trabalho (cases) e Conquistas (nível, pontos, medalhas).
- RF-05: O diretório lista membros com busca por nome ou `@handle`, filtros (Alunos, Online, Disponíveis, Equipe, Todos), visão em grade ou lista e paginação por cursor.
- RF-06: Presença: "online agora" ou "ativo há X"; o usuário pode ocultar a própria presença.
- RF-07: O usuário define um status "disponível para conversar" e se o perfil aparece no diretório.
- RNF-01: Página do diretório (30 membros) com p95 abaixo de 300 ms com 10.000 cadastrados.
- RNF-02: Presença com atraso máximo de 2 minutos.

## Comportamento

### Quem vê o quê

- Perfis e diretório exigem login com e-mail confirmado. Visitantes não veem perfis (nos cases públicos aparecem só nome e foto do autor, ver [022](022-cases.md)).
- Perfil com `directory_visible = false` não aparece no diretório nem em "online agora", mas continua acessível pelo link em publicações.
- Usuário suspenso ou removido: perfil responde 404; publicações antigas mostram "usuário removido" ou o nome sem link.
- E-mail, CPF/CNPJ e dados de compra nunca aparecem no perfil.
- Selo de papel: "Aluno", "Instrutor" ou "Equipe" (`manager` e `admin` aparecem como "Equipe").

### Handle

- Gerado no cadastro a partir do nome (`nome-sobrenome`, com sufixo numérico em caso de colisão). Alterável pelo usuário 1 vez a cada 30 dias.
- 3 a 30 caracteres, `a-z`, `0-9` e hífen; lista de reservados (`admin`, `equipe`, `suporte`, `todos` e os nomes de rota).

### Completude

| Item | Peso |
| --- | --- |
| Nome | 15% |
| Foto | 15% |
| Título | 25% |
| Sobre | 15% |
| Cidade | 10% |
| Um link | 10% |
| Uma habilidade | 5% |
| Handle sem sufixo numérico | 5% |

Atingir 100% pela primeira vez concede pontos ([020](020-gamificacao.md)).

### Seguir

- Seguir é unilateral e não exige aprovação. Não é possível seguir a si mesmo nem alguém que bloqueou você ([021](021-mensagens-diretas.md)); bloquear desfaz o vínculo nos dois sentidos.
- Seguir gera notificação `follow.created` ao seguido ([024](024-notificacoes-e-email.md)).
- A aba Atividade de um terceiro mostra apenas publicações em categorias que quem está olhando pode ler ([017](017-forum.md)).

### Presença

- `last_seen_at` é atualizado pela `classroom-api` no máximo 1 vez por minuto por usuário, a partir de requisições autenticadas ou da conexão SSE aberta.
- "Online agora" = `last_seen_at` nos últimos 2 minutos. Caso contrário, "ativo há N minutos/horas/dias"; acima de 30 dias, nada é mostrado.
- Com `presence_hidden = true`, o usuário aparece sempre sem presença e fora do filtro "Online".

### Diretório

- Ordenação padrão: online primeiro, depois por pontos da semana, depois por nome.
- Filtros: `students` (padrão), `online`, `available`, `staff`, `all`.
- Cartão: foto, nome, handle, selo, título, cidade, pontos, presença, botões "Mensagem" (se permitido por [021](021-mensagens-diretas.md)) e "Ver perfil".
- Faixa "Destaques da semana": os 5 primeiros do ranking semanal ([020](020-gamificacao.md)).

### Visão geral do perfil

- Sobre, links, habilidades, "Jornada" (cursos em andamento e concluídos, com percentual; o usuário pode ocultar a jornada) e mapa de atividade dos últimos 12 meses (aulas concluídas, tópicos, respostas e cases por dia), lido de `activity_days` ([014](014-aprendizado-e-progresso.md)).

### Decisões da Fase 6

Tomadas no planejamento da fase (tarefa 900); nenhuma reabre decisão aceita.

- **Nome de exibição é `users.name`.** O perfil não guarda um segundo nome: `profiles.display_name` não existe. Quem edita o perfil altera `users.name`, pela mesma regra da [007](007-contas-e-autenticacao.md).
- **Handle de quem já tem conta.** A migration da fase dá a toda linha de `profiles` um handle: as existentes recebem o derivado do nome (`nome-sobrenome`, com sufixo numérico na colisão); a coluna tem valor padrão provisório no banco (`membro-` e 12 caracteres aleatórios), para nenhuma inserção existente quebrar. O cadastro passa a gravar o handle derivado do nome. Handle provisório conta como "com sufixo" na completude e pode ser trocado na hora: a regra de 30 dias vale a partir da primeira troca feita pelo usuário (`handle_changed_at` nulo = nunca trocou).
- **Avatar e capa.** O avatar segue pela operação `setAvatar` que já existe. A capa usa a finalidade `profile_cover` ([029](029-imagens.md)), enviada pelo classroom por qualquer usuário, e é gravada por `PUT /me/profile/cover` com `{ imageId }` (nulo remove), no mesmo molde do avatar.
- **Presença sem evento.** `last_seen_at` é gravado pela `classroom-api`, no máximo uma vez por minuto por usuário, a partir de qualquer requisição autenticada e da conexão SSE (a cada 60 s e no fechamento). Não há evento `presence` no SSE: diretório, perfil e conversa leem a presença na resposta da API e a tela a renova a cada 60 s, o que cumpre o RNF-02 ([0032](decisions/0032-mensagens-diretas-sobre-o-sse-existente.md)).
- **Bloqueio.** `user_blocks` e as rotas `GET|POST /me/blocks` e `DELETE /me/blocks/{userId}` ([021](021-mensagens-diretas.md)) entram com o perfil, porque seguir e o diretório dependem delas. Perfil de quem bloqueou o observador responde `404`, como o de usuário suspenso.
- **"Aceito mensagens de alunos"** é `profiles.accepts_dm` (padrão verdadeiro), editado em `PATCH /me/profile`.
- **Suspensão.** Conta com suspensão `posting` continua aparecendo no diretório e com perfil; só a `full` e a conta removida respondem `404`. Suspensão `posting` impede editar os campos de texto do perfil (são conteúdo publicado), mas não seguir.
- **Busca e ordenação do diretório.** A busca é por prefixo e trecho de `users.name` e de `handle`, sem acento e sem diferenciar maiúsculas, com índice de trigramas. A paginação por cursor segue a ordenação padrão (online, pontos da semana, nome, `user_id`); "online" é avaliado no instante da primeira página e vai no cursor, para a lista não embaralhar entre páginas.
- **Jornada.** Mostra só cursos publicados em que o dono do perfil tem progresso; curso despublicado ou arquivado some. O percentual é o da [014](014-aprendizado-e-progresso.md).
- **Admin.** A ficha do usuário lê o perfil por `GET /users/{id}/profile` (`users.view_private`). Limpar foto, capa ou campos de texto é a ação `clear_profile` da moderação ([026](026-moderacao-e-denuncias.md)); não há edição livre do perfil alheio.
- **Fuso.** `profiles.timezone` passa a existir e a função do núcleo que resolve o fuso do usuário ([014](014-aprendizado-e-progresso.md)) passa a lê-lo; o usuário o escolhe em `PATCH /me/profile` (identificador IANA).

### Decisões do núcleo (tarefa 910)

Tomadas na implementação do módulo `profiles`; detalham as regras acima sem contrariá-las.

- **Seguir quem você bloqueou** é recusado com `422` `member_blocked`: é preciso desbloquear antes. Quem bloqueou você continua respondendo `404`. Seguir a si mesmo: `422` `follow_self`.
- **Diretório só com e-mail confirmado.** Além de `directory_visible`, só aparece no diretório e nos destaques a conta com e-mail confirmado. Quem olha também precisa do e-mail confirmado (`403` `email_not_verified`) em todas as leituras e ações sobre outros membros, no diretório e nos bloqueios; `GET|PATCH /me/profile`, a capa e a troca de handle não exigem, por serem a edição da própria conta.
- **Bloqueio não esconde nada da equipe.** `instructor`, `manager` e `admin` não podem ser bloqueados (`422` `block_staff`), e um bloqueio antigo de quem depois virou equipe não esconde dela o perfil nem as listas. Bloquear a si mesmo: `422` `block_self`. O bloqueado não é avisado; desbloquear não refaz o seguir.
- **Handle travado na suspensão `posting`.** O handle é conteúdo publicado: conta com suspensão `posting` não o troca (`403` `posting_suspended`), como os campos de texto (nome, título, cidade, sobre, links e habilidades). As opções, o fuso e a capa continuam editáveis.
- **Troca de handle.** Ordem das recusas: formato (`422` `handle_invalid`), reservado (`422` `handle_reserved`), suspensão `posting`, a regra dos 30 dias (`422` `handle_change_too_soon`, com `nextChangeAt`) e a unicidade (`409` `handle_taken`). Enviar o handle atual não é troca: devolve o estado sem gastar a vez. Maiúscula é erro de formato; o `@` inicial é aceito e descartado.
- **Reservados.** Além de `admin`, `equipe`, `suporte` e `todos`: os primeiros segmentos de rota do classroom (`cadastro`, `calendario`, `confirmar`, `conta`, `cursos`, `ebooks`, `forum`, `meus-cursos`, `meus-ebooks`, `pacotes`, `privacidade`, `redefinir`, `termos`, `membros`, `perfil`, `ranking`, `mensagens`, `cases`, `entrar`, `sair`, `inicio`, `progresso`, `anotacoes`, `planos`, `cesta`, `checkout`, `pedidos`, `certificados`, `notificacoes`, `descadastro`, `novidades`, `conquistas`, `medalhas`), os de serviço (`api`, `config`, `healthz`, `img`, `assets`, `mcp`) e os que se confundem com a escola (`moderacao`, `sistema`, `escola`, `usuario-removido`). A lista vive no núcleo (`PROFILE_RESERVED_HANDLES`); rota nova no classroom entra nela. No cadastro, derivado reservado ou em uso recebe sufixo numérico a partir de `-2`; nome que não gera 3 caracteres válidos fica com o provisório.
- **Limites dos campos.** Título e cidade até 200 caracteres; sobre em Markdown saneado ([0027](decisions/0027-markdown-saneado-no-servidor.md)) até 20.000; links `{ label, url }` com rótulo até 60, endereço `https` até 500; habilidades de 1 a 40 caracteres, sem repetição.
- **Contagens e listas.** Seguidores e seguidos não contam conta removida nem com suspensão `full`; as listas também omitem quem bloqueou o observador. Os destaques da semana trazem só alunos visíveis no diretório e com pontos na semana.
- **Atividade.** Publicação oculta pela moderação ou removida não aparece na aba, nem para o próprio dono (ele a vê no fórum).
- **Capa.** Só imagem `profile_cover` enviada pelo próprio usuário: outra finalidade é `422` `image_purpose_mismatch`; inexistente, oculta ou de outro usuário, `404`.
- **Ficha no admin.** `GET /users/{id}/profile` mostra também a conta suspensa e a jornada oculta, com o percentual de completude (o quadro com o próximo passo é só do dono); conta removida responde `404`.

## Interfaces e contratos

- `apps/classroom-api/openapi.yaml`: `GET /members`, `GET /members/{handle}`, `GET /members/{handle}/activity`, `GET /members/{handle}/cases` (entra com os cases), `PUT|DELETE /members/{handle}/follow`, `GET /members/{handle}/followers`, `GET /members/{handle}/following`, `GET|PATCH /me/profile`, `PUT /me/profile/avatar` (já existe), `PUT /me/profile/cover`, `PATCH /me/handle`, `GET|POST /me/blocks`, `DELETE /me/blocks/{userId}`.
- `apps/admin-api/openapi.yaml`: `GET /users/{id}/profile`, leitura do perfil na ficha do usuário; limpeza de campos do perfil pela moderação ([026](026-moderacao-e-denuncias.md)).
- Imagens: foto 512×512 e capa 1600×400, conforme [029](029-imagens.md).

## Dados

| Tabela | Campos principais | Dono (escrita) |
| --- | --- | --- |
| `profiles` | `user_id`, `handle`, `handle_changed_at`, `headline`, `city`, `about_md`, `about_html`, `links` (JSON, até 5), `skills` (texto[], até 10), `avatar_image_id`, `cover_image_id`, `available`, `accepts_dm`, `directory_visible`, `presence_hidden`, `journey_hidden`, `timezone` (nulo = `settings.timezone`), `last_seen_at`, `completeness`, `announcements_seen_at` ([025](025-novidades.md)), `points_total`, `points_total_at`, `points_week`, `points_week_at`, `level_position` (escritos pelo `worker`, ver [020](020-gamificacao.md)) | `classroom-api` |
| `follows` | `follower_id`, `followed_id`, `created_at` | `classroom-api` |
| `user_blocks` | `blocker_id`, `blocked_id`, `created_at` ([021](021-mensagens-diretas.md)) | `classroom-api` |

Retenção: enquanto a conta existir; apagados na exclusão de conta ([030](030-lgpd.md)).

## Critérios de aceite

- [ ] Completude soma 100% com todos os itens e o quadro só aparece para o dono.
- [ ] Handle duplicado ou reservado é recusado; segunda troca em menos de 30 dias é recusada.
- [ ] Diretório filtra por online, disponíveis e equipe, e busca por nome e handle.
- [ ] Usuário com presença oculta não aparece como online para ninguém.
- [ ] Perfil fora do diretório não aparece na listagem, mas abre pelo link.
- [ ] Atividade de um terceiro não revela publicações de categorias que o observador não pode ler.
- [ ] Nenhuma resposta de perfil contém e-mail ou documento.

## Fora de escopo

- Perfis visíveis a visitantes, campos personalizados, verificação de identidade, importação de dados de redes sociais, sugestões de quem seguir.

## Decisões relacionadas

- [0017 — Escopo do MVP](decisions/0017-escopo-do-mvp.md)
- [0007 — Imagens no Postgres](decisions/0007-imagens-no-postgres.md)
- [0032 — Mensagens diretas sobre o SSE existente](decisions/0032-mensagens-diretas-sobre-o-sse-existente.md) (presença sem evento)
