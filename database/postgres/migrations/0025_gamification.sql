-- 0025: gamificação (spec 020, "Dados" e "Decisões da Fase 6"). Tarefa 902.
-- Donos dos dados: points_ledger, o worker (ajustes manuais pela admin-api); levels e badges, a
-- admin-api; user_badges, o worker (automáticas), a admin-api (manuais) e a classroom-api
-- (featured). Os totais ficam em profiles (0024) e são derivados do extrato.
--
-- A tabela de pontos por ação não é semeada: a de fábrica vive no núcleo, e settings
-- (gamification.actions) guarda só o que o admin alterar.
--
-- Decisões de esquema que a spec não fixa (forma mais conservadora; relatadas ao arquiteto):
-- - points_ledger é imutável por gatilhos, no molde de audit_log (0006): UPDATE e TRUNCATE
--   nunca; DELETE só pela exclusão da conta. Erro P0001 'points_ledger é imutável'. A exclusão
--   da conta tem dois caminhos: a cascata de users (a FK é ON DELETE CASCADE, como pede a
--   tarefa; o gatilho a reconhece por pg_trigger_depth() > 1) e a função
--   points_ledger_purge_user(uuid), para a account.anonymize da Fase 7, que não apaga a linha
--   de users (spec 030). Correção de pontos é sempre lançamento novo (estorno ou ajuste).
-- - action tem só formato (minúsculas com ponto): a lista fechada é do núcleo, e ação nova não
--   pede migration. points é diferente de zero (o estorno é o mesmo valor com sinal trocado).
-- - ref_type e ref_id são text, sem chave estrangeira, e andam juntos; nulos no ajuste manual.
--   ref_id é text porque o payload da fila o leva assim e o objeto pode sair do banco.
-- - created_by só no ajuste manual, e nele é obrigatório, com a justificativa em note (5 a 500
--   caracteres, spec 020). Lançamento automático tem created_by nulo; note é opcional nele.
-- - created_at é a data do fato (o worker grava o occurredAt da tarefa): é ela que decide o dia
--   e a semana dos limites e a ordem do extrato.
-- - levels: position de 1 a 20 e min_points únicos; o nível 1 é o de 0 ponto, e só ele. A
--   sequência (posições contíguas a partir de 1, mínimos crescentes) é conferida por gatilho de
--   restrição adiado para o fim da transação, para o admin salvar a tabela inteira de uma vez
--   (apagar e inserir, ou atualizar linha a linha) sem estado intermediário recusado. Erro
--   23514 com a restrição levels_sequence_valid. Tabela vazia é aceita pelo banco.
-- - badges: icon e color têm só formato (nome em kebab-case); as listas fechadas são do núcleo.
--   rule_params é um objeto JSON cuja forma mínima por rule_type o banco confere:
--   points {"points": n}; action_count {"action": "...", "count": n}; streak {"days": n};
--   course_completed {} (qualquer curso) ou {"courseId": "<uuid>"}; manual {}.
-- - Medalha com concessões não é apagada (user_badges.badge_id sem cascata): desativa-se.
-- - user_badges: chave primária (user_id, badge_id), que é "uma por usuário e medalha". O limite
--   de 3 em destaque é do núcleo. awarded_by e created_by sem cascata e sem índice: a linha de
--   users nunca é apagada (spec 030).

-- migrate:up

