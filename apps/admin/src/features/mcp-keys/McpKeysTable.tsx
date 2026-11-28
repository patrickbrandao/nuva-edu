import {
  AdminButton,
  AdminStatus,
  AdminTable,
  ConfirmDialog,
  TextLink,
  useToast,
} from '@nuva-edu/ui';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction } from '../../api/action';
import { useApi } from '../../api/client';
import { useProblemText } from '../../api/problems';
import { formatDateTime } from '../../format';
import { auditPathForMcpKey } from '../../pages/audit/AuditPage';
import { useCan } from '../../session/session';
import {
  MCP_KEY_VALUE_PREFIX,
  type McpKey,
  type McpKeyStatus,
  mcpKeyErrorText,
  revokeMcpKey,
} from './queries';
import '../../i18n/bundles/mcpKeys';

const STATUS_TONE: Record<McpKeyStatus, string> = {
  active: 'green',
  expired: 'amber',
  revoked: 'gray',
};

/** Frase de um erro das chaves: a do código, quando há, ou a genérica. */
export function useMcpKeyError() {
  const { t } = useTranslation();
  const problemText = useProblemText();
  return (error: unknown): string => mcpKeyErrorText(t, error) ?? problemText(error).text;
}

interface Props {
  keys: McpKey[];
  /** Nome acessível da região que envolve a tabela. */
  regionLabel: string;
  empty: ReactNode;
  /** Chamada depois de toda tentativa de revogar, inclusive recusada: a lista pode estar velha. */
  onChanged: () => unknown;
}

/**
 * Tabela de chaves MCP com a revogação confirmada (spec 027, "Chaves"), usada na tela das
 * próprias chaves e na ficha do usuário (admin). `DELETE /api/v1/mcp-keys/{id}` serve aos dois
 * casos: a API decide se quem pede alcança a chave. Quem tem `audit.view` ganha, em cada chave,
 * o link para os registros feitos com ela.
 */
export function McpKeysTable({ keys, regionLabel, empty, onChanged }: Props) {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const can = useCan();
  const message = useMcpKeyError();
  const [revoking, setRevoking] = useState<McpKey | null>(null);
  const revoke = useAction((key: McpKey) => revokeMcpKey(api, key.id));
  const canAudit = can('audit.view');

  const onRevoke = async () => {
    if (!revoking) return;
    const key = revoking;
    const result = await revoke.run(key);
    setRevoking(null);
    if (result.ok) toast.success(t('mcpKeys.revoked', { name: key.name }));
    else toast.error(message(result.error), { title: key.name });
    // Também na recusa: `409` e `404` dizem que a lista em tela está velha.
    await onChanged();
  };

  const columns = [
    {
      id: 'name',
      label: t('mcpKeys.columns.name'),
      render: (key: McpKey) => (
        <span className="flex flex-col gap-0.5">
          <span>{key.name}</span>
          <span className="text-xs font-normal text-ink-3">
            {t('mcpKeys.prefix', { prefix: `${MCP_KEY_VALUE_PREFIX}${key.keyPrefix}` })}
          </span>
        </span>
      ),
    },
    {
      id: 'status',
      label: t('mcpKeys.columns.status'),
      render: (key: McpKey) => (
        <AdminStatus dot tone={STATUS_TONE[key.status]}>
          {t(`mcpKeys.status.${key.status}`)}
        </AdminStatus>
      ),
    },
    {
      id: 'createdAt',
      label: t('mcpKeys.columns.createdAt'),
      render: (key: McpKey) => formatDateTime(key.createdAt),
    },
    {
      id: 'expiresAt',
      label: t('mcpKeys.columns.expiresAt'),
      render: (key: McpKey) =>
        key.expiresAt ? formatDateTime(key.expiresAt) : t('mcpKeys.noExpiry'),
    },
    {
      id: 'lastUsed',
      label: t('mcpKeys.columns.lastUsed'),
      render: (key: McpKey) =>
        !key.lastUsedAt
          ? t('mcpKeys.neverUsed')
          : key.lastUsedIp
            ? t('mcpKeys.lastUsedFrom', {
                date: formatDateTime(key.lastUsedAt),
                ip: key.lastUsedIp,
              })
            : formatDateTime(key.lastUsedAt),
    },
    {
      id: 'revoked',
      label: t('mcpKeys.columns.revoked'),
      render: (key: McpKey) =>
        !key.revokedAt
          ? t('mcpKeys.notRevoked')
          : key.revokedBy
            ? t('mcpKeys.revokedBy', {
                date: formatDateTime(key.revokedAt),
                name: key.revokedBy.name,
              })
            : formatDateTime(key.revokedAt),
    },
    {
      id: 'actions',
      label: t('mcpKeys.columns.actions'),
      render: (key: McpKey) => (
        <span className="inline-flex flex-wrap items-center gap-3">
          {canAudit ? (
            <TextLink
              href={auditPathForMcpKey(key.id)}
              aria-label={t('mcpKeys.auditLabel', { name: key.name })}
            >
              {t('mcpKeys.audit')}
            </TextLink>
          ) : null}
          {key.status === 'revoked' ? null : (
            <AdminButton
              size="sm"
              disabled={revoke.busy}
              aria-label={t('mcpKeys.revokeLabel', { name: key.name })}
              onClick={() => setRevoking(key)}
            >
              {t('mcpKeys.revoke')}
            </AdminButton>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <section aria-label={regionLabel}>
        <AdminTable columns={columns} rows={keys} empty={empty} />
      </section>
      <ConfirmDialog
        open={revoking !== null}
        onCancel={() => setRevoking(null)}
        onConfirm={() => void onRevoke()}
        title={t('mcpKeys.revokeTitle')}
        itemName={revoking?.name ?? ''}
        message={t('mcpKeys.revokeMessage')}
        confirmLabel={t('mcpKeys.revoke')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        busy={revoke.busy}
      />
    </>
  );
}
