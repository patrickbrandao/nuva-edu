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
function problemPayload(body: unknown): { code: string; payload: Record<string, unknown> } {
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
  return { code, payload };
}

/** Os grupos já gravados quando um grupo seguinte falha: só os nomes. */
function appliedSoFar(results: Record<string, unknown>): { applied?: string[] } {
  const applied = Object.keys(results);
  return applied.length > 0 ? { applied } : {};
}

/** O alvo do `mcp.tool_call`: só quando o tipo é conhecido e o `id` tem formato de UUID. */
function targetOf(
  tool: CatalogTool,
  args: Readonly<Record<string, unknown>>,
): { type: string; id: string } | null {
  const target = tool.descriptor.target;
  if (!target) {
    return null;
  }
  const id = args[target.argument ?? 'id'];
  const type = target.typeFrom === undefined ? target.type : args[target.typeFrom];
  const known =
    typeof type === 'string' && (target.typeFrom === undefined || /^[a-z][a-z_]{0,31}$/.test(type));
  if (!known || typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    return null;
  }
  return { type, id: id.toLowerCase() };
}

/** O que falta ao papel para as ações pedidas, ou `undefined` se ele tem todas. */
function missingPermission(
  actor: { id: string; role: McpCall['principal']['role'] },
  permissions: readonly string[],
): string | undefined {
  return permissions.find(
    (permission) => !isPermissionAction(permission) || !can(actor, permission),
  );
}

/**
 * A ferramenta está ao alcance do papel: as ações extras e as de pelo menos uma operação (de
 * todas, quando a ferramenta executa todas em toda chamada).
 */
export function toolAllowedFor(
  tool: CatalogTool,
  actor: { id: string; role: McpCall['principal']['role'] },
): boolean {
  const allowed = (variant: CatalogTool['variants'][number]) =>
    missingPermission(actor, variant.permissions) === undefined;
  return (
    missingPermission(actor, tool.requires) === undefined &&
    (tool.needsAllVariants ? tool.variants.every(allowed) : tool.variants.some(allowed))
  );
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
    const base = { context, tool: tool.name, arguments: args, target: targetOf(tool, args) };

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
    const fallback = tool.variants[0]?.permissions[0] ?? MCP_ACCESS;
    const missingExtra = missingPermission(actor, tool.requires);
    if (missingExtra !== undefined) {
      return denied(missingExtra);
    }
    if (!toolAllowedFor(tool, actor)) {
      return denied(missingPermission(actor, tool.variants[0]?.permissions ?? []) ?? fallback);
    }
    if (tool.descriptor.refuse?.(args)) {
      return denied(fallback);
    }
    const resolved = tool.resolve(args);
    if ('errors' in resolved) {
      // Argumento que a especialização da ferramenta não aceita: o mesmo erro da validação.
      return finish(
        'error',
        { ...base, outcome: 'error', result: 'validation_failed' },
        errorResult(
          JSON.stringify({
            code: 'validation_failed',
            detail: 'Os argumentos não conferem com o esquema da ferramenta.',
            errors: resolved.errors,
          }),
        ),
      );
    }
    // Uma operação, ou uma por grupo (`settings_get`, `settings_update`), na ordem do catálogo.
    const grouped = 'groups' in resolved;
    const operations = grouped ? resolved.groups : [{ group: null, ...resolved }];
    // A permissão de todas é conferida antes do primeiro despacho.
    for (const { variant } of operations) {
      const missing = missingPermission(actor, variant.permissions);
      if (missing !== undefined) {
        return denied(missing);
      }
    }
    const permission = operations[0]?.variant.permissions[0] ?? MCP_ACCESS;

    const results: Record<string, unknown> = {};
    let single: unknown;
    for (const { group, variant, input } of operations) {
      let response: InvokeOperationResult;
      try {
        response = await app.invokeOperation(variant.operationId, {
          ...input,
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
          errorResult(JSON.stringify({ code: 'internal_error', ...appliedSoFar(results) })),
        );
      }

      if (response.problem || response.status >= 400) {
        const { code, payload } = problemPayload(response.body);
        if (response.status === 403 && code === 'permission_denied') {
          // Negação que depende do alvo (conta de equipe, alcance): o núcleo já a gravou.
          return denied(tool.requires[0] ?? variant.permissions[0] ?? permission);
        }
        // Numa ferramenta de grupos, o erro diz o grupo que falhou e os que já foram gravados.
        const detail = group === null ? payload : { ...payload, group, ...appliedSoFar(results) };
        return finish(
          'error',
          { ...base, outcome: 'error', result: code },
          errorResult(JSON.stringify(detail)),
        );
      }
      const body = isRecord(response.body) ? response.body : { ok: true };
      if (group === null) {
        single = body;
      } else {
        results[group] = body;
      }
    }

    const structuredContent = grouped ? results : (single as Record<string, unknown>);
    return finish(
      'ok',
      { ...base, outcome: 'ok' },
      { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent },
    );
  };
}
