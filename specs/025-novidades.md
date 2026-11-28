# 025 — Novidades da escola

Status: aprovada
Depende de: 000, 001, 003, 004, 008, 010, 024

## Contexto

A equipe precisa de um lugar para anunciar cursos novos, mudanças e avisos gerais, sem depender do fórum. "Novidades" é um mural de mão única: a equipe publica, o aluno lê, e um contador mostra o que ele ainda não viu.

## Requisitos

- RF-01: `manager` e `admin` criam, editam, agendam, publicam, fixam e arquivam novidades; `instructor` cria, edita, agenda, publica e arquiva novidades restritas aos próprios cursos, sem fixar.
- RF-02: Cada novidade tem título, corpo em Markdown saneado, imagem de capa opcional, público e link de destino opcional.
- RF-03: O aluno vê a lista das novidades do seu público, da mais recente para a mais antiga, com as fixadas no topo.
- RF-04: O menu mostra o contador de novidades não lidas; abrir a lista marca todas as visíveis como lidas.
- RF-05: Publicar pode, à escolha de quem publica, gerar a notificação `announcement.published` ([024](024-notificacoes-e-email.md)).
- RNF-01: Lista (20 itens) e contador com p95 abaixo de 300 ms.
- RNF-02: Título com 5 a 150 caracteres; corpo com até 20.000 caracteres; no máximo 3 novidades fixadas ao mesmo tempo.

## Comportamento

### Público

| `audience` | Quem vê |
| --- | --- |
| `all` | Qualquer cadastrado |
| `active` | Quem tem ao menos um direito ativo a produto não `open` |
| `product` | Quem tem direito ativo a algum dos produtos listados ([010](010-direitos-de-acesso.md)) |

A equipe vê todas. Novidades não são visíveis a visitantes sem login.

### Estados

- `draft` → `scheduled` (com `publish_at` no futuro) → `published` → `archived`.
- Toda novidade nasce `draft`. Publicar é uma ação própria: sem data, ou com data já passada, publica na hora; com data futura, agenda (`scheduled`). Publicar de novo uma agendada troca o horário; publicar uma já publicada não muda nada.
- Cancelar o agendamento devolve a novidade a `draft`. Só vale para a agendada; em rascunho não muda nada.
- Só a publicada é arquivada. `archived` é final: a arquivada não é editada nem republicada, só apagada. Arquivar solta a fixação.
- Apagar vale em qualquer estado e retira a publicação agendada da fila.
- A publicação agendada é feita pela tarefa `announcement.publish` do worker ([005](005-worker-e-fila.md)) no horário marcado, com atraso máximo de 1 minuto.
- Editar uma novidade publicada não a torna "não lida" de novo, salvo se quem edita marcar "avisar novamente": aí o `published_at` vai para agora, o contador de quem a vê sobe de novo e, se a novidade avisa por notificação, o aviso é reenviado. "Avisar novamente" só vale para novidade publicada.
- Arquivar remove da lista do aluno sem apagar.
- Só `manager` e `admin` fixam. O `instructor` só alcança a novidade de público `product` cujos produtos são todos cursos dele: as demais respondem como inexistentes, e ele não pode levar uma novidade para fora desse público.

### Não lidas

- O contador é o número de novidades publicadas, visíveis ao usuário, com `published_at` posterior a `announcements_seen_at` do usuário (ou à data de cadastro, a que for mais recente).
- Abrir a lista atualiza `announcements_seen_at` para agora. Não há controle de leitura por item.
- O contador é atualizado por SSE quando sai uma novidade nova para o público do usuário.

### Conteúdo

- Markdown saneado com as mesmas regras de [017](017-forum.md). No corpo, imagem só externa `https` ([0027](decisions/0027-markdown-saneado-no-servidor.md)).
- Capa conforme [029](029-imagens.md): imagem de finalidade `content_image` (variante 1600, proporção original), enviada antes pelo site admin e exibida recortada em 1,91:1 (1200×630) pelos sites.
- Link de destino: rota interna (começa com `/`; curso, evento, plano) ou URL `https` externa, com até 2.000 caracteres, exibido como botão. O texto do botão é opcional, tem até 100 caracteres e exige o link.
- Sem comentários nem reações.

### Casos de erro

| Situação | Resposta |
| --- | --- |
| Novidade inexistente, fora do alcance do instrutor ou, no classroom, não publicada ou fora do público | 404 |
| Instrutor publica fora dos próprios cursos, ou fixa | 403 `permission_denied` |
| Editar ou publicar novidade arquivada | 409 `announcement_archived` |
| Arquivar rascunho ou agendada | 409 `announcement_not_published` |
| Editar com "avisar novamente" novidade que não está publicada | 422 `announcement_not_published` |
| Cancelar o agendamento de novidade publicada ou arquivada | 409 `announcement_not_scheduled` |
| Quarta novidade fixada | 422 `announcement_pinned_limit` |
| Título fora de 5 a 150 caracteres | 422 `announcement_title_invalid` |
| Corpo em branco depois de saneado | 422 `markdown_invalid` |
| Link que não é rota interna nem URL `https`, ou texto do botão sem link | 422 `announcement_link_invalid` |
| Produto do público inexistente | 422 `announcement_products_invalid` |
| Capa que não é imagem `content_image` | 422 `cover_image_invalid` |

## Interfaces e contratos

- `apps/classroom-api/openapi.yaml`: `GET /announcements`, `GET /announcements/{id}`, `GET /announcements/unread-count`, `POST /announcements/seen`. `/announcements/unread-count` e `/announcements/seen` são caminhos fixos, antes de `/announcements/{id}`. `GET /announcements` não marca nada como lido: a tela chama `POST /announcements/seen` ao abrir o mural.
- `apps/admin-api/openapi.yaml`: `GET|POST /announcements`, `GET|PATCH|DELETE /announcements/{id}`, `POST /announcements/{id}/publish` (corpo opcional `{ publishAt }`), `POST /announcements/{id}/unschedule`, `POST /announcements/{id}/archive`. O `PATCH` aceita `notifyAgain`. A capa é enviada antes por `POST /images` com a finalidade `content_image`.
- Evento SSE `announcement.published` ([004](004-classroom-api.md)).

## Dados

| Tabela | Campos principais | Dono (escrita) |
| --- | --- | --- |
| `announcements` | `title`, `body_md`, `body_html`, `cover_image_id`, `audience`, `link_url`, `link_label`, `status`, `pinned`, `publish_at`, `published_at`, `archived_at`, `notify`, `author_id` | `admin-api`; `worker` na publicação agendada |
| `announcement_products` | `announcement_id`, `product_type`, `product_id` | `admin-api` |
| `profiles.announcements_seen_at` | data da última abertura do mural | `classroom-api` |

Retenção: permanente até a equipe apagar.

## Critérios de aceite

- [ ] Novidade `product` aparece só para quem tem o produto e para a equipe.
- [ ] O contador sobe ao publicar e zera ao abrir a lista.
- [ ] Novidade agendada é publicada no horário, com no máximo 1 minuto de atraso.
- [ ] A quarta novidade fixada é recusada.
- [ ] Usuário recém-cadastrado não vê como "não lidas" as novidades anteriores ao cadastro.
- [ ] Instrutor só consegue publicar para os próprios cursos.

## Fora de escopo

- Comentários e reações, envio em massa por e-mail como campanha, segmentação além dos três públicos, histórico de versões.

## Decisões relacionadas

- [0017 — Escopo do MVP](decisions/0017-escopo-do-mvp.md)
- [0001 — Decisões iniciais](decisions/0001-decisoes-iniciais.md) (F1-15)
