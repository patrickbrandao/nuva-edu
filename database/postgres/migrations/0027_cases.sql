-- 0027: cases (spec 022, "Dados", "Campos" e "Decisões da Fase 6"; spec 029, finalidade
-- `case_image`; spec 026, alvos `case` e `case_comment`; spec 033, retenção de `case_views`).
-- Tarefa 904.
-- Dono dos dados: classroom-api; a admin-api marca destaque, oculta e reexibe (cases e
-- comentários) e gere categorias e ferramentas; o worker expurga case_views.
-- reports e moderation_actions já aceitam os alvos 'case' e 'case_comment' (0017): nada muda
-- neles. A tabela reactions NÃO ganha o alvo 'case' (spec 020, "Decisões da Fase 6": case tem só
-- a curtida, em case_likes); o comentário da 0017 que prometia esse alvo para a Fase 6 ficou
-- superado por essa decisão.
--
-- Decisões de esquema que a spec não fixa (forma mais conservadora; relatadas ao arquiteto):
-- - Rascunho pode estar incompleto: title, summary, body_md e body_html nascem vazios e stage
--   nulo. Fora de 'draft' o banco exige o que não depende de outra tabela: título de 5 a 120
--   caracteres, estágio, slug, published_at e o consentimento (consent_at e consent_version,
--   sempre juntos). Galeria com ao menos 1 imagem, 1 a 3 categorias e até 10 ferramentas ficam
--   no núcleo (dependem de outras tabelas).
-- - consent_version é inteiro de 1 a 32.767, a mesma faixa de `settings` 'cases.consent_version'.
--   Despublicar pode manter ou limpar o par do consentimento; o banco aceita os dois.
-- - slug é nulo até a primeira publicação, único, e não muda depois de gravado (23514,
--   cases_slug_immutable): despublicar e republicar mantêm o endereço.
-- - published_at é a data da PRIMEIRA publicação e fica ao despublicar: é por ela que se contam
--   as 3 publicações por semana e se ordena "recentes".
-- - Ocultação no molde do fórum depois da 0022: status 'hidden' anda junto com hidden_at;
--   hidden_by só com hidden_at, e hidden_at sem hidden_by é a ocultação automática por
--   denúncias. Comentário usa só o par hidden_at/hidden_by, sem estado.
-- - Destaque manual: um por vez, por índice único parcial. Marcar outro exige limpar o anterior
--   antes, na mesma transação. O banco não limpa featured_at ao ocultar ou despublicar: a
--   leitura do destaque filtra status = 'published'.
-- - Contadores (likes_count, comments_count, views_count) são mantidos pelo código, na mesma
--   transação da curtida, do comentário e da visualização; o banco só garante o não negativo.
-- - case_images: a posição vai de 0 a 7 e é única por case, o que limita a galeria a 8 sem
--   gatilho nem corrida (a nona não tem posição livre). A unicidade é adiável e conferida no fim
--   do comando, para reordenar com um só UPDATE. Uma imagem pertence a no máximo um case. A
--   chave para images é sem cascata (NO ACTION): enquanto a linha existe, apagar a imagem falha
--   com 23503 — é a referência que o expurgo respeita. Apagar o case leva as linhas da galeria
--   (cascata) e as imagens ficam órfãs para o image.cleanup. Finalidade 'case_image' e dono
--   igual ao autor são conferidos pelo núcleo.
-- - Comentários: um nível de resposta por gatilho (molde de forum_posts); pai sem cascata e
--   deleted_at, para a exclusão com respostas manter a linha (como no fórum); sem respostas a
--   linha pode ser apagada. Apagar o case leva todos.
-- - Categoria em uso não é apagada (chave sem cascata: 23503 vira o 409 da spec). Ferramenta
--   recusada é apagada e some dos cases (cascata no vínculo). suggested_by guarda quem sugeriu.
--   A ordem de exibição das categorias de fábrica é a do id (UUID v7, na ordem da spec).
-- - Nenhuma chave para users tem cascata (a exclusão de conta apaga os cases explicitamente,
--   Fase 7). Curtidas, salvos, vínculos, galeria, comentários e visualizações caem com o case.
-- - O autor não curte o próprio case (23514, case_likes_not_author).
-- - case_views: viewer_key é o id do usuário ou a chave da sessão anônima, em texto; uma linha
--   por case, chave e dia. Expurgo por day (90 dias); o contador fica em cases.
-- - Busca sem acento com search_normalize (0024): título do case e nome da ferramenta têm
--   índice de trigramas; o autor usa users_name_search_trgm_idx, que já existe.
--   A busca nos três campos sai rápida como UNION das três fontes (cada uma pelo seu índice);
--   um OR entre elas numa consulta só varre os publicados (medido no teste: acima de 1 s com
--   20.000 cases).

