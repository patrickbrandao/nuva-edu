import { type Contract, ContractError, type ContractOperation } from './contract.ts';

/** Um esquema JSON Schema 2020-12 que vale sozinho: os `$ref` apontam para o próprio `$defs`. */
export type StandaloneSchema = Record<string, unknown>;

/** De onde vem cada argumento do objeto único de entrada de uma operação. */
export interface OperationArgument {
  in: 'path' | 'query' | 'header' | 'body';
  /** Nome no contrato: o do parâmetro (`Idempotency-Key`) ou o da propriedade do corpo. */
  name: string;
}

/** Os argumentos de uma operação já separados, no formato de `app.invokeOperation`. */
export interface SplitOperationInput {
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  /** `undefined` quando a operação não tem corpo, ou o corpo é opcional e nada dele veio. */
  body: Record<string, unknown> | undefined;
}

export interface OperationInput {
  /**
   * Parâmetros de caminho, de consulta, de cabeçalho e propriedades do corpo JSON num só objeto.
   * Cabeçalho entra em camelCase (`Idempotency-Key` vira `idempotencyKey`).
   */
  schema: StandaloneSchema;
  /** Cada argumento do esquema e onde ele vai na requisição. */
  arguments: Readonly<Record<string, OperationArgument>>;
  /**
   * Separa os argumentos recebidos. Nome que o esquema não conhece vai para o corpo (ou para a
   * consulta, se a operação não tem corpo): a validação do contrato decide, como na rota.
   */
  split(input: Readonly<Record<string, unknown>>): SplitOperationInput;
}

/** Palavras do OpenAPI que não são de JSON Schema: saem do esquema devolvido. */
const OPENAPI_ONLY = new Set(['example', 'discriminator', 'xml', 'externalDocs']);
/** Palavras cujo valor é um esquema. */
const SCHEMA_KEYWORDS = new Set([
  'items',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'contentSchema',
]);
/** Palavras cujo valor é uma lista de esquemas. */
const SCHEMA_LIST_KEYWORDS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
/** Palavras cujo valor é um mapa de nome para esquema. */
const SCHEMA_MAP_KEYWORDS = new Set([
  'properties',
  'patternProperties',
  'dependentSchemas',
  '$defs',
]);