CREATE TABLE points_ledger (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL,
  action text NOT NULL,
  -- Positivo no lançamento, negativo no estorno; o ajuste manual tem qualquer sinal.
  points integer NOT NULL,
  ref_type text,
  ref_id text,
  -- RNF-03: action + objeto + usuário (+ data, nas ações com limite diário); ':reverse' no estorno.
  idempotency_key text NOT NULL,
  note text,
  -- Quem fez o ajuste manual. Nulo: lançamento automático do worker.
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT points_ledger_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT points_ledger_created_by_fkey FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT points_ledger_idempotency_key_unique UNIQUE (idempotency_key),
  CONSTRAINT points_ledger_idempotency_key_not_empty CHECK (btrim(idempotency_key) <> ''),
  CONSTRAINT points_ledger_action_format CHECK (action ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
  CONSTRAINT points_ledger_points_not_zero CHECK (points <> 0),
  CONSTRAINT points_ledger_ref_pair CHECK (
    (ref_type IS NULL) = (ref_id IS NULL)
    AND btrim(ref_type) <> ''
    AND btrim(ref_id) <> ''
  ),
  CONSTRAINT points_ledger_note_length CHECK (btrim(note) <> '' AND char_length(note) <= 500),
  CONSTRAINT points_ledger_manual_matches_created_by CHECK (
    (action = 'manual.adjust') = (created_by IS NOT NULL)
    AND (action <> 'manual.adjust' OR coalesce(char_length(btrim(note)), 0) >= 5)
  )
);

-- Extrato do aluno, mais recentes primeiro (cursor): WHERE user_id = $1
-- ORDER BY created_at DESC, id DESC.
CREATE INDEX points_ledger_user_created_idx ON points_ledger (user_id, created_at DESC, id DESC);

-- Limites por dia e por semana, contagem de ações das medalhas e a soma do extrato:
-- WHERE user_id = $1 AND action = $2 [AND created_at >= $3 AND created_at < $4].
CREATE INDEX points_ledger_user_action_created_idx
  ON points_ledger (user_id, action, created_at);

CREATE FUNCTION points_ledger_guard_update() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'points_ledger é imutável' USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER points_ledger_guard_update BEFORE UPDATE ON points_ledger
  FOR EACH ROW EXECUTE FUNCTION points_ledger_guard_update();

-- DELETE só na exclusão da conta: pela cascata de users (o gatilho da chave estrangeira é o
-- nível 1, este é o 2) ou dentro de points_ledger_purge_user (marca da transação).
CREATE FUNCTION points_ledger_guard_delete() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR current_setting('nuva.points_ledger_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'points_ledger é imutável' USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER points_ledger_guard_delete BEFORE DELETE ON points_ledger
  FOR EACH ROW EXECUTE FUNCTION points_ledger_guard_delete();

CREATE FUNCTION points_ledger_guard_truncate() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'points_ledger é imutável' USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER points_ledger_guard_truncate BEFORE TRUNCATE ON points_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION points_ledger_guard_truncate();

-- Exclusão de conta (spec 030, Fase 7): SELECT points_ledger_purge_user($1). Apaga o extrato do
-- usuário e devolve quantos lançamentos saíram. Os totais em profiles são de quem chama.
CREATE FUNCTION points_ledger_purge_user(target_user_id uuid) RETURNS bigint
  LANGUAGE plpgsql
AS $$
DECLARE
  total bigint;
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'points_ledger_purge_user: usuário obrigatório' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('nuva.points_ledger_purge', 'on', true);
  DELETE FROM points_ledger WHERE user_id = target_user_id;
  GET DIAGNOSTICS total = ROW_COUNT;
  PERFORM set_config('nuva.points_ledger_purge', 'off', true);
  RETURN total;
END;
$$;

CREATE TABLE levels (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  position smallint NOT NULL,
  name text NOT NULL,
  min_points integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT levels_position_unique UNIQUE (position),
  CONSTRAINT levels_min_points_unique UNIQUE (min_points),
  -- Até 20 níveis (spec 020).
  CONSTRAINT levels_position_range CHECK (position BETWEEN 1 AND 20),
  CONSTRAINT levels_name_length CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  CONSTRAINT levels_min_points_not_negative CHECK (min_points >= 0),
  -- O primeiro nível é o de 0 ponto, e só ele.
  CONSTRAINT levels_first_is_zero CHECK ((position = 1) = (min_points = 0))
);

CREATE TRIGGER levels_set_updated_at BEFORE UPDATE ON levels
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Sequência da tabela inteira, conferida no fim da transação: posições contíguas a partir de 1
-- e mínimos crescentes com a posição.
CREATE FUNCTION levels_check_sequence() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT position,
               row_number() OVER (ORDER BY position) AS expected,
               min_points,
               lag(min_points) OVER (ORDER BY position) AS previous
          FROM levels
      ) AS ordered
     WHERE position <> expected OR min_points <= previous
  ) THEN
    RAISE EXCEPTION 'levels: posições contíguas a partir de 1 e mínimos crescentes'
      USING ERRCODE = '23514', CONSTRAINT = 'levels_sequence_valid', TABLE = 'levels';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER levels_check_sequence
  AFTER INSERT OR UPDATE OR DELETE ON levels
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION levels_check_sequence();

