-- 0023: chaves MCP (spec 027, "Chaves" e "Dados"; ADR 0031) e a chave estrangeira de
-- audit_log.mcp_key_id (spec 028, "Dados"; tarefa 801).
-- Dono dos dados: admin-api. O worker só expurga (spec 033, "Retenção").
--
-- A tabela guarda só o hash da chave (RF-04): nenhuma coluna recebe o valor completo. O
-- key_prefix (8 caracteres) fica em claro para identificar a chave na interface e nos logs.
--
-- Decisões de esquema que a spec não fixa (forma mais conservadora; relatadas ao arquiteto):
-- - key_hash é text com o SHA-256 em hexadecimal minúsculo (64 caracteres), não bytea: o código
--   compara e grava a saída de `digest('hex')` sem conversão, e o CHECK de formato impede que
--   maiúsculas criem dois hashes para a mesma chave. A unicidade é restrição com nome
--   (mcp_keys_key_hash_unique), que também é o índice da autenticação (WHERE key_hash = $1).
-- - key_prefix aceita só base62, o alfabeto da chave (spec 027, "Chaves"). Não é único: duas
--   chaves podem começar igual, e quem identifica é o id.
-- - name: 1 a 60 caracteres e sem espaço nas pontas. O código apara antes de gravar; o CHECK
--   garante que o limite da spec ("sem contar espaços nas pontas") é o do valor guardado.
-- - user_id e revoked_by têm chave estrangeira para users sem ação na exclusão: a linha de
--   users nunca é apagada (spec 030). revoked_by não tem índice pelo mesmo motivo (como na 0012).
-- - revoked_by só com revoked_at (tarefa 801). O inverso não é exigido: revoked_at sem
--   revoked_by fica possível para uma revogação sem pessoa por trás.
-- - last_used_ip só com last_used_at; expires_at e revoked_at não antecedem created_at
--   (a spec exige expiresAt no futuro na emissão). O estado (active, expired, revoked) não é
--   coluna: depende da hora, e o código o calcula de revoked_at e expires_at.
-- - Sem updated_at nem version: a spec não os lista e a linha só muda na revogação e no
--   último uso, que têm coluna própria.
-- - A FK de audit_log é ON DELETE NO ACTION. audit_log é imutável por gatilho (0006): SET NULL
--   exigiria UPDATE de mcp_key_id, que audit_log_guard_update recusa, e CASCADE exigiria DELETE.
--   Com NO ACTION a exclusão da chave citada falha com 23503 (audit_log_mcp_key_id_fkey) e nada
--   toca audit_log; o expurgo da chave só passa depois que audit_log_purge apagou os registros
--   (spec 027, "Retenção"). A conferência usa o índice audit_log_mcp_key_created_idx (0006).
-- - ADD CONSTRAINT valida as linhas existentes com uma leitura: não dispara os gatilhos de
--   audit_log. Linha antiga com mcp_key_id preenchido (não deve haver: nada emitia chave antes
--   desta migration) faz o up falhar inteiro com 23503, em vez de entrar como NOT VALID.
-- - O down recusa enquanto algum registro de audit_log citar uma chave: apagar mcp_keys
--   deixaria a auditoria imutável apontando para chave inexistente, e o up seguinte não
--   passaria mais. Sem citação, o down devolve o banco à 0022.

-- migrate:up

CREATE TABLE mcp_keys (
  -- UUID v7: ordenável por tempo.
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  -- Emissor: a chave age com o papel atual dele (RF-06).
  user_id uuid NOT NULL,
  name text NOT NULL,
  -- Os 8 primeiros caracteres depois de `nuva_mcp_`, em claro.
  key_prefix text NOT NULL,
  -- SHA-256 do valor completo, em hexadecimal minúsculo. O valor nunca é guardado.
  key_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Nulo: sem validade.
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  last_used_at timestamptz,
  last_used_ip inet,
  CONSTRAINT mcp_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT mcp_keys_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES users (id),
  CONSTRAINT mcp_keys_key_hash_unique UNIQUE (key_hash),
  CONSTRAINT mcp_keys_name_length CHECK (
    char_length(name) BETWEEN 1 AND 60 AND name = btrim(name)
  ),
  CONSTRAINT mcp_keys_key_prefix_format CHECK (key_prefix ~ '^[0-9A-Za-z]{8}$'),
  CONSTRAINT mcp_keys_key_hash_format CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mcp_keys_expires_after_created CHECK (expires_at IS NULL OR expires_at > created_at),
  CONSTRAINT mcp_keys_revoked_after_created CHECK (
    revoked_at IS NULL OR revoked_at >= created_at
  ),
  CONSTRAINT mcp_keys_revoked_by_matches_revoked_at CHECK (
    revoked_by IS NULL OR revoked_at IS NOT NULL
  ),
  CONSTRAINT mcp_keys_last_used_ip_matches_last_used_at CHECK (
    last_used_ip IS NULL OR last_used_at IS NOT NULL
  )
);

-- Listagem das chaves de um usuário, mais novas primeiro (spec 027, "Chaves"):
-- WHERE user_id = $1 ORDER BY created_at DESC, id DESC.
CREATE INDEX mcp_keys_user_created_idx ON mcp_keys (user_id, created_at DESC, id DESC);

-- Contagem das ativas no limite do RNF-02 e revogação em lote no rebaixamento do emissor:
-- WHERE user_id = $1 AND revoked_at IS NULL [AND (expires_at IS NULL OR expires_at > now())].
-- A validade depende da hora e não cabe no predicado; expires_at vai na chave do índice.
CREATE INDEX mcp_keys_user_active_idx ON mcp_keys (user_id, expires_at)
  WHERE revoked_at IS NULL;

-- Expurgo das revogadas há mais que o prazo (spec 033): WHERE revoked_at < $corte.
CREATE INDEX mcp_keys_revoked_at_idx ON mcp_keys (revoked_at) WHERE revoked_at IS NOT NULL;

-- Expurgo das expiradas há mais que o prazo (spec 033): WHERE expires_at < $corte.
CREATE INDEX mcp_keys_expires_at_idx ON mcp_keys (expires_at) WHERE expires_at IS NOT NULL;

-- Chave usada no registro de auditoria (spec 028): sem ação na exclusão, porque audit_log não
-- aceita UPDATE nem DELETE vindos de uma cascata.
ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_mcp_key_id_fkey FOREIGN KEY (mcp_key_id)
    REFERENCES mcp_keys (id) ON DELETE NO ACTION;

-- migrate:down

-- Com registro de auditoria citando uma chave, apagar mcp_keys deixaria audit_log (imutável)
-- com referência sem dono e impediria o up seguinte: o down para aqui, sem alterar nada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE mcp_key_id IS NOT NULL) THEN
    RAISE EXCEPTION 'mcp_keys: há registros de auditoria citando chaves MCP; o down da 0023 apagaria as chaves citadas'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

ALTER TABLE audit_log DROP CONSTRAINT audit_log_mcp_key_id_fkey;
-- Índices e restrições caem com a tabela.
DROP TABLE mcp_keys;
