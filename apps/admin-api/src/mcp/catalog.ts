import { isDeepStrictEqual } from 'node:util';
import {
  type Contract,
  type OperationInput,
  operationInputSchema,
  operationOutputSchema,
  type SplitOperationInput,
  type StandaloneSchema,
} from '@nuva-edu/api-kit';
import type { FieldError } from '@nuva-edu/core';
import { CATALOG_TOOLS } from './tools/catalog.ts';
import { COMMUNITY_TOOLS } from './tools/community.ts';
import { OPERATIONS_TOOLS } from './tools/operations.ts';
import { SALES_TOOLS } from './tools/sales.ts';
import { USER_TOOLS } from './tools/users.ts';

// Catálogo de ferramentas do MCP (spec 027, "Catálogo de ferramentas"; ADR 0031, item 4): cada
// ferramenta é um descritor que aponta para uma operação do contrato da admin-api. O esquema de
// entrada e o de saída saem do contrato; a permissão é a `x-permission` da operação. Aqui não
// há regra de negócio: ferramenta nova é um descritor, e só entra a operação listada na spec.

/** Ferramenta que escolhe a operação por um argumento (`products_delete`, pelo `type`). */
export interface OperationChoice {
  /** Nome do argumento que escolhe; não pode ser argumento de nenhuma das operações. */
  argument: string;
  /** Texto do argumento no esquema de entrada. */
  description: string;
  /** Valor do argumento → `operationId`. */
  options: Readonly<Record<string, string>>;
}

/**
 * Ferramenta que reúne operações por grupo (`settings_get`, `settings_update`): cada grupo é uma
 * operação do contrato, e o resultado é `{ grupo: resposta da operação }`.
 */
export interface OperationGroups {
  /** Nome do grupo (chave do resultado e, em `sent`, do argumento) → `operationId`. */
  groups: Readonly<Record<string, string>>;
  /**
   * `all`: executa todas, sem argumentos (leitura reunida). `sent`: executa só os grupos
   * enviados, cada um com o corpo da própria operação, na ordem de `groups`.
   */
  mode: 'all' | 'sent';
  /** Texto de cada grupo no esquema de entrada (`sent`). */
  descriptions?: Readonly<Record<string, string>>;
}

/** Um descritor do catálogo. */
export interface ToolDescriptor {
  /** `dominio_acao`, em inglês. */
  name: string;
  title: string;
  /** Em português: é o que o agente lê para decidir quando usar a ferramenta. */
  description: string;
  /**
   * `operationId` da operação espelhada, a escolha entre poucas por um argumento, ou a reunião
   * de operações por grupo.
   */
  operation: string | OperationChoice | OperationGroups;
  /**
   * Especialização: do corpo da operação, só estes campos são argumentos da ferramenta
   * (`products_set_price` envia só `priceCents` e `version`). Qualquer outro é recusado.
   */
  body?: readonly string[];
  /**
   * Especialização: argumentos que a ferramenta fixa (`jobs_failed_list` é `listOpsJobs` com o
   * estado de falha). Saem do esquema de entrada e são recusados se vierem na chamada.
   */
  fixed?: Readonly<Record<string, unknown>>;
  /** Argumentos que a especialização exige além dos obrigatórios da operação. */
  required?: readonly string[];
  /**
   * Ações exigidas além das de `x-permission`, quando a regra do núcleo para o que a ferramenta
   * envia pede mais do que a operação (mudar preço exige `product.set_price`): a lista por
   * papel mostra só o que o papel consegue fazer. Quem decide continua sendo o núcleo.
   */
  requires?: readonly string[];
  /** Dicas para o cliente; quem autoriza é a permissão. Sem valor: escrita não destrutiva. */
  kind?: 'read' | 'destructive';
  /**
   * Alvo do registro `mcp.tool_call` quando a operação tem um `id` no caminho: `type` é o
   * `target_type` (ou `typeFrom`, o argumento que o diz, numa ferramenta de escolha) e o `id`
   * vem do argumento `argument` (padrão `id`).
   */
  target?: { type?: string; typeFrom?: string; argument?: string };
  /**
   * Recusa com o erro de permissão antes do despacho o que a spec diz que não existe no MCP
   * (promover a `admin`). Não é regra de negócio: a operação continua valendo no painel.
   */
  refuse?: (args: Readonly<Record<string, unknown>>) => boolean;
}

/** Uma operação que a ferramenta pode executar. */
export interface ToolVariant {
  operationId: string;
  /** Ações de `x-permission` da operação: o papel precisa de todas. */
  permissions: readonly string[];
  input: OperationInput;
}

/** Uma operação de uma ferramenta de grupos, pronta para o despacho. */
export interface ResolvedGroupCall {
  group: string;
  variant: ToolVariant;
  input: SplitOperationInput;
}

