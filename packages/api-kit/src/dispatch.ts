import { type FieldError, REQUEST_ID_HEADER } from '@nuva-edu/core';
import type { FastifyRequest } from 'fastify';
import type { ClientAddress } from './client-ip.ts';
import type { ContractOperation } from './contract.ts';

/**
 * Quem responde por uma chamada interna (`app.invokeOperation`): já autenticado por quem chama
 * (na `admin-api`, a chave MCP e o emissor dela). A API declara os campos:
 *
 * ```ts
 * declare module '@nuva-edu/api-kit' {
 *   interface InternalPrincipal { userId: string; mcpKeyId: string }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: ponto de extensão preenchido por quem usa o pacote.
export interface InternalPrincipal {}

/** O que a rota enxerga em `request.internalCall` quando foi chamada por dentro do processo. */
export interface InternalCall {
  readonly principal: InternalPrincipal;
}

/** O que o autorizador das chamadas internas recebe. */
export interface InternalAuthorizationContext {
  operation: ContractOperation;
  /** Ações de `x-permission` da operação (vazio se o contrato não declara). */
  permissions: readonly string[];
  principal: InternalPrincipal;
}

/**
 * Confere se o principal pode executar a operação, no lugar dos tratadores de segurança do
 * contrato (`sessionCookie`, `csrfToken`), que não rodam na chamada interna. Para recusar, lança
 * `permissionDenied()` (ou outro `DomainError`); a recusa segue o caminho da rota: problem+json
 * e o gancho `onPermissionDenied`.
 */
export type InternalAuthorizer = (
  request: FastifyRequest,
  context: InternalAuthorizationContext,
) => void | Promise<void>;

export interface InvokeOperationInput {
  /** Parâmetros de caminho, pelo nome do contrato. */
  params?: Readonly<Record<string, unknown>>;
  /** Parâmetros de consulta; lista vira parâmetro repetido. */
  query?: Readonly<Record<string, unknown>>;
  /** Corpo JSON da operação. */
  body?: unknown;
  /** Só cabeçalhos que a operação declara como parâmetro (`Idempotency-Key`). */
  headers?: Readonly<Record<string, string>>;
  principal: InternalPrincipal;
  /** `request.id` da requisição que originou a chamada (a de `/mcp`). */
  requestId: string;
  /** `request.client` da requisição que originou a chamada. */
  client: ClientAddress;
}

export interface InvokeOperationResult {
  status: number;
  /** Corpo JSON da resposta; `undefined` quando a resposta não tem corpo (`204`). */
  body: unknown;
  /** `true` quando `body` é um problem+json (resposta de erro). */
  problem: boolean;
}

function isJsonMediaType(mediaType: string): boolean {
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

/**
 * Por que a operação não pode ser despachada por dentro, ou `null` se pode. Ficam de fora o
 * corpo que não é JSON (multipart, formulário) e a resposta de sucesso que não é JSON (fluxo
 * SSE, imagem, PDF, CSV).
 */
export function internalDispatchBlocker(operation: ContractOperation): string | null {
  const bodyTypes = Object.keys(operation.requestBody?.content ?? {});
  if (bodyTypes.length > 0 && !bodyTypes.some(isJsonMediaType)) {
    return `o corpo é ${bodyTypes.join(' ou ')}, não JSON`;
  }
  for (const response of operation.responses) {
    if (!/^2/.test(response.status)) {
      continue;
    }
    const other = Object.keys(response.content).filter((mediaType) => !isJsonMediaType(mediaType));
    if (other.length > 0) {
      return `a resposta ${response.status} é ${other.join(' ou ')}, não JSON`;
    }
  }
  return null;
}

export interface InjectionTarget {
  url: string;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  payload: string | undefined;
}

function isScalar(value: unknown): value is string | number | boolean | bigint {
  return ['string', 'number', 'boolean', 'bigint'].includes(typeof value);
}

/**
 * Monta a requisição equivalente à chamada. Parâmetro de caminho ausente ou vazio e valor de
 * consulta que não cabe numa URL não têm requisição HTTP equivalente: voltam como campos
 * recusados, para o chamador responder `400 validation_failed`. Cabeçalho que a operação não
 * declara é erro de programação.
 */
export function buildInjectionTarget(
  operation: ContractOperation,
  input: InvokeOperationInput,
): { target: InjectionTarget } | { errors: FieldError[] } {
  const errors: FieldError[] = [];
  const params = input.params ?? {};
  const url = operation.path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (!isScalar(value) || String(value) === '') {
      errors.push({ path: `path.${name}`, message: 'Campo obrigatório.' });
      return '';
    }
    return encodeURIComponent(String(value));
  });

  const query: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value === undefined || value === null) {
      continue;
    }
    if (isScalar(value)) {
      query[name] = String(value);
    } else if (Array.isArray(value) && value.every(isScalar)) {
      query[name] = value.map(String);
    } else {
      errors.push({ path: `query.${name}`, message: 'Valor inválido.' });
    }
  }

  const declared = new Set(
    operation.parameters
      .filter((param) => param.in === 'header')
      .map((param) => param.name.toLowerCase()),
  );
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    const lower = name.toLowerCase();
    if (!declared.has(lower)) {
      throw new TypeError(
        `invokeOperation("${operation.operationId}"): o cabeçalho "${name}" não é parâmetro da operação.`,
      );
    }
    headers[lower] = String(value);
  }
  headers[REQUEST_ID_HEADER] = input.requestId;

  let payload: string | undefined;
  if (input.body !== undefined) {
    payload = JSON.stringify(input.body);
    headers['content-type'] = 'application/json';
  }
  return errors.length > 0 ? { errors } : { target: { url, query, headers, payload } };
}
