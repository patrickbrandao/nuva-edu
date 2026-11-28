import {
  type Contract,
  type OperationInput,
  operationInputSchema,
  operationOutputSchema,
  type StandaloneSchema,
} from '@nuva-edu/api-kit';
import { USER_TOOLS } from './tools/users.ts';

// Catálogo de ferramentas do MCP (spec 027, "Catálogo de ferramentas"; ADR 0031, item 4): cada
// ferramenta é um descritor que aponta para uma operação do contrato da admin-api. O esquema de
// entrada e o de saída saem do contrato; a permissão é a `x-permission` da operação. Aqui não
// há regra de negócio: ferramenta nova é um descritor, e só entra a operação listada na spec.

/** Um descritor do catálogo. */
export interface ToolDescriptor {
  /** `dominio_acao`, em inglês. */
  name: string;
  title: string;
  /** Em português: é o que o agente lê para decidir quando usar a ferramenta. */
  description: string;
  /** `operationId` da operação espelhada. */
  operation: string;
  /** Dicas para o cliente; quem autoriza é a permissão. Sem valor: escrita não destrutiva. */
  kind?: 'read' | 'destructive';
  /**
   * `target_type` do registro `mcp.tool_call` quando a operação tem um `id` no caminho; o alvo
   * é o argumento `argument` (padrão `id`).
   */
  target?: { type: string; argument?: string };
  /**
   * Recusa com o erro de permissão antes do despacho o que a spec diz que não existe no MCP
   * (promover a `admin`). Não é regra de negócio: a operação continua valendo no painel.
   */
  refuse?: (args: Readonly<Record<string, unknown>>) => boolean;
}

/** Uma ferramenta pronta: o descritor mais o que foi lido do contrato. */
export interface CatalogTool {
  descriptor: ToolDescriptor;
  name: string;
  operationId: string;
  /** Ações de `x-permission` da operação: o papel precisa de todas. */
  permissions: readonly string[];
  input: OperationInput;
  /** Esquema do `structuredContent` de sucesso. */
  outputSchema: StandaloneSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
}

export interface McpCatalog {
  tools: readonly CatalogTool[];
  /** Operações que o despacho interno aceita: só as do catálogo. */
  operationIds: ReadonlySet<string>;
  get(name: string): CatalogTool | undefined;
}

/** Todos os descritores, na ordem da tabela da spec 027. */
export const TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [...USER_TOOLS];

/**
 * Operações que nunca viram ferramenta (spec 027, "Regras do catálogo"; ADR 0031, item 7; ADR
 * 0002): senha, chaves MCP, sessão e login, imagem e fluxo. O catálogo não sobe com uma delas,
 * e o teste de guarda confere a lista inteira contra o contrato.
 */
export const FORBIDDEN_OPERATIONS: readonly string[] = [
  'revealUserPassword',
  'setUserPassword',
  'listMcpKeys',
  'createMcpKey',
  'revokeMcpKey',
  'listUserMcpKeys',
];

/** Trechos de caminho cujas operações nunca viram ferramenta, mesmo as que ainda vão existir. */
export const FORBIDDEN_PATH_PATTERN =
  /\/password(\/|$)|\/mcp-keys(\/|$)|\/sessions?(\/|$)|^\/api\/v1\/auth\/|\/images(\/|$)|\/stream(\/|$)/;

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resultado das operações sem corpo (`204`): `{ "ok": true }` (spec 027). */
export const EMPTY_RESULT_SCHEMA: StandaloneSchema = {
  type: 'object',
  properties: { ok: { type: 'boolean', const: true } },
  required: ['ok'],
  additionalProperties: false,
};

/**
 * O esquema de saída com a raiz à vista: `{ $ref, $defs }` vira o esquema referido, e a raiz
 * composta (`allOf` de uma página) ganha `type: object`. O `structuredContent` do MCP é sempre
 * um objeto, e o SDK embrulha em `{ result }` o esquema cuja raiz não diz isso. Resposta que não
 * é objeto não tem como ser resultado de ferramenta: o catálogo não sobe com ela.
 */
function outputSchemaOf(contract: Contract, operationId: string): StandaloneSchema {
  const schema = operationOutputSchema(contract, operationId);
  if (schema === null) {
    return EMPTY_RESULT_SCHEMA;
  }
  let root: Record<string, unknown> = schema;
  const { $ref, $defs, ...rest } = schema;
  if (typeof $ref === 'string' && Object.keys(rest).length === 0 && isRecord($defs)) {
    const referred = $defs[$ref.slice('#/$defs/'.length)];
    if (isRecord(referred)) {
      root = { ...referred, $defs };
    }
  }
  const composed = Array.isArray(root.allOf) || isRecord(root.properties);
  if (root.type === undefined && composed) {
    root = { type: 'object', ...root };
  }
  if (root.type !== 'object') {
    throw new TypeError(
      `A operação "${operationId}" não responde um objeto JSON: não pode ser espelhada por ferramenta MCP.`,
    );
  }
  return root;
}

/**
 * Lê do contrato o que cada descritor espelha. Lança (o serviço não sobe) se um nome se repete
 * ou foge do formato, se a operação não existe ou se é uma das proibidas.
 */
export function buildMcpCatalog(
  contract: Contract,
  descriptors: readonly ToolDescriptor[] = TOOL_DESCRIPTORS,
): McpCatalog {
  const forbidden = new Set(FORBIDDEN_OPERATIONS);
  const byName = new Map<string, CatalogTool>();
  for (const descriptor of descriptors) {
    const { name } = descriptor;
    if (!TOOL_NAME_PATTERN.test(name) || name.length > 64) {
      throw new TypeError(`Ferramenta MCP com nome fora do formato dominio_acao: "${name}".`);
    }
    if (byName.has(name)) {
      throw new TypeError(`Ferramenta MCP repetida: "${name}".`);
    }
    const operation = contract.operation(descriptor.operation);
    if (forbidden.has(operation.operationId) || FORBIDDEN_PATH_PATTERN.test(operation.path)) {
      throw new TypeError(
        `A ferramenta MCP "${name}" aponta para "${operation.operationId}", que nunca vira ferramenta (spec 027).`,
      );
    }
    byName.set(name, {
      descriptor,
      name,
      operationId: operation.operationId,
      permissions: operation.permissions,
      input: operationInputSchema(contract, operation.operationId),
      outputSchema: outputSchemaOf(contract, operation.operationId),
      annotations: {
        readOnlyHint: descriptor.kind === 'read',
        destructiveHint: descriptor.kind === 'destructive',
      },
    });
  }
  const tools = [...byName.values()];
  return {
    tools,
    operationIds: new Set(tools.map((tool) => tool.operationId)),
    get: (name) => byName.get(name),
  };
}
