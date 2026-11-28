import type { CallToolResult } from '@modelcontextprotocol/server';
import type { FastifyInstance, InvokeOperationResult } from '@nuva-edu/api-kit';
import {
  can,
  type Database,
  isPermissionAction,
  managementAuditContext,
  recordMcpToolCall,
} from '@nuva-edu/core';
import type { CatalogTool } from './catalog.ts';
import type { McpCall } from './principal.ts';

// Execução de uma ferramenta (spec 027, "Execução de uma ferramenta"): a permissão do papel
// atual do emissor, o despacho da operação pelo caminho da rota (`app.invokeOperation`), o
// resultado no formato do MCP, um `mcp.tool_call` na auditoria e a métrica. O valor da chave
// não chega aqui: só o `id` dela.

/** Texto fixo da recusa por permissão: não diz se o recurso existe. */
export const MCP_PERMISSION_DENIED_TEXT = 'permissão insuficiente para o papel atual';

/** Ação gravada quando a recusa não tem uma permissão do contrato para citar. */
const MCP_ACCESS = 'admin.access';

export type McpToolOutcome = 'ok' | 'denied' | 'error';

export interface ToolExecutorOptions {
  app: FastifyInstance;
  db: Database;
  /** Conta em `mcp_tool_calls_total{tool,outcome}`. */
  count(tool: string, outcome: McpToolOutcome): void;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Erro da operação como erro de ferramenta: `code` e `detail` do problem+json e, na validação,
 * `errors[]`. Nada do que foi recebido é repetido.
 */
function problemResult(body: unknown): { code: string; result: CallToolResult } {
  const problem = isRecord(body) ? body : {};
  const code = typeof problem.code === 'string' ? problem.code : 'internal_error';
  const payload: Record<string, unknown> = { code };
  if (typeof problem.detail === 'string') {
    payload.detail = problem.detail;
  }
  if (Array.isArray(problem.errors)) {
    payload.errors = problem.errors;
  }
  if (typeof problem.retryAfterSeconds === 'number') {
    payload.retryAfterSeconds = problem.retryAfterSeconds;
  }
  return { code, result: errorResult(JSON.stringify(payload)) };
}

/** Quem executa as ferramentas do catálogo para uma requisição autenticada a `/mcp`. */
export function createToolExecutor(options: ToolExecutorOptions) {
  const { app, db } = options;

  return async function executeTool(
    tool: CatalogTool,
    call: McpCall,
    rawArguments: unknown,
  ): Promise<CallToolResult> {
    const args = isRecord(rawArguments) ? rawArguments : {};
    const { principal } = call;
    const actor = { id: principal.userId, role: principal.role };
    const context = managementAuditContext({
      actor,
      context: { ip: call.client.ip, userAgent: principal.userAgent, requestId: call.requestId },
      mcpKeyId: principal.mcpKeyId,
    });
    const targetId = tool.descriptor.target
      ? args[tool.descriptor.target.argument ?? 'id']
      : undefined;
    const base = {
      context,
      tool: tool.name,
      arguments: args,
      target:
        tool.descriptor.target && typeof targetId === 'string' && UUID_PATTERN.test(targetId)
          ? { type: tool.descriptor.target.type, id: targetId.toLowerCase() }
          : null,
    };

    const finish = async (
      outcome: McpToolOutcome,
      record: Parameters<typeof recordMcpToolCall>[1],
      result: CallToolResult,
    ): Promise<CallToolResult> => {
      options.count(tool.name, outcome);
      try {
        await recordMcpToolCall(db, record);
      } catch (error) {
        // A ação já aconteceu (ou já foi recusada): a resposta segue, e a falha fica no log.
        app.log.error(
          { err: error, request_id: call.requestId, tool: tool.name },
          'Falha ao registrar a chamada de ferramenta MCP na auditoria',
        );
      }
      app.log.info(
        { request_id: call.requestId, tool: tool.name, outcome, actor_id: actor.id },
        'Ferramenta MCP chamada',
      );
      return result;
    };
    const denied = (permission: string) =>
      finish(
        'denied',
        { ...base, outcome: 'denied', permission },
        errorResult(MCP_PERMISSION_DENIED_TEXT),
      );

    // A permissão do papel atual, a mesma conferência da listagem: ferramenta fora da lista,
    // chamada mesmo assim, é negada aqui, antes de qualquer leitura.
    const missing = tool.permissions.find(
      (permission) => !isPermissionAction(permission) || !can(actor, permission),
    );
    if (missing !== undefined) {
      return denied(missing);
    }
    if (tool.descriptor.refuse?.(args)) {
      return denied(tool.permissions[0] ?? MCP_ACCESS);
    }

    let response: InvokeOperationResult;
    try {
      response = await app.invokeOperation(tool.operationId, {
        ...tool.input.split(args),
        principal,
        requestId: call.requestId,
        client: call.client,
      });
    } catch (error) {
      app.log.error(
        { err: error, request_id: call.requestId, tool: tool.name },
        'Falha ao despachar a operação de uma ferramenta MCP',
      );
      return finish(
        'error',
        { ...base, outcome: 'error', result: 'internal_error' },
        errorResult(JSON.stringify({ code: 'internal_error' })),
      );
    }

    if (response.problem || response.status >= 400) {
      const { code, result } = problemResult(response.body);
      if (response.status === 403 && code === 'permission_denied') {
        // Negação que depende do alvo (conta de equipe, alcance): o núcleo já a gravou.
        return denied(tool.permissions[0] ?? MCP_ACCESS);
      }
      return finish('error', { ...base, outcome: 'error', result: code }, result);
    }

    const structuredContent = isRecord(response.body) ? response.body : { ok: true };
    return finish(
      'ok',
      { ...base, outcome: 'ok' },
      { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent },
    );
  };
}