-- migrate:up

CREATE TABLE case_categories (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL,
  slug text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_categories_slug_unique UNIQUE (slug),
  CONSTRAINT case_categories_name_length CHECK (
    btrim(name) <> '' AND char_length(name) <= 60
  ),
  CONSTRAINT case_categories_slug_format CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 60
  )
);

CREATE TRIGGER case_categories_set_updated_at BEFORE UPDATE ON case_categories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Categorias de fábrica (spec 022, "Campos"), na ordem da spec.
INSERT INTO case_categories (name, slug) VALUES
  ('Sistema interno', 'sistema-interno'),
  ('Agente de IA', 'agente-de-ia'),
  ('App e ferramenta', 'app-e-ferramenta'),
  ('Dados e análises', 'dados-e-analises'),
  ('Automação', 'automacao'),
  ('Site e conteúdo', 'site-e-conteudo');

CREATE TABLE case_tools (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL,
  slug text NOT NULL,
  -- Sugestão de aluno nasce false: aparece só no case que a sugeriu e na tela do admin.
  approved boolean NOT NULL DEFAULT false,
  -- Quem sugeriu; nulo na ferramenta criada pelo admin.
  suggested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_tools_suggested_by_fkey FOREIGN KEY (suggested_by) REFERENCES users (id),
  CONSTRAINT case_tools_slug_unique UNIQUE (slug),
  CONSTRAINT case_tools_name_length CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  CONSTRAINT case_tools_slug_format CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 60
  )
);

-- Busca por ferramenta (RF-05) e autocompletar ao publicar:
-- WHERE search_normalize(name) LIKE '%' || search_normalize($q) || '%'.
CREATE INDEX case_tools_name_search_trgm_idx
  ON case_tools USING gin (search_normalize(name) gin_trgm_ops);

-- Tela do admin, sugestões pendentes: WHERE NOT approved ORDER BY created_at.
CREATE INDEX case_tools_pending_idx ON case_tools (created_at) WHERE NOT approved;

CREATE TRIGGER case_tools_set_updated_at BEFORE UPDATE ON case_tools
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE cases (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  author_id uuid NOT NULL,
  -- Título normalizado mais 8 caracteres do id; nulo até a primeira publicação, fixo depois.
  slug text,
  title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  -- Markdown saneado e HTML correspondente, gravados juntos (ADR 0027).
  body_md text NOT NULL DEFAULT '',
  body_html text NOT NULL DEFAULT '',
  stage text,
  result text,
  external_url text,
  status text NOT NULL DEFAULT 'draft',
  -- Consentimento de exibição pública: quando foi dado e a versão do texto aceito.
  consent_at timestamptz,
  consent_version integer,
  -- Destaque manual da equipe (um por vez).
  featured_at timestamptz,
  -- Primeira publicação; fica ao despublicar.
  published_at timestamptz,
  likes_count integer NOT NULL DEFAULT 0,
  comments_count integer NOT NULL DEFAULT 0,
  views_count integer NOT NULL DEFAULT 0,
  hidden_at timestamptz,
  -- Nulo na ocultação automática por denúncias (spec 026).
  hidden_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cases_author_id_fkey FOREIGN KEY (author_id) REFERENCES users (id),
  CONSTRAINT cases_hidden_by_fkey FOREIGN KEY (hidden_by) REFERENCES users (id),
  CONSTRAINT cases_slug_unique UNIQUE (slug),
  CONSTRAINT cases_slug_format CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 160
  ),
  CONSTRAINT cases_title_length CHECK (char_length(title) <= 120),
  CONSTRAINT cases_summary_length CHECK (char_length(summary) <= 280),
  CONSTRAINT cases_body_md_length CHECK (char_length(body_md) <= 20000),
  CONSTRAINT cases_stage_valid CHECK (stage IN ('first_project', 'building', 'running')),
  CONSTRAINT cases_result_length CHECK (char_length(result) <= 120),
  CONSTRAINT cases_external_url_https CHECK (
    external_url ~ '^https://[^[:space:]]+$' AND char_length(external_url) <= 2048
  ),
  CONSTRAINT cases_status_valid CHECK (status IN ('draft', 'published', 'hidden')),
  -- RF-02: sem consentimento o case é rascunho.
  CONSTRAINT cases_consent_required CHECK (status = 'draft' OR consent_at IS NOT NULL),
  CONSTRAINT cases_consent_matches_version CHECK (
    (consent_at IS NULL) = (consent_version IS NULL)
  ),
  CONSTRAINT cases_consent_version_range CHECK (consent_version BETWEEN 1 AND 32767),
  -- O que a publicação exige e não depende de outra tabela.
  CONSTRAINT cases_published_fields CHECK (
    status = 'draft'
    OR (
      slug IS NOT NULL
      AND published_at IS NOT NULL
      AND stage IS NOT NULL
      AND char_length(btrim(title)) >= 5
    )
  ),
  CONSTRAINT cases_hidden_matches_status CHECK ((status = 'hidden') = (hidden_at IS NOT NULL)),
  CONSTRAINT cases_hidden_matches_by CHECK (hidden_at IS NOT NULL OR hidden_by IS NULL),
  CONSTRAINT cases_likes_count_range CHECK (likes_count >= 0),
  CONSTRAINT cases_comments_count_range CHECK (comments_count >= 0),
  CONSTRAINT cases_views_count_range CHECK (views_count >= 0)
);

