import { AdminEmpty, AdminSection, LoadingState } from '@nuva-edu/ui';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { QueryErrorState } from '../../api/problems';
import { McpKeysTable } from './McpKeysTable';
import { mcpKeysKeys, useUserMcpKeys } from './queries';
import '../../i18n/bundles/mcpKeys';

interface Props {
  user: { id: string; name: string };
}

/**
 * Chaves MCP de um usuário, na ficha dele (spec 027, "Chaves"; `mcp_key.manage_all`, só admin):
 * todas as chaves, em qualquer estado, com a revogação. Não há emissão em nome de outro. A ficha
 * só monta esta seção para quem tem a ação; a API decide, e a recusa aparece aqui.
 */
export function UserMcpKeys({ user }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const list = useUserMcpKeys(user.id);

  return (
    <AdminSection title={t('mcpKeys.user.title')}>
      {list.isPending ? (
        <LoadingState label={t('mcpKeys.loading')} />
      ) : list.isError ? (
        <QueryErrorState
          error={list.error}
          title={t('mcpKeys.errorTitle')}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : (
        <McpKeysTable
          keys={list.data}
          regionLabel={t('mcpKeys.user.region', { name: user.name })}
          onChanged={() => queryClient.invalidateQueries({ queryKey: mcpKeysKeys.all })}
          empty={
            <AdminEmpty
              icon={<KeyRound aria-hidden="true" />}
              title={t('mcpKeys.user.empty')}
              text={t('mcpKeys.user.emptyText')}
            />
          }
        />
      )}
    </AdminSection>
  );
}
