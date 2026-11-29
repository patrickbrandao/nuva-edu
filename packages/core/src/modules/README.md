# Módulos do núcleo

Uma pasta por área de negócio; `accounts`, `audit`, `images` (envio, variantes, entrega, exclusão e expurgo das órfãs), `jobs`, `notifications`, `oauth`, `permissions`, `privacy`, `settings`, `stream` e `markdown` têm código. Os da Fase 2 também: `catalog` (escrita e leitura), `entitlements` (tarefa 412), `learning` (413), `notes` (414, 596) e `certificates` (466, 415). As demais pastas estão vazias. Cada módulo ganha seu código (entidades, regras, consultas Kysely) junto com a tarefa que o implementa.

Os módulos da Fase 1 (`accounts`, `audit`, `images`, `jobs`, `notifications`, `oauth`, `permissions`, `privacy`), os da Fase 2 (`catalog`, `entitlements`, `learning`, `certificates`, `notes`) e `markdown` exportam pelo próprio `index.ts`, ligado ao `src/index.ts` por `export *`: a tarefa de um módulo altera só a pasta dele. Dois módulos não podem exportar o mesmo nome (o `export *` do `src/index.ts` fica ambíguo): prefixe com o assunto do módulo. Em `accounts`, a gestão pela equipe fica em `management/`, com `index.ts` próprio reexportado pelo do módulo. Os demais seguem com exportação nomeada no `src/index.ts` até ganharem o seu `index.ts`.

