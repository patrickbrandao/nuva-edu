import {
  AdminButton,
  AdminEmpty,
  AdminField,
  AdminPageHeader,
  Alert,
  Dialog,
  LoadingState,
  useToast,
} from '@nuva-edu/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Plus } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction } from '../../api/action';
import { useApi } from '../../api/client';
import { QueryErrorState } from '../../api/problems';
import { useRuntimeConfig } from '../../runtime/useRuntimeConfig';
import { McpKeysTable, useMcpKeyError } from './McpKeysTable';
import {
  createMcpKey,
  MCP_KEY_NAME_MAX,
  type McpKeyCreated,
  type McpKeyField,
  mcpKeyErrorField,
  mcpKeysKeys,
  useMcpKeys,
} from './queries';
import '../../i18n/bundles/mcpKeys';

/**
 * Chaves MCP (spec 006, `/chaves-mcp`; spec 027, "Chaves"): as chaves do próprio usuário, a
 * emissão com nome e validade opcional e a revogação com confirmação. O valor da chave aparece
 * uma única vez, no diálogo aberto logo depois de emitir, e fica só no estado deste componente:
 * some ao fechar o diálogo ou sair da tela.
 */
export function McpKeysPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const list = useMcpKeys();
  const keys = list.data ?? [];
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<McpKeyCreated | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: mcpKeysKeys.all });

  return (
    <>
      <AdminPageHeader
        title={t('menu.items.mcpKeys')}
        subtitle={t('mcpKeys.subtitle')}
        actions={
          <AdminButton variant="primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" size={16} />
            {t('mcpKeys.create')}
          </AdminButton>
        }
      />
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
          keys={keys}
          regionLabel={t('mcpKeys.region')}
          onChanged={refresh}
          empty={
            <AdminEmpty
              icon={<KeyRound aria-hidden="true" />}
              title={t('mcpKeys.empty')}
              text={t('mcpKeys.emptyText')}
            >
              <AdminButton onClick={() => setCreating(true)}>{t('mcpKeys.create')}</AdminButton>
            </AdminEmpty>
          }
        />
      )}
      {creating ? (
        <CreateMcpKeyDialog
          onClose={() => setCreating(false)}
          onDone={(key) => {
            setCreating(false);
            setIssued(key);
            void refresh();
          }}
        />
      ) : null}
      {issued ? <IssuedMcpKeyDialog issued={issued} onClose={() => setIssued(null)} /> : null}
    </>
  );
}

interface CreateProps {
  onClose: () => void;
  onDone: (key: McpKeyCreated) => void;
}

/** Instante em ISO 8601 UTC a partir do campo `datetime-local`; vazio ou ilegível vira `null`. */
function fromDateTimeInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Emissão (`POST /api/v1/mcp-keys`): nome e validade opcional. A escrita passa por `useAction`,
 * fora do cache de mutações, porque a resposta traz o valor da chave.
 */