const COMPONENT_PREFIX = '#/components/schemas/';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unescapePointer(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Copia esquemas do contrato para fora dele: troca `#/components/schemas/X` por `#/$defs/X`,
 * junta em `defs` os componentes alcançados e tira as palavras que só o OpenAPI entende.
 */
function createBundler(contract: Contract, where: string) {
  const components = isRecord(contract.document.components) ? contract.document.components : {};
  const declared = isRecord(components.schemas) ? components.schemas : {};
  const defs: Record<string, unknown> = {};

  const copy = (schema: unknown): unknown => {
    if (!isRecord(schema)) {
      // `true`, `false` ou valor fora do padrão: vai como está.
      return schema;
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
      if (OPENAPI_ONLY.has(key) || key.startsWith('x-')) {
        continue;
      }
      if (key === '$ref') {
        if (typeof value !== 'string' || !value.startsWith(COMPONENT_PREFIX)) {
          throw new ContractError(`${where}: referência não suportada: ${String(value)}`);
        }
        const pointer = value.slice(COMPONENT_PREFIX.length);
        const name = unescapePointer(pointer);
        if (pointer.includes('/') || !Object.hasOwn(declared, name)) {
          throw new ContractError(`${where}: referência sem destino: ${value}`);
        }
        if (!Object.hasOwn(defs, name)) {
          // Reserva o nome antes de descer: esquema recursivo não entra em laço.
          defs[name] = true;
          defs[name] = copy(declared[name]);
        }
        result.$ref = `#/$defs/${pointer}`;
      } else if (SCHEMA_KEYWORDS.has(key)) {
        result[key] = copy(value);
      } else if (SCHEMA_LIST_KEYWORDS.has(key) && Array.isArray(value)) {
        result[key] = value.map(copy);
      } else if (SCHEMA_MAP_KEYWORDS.has(key) && isRecord(value)) {
        result[key] = Object.fromEntries(
          Object.entries(value).map(([name, entry]) => [name, copy(entry)]),
        );
      } else {
        result[key] = structuredClone(value);
      }
    }
    return result;
  };

  /** O esquema por trás de uma cadeia de `$ref`, ainda no formato do contrato. */
  const resolve = (schema: unknown): unknown => {
    let current = schema;
    for (let hops = 0; isRecord(current) && typeof current.$ref === 'string'; hops += 1) {
      const ref = current.$ref;
      const name = unescapePointer(ref.slice(COMPONENT_PREFIX.length));
      if (!ref.startsWith(COMPONENT_PREFIX) || !Object.hasOwn(declared, name) || hops > 20) {
        throw new ContractError(`${where}: referência não suportada ou circular: ${ref}`);
      }
      current = declared[name];
    }
    return current;
  };

  const finish = (schema: Record<string, unknown>): StandaloneSchema =>
    Object.keys(defs).length > 0 ? { ...schema, $defs: defs } : schema;

  return { copy, resolve, finish };
}

function jsonBody(operation: ContractOperation) {
  const content = operation.requestBody?.content ?? {};
  const mediaType =
    'application/json' in content
      ? 'application/json'
      : Object.keys(content).find((type) => type.endsWith('+json'));
  return mediaType === undefined ? undefined : content[mediaType];
}

/** `Idempotency-Key` → `idempotencyKey`. */
function headerArgument(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
}

/**
 * Lê do contrato a entrada de uma operação como um objeto só: parâmetros de caminho, de consulta
 * e de cabeçalho e as propriedades do corpo JSON. É a base do esquema de entrada de uma
 * ferramenta MCP (spec 027); a validação que vale continua sendo a do contrato, na execução.
 *
 * Lança `ContractError` se dois argumentos ficarem com o mesmo nome, ou se o corpo JSON não for
 * um objeto com `properties` (corpo com `allOf`/`oneOf`/`anyOf`, lista ou valor solto não tem
 * como virar argumentos).
 */
export function operationInputSchema(contract: Contract, operationId: string): OperationInput {
  const operation = contract.operation(operationId);
  const where = `${contract.source} ${operation.key}`;
  const bundler = createBundler(contract, where);
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const args: Record<string, OperationArgument> = {};

  const add = (
    argument: string,
    source: OperationArgument,
    schema: unknown,
    isRequired: boolean,
  ) => {
    const taken = args[argument];
    if (taken) {
      throw new ContractError(
        `${where}: o argumento "${argument}" aparece duas vezes na entrada (${taken.in} e ${source.in}).`,
      );
    }
    args[argument] = source;
    properties[argument] = bundler.copy(schema);
    if (isRequired) {
      required.push(argument);
    }
  };

  for (const param of operation.parameters) {
    if (param.in === 'cookie') {
      continue;
    }
    const argument = param.in === 'header' ? headerArgument(param.name) : param.name;
    add(argument, { in: param.in, name: param.name }, param.schema, param.required);
  }

  let additionalProperties: unknown = false;
  const bodyRequired = operation.requestBody?.required === true;
  const rawBody = jsonBody(operation);
  if (rawBody !== undefined && rawBody !== null) {
    const body = bundler.resolve(rawBody);
    const composed = isRecord(body)
      ? ['allOf', 'anyOf', 'oneOf', 'not', 'if'].filter((keyword) => keyword in body)
      : [];
    if (!isRecord(body) || !isRecord(body.properties) || composed.length > 0) {
      throw new ContractError(
        `${where}: o corpo JSON não é um objeto simples com "properties"; não dá para juntá-lo aos parâmetros.`,
      );
    }
    const bodyRequiredNames = new Set(
      bodyRequired && Array.isArray(body.required) ? body.required.map(String) : [],
    );
    for (const [name, schema] of Object.entries(body.properties)) {
      add(name, { in: 'body', name }, schema, bodyRequiredNames.has(name));
    }
    if (body.additionalProperties !== undefined && body.additionalProperties !== false) {
      additionalProperties = bundler.copy(body.additionalProperties);
    }
  }

  const hasBody = operation.requestBody !== null;
  return {
    schema: bundler.finish({
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties,
    }),
    arguments: args,
    split(input) {
      const result: SplitOperationInput = { params: {}, query: {}, headers: {}, body: undefined };
      const body: Record<string, unknown> = {};
      let bodyKeys = 0;
      const put = (target: Record<string, unknown>, name: string, value: unknown) => {
        // `defineProperty`: um argumento chamado `__proto__` vira campo, não protótipo.
        Object.defineProperty(target, name, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      };
      for (const [argument, value] of Object.entries(input)) {
        if (value === undefined) {
          continue;
        }
        const source = Object.hasOwn(args, argument) ? args[argument] : undefined;
        if (source?.in === 'path') {
          put(result.params, source.name, value);
        } else if (source?.in === 'query' || (!source && !hasBody)) {
          put(result.query, source?.name ?? argument, value);
        } else if (source?.in === 'header') {
          result.headers[source.name] = String(value);
        } else {
          put(body, source?.name ?? argument, value);
          bodyKeys += 1;
        }
      }
      if (hasBody && (bodyKeys > 0 || bodyRequired)) {
        result.body = body;
      }
      return result;
    },
  };
}

/**
 * Esquema do corpo JSON da resposta de sucesso de uma operação (a de menor status `2XX`), ou
 * `null` quando ela não tem corpo (`204`) ou o corpo não é JSON.
 */
export function operationOutputSchema(
  contract: Contract,
  operationId: string,
): StandaloneSchema | null {
  const operation = contract.operation(operationId);
  const success = operation.responses
    .filter((response) => /^2\d\d$/.test(response.status))
    .sort((a, b) => a.status.localeCompare(b.status))[0];
  if (!success) {
    return null;
  }
  const mediaType =
    'application/json' in success.content
      ? 'application/json'
      : Object.keys(success.content).find((type) => type.endsWith('+json'));
  const schema = mediaType === undefined ? null : success.content[mediaType];
  if (schema === undefined || schema === null) {
    return null;
  }
  const bundler = createBundler(contract, `${contract.source} ${operation.key}`);
  const copied = bundler.copy(schema);
  return bundler.finish(isRecord(copied) ? copied : {});
}