/**
 * Os argumentos de uma chamada, prontos para o despacho, ou o que há de errado neles. A
 * ferramenta de grupos devolve uma operação por grupo, na ordem em que são executadas.
 */
export type ResolvedToolCall =
  | { variant: ToolVariant; input: SplitOperationInput }
  | { groups: ResolvedGroupCall[] }
  | { errors: FieldError[] };

/** Uma ferramenta pronta: o descritor mais o que foi lido do contrato. */
export interface CatalogTool {
  descriptor: ToolDescriptor;
  name: string;
  /** As operações que a ferramenta alcança: uma, ou uma por opção da escolha. */
  variants: readonly ToolVariant[];
  /** `descriptor.requires`: exigidas em toda chamada. */
  requires: readonly string[];
  /**
   * A ferramenta executa todas as operações em toda chamada (grupos em modo `all`): o papel
   * precisa das permissões de todas, e não só das de uma.
   */
  needsAllVariants: boolean;
  /** Esquema de entrada anunciado, derivado do contrato. */
  inputSchema: StandaloneSchema;
  /** Esquema do `structuredContent` de sucesso. */
  outputSchema: StandaloneSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  /** Escolhe a operação e separa os argumentos; a validação que vale é a do contrato, na rota. */
  resolve(args: Readonly<Record<string, unknown>>): ResolvedToolCall;
}

export interface McpCatalog {
  tools: readonly CatalogTool[];
  /** Operações que o despacho interno aceita: só as do catálogo. */
  operationIds: ReadonlySet<string>;
  get(name: string): CatalogTool | undefined;
}

/** Todos os descritores, na ordem da tabela da spec 027. */
export const TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  ...USER_TOOLS,
  ...CATALOG_TOOLS,
  ...SALES_TOOLS,
  ...COMMUNITY_TOOLS,
  ...OPERATIONS_TOOLS,
];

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

/** Junta os `$defs` de vários esquemas do mesmo contrato (mesmo nome, mesmo esquema). */
function mergeDefs(schemas: readonly Record<string, unknown>[]): Record<string, unknown> {
  const defs: Record<string, unknown> = {};
  for (const schema of schemas) {
    if (isRecord(schema.$defs)) {
      Object.assign(defs, schema.$defs);
    }
  }
  return Object.keys(defs).length > 0 ? { $defs: defs } : {};
}

type Fail = (reason: string) => never;

/** A operação de uma ferramenta, lida do contrato; as proibidas impedem a montagem. */
function variantOf(contract: Contract, operationId: string, fail: Fail): ToolVariant {
  const operation = contract.operation(operationId);
  if (
    FORBIDDEN_OPERATIONS.includes(operation.operationId) ||
    FORBIDDEN_PATH_PATTERN.test(operation.path)
  ) {
    fail(`aponta para "${operation.operationId}", que nunca vira ferramenta (spec 027)`);
  }
  return {
    operationId: operation.operationId,
    permissions: operation.permissions,
    input: operationInputSchema(contract, operation.operationId),
  };
}

function annotationsOf(descriptor: ToolDescriptor): CatalogTool['annotations'] {
  return {
    readOnlyHint: descriptor.kind === 'read',
    destructiveHint: descriptor.kind === 'destructive',
  };
}

/**
 * Ferramenta de grupos: o resultado é um objeto com a resposta de cada operação sob o nome do
 * grupo. Em `all` não há argumentos (as operações não podem ter nenhum); em `sent` cada grupo
 * enviado é o corpo da operação dele, e ao menos um é exigido.
 */