-- Explorar (RNF-01, 24 por página, por cursor), só os publicados:
-- ORDER BY published_at DESC, id DESC (recentes; também o destaque automático dos 30 dias),
-- ORDER BY likes_count DESC, id DESC (mais curtidos) e ORDER BY views_count DESC, id DESC.
CREATE INDEX cases_published_recent_idx ON cases (published_at DESC, id DESC)
  WHERE status = 'published';
CREATE INDEX cases_published_likes_idx ON cases (likes_count DESC, id DESC)
  WHERE status = 'published';
CREATE INDEX cases_published_views_idx ON cases (views_count DESC, id DESC)
  WHERE status = 'published';

-- Filtro por estágio e a contagem por estágio: WHERE status = 'published' AND stage = $1.
CREATE INDEX cases_published_stage_idx ON cases (stage, published_at DESC, id DESC)
  WHERE status = 'published';

-- "Meus cases" e a aba "Trabalho" do perfil: WHERE author_id = $1 ORDER BY created_at DESC, id DESC.
-- Serve também ao limite de 3 publicações por semana (RNF-03), que lê os poucos cases do autor:
-- WHERE author_id = $1 AND published_at > now() - interval '7 days'.
CREATE INDEX cases_author_created_idx ON cases (author_id, created_at DESC, id DESC);

-- Lista da admin-api, inclusive rascunhos e ocultos: ORDER BY created_at DESC, id DESC.
CREATE INDEX cases_created_idx ON cases (created_at DESC, id DESC);

-- Listagem de moderação: WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC.
CREATE INDEX cases_hidden_idx ON cases (hidden_at DESC) WHERE hidden_at IS NOT NULL;

-- Busca por título (RF-05): WHERE search_normalize(title) LIKE '%' || search_normalize($q) || '%'.
CREATE INDEX cases_title_search_trgm_idx ON cases USING gin (search_normalize(title) gin_trgm_ops);

-- RF-07: um destaque manual por vez.
CREATE UNIQUE INDEX cases_featured_unique ON cases ((true)) WHERE featured_at IS NOT NULL;

CREATE TRIGGER cases_set_updated_at BEFORE UPDATE ON cases
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- O endereço público não muda depois da primeira publicação.
CREATE FUNCTION cases_guard_slug() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.slug IS NOT NULL AND NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'cases: o slug não muda depois da primeira publicação'
      USING ERRCODE = '23514', CONSTRAINT = 'cases_slug_immutable', TABLE = 'cases';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cases_guard_slug BEFORE UPDATE OF slug ON cases
  FOR EACH ROW EXECUTE FUNCTION cases_guard_slug();

