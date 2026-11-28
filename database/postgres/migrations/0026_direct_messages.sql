-- 0026: mensagens diretas (spec 021, "Dados", "Retenção" e "Decisões da Fase 6"; spec 026,
-- alvo `message`). Tarefa 903.
-- Dono dos dados: classroom-api; a admin-api só oculta mensagem (hidden_at, hidden_by).
-- user_blocks já existe (0024). reports e moderation_actions já aceitam o alvo 'message' (0017).
--
-- O corpo da mensagem é conteúdo privado: nunca vai para log, erro, auditoria ou evento.
--
-- Decisões de esquema que a spec não fixa (forma mais conservadora; relatadas ao arquiteto):
-- - Nenhuma chave estrangeira para users tem cascata: na exclusão de conta a mensagem fica para
--   o outro participante (spec 021, "Retenção"), e a linha de users nunca é apagada (spec 030).
--   Apagar um usuário com conversa falha com 23503. Mensagens e participações caem com a
--   conversa (ON DELETE CASCADE a partir de conversations), para o expurgo da Fase 7, quando
--   nenhum dos dois tiver mais conta.
-- - conversations: o par é guardado em ordem (user_a_id < user_b_id, que também impede a
--   conversa consigo mesmo) e é único; quem grava ordena os dois identificadores. started_by é
--   um dos dois. last_message_at é nulo enquanto não há mensagem (POST /conversations cria a
--   conversa antes da primeira) e é atualizado por quem envia, na mesma transação.
-- - conversation_members: uma linha por participante, criada por quem cria a conversa; o banco
--   recusa (23514, conversation_members_user_is_participant) quem não é do par. last_read_at,
--   archived_at e last_notified_at são nulos até acontecerem.
-- - messages: corpo de 1 a 5.000 caracteres, com ao menos um que não seja espaço. Mensagem
--   apagada pelo autor (deleted_at) pode ter o corpo esvaziado: é a única forma de corpo vazio.
--   O remetente tem de ser participante (23514, messages_sender_is_participant). read_at é a
--   leitura pelo outro participante (a conversa é sempre de dois).
-- - Ocultação no molde do fórum depois da 0022: hidden_by só com hidden_at; hidden_at sem
--   hidden_by continua possível, embora mensagem não tenha ocultação automática (spec 026).
-- - Sem updated_at: cada mudança tem coluna própria (read_at, deleted_at, hidden_at).
-- - "Conversa nova" do limite diário (RNF-02) é a que ainda não tinha mensagem do remetente:
--   o índice (conversation_id, sender_id, created_at) responde "já escrevi aqui antes?" e o de
--   (sender_id, created_at) dá as mensagens do dia e do último minuto.

-- migrate:up

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_a_id uuid NOT NULL,
  user_b_id uuid NOT NULL,
  started_by uuid NOT NULL,
  -- Nulo até a primeira mensagem.
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversations_user_a_id_fkey FOREIGN KEY (user_a_id) REFERENCES users (id),
  CONSTRAINT conversations_user_b_id_fkey FOREIGN KEY (user_b_id) REFERENCES users (id),
  CONSTRAINT conversations_started_by_fkey FOREIGN KEY (started_by) REFERENCES users (id),
  -- RF-01: no máximo uma conversa por par. Também atende WHERE user_a_id = $1 AND user_b_id = $2.
  CONSTRAINT conversations_pair_unique UNIQUE (user_a_id, user_b_id),
  CONSTRAINT conversations_pair_ordered CHECK (user_a_id < user_b_id),
  CONSTRAINT conversations_started_by_is_participant CHECK (
    started_by IN (user_a_id, user_b_id)
  ),
  CONSTRAINT conversations_last_message_after_created CHECK (
    last_message_at IS NULL OR last_message_at >= created_at
  )
);

-- Lista de conversas de um participante, mais recentes primeiro. O participante está numa das
-- duas colunas: WHERE user_a_id = $1 ... UNION ALL ... WHERE user_b_id = $1,
-- ORDER BY last_message_at DESC NULLS LAST, id DESC.
CREATE INDEX conversations_user_a_last_message_idx
  ON conversations (user_a_id, last_message_at DESC NULLS LAST, id DESC);
CREATE INDEX conversations_user_b_last_message_idx
  ON conversations (user_b_id, last_message_at DESC NULLS LAST, id DESC);

CREATE TABLE conversation_members (
  conversation_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- Até onde o participante leu. Nulo: nunca abriu.
  last_read_at timestamptz,
  -- Silenciada: sem notificação dm.received; o evento SSE e o contador continuam.
  muted boolean NOT NULL DEFAULT false,
  -- Arquivada só para este participante; mensagem nova anula.
  archived_at timestamptz,
  -- Última notificação dm.received desta conversa (no máximo uma a cada 15 minutos).
  last_notified_at timestamptz,
  CONSTRAINT conversation_members_pkey PRIMARY KEY (conversation_id, user_id),
  CONSTRAINT conversation_members_conversation_id_fkey FOREIGN KEY (conversation_id)
    REFERENCES conversations (id) ON DELETE CASCADE,
  CONSTRAINT conversation_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES users (id)
);