function CreateMcpKeyDialog({ onClose, onDone }: CreateProps) {
  const { t } = useTranslation();
  const api = useApi();
  const message = useMcpKeyError();
  const formId = useId();
  const [name, setName] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [problems, setProblems] = useState<Partial<Record<McpKeyField, string>>>({});

  const save = useAction(() =>
    createMcpKey(api, { name: name.trim(), expiresAt: fromDateTimeInput(expiresAt) }),
  );

  const validate = () => {
    const found: Partial<Record<McpKeyField, string>> = {};
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > MCP_KEY_NAME_MAX) {
      found.name = t('mcpKeys.form.nameRequired', { max: MCP_KEY_NAME_MAX });
    }
    if (expiresAt) {
      const instant = fromDateTimeInput(expiresAt);
      if (!instant || new Date(instant).getTime() <= Date.now()) {
        found.expiresAt = t('mcpKeys.form.expiresAtPast');
      }
    }
    return found;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    save.reset();
    const found = validate();
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    const result = await save.run();
    if (result.ok) {
      onDone(result.data);
      return;
    }
    const field = mcpKeyErrorField(result.error);
    if (field) setProblems({ [field]: message(result.error) });
  };

  // Recusa de um campo aparece no campo; as demais (limite, permissão, rede), no topo.
  const topError = save.error && !mcpKeyErrorField(save.error) ? save.error : null;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('mcpKeys.form.title')}
      description={t('mcpKeys.form.text')}
      closeLabel={t('common.close')}
      dismissible={!save.busy}
      footer={
        <>
          <AdminButton onClick={onClose} disabled={save.busy}>
            {t('common.cancel')}
          </AdminButton>
          <AdminButton
            variant="primary"
            type="submit"
            form={formId}
            disabled={save.busy}
            aria-busy={save.busy || undefined}
          >
            {save.busy ? t('mcpKeys.form.submitting') : t('mcpKeys.form.submit')}
          </AdminButton>
        </>
      }
    >
      {topError ? (
        <Alert tone="error" className="mb-4">
          {message(topError)}
        </Alert>
      ) : null}
      <form id={formId} className="flex flex-col gap-4" noValidate onSubmit={onSubmit}>
        <AdminField
          label={t('mcpKeys.form.name')}
          hint={t('mcpKeys.form.nameHint', { max: MCP_KEY_NAME_MAX })}
          value={name}
          onChange={(value: string) => setName(value)}
          autoComplete="off"
          error={problems.name}
          required
        />
        <AdminField
          type="datetime-local"
          label={t('mcpKeys.form.expiresAt')}
          hint={t('mcpKeys.form.expiresAtHint')}
          value={expiresAt}
          onChange={(value: string) => setExpiresAt(value)}
          error={problems.expiresAt}
        />
      </form>
    </Dialog>
  );
}

interface IssuedProps {
  issued: McpKeyCreated;
  onClose: () => void;
}

/**
 * A chave recém-emitida, mostrada uma única vez (spec 027, "Chaves"): o valor com botão de
 * copiar, o endereço do servidor MCP e o cabeçalho a usar. Só fecha pelos botões, para um clique
 * fora não levar embora um valor que não volta.
 */
function IssuedMcpKeyDialog({ issued, onClose }: IssuedProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const config = useRuntimeConfig();
  const origin = (config.adminUrl ?? window.location.origin).replace(/\/+$/, '');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(issued.key);
      toast.success(t('mcpKeys.created.copied'));
    } catch {
      toast.error(t('mcpKeys.created.copyFailed'));
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('mcpKeys.created.title')}
      description={t('mcpKeys.created.text', { name: issued.name })}
      closeLabel={t('common.close')}
      closeOnBackdrop={false}
      footer={
        <AdminButton variant="primary" onClick={onClose}>
          {t('mcpKeys.created.close')}
        </AdminButton>
      }
    >
      <div className="flex flex-col gap-4">
        <Alert tone="warning">{t('mcpKeys.created.warning')}</Alert>
        <div className="flex flex-wrap items-end gap-2">
          <AdminField
            className="min-w-0 flex-1"
            label={t('mcpKeys.created.value')}
            value={issued.key}
            onChange={() => {}}
            readOnly
            autoComplete="off"
            spellCheck={false}
            onFocus={(event: React.FocusEvent<HTMLInputElement>) => event.target.select()}
          />
          <AdminButton icon={<Copy size={14} aria-hidden="true" />} onClick={() => void copy()}>
            {t('mcpKeys.created.copy')}
          </AdminButton>
        </div>
        <dl className="m-0 flex flex-col gap-3 text-sm">
          <div>
            <dt className="text-ink-3">{t('mcpKeys.created.endpoint')}</dt>
            <dd className="m-0">
              <code className="break-all">{`${origin}/mcp`}</code>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{t('mcpKeys.created.header')}</dt>
            <dd className="m-0">
              <code className="break-all">{`Authorization: Bearer ${issued.key}`}</code>
            </dd>
          </div>
        </dl>
      </div>
    </Dialog>
  );
}