CREATE TABLE case_images (
  case_id uuid NOT NULL,
  image_id uuid NOT NULL,
  -- 0 é a capa. De 0 a 7: a galeria tem no máximo 8 imagens (spec 029, RNF-04).
  position integer NOT NULL,
  CONSTRAINT case_images_pkey PRIMARY KEY (case_id, image_id),
  CONSTRAINT case_images_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  -- Sem cascata: a linha mantém a imagem viva contra o expurgo (spec 029, "Expurgo").
  CONSTRAINT case_images_image_id_fkey FOREIGN KEY (image_id) REFERENCES images (id),
  -- Uma imagem pertence a um só case; serve também à referência que o expurgo consulta:
  -- EXISTS (SELECT 1 FROM case_images WHERE case_images.image_id = images.id).
  CONSTRAINT case_images_image_unique UNIQUE (image_id),
  CONSTRAINT case_images_position_range CHECK (position BETWEEN 0 AND 7),
  -- Conferida no fim do comando: um UPDATE só reordena a galeria.
  CONSTRAINT case_images_position_unique UNIQUE (case_id, position) DEFERRABLE INITIALLY IMMEDIATE
);

CREATE TABLE case_category_links (
  case_id uuid NOT NULL,
  category_id uuid NOT NULL,
  CONSTRAINT case_category_links_pkey PRIMARY KEY (case_id, category_id),
  CONSTRAINT case_category_links_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  -- Sem cascata: categoria em uso não é excluída (409).
  CONSTRAINT case_category_links_category_id_fkey FOREIGN KEY (category_id)
    REFERENCES case_categories (id)
);

-- Filtro por categoria e a contagem por categoria.
CREATE INDEX case_category_links_category_idx ON case_category_links (category_id, case_id);

CREATE TABLE case_tool_links (
  case_id uuid NOT NULL,
  tool_id uuid NOT NULL,
  CONSTRAINT case_tool_links_pkey PRIMARY KEY (case_id, tool_id),
  CONSTRAINT case_tool_links_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  -- Ferramenta recusada some dos cases.
  CONSTRAINT case_tool_links_tool_id_fkey FOREIGN KEY (tool_id)
    REFERENCES case_tools (id) ON DELETE CASCADE
);

-- Filtro por ferramenta, a contagem por ferramenta e a fusão de duas ferramentas.
CREATE INDEX case_tool_links_tool_idx ON case_tool_links (tool_id, case_id);

CREATE TABLE case_comments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  case_id uuid NOT NULL,
  -- Um nível: nulo é comentário no case; preenchido aponta para um comentário no case.
  parent_comment_id uuid,
  author_id uuid NOT NULL,
  body_md text NOT NULL,
  body_html text NOT NULL,
  edited_at timestamptz,
  -- Apagado com respostas: a linha fica (molde do fórum).
  deleted_at timestamptz,
  hidden_at timestamptz,
  -- Nulo na ocultação automática por denúncias (spec 026).
  hidden_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_comments_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  -- NO ACTION: apagar comentário com respostas é recusado.
  CONSTRAINT case_comments_parent_comment_id_fkey FOREIGN KEY (parent_comment_id)
    REFERENCES case_comments (id),
  CONSTRAINT case_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES users (id),
  CONSTRAINT case_comments_hidden_by_fkey FOREIGN KEY (hidden_by) REFERENCES users (id),
  CONSTRAINT case_comments_body_md_length CHECK (
    btrim(body_md, E' \t\n\r') <> '' AND char_length(body_md) <= 5000
  ),
  CONSTRAINT case_comments_body_html_not_empty CHECK (body_html <> ''),
  CONSTRAINT case_comments_hidden_matches_by CHECK (hidden_at IS NOT NULL OR hidden_by IS NULL),
  CONSTRAINT case_comments_self_parent CHECK (
    parent_comment_id IS NULL OR parent_comment_id <> id
  )
);

-- Leitura dos comentários do case: WHERE case_id = $1 ORDER BY created_at, id.
CREATE INDEX case_comments_case_created_idx ON case_comments (case_id, created_at, id);

-- Respostas de um comentário e a chave estrangeira do pai.
CREATE INDEX case_comments_parent_idx ON case_comments (parent_comment_id)
  WHERE parent_comment_id IS NOT NULL;

-- Limite de 30 comentários por hora (RNF-03):
-- WHERE author_id = $1 AND created_at > now() - interval '1 hour'.
CREATE INDEX case_comments_author_created_idx ON case_comments (author_id, created_at DESC);

-- Listagem de moderação: WHERE hidden_at IS NOT NULL ORDER BY hidden_at DESC.
CREATE INDEX case_comments_hidden_idx ON case_comments (hidden_at DESC)
  WHERE hidden_at IS NOT NULL;