-- Conversas do usuário com o estado dele (arquivada, silenciada, contador de não lidas):
-- WHERE user_id = $1 [AND archived_at IS NULL AND NOT muted].
CREATE INDEX conversation_members_user_idx ON conversation_members (user_id, conversation_id);

-- Só os dois da conversa têm linha em conversation_members.
CREATE FUNCTION conversation_members_guard_participant() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM conversations c
     WHERE c.id = NEW.conversation_id AND NEW.user_id IN (c.user_a_id, c.user_b_id)
  ) THEN
    RAISE EXCEPTION 'conversation_members: o usuário não é participante da conversa'
      USING ERRCODE = '23514',
            CONSTRAINT = 'conversation_members_user_is_participant',
            TABLE = 'conversation_members';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER conversation_members_guard_participant
  BEFORE INSERT OR UPDATE OF conversation_id, user_id ON conversation_members
  FOR EACH ROW EXECUTE FUNCTION conversation_members_guard_participant();

CREATE TABLE messages (
  -- UUID v7: ordenável por tempo, desempata o cursor do histórico.
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  conversation_id uuid NOT NULL,
  sender_id uuid NOT NULL,
  -- Texto simples; escapado na exibição. Nunca vai para log.
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Leitura pelo outro participante.
  read_at timestamptz,
  -- Apagada pelo autor (até 15 minutos, conferido pelo núcleo): vira "mensagem apagada".
  deleted_at timestamptz,
  -- Ocultada pela moderação (spec 026): o destinatário deixa de ver o corpo.
  hidden_at timestamptz,
  hidden_by uuid,
  CONSTRAINT messages_conversation_id_fkey FOREIGN KEY (conversation_id)
    REFERENCES conversations (id) ON DELETE CASCADE,
  CONSTRAINT messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES users (id),
  CONSTRAINT messages_hidden_by_fkey FOREIGN KEY (hidden_by) REFERENCES users (id),
  -- RNF-02: até 5.000 caracteres; vazia só a apagada pelo autor.
  CONSTRAINT messages_body_length CHECK (
    char_length(body) <= 5000
    AND (btrim(body, E' \t\n\r') <> '' OR (deleted_at IS NOT NULL AND body = ''))
  ),
  CONSTRAINT messages_read_after_created CHECK (read_at IS NULL OR read_at >= created_at),
  CONSTRAINT messages_deleted_after_created CHECK (
    deleted_at IS NULL OR deleted_at >= created_at
  ),
  CONSTRAINT messages_hidden_matches_by CHECK (hidden_at IS NOT NULL OR hidden_by IS NULL)
);

-- Histórico por cursor, 50 por página (RNF-03): WHERE conversation_id = $1
-- [AND (created_at, id) < ($2, $3)] ORDER BY created_at DESC, id DESC. Também a prévia da lista
-- e as 10 mensagens antes e depois de uma denúncia.
CREATE INDEX messages_conversation_created_idx
  ON messages (conversation_id, created_at DESC, id DESC);

-- Não lidas por participante (contador da conversa e do menu) e a marcação de leitura:
-- WHERE conversation_id = $1 AND sender_id <> $2 AND read_at IS NULL.
CREATE INDEX messages_unread_idx ON messages (conversation_id, sender_id) WHERE read_at IS NULL;

-- Limite de 30 por minuto e as mensagens do dia do remetente (RNF-02):
-- WHERE sender_id = $1 AND created_at > $2.
CREATE INDEX messages_sender_created_idx ON messages (sender_id, created_at DESC);

-- "Conversa nova" do limite diário: NOT EXISTS (... WHERE conversation_id = $1 AND sender_id = $2
-- AND created_at < $3).
CREATE INDEX messages_conversation_sender_created_idx
  ON messages (conversation_id, sender_id, created_at);

-- Só participante envia mensagem na conversa.
CREATE FUNCTION messages_guard_sender() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM conversations c
     WHERE c.id = NEW.conversation_id AND NEW.sender_id IN (c.user_a_id, c.user_b_id)
  ) THEN
    RAISE EXCEPTION 'messages: o remetente não é participante da conversa'
      USING ERRCODE = '23514',
            CONSTRAINT = 'messages_sender_is_participant',
            TABLE = 'messages';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER messages_guard_sender
  BEFORE INSERT OR UPDATE OF conversation_id, sender_id ON messages
  FOR EACH ROW EXECUTE FUNCTION messages_guard_sender();

-- migrate:down

DROP TABLE messages;
DROP FUNCTION messages_guard_sender();
DROP TABLE conversation_members;
DROP FUNCTION conversation_members_guard_participant();
DROP TABLE conversations;
