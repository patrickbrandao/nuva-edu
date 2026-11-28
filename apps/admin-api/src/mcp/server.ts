import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  type AuthInfo,
  createMcpHandler,
  fromJsonSchema,
  McpServer,
} from '@modelcontextprotocol/server';
import {
  createRequestState,
  type FastifyInstance,
  type RateLimiterOptions,
} from '@nuva-edu/api-kit';
import {
  authenticateMcpKey,
  type Config,
  can,
  type Database,
  isDomainError,
  isPermissionAction,
  rateLimited,
} from '@nuva-edu/core';
import type { CatalogTool, McpCatalog } from './catalog.ts';
import { createToolExecutor, type McpToolOutcome } from './execute.ts';
import type { McpCall, McpPrincipal } from './principal.ts';
import { createWindowCounter } from './rate-limit.ts';

// Servidor MCP da administração (spec 027; ADR 0031): Streamable HTTP sem sessão em
// `POST /mcp`, rota interna do serviço (fora do `openapi.yaml`, como `/metrics`). Cada
// requisição repete a verificação da chave e relê o papel do emissor; um servidor do SDK é
// montado por requisição e nada de autorização fica guardado entre elas. Sem cabeçalhos de CORS.

export const MCP_PATH = '/mcp';

/** As rotas de `/mcp`, para `internalRoutes` do `api-kit`. */
export const MCP_INTERNAL_ROUTES: readonly string[] = [
  `POST ${MCP_PATH}`,
  `GET ${MCP_PATH}`,
  `DELETE ${MCP_PATH}`,
];

/** RNF-05: requisições por minuto, por IP, com chave ausente ou recusada. */
export const MCP_FAILED_AUTH_PER_MINUTE = 20;

export const MCP_SERVER_NAME = 'nuva-edu-admin';

export interface McpServerOptions {
  db: Database;
  config: Config;
  catalog: McpCatalog;
  /** Versão do serviço, anunciada no `initialize`. */
  version: string;
  /** Relógio dos dois limites de `/mcp`; para os testes. */
  rateLimiter?: RateLimiterOptions;
}

const BEARER_PATTERN = /^Bearer +(\S+)$/i;

/** O que veio depois de `Bearer `; `null` se o cabeçalho falta ou tem outro formato. */
function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  return BEARER_PATTERN.exec(header.trim())?.[1] ?? null;
}

/**
 * Os esquemas das ferramentas vêm do contrato e são anunciados como estão; quem valida a
 * chamada é o contrato, na rota da operação (como em toda requisição da API), e não uma
 * segunda conferência no SDK: assim a chamada inválida também é auditada, e a mensagem de erro
 * é a do problem+json.
 */
const CONTRACT_VALIDATES = {
  getValidator: () => (input: unknown) => ({
    valid: true as const,
    data: input,
    errorMessage: undefined,
  }),
} as NonNullable<Parameters<typeof fromJsonSchema>[1]>;

function contractSchema(schema: Record<string, unknown>) {
  return fromJsonSchema<Record<string, unknown>>(
    schema as Parameters<typeof fromJsonSchema>[0],
    CONTRACT_VALIDATES,
  );
}

/** A ferramenta aparece em `tools/list` quando o papel atual tem todas as permissões dela. */
export function toolVisibleTo(tool: CatalogTool, principal: McpPrincipal): boolean {
  const actor = { id: principal.userId, role: principal.role };
  return tool.permissions.every(
    (permission) => isPermissionAction(permission) && can(actor, permission),
  );
}

const mcpCall = createRequestState<McpCall>('mcpCall');

/** O `McpCall` que a rota anexou à requisição, do jeito que o SDK o entrega. */
function callOf(authInfo: AuthInfo | undefined): McpCall {
  const call = authInfo?.extra?.call;
  if (typeof call !== 'object' || call === null) {
    throw new TypeError('Requisição MCP sem principal: a rota não autenticou a chamada.');
  }
  return call as McpCall;
}

