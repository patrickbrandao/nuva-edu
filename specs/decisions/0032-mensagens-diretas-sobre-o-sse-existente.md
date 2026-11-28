# 0032 — Mensagens diretas sobre o SSE existente, presença sem evento

Status: aceita (complementa a [0008](0008-fila-e-sse-no-postgres.md) e a [0028](0028-sse-tambem-na-admin-api.md))
Data: 2026-11-28

## Contexto

A Fase 6 entrega as mensagens diretas ([021](../021-mensagens-diretas.md)), com o requisito de a mensagem chegar ao destinatário conectado em até 2 segundos (p95), e a presença do perfil e do diretório ([019](../019-perfil-e-diretorio.md)), com atraso máximo de 2 minutos. A [0008](0008-fila-e-sse-no-postgres.md) já decidiu Server-Sent Events com `LISTEN/NOTIFY` no PostgreSQL, e a Fase 4 construiu sobre ela o canal `nuva_user_events`, a sequência `user_event_id_seq`, `publishUserEvent`, o hub de conexões por usuário em `packages/api-kit`, o reenvio por `Last-Event-ID` e a recuperação por recarga. Os eventos `dm.message.created`, `dm.message.read` e `dm.message.deleted` já estão declarados no núcleo e no contrato desde então, sem emissor.

Faltava decidir três pontos: se as mensagens usam essa base ou um caminho próprio; como decidir que o destinatário está "desconectado" para gerar a notificação `dm.received`; e o que fazer com o evento `presence`, que a spec 004 e o contrato da `classroom-api` descrevem ("mudança de presença de alguém numa conversa aberta") e que nunca teve emissor.

## Decisão

- **As mensagens diretas usam a base de SSE que existe, sem nada novo.** O envio grava a mensagem e chama `publishUserEvent` na mesma transação, para o destinatário e para o próprio remetente (as outras abas dele). Ler e apagar publicam `dm.message.read` e `dm.message.deleted` do mesmo jeito. Não há canal, sequência, tabela de eventos, serviço nem conexão próprios das mensagens, e não há WebSocket.
- **O evento leva só identificadores** (`conversationId`, `messageId`). O corpo da mensagem nunca passa pelo `NOTIFY` nem pelo log; o cliente busca a mensagem pela rota normal, que confere se ele participa da conversa.
- **A fonte da verdade é o banco.** Evento perdido (processo reiniciado, reenvio esgotado, aba em segundo plano) é recuperado pela regra que os sites já seguem: ao abrir ou reabrir o stream, a tela recarrega a lista de conversas, o contador e a conversa aberta.
- **"Desconectado" é a regra de presença, lida do banco.** O núcleo decide a notificação `dm.received` por `profiles.last_seen_at` do destinatário (mais de 2 minutos = desconectado), e não pelo hub de conexões, que vive na memória de cada processo de API e o núcleo não enxerga. O limite de uma notificação por conversa a cada 15 minutos é guardado em `conversation_members.last_notified_at`.
- **Presença não tem evento.** `last_seen_at` é gravado pela `classroom-api`, no máximo uma vez por minuto por usuário, a partir da conexão SSE aberta (a cada 60 s e no fechamento) e de qualquer requisição autenticada. Diretório, perfil e conversa leem a presença na resposta da API, e a tela a renova a cada 60 s. O evento `presence` sai da spec 004 e do contrato da `classroom-api` (esquemas `StreamEventPresence` e `StreamPresenceData`), na janela de contrato das mensagens.
- **A `admin-api` não entrega eventos `dm.*`.** Ela continua restrita a `notification.created` ([0028](0028-sse-tambem-na-admin-api.md)); a equipe conversa pelo classroom.

## Alternativas consideradas

- **WebSocket para as mensagens.** Entrega nos dois sentidos numa conexão, mas o envio já é um `POST` com CSRF, limite de taxa e validação de contrato; trocaria uma base testada por outra, com proxy, autenticação e reconexão próprios. A 021 já o deixa fora de escopo.
- **Tabela de eventos de mensagem com leitura periódica.** Dispensa o `NOTIFY`, mas não cumpre os 2 segundos sem uma leitura por segundo por aba aberta.
- **Decidir "desconectado" pelo hub de conexões da API.** É mais preciso por alguns segundos, mas o hub é estado de um processo: o núcleo não o alcança, o worker não o vê, e com mais de uma réplica da API a resposta seria errada. `last_seen_at` é gravado pela mesma conexão e serve a todos.
- **Emitir `presence` para os participantes de conversas abertas.** Exige o servidor saber qual conversa cada aba tem aberta (estado novo por conexão) e publicar a cada entrada e saída de cada usuário, para um ganho de segundos num indicador que a spec aceita com 2 minutos de atraso.

## Consequências

- O núcleo de mensagens (tarefa 913) publica os três eventos na transação da escrita; a `classroom-api` (942) não muda o hub nem o stream, só passa a registrar `last_seen_at` (922, com o perfil).
- A janela 940 retira `StreamEventPresence` do contrato; o cliente gerado e o site perdem o tipo, que não tinha uso.
- Uma mensagem para alguém com a aba aberta há menos de 2 minutos, mas já sem conexão, não gera `dm.received` de imediato: a notificação sai na mensagem seguinte depois desse intervalo. O contador de não lidas cobre o caso quando a pessoa volta.
- O volume de `NOTIFY` cresce com as mensagens (dois eventos por envio). Fica dentro do limite por remetente (30 por minuto) e do que a [0008](0008-fila-e-sse-no-postgres.md) aceitou para uma instalação de uma escola; o teste de carga da Fase 7 mede.