CREATE TABLE badges (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- Nome do ícone e da cor, das listas fechadas do núcleo (spec 020, "Decisões da Fase 6").
  icon text NOT NULL,
  color text NOT NULL,
  rule_type text NOT NULL,
  rule_params jsonb NOT NULL DEFAULT '{}',
  -- Desativada não é mais concedida; as já concedidas ficam.
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT badges_name_length CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  CONSTRAINT badges_description_length CHECK (char_length(description) <= 500),
  CONSTRAINT badges_icon_format CHECK (icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT badges_color_format CHECK (color ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT badges_rule_type_valid CHECK (
    rule_type IN ('manual', 'points', 'course_completed', 'action_count', 'streak')
  ),
  CONSTRAINT badges_rule_params_matches_type CHECK (
    jsonb_typeof(rule_params) = 'object'
    AND CASE rule_type
      WHEN 'points' THEN coalesce(jsonb_typeof(rule_params -> 'points'), '') = 'number'
      WHEN 'action_count' THEN
        coalesce(jsonb_typeof(rule_params -> 'action'), '') = 'string'
        AND coalesce(jsonb_typeof(rule_params -> 'count'), '') = 'number'
      WHEN 'streak' THEN coalesce(jsonb_typeof(rule_params -> 'days'), '') = 'number'
      WHEN 'course_completed' THEN
        coalesce(jsonb_typeof(rule_params -> 'courseId'), 'string') = 'string'
      ELSE true
    END
  )
);

CREATE TRIGGER badges_set_updated_at BEFORE UPDATE ON badges
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Avaliação das medalhas automáticas no worker: WHERE active AND rule_type = $1.
CREATE INDEX badges_active_rule_type_idx ON badges (rule_type) WHERE active;

CREATE TABLE user_badges (
  user_id uuid NOT NULL,
  badge_id uuid NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  -- Quem concedeu a manual. Nulo: concessão automática.
  awarded_by uuid,
  note text,
  -- Aparece ao lado do nome (até 3 por usuário, conferido pelo núcleo).
  featured boolean NOT NULL DEFAULT false,
  -- Uma por usuário e medalha; também é a lista de medalhas do usuário.
  CONSTRAINT user_badges_pkey PRIMARY KEY (user_id, badge_id),
  CONSTRAINT user_badges_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT user_badges_badge_id_fkey FOREIGN KEY (badge_id) REFERENCES badges (id),
  CONSTRAINT user_badges_awarded_by_fkey FOREIGN KEY (awarded_by) REFERENCES users (id),
  CONSTRAINT user_badges_note_length CHECK (btrim(note) <> '' AND char_length(note) <= 500)
);

-- Quem tem a medalha (tela do admin) e a conferência da FK ao apagar a medalha:
-- WHERE badge_id = $1 ORDER BY awarded_at DESC.
CREATE INDEX user_badges_badge_awarded_idx ON user_badges (badge_id, awarded_at DESC);

-- Medalhas em destaque ao lado do nome (fórum, perfil): WHERE user_id = ANY($1) AND featured.
CREATE INDEX user_badges_featured_idx ON user_badges (user_id) WHERE featured;

-- Tabela padrão de níveis (spec 020).
INSERT INTO levels (position, name, min_points) VALUES
  (1, 'Semente', 0),
  (2, 'Broto', 100),
  (3, 'Raiz', 300),
  (4, 'Tronco', 700),
  (5, 'Copa', 1500),
  (6, 'Floresta', 3000),
  (7, 'Farol', 6000);

-- Medalhas de fábrica (spec 020, tabela "Medalhas"). Ícones e cores das listas do núcleo.
INSERT INTO badges (name, description, icon, color, rule_type, rule_params) VALUES
  ('Destaque da equipe', 'Reconhecimento dado pela equipe da escola.',
   'star', 'accent', 'manual', '{}'),
  ('Mil pontos', 'Chegou a 1.000 pontos.',
   'trophy', 'blue', 'points', '{"points": 1000}'),
  ('Primeiro curso concluído', 'Concluiu um curso pela primeira vez.',
   'graduation-cap', 'green', 'course_completed', '{}'),
  ('Solucionador', 'Teve 10 respostas marcadas como solução no fórum.',
   'lightbulb', 'mint', 'action_count', '{"action": "forum.solution.accepted", "count": 10}'),
  ('Autor de case', 'Publicou um case.',
   'briefcase', 'blue', 'action_count', '{"action": "case.published", "count": 1}'),
  ('Sete dias seguidos', 'Estudou por 7 dias consecutivos.',
   'flame', 'red', 'streak', '{"days": 7}');

-- migrate:down

DROP TABLE user_badges;
DROP TABLE badges;
DROP TABLE levels;
DROP FUNCTION levels_check_sequence();
DROP TABLE points_ledger;
DROP FUNCTION points_ledger_purge_user(uuid);
DROP FUNCTION points_ledger_guard_truncate();
DROP FUNCTION points_ledger_guard_delete();
DROP FUNCTION points_ledger_guard_update();