CREATE TRIGGER case_comments_set_updated_at BEFORE UPDATE ON case_comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Um nível de resposta: o pai é comentário no case, não resposta, e é do mesmo case.
CREATE FUNCTION case_comments_single_level() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  parent_case uuid;
  grandparent uuid;
BEGIN
  IF NEW.parent_comment_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT case_id, parent_comment_id INTO parent_case, grandparent
    FROM case_comments WHERE id = NEW.parent_comment_id;
  -- Pai inexistente: a chave estrangeira responde.
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF grandparent IS NOT NULL THEN
    RAISE EXCEPTION 'case_comments: resposta de resposta não é permitida'
      USING ERRCODE = '23514', CONSTRAINT = 'case_comments_parent_single_level',
            TABLE = 'case_comments';
  END IF;
  IF parent_case <> NEW.case_id THEN
    RAISE EXCEPTION 'case_comments: a resposta pertence a outro case'
      USING ERRCODE = '23514', CONSTRAINT = 'case_comments_parent_same_case',
            TABLE = 'case_comments';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER case_comments_single_level
  BEFORE INSERT OR UPDATE OF parent_comment_id, case_id ON case_comments
  FOR EACH ROW EXECUTE FUNCTION case_comments_single_level();

CREATE TABLE case_likes (
  case_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Uma curtida por usuário por case.
  CONSTRAINT case_likes_pkey PRIMARY KEY (case_id, user_id),
  CONSTRAINT case_likes_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  CONSTRAINT case_likes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users (id)
);

-- Curtidas do usuário (exclusão de conta) e a chave estrangeira de user_id.
CREATE INDEX case_likes_user_idx ON case_likes (user_id, created_at DESC);

-- Curtidas do case no período, para a notificação agrupada case.liked:
-- WHERE case_id = $1 AND created_at > $2.
CREATE INDEX case_likes_case_created_idx ON case_likes (case_id, created_at DESC);

-- O autor não curte o próprio case.
CREATE FUNCTION case_likes_guard_author() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cases c WHERE c.id = NEW.case_id AND c.author_id = NEW.user_id) THEN
    RAISE EXCEPTION 'case_likes: o autor não curte o próprio case'
      USING ERRCODE = '23514', CONSTRAINT = 'case_likes_not_author', TABLE = 'case_likes';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER case_likes_guard_author
  BEFORE INSERT OR UPDATE OF case_id, user_id ON case_likes
  FOR EACH ROW EXECUTE FUNCTION case_likes_guard_author();

CREATE TABLE case_saves (
  case_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT case_saves_pkey PRIMARY KEY (case_id, user_id),
  CONSTRAINT case_saves_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  CONSTRAINT case_saves_user_id_fkey FOREIGN KEY (user_id) REFERENCES users (id)
);

-- Aba "Salvos": WHERE user_id = $1 ORDER BY created_at DESC, case_id DESC.
CREATE INDEX case_saves_user_created_idx ON case_saves (user_id, created_at DESC, case_id DESC);

CREATE TABLE case_views (
  case_id uuid NOT NULL,
  -- Id do usuário logado ou chave da sessão anônima (cookie técnico), em texto.
  viewer_key text NOT NULL,
  day date NOT NULL,
  -- Uma visualização por case, por quem viu e por dia: INSERT ... ON CONFLICT DO NOTHING.
  CONSTRAINT case_views_pkey PRIMARY KEY (case_id, viewer_key, day),
  CONSTRAINT case_views_case_id_fkey FOREIGN KEY (case_id)
    REFERENCES cases (id) ON DELETE CASCADE,
  CONSTRAINT case_views_viewer_key_length CHECK (char_length(viewer_key) BETWEEN 1 AND 128)
);

-- Expurgo após 90 dias (spec 033): WHERE day < current_date - 90.
CREATE INDEX case_views_day_idx ON case_views (day);

-- migrate:down

DROP TABLE case_views;
DROP TABLE case_saves;
DROP TABLE case_likes;
DROP FUNCTION case_likes_guard_author();
DROP TABLE case_comments;
DROP FUNCTION case_comments_single_level();
DROP TABLE case_tool_links;
DROP TABLE case_category_links;
DROP TABLE case_images;
DROP TABLE cases;
DROP FUNCTION cases_guard_slug();
DROP TABLE case_tools;
DROP TABLE case_categories;
