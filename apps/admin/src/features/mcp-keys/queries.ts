import {
  type AdminClient,
  type AdminOperations,
  type AdminSchemas,
  isApiError,
} from '@nuva-edu/api-client/admin';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useApi } from '../../api/client';
import { isPermissionDenied } from '../../api/problems';
import '../../i18n/bundles/mcpKeys';

/*
 * Chaves MCP do próprio usuário (spec 027, "Chaves"; `mcp_key.own`, de `manager` e `admin`). Quem
 * autoriza é a API: o item escondido do menu é conveniência, e a recusa (`403`, `404`, `409`,
 * `422`) é tratada onde aparece.
 *
 * O valor da chave (`McpKeyCreated.key`) só existe na resposta da emissão. Ele não passa por
 * estas consultas nem pelo cache do TanStack Query: a emissão é uma função simples, chamada por
 * `useAction`, e o valor vive só no estado do diálogo que o mostra.
 */
export type McpKey = AdminSchemas['McpKey'];
export type McpKeyCreated = AdminSchemas['McpKeyCreated'];
export type McpKeyStatus = AdminSchemas['McpKeyStatus'];
export type CreateMcpKey =
  AdminOperations['createMcpKey']['requestBody']['content']['application/json'];

/** Limite do nome (spec 027, "Chaves"), sem contar os espaços das pontas. */
export const MCP_KEY_NAME_MAX = 60;
/** Prefixo fixo do valor; a lista mostra os 8 caracteres seguintes (`keyPrefix`). */
export const MCP_KEY_VALUE_PREFIX = 'nuva_mcp_';

export const mcpKeysKeys = {
  all: ['mcp-keys'] as const,
  list: () => ['mcp-keys', 'list'] as const,
  ofUser: (userId: string) => ['mcp-keys', 'user', userId] as const,
};

/** As chaves do próprio usuário, da mais nova para a mais antiga, sem paginação. */
export function useMcpKeys() {
  const api = useApi();
  return useQuery({
    queryKey: mcpKeysKeys.list(),
    queryFn: async ({ signal }): Promise<McpKey[]> => {
      const { data } = await api.GET('/api/v1/mcp-keys', { signal });
      if (!data) throw new Error('GET /api/v1/mcp-keys respondeu sem corpo');
      return data.items;
    },
  });
}

/**
 * As chaves de um usuário, em qualquer estado, da mais nova para a mais antiga
 * (`GET /api/v1/users/{id}/mcp-keys`; `mcp_key.manage_all`, só admin).
 */
export function useUserMcpKeys(userId: string) {
  const api = useApi();
  return useQuery({
    queryKey: mcpKeysKeys.ofUser(userId),
    queryFn: async ({ signal }): Promise<McpKey[]> => {
      const { data } = await api.GET('/api/v1/users/{id}/mcp-keys', {
        params: { path: { id: userId } },
        signal,
      });
      if (!data) throw new Error('GET /api/v1/users/{id}/mcp-keys respondeu sem corpo');
      return data.items;
    },
  });
}

/** Emite uma chave. A resposta é a única que traz o valor. */
export async function createMcpKey(api: AdminClient, body: CreateMcpKey): Promise<McpKeyCreated> {
  const { data } = await api.POST('/api/v1/mcp-keys', { body });
  if (!data) throw new Error('POST /api/v1/mcp-keys respondeu sem corpo');
  return data;
}

/**
 * Revoga uma chave ativa ou expirada; ela continua na lista como histórico. Serve à própria
 * chave e, para o admin (`mcp_key.manage_all`), à de qualquer usuário.
 */
export async function revokeMcpKey(api: AdminClient, id: string): Promise<void> {
  await api.DELETE('/api/v1/mcp-keys/{id}', { params: { path: { id } } });
}

/** Campo do formulário a que um código de recusa pertence (spec 027, "Casos de erro"). */
export type McpKeyField = 'name' | 'expiresAt';

const FIELD_BY_CODE: Record<string, McpKeyField> = {
  mcp_key_name_invalid: 'name',
  mcp_key_expires_at_invalid: 'expiresAt',
};

export function mcpKeyErrorField(error: unknown): McpKeyField | undefined {
  return isApiError(error) ? FIELD_BY_CODE[error.code] : undefined;
}

/** Erro de uma escrita das chaves, em frase; `undefined` quando a tela usa o texto genérico. */
export function mcpKeyErrorText(t: TFunction, error: unknown): string | undefined {
  if (isPermissionDenied(error)) return t('mcpKeys.errors.forbidden');
  if (!isApiError(error)) return undefined;
  switch (error.code) {
    case 'mcp_key_limit_reached':
      return t('mcpKeys.errors.limit');
    case 'mcp_key_name_invalid':
      return t('mcpKeys.errors.name', { max: MCP_KEY_NAME_MAX });
    case 'mcp_key_expires_at_invalid':
      return t('mcpKeys.errors.expiresAt');
    case 'mcp_key_already_revoked':
      return t('mcpKeys.errors.alreadyRevoked');
    default:
      return error.status === 404 ? t('mcpKeys.errors.gone') : undefined;
  }
}