function buildGroupedTool(
  contract: Contract,
  descriptor: ToolDescriptor,
  grouped: OperationGroups,
  fail: Fail,
): CatalogTool {
  const names = Object.keys(grouped.groups);
  if (names.length === 0) {
    fail('a reunião de operações não tem grupos');
  }
  if (descriptor.body || descriptor.fixed || descriptor.required || descriptor.target) {
    fail('ferramenta de grupos não aceita body, fixed, required nem target');
  }
  const variants = names.map((group) => variantOf(contract, grouped.groups[group] as string, fail));
  const byGroup = new Map(names.map((group, index) => [group, variants[index] as ToolVariant]));
  const all = grouped.mode === 'all';

  const inputProperties: Record<string, unknown> = {};
  for (const [group, variant] of byGroup) {
    const sources = Object.values(variant.input.arguments);
    if (all && sources.length > 0) {
      fail(`a operação "${variant.operationId}" tem argumentos e não cabe numa leitura reunida`);
    }
    if (!all) {
      if (sources.length === 0 || sources.some((source) => source.in !== 'body')) {
        fail(`o grupo "${group}" precisa de uma operação só com corpo JSON`);
      }
      const { $defs: _defs, ...schema } = variant.input.schema;
      const description = grouped.descriptions?.[group];
      inputProperties[group] = description === undefined ? schema : { ...schema, description };
    }
  }
  const inputSchema: StandaloneSchema = all
    ? { type: 'object', properties: {}, additionalProperties: false }
    : {
        type: 'object',
        properties: inputProperties,
        minProperties: 1,
        additionalProperties: false,
        ...mergeDefs(variants.map((variant) => variant.input.schema)),
      };

  const outputs = variants.map((variant) => outputSchemaOf(contract, variant.operationId));
  const outputSchema: StandaloneSchema = {
    type: 'object',
    properties: Object.fromEntries(
      names.map((group, index) => {
        const { $defs: _defs, ...root } = outputs[index] as StandaloneSchema;
        return [group, root];
      }),
    ),
    // Em `sent` só voltam os grupos enviados.
    ...(all ? { required: names } : {}),
    additionalProperties: false,
    ...mergeDefs(outputs),
  };

  const invalid = (argument: string, message: string): ResolvedToolCall => ({
    errors: [{ path: `arguments.${argument}`, message }],
  });
  return {
    descriptor,
    name: descriptor.name,
    variants,
    requires: descriptor.requires ?? [],
    needsAllVariants: all,
    inputSchema,
    outputSchema,
    annotations: annotationsOf(descriptor),
    resolve(args) {
      for (const argument of Object.keys(args)) {
        if (all || !byGroup.has(argument)) {
          return invalid(argument, 'Argumento não aceito por esta ferramenta.');
        }
        if (!isRecord(args[argument])) {
          return invalid(argument, 'Deve ser um objeto com os campos do grupo.');
        }
      }
      const sent = all ? names : names.filter((group) => args[group] !== undefined);
      if (sent.length === 0) {
        return {
          errors: [{ path: 'arguments', message: `Envie ao menos um grupo: ${names.join(', ')}.` }],
        };
      }
      return {
        groups: sent.map((group) => {
          const variant = byGroup.get(group) as ToolVariant;
          const body = all ? {} : (args[group] as Record<string, unknown>);
          // O grupo inteiro é o corpo: campo desconhecido cai na validação do contrato.
          return { group, variant, input: variant.input.split(body) };
        }),
      };
    },
  };
}

function isOperationGroups(operation: ToolDescriptor['operation']): operation is OperationGroups {
  return typeof operation !== 'string' && 'groups' in operation;
}