| Pasta | Conteúdo | Spec |
| --- | --- | --- |
| `settings` | Configuração da escola (inclusive quem assina o certificado); em `community.ts`, as chaves da comunidade: `gamification.actions`, `dm.rate_per_min`, `dm.new_conversations_per_day` e `cases.consent_version` | 003, 031 |
| `accounts` | Cadastro, login, sessão, admin inicial; gestão de usuários pela equipe em `management/` | 007 |
| `oauth` | Login social: provedores Google, Facebook e Apple, `id_token`, vínculo | 007 |
| `permissions` | Papéis e matriz de permissões | 008 |
| `catalog` | Cursos, módulos, aulas, ebooks, pacotes. Escrita para a admin-api (`courses.ts`, `structure.ts`, `products.ts`); leitura: vitrine pública (`showcase.ts`), usuário logado do classroom (`classroom.ts`, com a decisão de acesso de `entitlements`) e listas e detalhes do admin (`admin-views.ts`). URL de conteúdo só sai de `getLessonContent`, `getEbookDownload` e das leituras do admin | 009 |
| `markdown` | Markdown saneado compartilhado: pipeline isomórfico `unified`/`remark`/`rehype`, política única de elementos, atributos e protocolos, HTML persistido e leitura do conteúdo anterior à ADR 0027. Também em `@nuva-edu/core/markdown` | 017 |
| `entitlements` | Direitos de acesso: concessão (inclusive manual pela equipe), revogação, cascata, recálculo (`entitlement.recompute`) e decisão de acesso | 010 |
| `sales` | Cesta, pedidos, cupons, reembolso | 011 |
| `subscriptions` | Planos e assinaturas | 012 |
| `payments` | Provedor de pagamento, webhook, reconciliação | 013 |
| `learning` | Progresso por aula, módulo e curso, conclusão (`course.completed`, `course.completion_check`), estante, "continuar", mapa de atividade, as leituras da equipe e `recordCommunityAction` (`community.ts`, soma em `activity_days.community_actions`) | 014 |
| `certificates` | Certificados: emissão, código, validação pública, gestão pela equipe, templates (funções puras em `template/`), pedidos de exemplo e o estado para o aluno. O PDF é renderizado no worker | 015 |
| `notes` | Anotações por aula e avulsas, privadas do dono | 016 |
| `forum` | Fórum | 017 |
| `events` | Calendário e eventos: gestão pela equipe (`admin.ts`, escopo em `permissions/events.ts`), agenda, link e gravações do aluno (`classroom.ts`) e lembrete do worker (`reminders.ts`). O público (`all`, `active`, `product`) é o de `entitlements/audience.ts`, comum às novidades | 018 |
| `profiles` | Perfil, seguir, bloqueio, diretório e presença (910): handle (reservados, geração no cadastro, troca a cada 30 dias, `handle.ts`), completude com o cache e o `profile.completed` (`completeness.ts`), edição e capa (`edit.ts`), leituras do dono, de terceiros e da ficha do admin (`view.ts`), seguir e bloquear (`social.ts`), diretório, destaques e `touchLastSeen` (`directory.ts`) e a atividade no fórum filtrada pelo observador (`activity.ts`). Nenhuma leitura devolve e-mail, documento ou dado de compra. Exporta pelo próprio `index.ts` | 019 |
| `gamification` | Pontos, níveis, medalhas e rankings. Base (906): lista de ações e tabela de fábrica (`actions.ts`), tipos de regra, ícones e cores de medalha (`badges.ts`). Motor do worker (911, `engine.ts`): `applyGamificationAward` (limites, extrato idempotente, estorno, `daily.streak`, totais, nível e medalhas automáticas), `closeGamificationWeek` e `relevelAllUsers`. Leituras do aluno e medalhas em destaque em `classroom.ts`; tabela de pontos, níveis, medalhas, concessão manual e ajuste de pontos pela equipe em `admin.ts`, com auditoria. A tabela alterada pelo admin fica em `settings/community.ts` e as tarefas da fila em `jobs/gamification.ts`. Exporta pelo próprio `index.ts` | 020 |
| `messages` | Mensagens diretas (913): quem fala com quem, erros e a conversa de um participante (`common.ts`), limites por remetente (`limits.ts`), abrir, listar, contador, silenciar, arquivar e busca de destinatário (`conversations.ts`), histórico, envio, leitura e exclusão com os eventos `dm.*` e a notificação `dm.received` (`messages.ts`). O corpo nunca vai para log, erro ou evento. Exporta pelo próprio `index.ts` | 021 |
| `cases` | Cases (914): limites, erros, quem age e as formas devolvidas, com a pública sem `@handle` (`common.ts`); rascunho, edição, galeria, publicação com consentimento e `slug`, despublicar e apagar (`write.ts`); explorar com busca em `UNION`, contagens dos filtros, detalhe por `slug`, destaque, meus cases, salvos, cases do membro e leituras da equipe (`read.ts`); curtida com `case.liked` agrupada, salvos, visualização e comentários (`interactions.ts`); destaque manual (`featured.ts`); categorias e ferramentas, com sugestão, aprovação, fusão e recusa (`taxonomy.ts`); expurgo de `case_views` para o worker (`retention.ts`). Ocultar e reexibir são da moderação. Exporta pelo próprio `index.ts` | 022 |
| `tickets` | Chamados de suporte: o aluno pelo classroom (`classroom.ts`), o atendimento pela equipe (`admin.ts`, escopo em `permissions/tickets.ts`) e o fechamento automático do worker (`autoclose.ts`) | 023 |
| `notifications` | Notificações e e-mail; tipo sem modelo no worker fica em `PendingTemplateEmailType` até o modelo chegar (hoje nenhum) | 024 |
| `announcements` | Novidades: gestão pela equipe (`admin.ts`, escopo em `permissions/announcements.ts`), publicação imediata e agendada (`publish.ts`), mural e contador do aluno (`classroom.ts`); o SSE do contador fica em `stream/announcements.ts` | 025 |
| `moderation` | Denúncias e moderação. Fórum em `forum-reports.ts` e `forum-actions.ts`; case, comentário de case, perfil e mensagem em `community-reports.ts` (denúncia, contexto copiado da mensagem, ocultação automática, fila dos seis alvos) e `community-actions.ts` (ocultar, reexibir, `clear_profile`, detalhe com auditoria da leitura de mensagem, histórico). As funções sem "Forum" no nome (`createReport`, `listMyReports`, `listModerationQueue`, `readModerationTarget`, `applyModerationAction`, `listUserModerationHistory`) atendem os seis alvos e delegam os do fórum; o alcance dos alvos novos está em `permissions/moderation.ts` | 026 |
| `mcp` | Chaves MCP: emissão, listagem e revogação para a admin-api (`keys.ts`), autenticação de cada chamada a `/mcp` (`authenticate.ts`), revogação no rebaixamento do emissor (`revocation.ts`, chamada por `accounts/management/roles.ts`) e expurgo do worker (`purge.ts`). O valor da chave só existe no retorno da emissão | 027 |
| `audit` | Auditoria | 028 |
| `images` | Imagens; a galeria dos cases (`case_images`) conta como referência no expurgo, e imagem de case oculto responde `404` na entrega | 029 |
| `privacy` | Termos, exportação e exclusão (LGPD) | 030 |
| `jobs` | Fila de tarefas; tipo sem manipulador no worker fica em `PendingHandlerJobType` até o manipulador chegar (hoje nenhum: os da gamificação saíram na tarefa 916) | 005 |
| `stream` | Eventos em tempo real para o usuário (`NOTIFY nuva_user_events`) | 004 |

Regras:

- Toda regra de acesso e de negócio vive aqui, uma única vez (spec 001, RF-02).
- Cada tabela tem um único componente que escreve nela (spec 001, "Dados"): a função de escrita deixa claro, no nome ou no módulo, a qual componente pertence.
- Erro de regra é `DomainError`; nada de `throw new Error` para o que o cliente precisa entender.
