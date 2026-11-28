-- 0024: perfil rico, seguir e bloqueio (spec 019, "Dados" e "Decisões da Fase 6"; spec 021,
-- user_blocks; spec 020, totais de pontos em profiles). Tarefa 901.
-- Donos dos dados: profiles, follows e user_blocks, a classroom-api; points_total, points_week,
-- as duas datas de desempate e level_position, o worker (valores derivados do extrato, spec 020).
--
-- Decisões de esquema que a spec não fixa (forma mais conservadora; relatadas ao arquiteto):
-- - Não existe profiles.display_name: o nome de exibição é users.name (spec 019).
-- - handle: NOT NULL, único (profiles_handle_unique), formato ^[a-z0-9-]{3,30}$ e valor padrão
--   provisório no banco ('membro-' + 12 hexadecimais aleatórios), para nenhuma inserção existente
--   em profiles quebrar. O banco não conhece a lista de reservados nem a regra dos 30 dias: são
--   do núcleo. handle_changed_at nulo = o usuário nunca trocou.
-- - Handle das contas existentes: derivado de users.name (sem acento, minúsculas, o que não é
--   a-z0-9 vira hífen, cortado em 30), da conta mais antiga para a mais nova; na colisão, e
--   quando o derivado é um reservado conhecido aqui, sufixo numérico a partir de -2. Nome que
--   não gera 3 caracteres válidos e conta excluída (deleted_at) ficam com o provisório. A lista
--   de reservados do backfill são os quatro da spec e os primeiros segmentos de rota do
--   classroom de hoje; a lista que vale para trocas é a do núcleo.
-- - Toda conta passa a ter linha em profiles: o up cria as que faltam. O down não as apaga (não
--   há como saber quais nasceram aqui, e a linha sem avatar é inofensiva).
-- - completeness é um cache de 0 a 100 escrito pelo núcleo. O up preenche as linhas existentes
--   com os itens que o banco consegue avaliar (nome 15, foto 15, handle sem sufixo 5); o valor
--   padrão de linha nova é 0, e quem insere grava o valor certo.
-- - Textos opcionais são nulos quando ausentes e não aceitam só espaços; limites largos, de
--   proteção (título 200, cidade 200, sobre 20.000): o limite de produto é o do contrato.
--   about_md e about_html andam juntos.
-- - links é um array JSON de até 5 itens (a forma de cada item é do núcleo); skills é text[] de
--   uma dimensão com até 10 itens. Os dois são NOT NULL com padrão vazio.
-- - timezone: identificador IANA conferido pelo núcleo (a validação não é imutável e não cabe
--   em CHECK); nulo = settings.timezone.
-- - points_total nunca é negativo (spec 020); points_week pode ser (estorno, nesta semana, de
--   ponto ganho em semana anterior). level_position não tem chave estrangeira para levels: a
--   tabela chega na 0025 e é reescrita pelo admin; o worker recalcula a posição.
-- - follows e user_blocks: chave primária composta na ordem (quem age, alvo), CHECK contra o
--   próprio usuário e ON DELETE CASCADE nas duas pontas (dado do próprio usuário, como profiles).
--   "Bloquear desfaz o seguir" é do núcleo, na mesma transação.
-- - Busca sem acento: extensão unaccent e a função search_normalize(text), IMMUTABLE, que fixa
--   o dicionário (unaccent() de um argumento é STABLE e não entra em índice). O código busca com
--   search_normalize(users.name) LIKE '%' || search_normalize($q) || '%' e
--   handle LIKE '%' || $q || '%'. Trocar as regras do unaccent pede REINDEX dos índices que a
--   usam.
-- - Diretório (RNF-01 da 019): a ordenação mistura presença (profiles), pontos (profiles) e nome
--   (users), então nenhum índice a entrega pronta; com 10.000 contas a página é uma junção com
--   ordenação parcial, medida no teste da migration. Os índices cobrem os filtros que cortam a
--   lista (online, disponíveis) e os rankings.

-- migrate:up

CREATE EXTENSION IF NOT EXISTS unaccent;