/** Registra `/mcp` na API. O catálogo já foi lido do contrato por `buildMcpCatalog`. */
export function registerMcpServer(app: FastifyInstance, options: McpServerOptions): void {
  const { db, config, catalog } = options;
  const clock = options.rateLimiter ?? {};
  const failedByIp = createWindowCounter({
    limit: MCP_FAILED_AUTH_PER_MINUTE,
    windowSeconds: 60,
    ...clock,
  });
  const callsByKey = createWindowCounter({
    limit: config.mcp.ratePerMinute,
    windowSeconds: 60,
    ...clock,
  });

  const toolCalls = app.metrics.counter({
    name: 'mcp_tool_calls_total',
    help: 'Chamadas de ferramenta do MCP, por ferramenta e resultado (ok, denied, error).',
  });
  const executeTool = createToolExecutor({
    app,
    db,
    count: (tool: string, outcome: McpToolOutcome) => toolCalls.inc({ tool, outcome }),
  });

  // Um servidor por requisição, para o principal dela. Todas as ferramentas do catálogo são
  // registradas: a que o papel não alcança fica fora de `tools/list` e, chamada mesmo assim, é
  // negada e auditada pela execução (ferramenta desconhecida é erro do protocolo, sem registro).
  const buildServer = (call: McpCall): McpServer => {
    const server = new McpServer(
      { name: MCP_SERVER_NAME, version: options.version },
      // Sem sessão não há aviso do servidor: a lista muda quando o papel muda (ADR 0031).
      { capabilities: { tools: { listChanged: false } } },
    );
    for (const tool of catalog.tools) {
      server.registerTool(
        tool.name,
        {
          title: tool.descriptor.title,
          description: tool.descriptor.description,
          inputSchema: contractSchema(tool.input.schema),
          outputSchema: contractSchema(tool.outputSchema),
          annotations: tool.annotations,
        },
        (args) => executeTool(tool, call, args),
      );
    }
    server.server.setRequestHandler('tools/list', () => ({
      tools: catalog.tools
        .filter((tool) => toolVisibleTo(tool, call.principal))
        .map((tool) => ({
          name: tool.name,
          title: tool.descriptor.title,
          description: tool.descriptor.description,
          inputSchema: tool.input.schema as { type: 'object' },
          outputSchema: tool.outputSchema as { type: 'object' },
          annotations: tool.annotations,
        })),
    }));
    return server;
  };

  const handler = createMcpHandler((context) => buildServer(callOf(context.authInfo)), {
    onerror: (error) => app.log.warn({ err: error }, 'Erro no servidor MCP'),
  });
  const node = toNodeHandler(handler, {
    onerror: (error) => app.log.error({ err: error }, 'Falha ao atender a requisição MCP'),
  });

  app.addHook('onClose', async () => {
    failedByIp.stop();
    callsByKey.stop();
    await handler.close();
  });

  app.route({
    method: ['POST', 'GET', 'DELETE'],
    url: MCP_PATH,
    // Antes de ler o corpo: a chave (passos 1 a 4 da spec 027) e os dois limites.
    onRequest: async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const ip = request.client.ip;
      const token = bearerToken(request.headers.authorization);
      // O valor da chave não segue adiante: nem o SDK nem as ferramentas o enxergam.
      delete request.raw.headers.authorization;
      let key: Awaited<ReturnType<typeof authenticateMcpKey>>;
      try {
        key = await authenticateMcpKey(db, { token, ip });
      } catch (error) {
        if (isDomainError(error) && (error.status === 401 || error.status === 403)) {
          const decision = failedByIp.hit(ip);
          if (!decision.allowed) {
            throw rateLimited(
              decision.retryAfterSeconds,
              'Muitas requisições. Tente de novo mais tarde.',
            );
          }
          if (error.status === 401) {
            reply.header('WWW-Authenticate', 'Bearer');
          }
        }
        throw error;
      }
      const decision = callsByKey.hit(key.keyId);
      if (!decision.allowed) {
        throw rateLimited(
          decision.retryAfterSeconds,
          'Muitas requisições. Tente de novo mais tarde.',
        );
      }
      const userAgent = request.headers['user-agent'];
      mcpCall.set(request, {
        principal: {
          userId: key.actor.id,
          role: key.actor.role,
          mcpKeyId: key.keyId,
          userAgent: typeof userAgent === 'string' ? userAgent : null,
        },
        requestId: request.id,
        client: request.client,
      });
    },
    handler: async (request, reply) => {
      const call = mcpCall.require(request);
      // O SDK escreve a resposta direto no soquete (JSON ou SSE, conforme o cliente).
      reply.hijack();
      reply.raw.setHeader('X-Request-Id', request.id);
      reply.raw.setHeader('Cache-Control', 'no-store');
      // `token` vazio: o SDK exige o campo, e o valor da chave não é guardado em lugar nenhum.
      const auth: AuthInfo = {
        token: '',
        clientId: call.principal.mcpKeyId,
        scopes: [],
        extra: { call },
      };
      const incoming = Object.assign(request.raw, { auth }) as Parameters<typeof node>[0];
      await node(incoming, reply.raw, request.body);
    },
  });
}