function buildTool(contract: Contract, descriptor: ToolDescriptor): CatalogTool {
  const { name } = descriptor;
  const fail: Fail = (reason) => {
    throw new TypeError(`Ferramenta MCP "${name}": ${reason}.`);
  };
  if (isOperationGroups(descriptor.operation)) {
    return buildGroupedTool(contract, descriptor, descriptor.operation, fail);
  }
  const choice = typeof descriptor.operation === 'string' ? null : descriptor.operation;
  const operationIds =
    typeof descriptor.operation === 'string'
      ? [descriptor.operation]
      : Object.values(descriptor.operation.options);
  if (operationIds.length === 0) {
    fail('a escolha de operação não tem opções');
  }
  const variants = operationIds.map((operationId) => variantOf(contract, operationId, fail));
  const byOption = new Map(
    Object.keys(choice?.options ?? {}).map((option, index) => [option, variants[index]]),
  );

  // Os argumentos anunciados: os das operações, menos o corpo fora de `body` e os fixos.
  const bodyAllowed = descriptor.body === undefined ? null : new Set(descriptor.body);
  const fixed = descriptor.fixed ?? {};
  const properties: Record<string, unknown> = {};
  const requiredByVariant: Set<string>[] = [];
  for (const variant of variants) {
    const schema = variant.input.schema;
    const variantProperties = isRecord(schema.properties) ? schema.properties : {};
    for (const fixedName of Object.keys(fixed)) {
      if (!Object.hasOwn(variant.input.arguments, fixedName)) {
        fail(`o argumento fixo "${fixedName}" não existe em "${variant.operationId}"`);
      }
    }
    for (const field of bodyAllowed ?? []) {
      if (variant.input.arguments[field]?.in !== 'body') {
        fail(`o campo "${field}" não é do corpo de "${variant.operationId}"`);
      }
    }
    for (const [argument, source] of Object.entries(variant.input.arguments)) {
      if (Object.hasOwn(fixed, argument)) {
        continue;
      }
      if (source.in === 'body' && bodyAllowed !== null && !bodyAllowed.has(argument)) {
        continue;
      }
      if (argument === choice?.argument) {
        fail(`o argumento de escolha "${argument}" também é argumento de "${variant.operationId}"`);
      }
      const schemaOfArgument = variantProperties[argument];
      if (Object.hasOwn(properties, argument)) {
        if (!isDeepStrictEqual(properties[argument], schemaOfArgument)) {
          fail(`o argumento "${argument}" tem esquemas diferentes entre as operações`);
        }
      } else {
        properties[argument] = schemaOfArgument;
      }
    }
    requiredByVariant.push(
      new Set(Array.isArray(schema.required) ? schema.required.map(String) : []),
    );
  }
  // Obrigatório é o que todas as operações exigem, entre os argumentos anunciados.
  const required = Object.keys(properties).filter((argument) =>
    requiredByVariant.every((names) => names.has(argument)),
  );
  for (const argument of descriptor.required ?? []) {
    if (!Object.hasOwn(properties, argument)) {
      fail(`o argumento obrigatório "${argument}" não é argumento da ferramenta`);
    }
  }
  const requiredArguments = [
    ...new Set([...(choice ? [choice.argument] : []), ...required, ...(descriptor.required ?? [])]),
  ];
  const specialized = choice !== null || bodyAllowed !== null || Object.keys(fixed).length > 0;
  const single = variants[0] as ToolVariant;
  // Sem especialização o esquema é o da operação, inclusive `additionalProperties`.
  const inputSchema: StandaloneSchema = specialized
    ? {
        type: 'object',
        properties: {
          ...(choice
            ? {
                [choice.argument]: {
                  type: 'string',
                  enum: Object.keys(choice.options),
                  description: choice.description,
                },
              }
            : {}),
          ...properties,
        },
        ...(requiredArguments.length > 0 ? { required: requiredArguments } : {}),
        additionalProperties: false,
        ...mergeDefs(variants.map((variant) => variant.input.schema)),
      }
    : single.input.schema;

  const outputs = variants.map((variant) => outputSchemaOf(contract, variant.operationId));
  const firstOutput = outputs[0] as StandaloneSchema;
  const outputSchema: StandaloneSchema = outputs.every((output) =>
    isDeepStrictEqual(output, firstOutput),
  )
    ? firstOutput
    : {
        type: 'object',
        oneOf: outputs.map(({ $defs: _defs, ...root }) => root),
        ...mergeDefs(outputs),
      };

  const invalid = (argument: string, message: string): ResolvedToolCall => ({
    errors: [{ path: `arguments.${argument}`, message }],
  });
  return {
    descriptor,
    name,
    variants,
    requires: descriptor.requires ?? [],
    needsAllVariants: false,
    inputSchema,
    outputSchema,
    annotations: annotationsOf(descriptor),
    resolve(args) {
      let variant = single;
      const rest: Record<string, unknown> = { ...args };
      if (choice) {
        const value = args[choice.argument];
        const chosen = typeof value === 'string' ? byOption.get(value) : undefined;
        if (!chosen) {
          return invalid(
            choice.argument,
            value === undefined ? 'Campo obrigatório.' : 'Valor não permitido.',
          );
        }
        variant = chosen;
        delete rest[choice.argument];
      }
      if (specialized) {
        // A especialização é o que a ferramenta é: argumento fora dela não chega à operação.
        for (const argument of Object.keys(rest)) {
          if (!Object.hasOwn(properties, argument)) {
            return invalid(argument, 'Argumento não aceito por esta ferramenta.');
          }
        }
      }
      for (const argument of descriptor.required ?? []) {
        if (rest[argument] === undefined) {
          return invalid(argument, 'Campo obrigatório.');
        }
      }
      return { variant, input: variant.input.split({ ...rest, ...fixed }) };
    },
  };
}

/**
 * Lê do contrato o que cada descritor espelha. Lança (o serviço não sobe) se um nome se repete
 * ou foge do formato, se uma operação não existe ou é uma das proibidas, ou se a especialização
 * do descritor não confere com a operação.
 */
export function buildMcpCatalog(
  contract: Contract,
  descriptors: readonly ToolDescriptor[] = TOOL_DESCRIPTORS,
): McpCatalog {
  const byName = new Map<string, CatalogTool>();
  for (const descriptor of descriptors) {
    const { name } = descriptor;
    if (!TOOL_NAME_PATTERN.test(name) || name.length > 64) {
      throw new TypeError(`Ferramenta MCP com nome fora do formato dominio_acao: "${name}".`);
    }
    if (byName.has(name)) {
      throw new TypeError(`Ferramenta MCP repetida: "${name}".`);
    }
    byName.set(name, buildTool(contract, descriptor));
  }
  const tools = [...byName.values()];
  return {
    tools,
    operationIds: new Set(
      tools.flatMap((tool) => tool.variants.map((variant) => variant.operationId)),
    ),
    get: (name) => byName.get(name),
  };
}
