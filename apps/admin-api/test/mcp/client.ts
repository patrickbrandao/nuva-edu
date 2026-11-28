import { randomUUID } from 'node:crypto';
import { type Actor, callAs } from '../actors.ts';
import type { TestApp } from '../helpers.ts';

// Cliente MCP dos testes: JSON-RPC direto por `app.inject` (o cliente do SDK não está no
// lockfile da admin-api). Fala o Streamable HTTP sem sessão: cada chamada é um `POST /mcp`.

export const MCP_URL = '/mcp';
export const PROTOCOL_VERSION = '2025-06-18';

/**
 * Ferramentas que a tabela da spec 027 dá só ao `admin` (coluna "Papel"), entre as que já
 * existem: o `manager` não as vê na lista e é recusado se as chamar.
 */
export const ADMIN_ONLY_TOOLS: readonly string[] = [
  'users_set_role',
  'products_set_price',
  'orders_refund',
  'plans_list',
  'plans_create',
  'plans_update',
  'coupons_list',
  'coupons_create',
  'coupons_update',
  'jobs_failed_list',
  'webhooks_failed_list',
  'audit_search',
  'settings_get',
  'settings_update',
];

/** Todo valor de chave emitido nos testes: a varredura do log e da auditoria o procura. */
export const issuedKeys: string[] = [];

/** Emite uma chave pela rota do painel, como o usuário faria. */
export async function issueKey(test: TestApp, as: Actor, payload: object = {}): Promise<string> {
  const response = await callAs(test, {
    method: 'POST',
    url: '/api/v1/mcp-keys',
    as,
    payload: { name: `Chave ${randomUUID().slice(0, 8)}`, ...payload },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Emissão de chave falhou: ${response.statusCode} ${response.body}`);
  }
  const { key } = response.json() as { key: string };
  issuedKeys.push(key);
  return key;
}

export interface RpcResponse {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
  /** A mensagem JSON-RPC da resposta (de um corpo JSON ou do último evento SSE). */
  message: {
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  } | null;
}

let rpcId = 0;

export interface RpcOptions {
  key?: string | null;
  ip?: string;
  headers?: Record<string, string>;
}

/** O último `data:` de um corpo SSE, ou o corpo JSON. */
function parseMessage(contentType: string, body: string): RpcResponse['message'] {
  if (body === '') {
    return null;
  }
  if (contentType.includes('text/event-stream')) {
    const data = body
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trim())
      .filter((line) => line !== '');
    const last = data.at(-1);
    return last === undefined ? null : (JSON.parse(last) as RpcResponse['message']);
  }
  return contentType.includes('json') ? (JSON.parse(body) as RpcResponse['message']) : null;
}

/** Uma requisição JSON-RPC a `/mcp`. */
export async function rpc(
  test: TestApp,
  method: string,
  params: Record<string, unknown> | undefined,
  options: RpcOptions = {},
): Promise<RpcResponse> {
  rpcId += 1;
  const response = await test.app.inject({
    method: 'POST',
    url: MCP_URL,
    remoteAddress: options.ip ?? '203.0.113.40',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': PROTOCOL_VERSION,
      'user-agent': 'cliente-mcp-de-teste/1.0',
      ...(options.key ? { authorization: `Bearer ${options.key}` } : {}),
      ...options.headers,
    },
    payload: { jsonrpc: '2.0', id: rpcId, method, ...(params === undefined ? {} : { params }) },
  });
  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body: response.body,
    message: parseMessage(String(response.headers['content-type'] ?? ''), response.body),
  };
}

export interface ToolResult {
  isError: boolean;
  text: string;
  /** O texto como JSON, quando é JSON. */
  json: Record<string, unknown> | null;
  structuredContent: Record<string, unknown> | undefined;
  /** Erro do protocolo (ferramenta desconhecida), quando não houve resultado. */
  protocolError: { code: number; message: string } | undefined;
  raw: RpcResponse;
}

/** `tools/call` de uma ferramenta. */
export async function callTool(
  test: TestApp,
  key: string,
  name: string,
  args: Record<string, unknown> = {},
  options: RpcOptions = {},
): Promise<ToolResult> {
  const raw = await rpc(test, 'tools/call', { name, arguments: args }, { ...options, key });
  const result = raw.message?.result as
    | { isError?: boolean; content?: { type: string; text: string }[]; structuredContent?: unknown }
    | undefined;
  const text = result?.content?.find((block) => block.type === 'text')?.text ?? '';
  let json: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    json =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  return {
    isError: result?.isError === true,
    text,
    json,
    structuredContent: result?.structuredContent as Record<string, unknown> | undefined,
    protocolError: raw.message?.error,
    raw,
  };
}

/** Os nomes das ferramentas de `tools/list`, em ordem alfabética. */
export async function listToolNames(test: TestApp, key: string): Promise<string[]> {
  const raw = await rpc(test, 'tools/list', {}, { key });
  const tools = (raw.message?.result?.tools ?? []) as { name: string }[];
  return tools.map((tool) => tool.name).sort();
}

/** Registros `mcp.tool_call` de uma chave, do mais antigo ao mais novo. */
export function toolCallsOf(test: TestApp, mcpKeyId: string) {
  return test.db
    .selectFrom('auditLog')
    .selectAll()
    .where('mcpKeyId', '=', mcpKeyId)
    .where('action', '=', 'mcp.tool_call')
    .orderBy('id')
    .execute();
}

/** O `id` de uma chave pelo valor (o prefixo guardado em claro). */
export async function keyIdOf(test: TestApp, key: string): Promise<string> {
  const row = await test.db
    .selectFrom('mcpKeys')
    .select('id')
    .where('keyPrefix', '=', key.slice('nuva_mcp_'.length, 'nuva_mcp_'.length + 8))
    .executeTakeFirstOrThrow();
  return row.id;
}