-- Texto de busca: sem acento e em minúsculas. IMMUTABLE porque o dicionário é fixo.
CREATE FUNCTION search_normalize(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN lower(public.unaccent('public.unaccent'::regdictionary, value));

ALTER TABLE profiles
  -- Valor padrão volátil: cada linha existente e cada inserção sem handle recebe um provisório.
  ADD COLUMN handle text NOT NULL
    DEFAULT ('membro-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
  ADD COLUMN handle_changed_at timestamptz,
  ADD COLUMN headline text,
  ADD COLUMN city text,
  ADD COLUMN about_md text,
  ADD COLUMN about_html text,
  ADD COLUMN links jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN skills text[] NOT NULL DEFAULT '{}',
  ADD COLUMN cover_image_id uuid,
  -- "Disponível para conversar" (RF-07).
  ADD COLUMN available boolean NOT NULL DEFAULT false,
  -- "Aceito mensagens de alunos" (spec 021).
  ADD COLUMN accepts_dm boolean NOT NULL DEFAULT true,
  ADD COLUMN directory_visible boolean NOT NULL DEFAULT true,
  ADD COLUMN presence_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN journey_hidden boolean NOT NULL DEFAULT false,
  -- Identificador IANA; nulo = settings.timezone.
  ADD COLUMN timezone text,
  ADD COLUMN last_seen_at timestamptz,
  ADD COLUMN completeness smallint NOT NULL DEFAULT 0,
  ADD COLUMN points_total integer NOT NULL DEFAULT 0,
  -- Quando o total chegou ao valor atual: desempate do ranking geral (spec 020).
  ADD COLUMN points_total_at timestamptz,
  ADD COLUMN points_week integer NOT NULL DEFAULT 0,
  ADD COLUMN points_week_at timestamptz,
  ADD COLUMN level_position smallint NOT NULL DEFAULT 1,
  ADD CONSTRAINT profiles_handle_unique UNIQUE (handle),
  ADD CONSTRAINT profiles_handle_format CHECK (handle ~ '^[a-z0-9-]{3,30}$'),
  ADD CONSTRAINT profiles_headline_length CHECK (
    btrim(headline) <> '' AND char_length(headline) <= 200
  ),
  ADD CONSTRAINT profiles_city_length CHECK (btrim(city) <> '' AND char_length(city) <= 200),
  ADD CONSTRAINT profiles_about_length CHECK (
    btrim(about_md) <> '' AND char_length(about_md) <= 20000
  ),
  ADD CONSTRAINT profiles_about_html_matches_md CHECK ((about_md IS NULL) = (about_html IS NULL)),
  ADD CONSTRAINT profiles_links_limit CHECK (
    jsonb_typeof(links) = 'array' AND jsonb_array_length(links) <= 5
  ),
  ADD CONSTRAINT profiles_skills_limit CHECK (
    cardinality(skills) <= 10 AND coalesce(array_ndims(skills), 1) = 1
  ),
  ADD CONSTRAINT profiles_timezone_not_empty CHECK (btrim(timezone) <> ''),
  ADD CONSTRAINT profiles_completeness_range CHECK (completeness BETWEEN 0 AND 100),
  ADD CONSTRAINT profiles_points_total_not_negative CHECK (points_total >= 0),
  ADD CONSTRAINT profiles_level_position_positive CHECK (level_position >= 1),
  ADD CONSTRAINT profiles_cover_image_id_fkey FOREIGN KEY (cover_image_id)
    REFERENCES images (id) ON DELETE SET NULL;

-- O backfill não é edição do perfil: updated_at das linhas existentes fica como estava.
ALTER TABLE profiles DISABLE TRIGGER profiles_set_updated_at;

-- Toda conta tem perfil; as linhas novas nascem com o handle provisório.
INSERT INTO profiles (user_id)
SELECT u.id FROM users u
 WHERE NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = u.id);

-- Completude que o banco consegue avaliar (spec 019, "Completude"): nome e foto. O item do
-- handle entra abaixo, para quem ficou com o derivado sem sufixo.
UPDATE profiles
   SET completeness = 15 + CASE WHEN avatar_image_id IS NULL THEN 0 ELSE 15 END;

DO $$
DECLARE
  -- Os quatro da spec 019 e os primeiros segmentos de rota do classroom.
  reserved CONSTANT text[] := ARRAY[
    'admin', 'equipe', 'suporte', 'todos',
    'cadastro', 'calendario', 'confirmar', 'conta', 'cursos', 'ebooks', 'forum',
    'meus-cursos', 'pacotes', 'privacidade', 'redefinir', 'termos',
    'membros', 'perfil', 'ranking', 'mensagens', 'cases', 'entrar', 'sair'
  ];
  account record;
  base text;
  candidate text;
  suffix text;
  n integer;
BEGIN
  FOR account IN
    SELECT u.id, u.name FROM users u WHERE u.deleted_at IS NULL ORDER BY u.created_at, u.id
  LOOP
    base := btrim(regexp_replace(search_normalize(account.name), '[^a-z0-9]+', '-', 'g'), '-');
    base := rtrim(left(base, 30), '-');
    CONTINUE WHEN char_length(base) < 3;
    candidate := base;
    n := 1;
    WHILE candidate = ANY (reserved)
       OR EXISTS (SELECT 1 FROM profiles p WHERE p.handle = candidate AND p.user_id <> account.id)
    LOOP
      n := n + 1;
      suffix := '-' || n;
      candidate := rtrim(left(base, 30 - char_length(suffix)), '-') || suffix;
    END LOOP;
    UPDATE profiles
       SET handle = candidate,
           completeness = completeness + CASE WHEN n = 1 THEN 5 ELSE 0 END
     WHERE user_id = account.id;
  END LOOP;
END;
$$;

ALTER TABLE profiles ENABLE TRIGGER profiles_set_updated_at;

-- Expurgo das imagens órfãs (spec 029): NOT EXISTS (... WHERE cover_image_id = images.id).
CREATE INDEX profiles_cover_image_idx ON profiles (cover_image_id);

-- Busca do diretório e de destinatário por handle: WHERE handle LIKE '%' || $q || '%'.
CREATE INDEX profiles_handle_trgm_idx ON profiles USING gin (handle gin_trgm_ops);

-- Busca por nome sem acento (diretório, destinatário, autor de case):
-- WHERE search_normalize(name) LIKE '%' || search_normalize($q) || '%'.
CREATE INDEX users_name_search_trgm_idx ON users USING gin (search_normalize(name) gin_trgm_ops);

-- Filtro "Online" e "online agora" (spec 019, "Presença"):
-- WHERE directory_visible AND NOT presence_hidden AND last_seen_at > $corte.
CREATE INDEX profiles_online_idx ON profiles (last_seen_at DESC)
  WHERE directory_visible AND NOT presence_hidden;

-- Filtro "Disponíveis" do diretório: WHERE directory_visible AND available
-- ORDER BY points_week DESC, user_id.
CREATE INDEX profiles_available_idx ON profiles (points_week DESC, user_id)
  WHERE directory_visible AND available;

-- Ranking semanal, "Destaques da semana" e a ordem do diretório por pontos (spec 020):
-- ORDER BY points_week DESC, points_week_at ASC, user_id.
CREATE INDEX profiles_ranking_week_idx ON profiles (points_week DESC, points_week_at, user_id);

-- Ranking geral: ORDER BY points_total DESC, points_total_at ASC, user_id.
CREATE INDEX profiles_ranking_total_idx
  ON profiles (points_total DESC, points_total_at, user_id);

CREATE TABLE follows (
  follower_id uuid NOT NULL,
  followed_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- "Sigo X?" e a lista de seguidos: WHERE follower_id = $1 [AND followed_id = $2].
  CONSTRAINT follows_pkey PRIMARY KEY (follower_id, followed_id),
  CONSTRAINT follows_follower_id_fkey FOREIGN KEY (follower_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT follows_followed_id_fkey FOREIGN KEY (followed_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT follows_not_self CHECK (follower_id <> followed_id)
);

-- Seguidos, mais recentes primeiro: WHERE follower_id = $1 ORDER BY created_at DESC, followed_id.
CREATE INDEX follows_follower_created_idx ON follows (follower_id, created_at DESC, followed_id);

-- Seguidores (lista e contagem): WHERE followed_id = $1 ORDER BY created_at DESC, follower_id.
CREATE INDEX follows_followed_created_idx ON follows (followed_id, created_at DESC, follower_id);

CREATE TABLE user_blocks (
  blocker_id uuid NOT NULL,
  blocked_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- "Bloqueei X?" e a lista de bloqueados: WHERE blocker_id = $1 [AND blocked_id = $2].
  CONSTRAINT user_blocks_pkey PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT user_blocks_blocker_id_fkey FOREIGN KEY (blocker_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT user_blocks_blocked_id_fkey FOREIGN KEY (blocked_id)
    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT user_blocks_not_self CHECK (blocker_id <> blocked_id)
);

-- "Quem me bloqueou" (perfil 404, diretório, envio de mensagem): WHERE blocked_id = $1
-- [AND blocker_id = $2].
CREATE INDEX user_blocks_blocked_idx ON user_blocks (blocked_id, blocker_id);

-- migrate:down

DROP TABLE user_blocks;
DROP TABLE follows;

DROP INDEX users_name_search_trgm_idx;
DROP INDEX profiles_ranking_total_idx;
DROP INDEX profiles_ranking_week_idx;
DROP INDEX profiles_available_idx;
DROP INDEX profiles_online_idx;
DROP INDEX profiles_handle_trgm_idx;
DROP INDEX profiles_cover_image_idx;

-- As restrições caem com as colunas. As linhas de profiles criadas pelo up ficam.
ALTER TABLE profiles DISABLE TRIGGER profiles_set_updated_at;
ALTER TABLE profiles
  DROP COLUMN level_position,
  DROP COLUMN points_week_at,
  DROP COLUMN points_week,
  DROP COLUMN points_total_at,
  DROP COLUMN points_total,
  DROP COLUMN completeness,
  DROP COLUMN last_seen_at,
  DROP COLUMN timezone,
  DROP COLUMN journey_hidden,
  DROP COLUMN presence_hidden,
  DROP COLUMN directory_visible,
  DROP COLUMN accepts_dm,
  DROP COLUMN available,
  DROP COLUMN cover_image_id,
  DROP COLUMN skills,
  DROP COLUMN links,
  DROP COLUMN about_html,
  DROP COLUMN about_md,
  DROP COLUMN city,
  DROP COLUMN headline,
  DROP COLUMN handle_changed_at,
  DROP COLUMN handle;
ALTER TABLE profiles ENABLE TRIGGER profiles_set_updated_at;

DROP FUNCTION search_normalize(text);
DROP EXTENSION IF EXISTS unaccent;
