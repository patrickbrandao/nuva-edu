import type { Database } from '../../db/database.ts';
import { type FieldError, validationFailed } from '../../errors/domain-error.ts';
import {
  type GamificationActionOverrides,
  type GamificationActionTable,
  parseGamificationActionOverrides,
  resolveGamificationActions,
} from '../gamification/actions.ts';
import type { SettingsReadOptions } from './settings.ts';

// Configurações da comunidade (Fase 6), na tabela `settings`: tabela de pontos (spec 020),
// limites das mensagens diretas (spec 021) e versão do texto de consentimento dos cases (spec
// 022). Como o rodapé dos e-mails (`notifications.ts`), são chaves próprias, lidas e gravadas só
// aqui, fora do registro de `settings.ts`. Valor inválido no banco não derruba a leitura: vale o
// padrão, com aviso que leva só a chave. O limite de denunciantes da ocultação automática
// continua sendo `moderation.auto_hide_threshold`, lido pela moderação (spec 026).

/** Só as diferenças em relação à tabela de fábrica (`GAMIFICATION_DEFAULT_ACTIONS`). */
export const GAMIFICATION_ACTIONS_SETTING_KEY = 'gamification.actions';
/** Mensagens por minuto por remetente (spec 021). */
export const DM_RATE_PER_MIN_SETTING_KEY = 'dm.rate_per_min';
export const DM_RATE_PER_MIN_DEFAULT = 30;
/** Conversas novas por dia por remetente; a equipe não tem este limite (spec 021). */
export const DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY = 'dm.new_conversations_per_day';
export const DM_NEW_CONVERSATIONS_PER_DAY_DEFAULT = 10;
/** Teto aceito nos dois limites das mensagens. */
export const DM_LIMIT_MAX = 10_000;
/** Versão do texto de consentimento de exibição pública, gravada em `cases.consent_version`. */
export const CASES_CONSENT_VERSION_SETTING_KEY = 'cases.consent_version';
export const CASES_CONSENT_VERSION_DEFAULT = 1;
export const CASES_CONSENT_VERSION_MAX = 32_767;

async function readValues(db: Database, keys: readonly string[]): Promise<Map<string, unknown>> {
  const rows = await db
    .selectFrom('settings')
    .select(['key', 'value'])
    .where('key', 'in', [...keys])
    .execute();
  return new Map<string, unknown>(rows.map((row) => [row.key, row.value]));
}

async function writeValue(db: Database, key: string, value: unknown): Promise<void> {
  const json = JSON.stringify(value);
  await db
    .insertInto('settings')
    .values({ key, value: json })
    .onConflict((oc) => oc.column('key').doUpdateSet({ value: json }))
    .execute();
}

function warnInvalid(options: SettingsReadOptions, key: string): void {
  options.logger?.warn(
    { setting_key: key },
    'Configuração com valor inválido no banco; usando o padrão',
  );
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function readInteger(
  stored: Map<string, unknown>,
  key: string,
  fallback: number,
  max: number,
  options: SettingsReadOptions,
): number {
  const value = stored.get(key);
  if (value === undefined) return fallback;
  if (isIntegerIn(value, 1, max)) return value;
  warnInvalid(options, key);
  return fallback;
}

function assertInteger(value: unknown, max: number, path: string): asserts value is number {
  if (!isIntegerIn(value, 1, max)) {
    const errors: FieldError[] = [{ path, message: `Informe um inteiro de 1 a ${max}.` }];
    throw validationFailed(errors);
  }
}

/**
 * O que o admin alterou na tabela de pontos. Entrada inválida guardada no banco é ignorada (com
 * aviso), e o resto vale.
 */
export async function getGamificationActionOverrides(
  db: Database,
  options: SettingsReadOptions = {},
): Promise<GamificationActionOverrides> {
  const stored = (await readValues(db, [GAMIFICATION_ACTIONS_SETTING_KEY])).get(
    GAMIFICATION_ACTIONS_SETTING_KEY,
  );
  if (stored === undefined) return {};
  const { overrides, issues } = parseGamificationActionOverrides(stored);
  if (issues.length > 0) warnInvalid(options, GAMIFICATION_ACTIONS_SETTING_KEY);
  return overrides;
}

/** A tabela de pontos em vigor: fábrica mais as diferenças de `settings`. Aceita transação. */
export async function getGamificationActions(
  db: Database,
  options: SettingsReadOptions = {},
): Promise<GamificationActionTable> {
  return resolveGamificationActions(await getGamificationActionOverrides(db, options));
}

/**
 * Grava a tabela de pontos do admin (escrita da `admin-api`). Recebe a tabela inteira ou só o
 * que mudou; guarda apenas as diferenças em relação à fábrica e devolve a tabela em vigor. Vale
 * para as ações futuras (spec 020). Valor inválido: `validation_failed` com o campo
 * `body.<ação>.<campo>`. Aceita transação.
 */
export async function setGamificationActions(
  db: Database,
  value: unknown,
): Promise<GamificationActionTable> {
  const { overrides, issues } = parseGamificationActionOverrides(value);
  if (issues.length > 0) {
    throw validationFailed(
      issues.map((issue) => ({
        path: issue.path === '' ? 'body' : `body.${issue.path}`,
        message: issue.message,
      })),
      'Tabela de pontos inválida.',
    );
  }
  await writeValue(db, GAMIFICATION_ACTIONS_SETTING_KEY, overrides);
  return resolveGamificationActions(overrides);
}

/** Limites de envio das mensagens diretas por remetente. */
export interface DmLimits {
  ratePerMin: number;
  newConversationsPerDay: number;
}

/** Limites das mensagens diretas: `settings`, ou 30 por minuto e 10 conversas novas por dia. */
export async function getDmLimits(
  db: Database,
  options: SettingsReadOptions = {},
): Promise<DmLimits> {
  const stored = await readValues(db, [
    DM_RATE_PER_MIN_SETTING_KEY,
    DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY,
  ]);
  return {
    ratePerMin: readInteger(
      stored,
      DM_RATE_PER_MIN_SETTING_KEY,
      DM_RATE_PER_MIN_DEFAULT,
      DM_LIMIT_MAX,
      options,
    ),
    newConversationsPerDay: readInteger(
      stored,
      DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY,
      DM_NEW_CONVERSATIONS_PER_DAY_DEFAULT,
      DM_LIMIT_MAX,
      options,
    ),
  };
}

/** Grava os dois limites das mensagens (escrita da `admin-api`). Aceita transação. */
export async function setDmLimits(db: Database, limits: DmLimits): Promise<DmLimits> {
  assertInteger(limits.ratePerMin, DM_LIMIT_MAX, 'body.ratePerMin');
  assertInteger(limits.newConversationsPerDay, DM_LIMIT_MAX, 'body.newConversationsPerDay');
  await writeValue(db, DM_RATE_PER_MIN_SETTING_KEY, limits.ratePerMin);
  await writeValue(db, DM_NEW_CONVERSATIONS_PER_DAY_SETTING_KEY, limits.newConversationsPerDay);
  return { ...limits };
}

/**
 * Versão em vigor do texto de consentimento dos cases (inteiro a partir de 1). Publicar grava
 * esta versão no case; aumentá-la não despublica os existentes (spec 022).
 */
export async function getCasesConsentVersion(
  db: Database,
  options: SettingsReadOptions = {},
): Promise<number> {
  return readInteger(
    await readValues(db, [CASES_CONSENT_VERSION_SETTING_KEY]),
    CASES_CONSENT_VERSION_SETTING_KEY,
    CASES_CONSENT_VERSION_DEFAULT,
    CASES_CONSENT_VERSION_MAX,
    options,
  );
}

/** Grava a versão do texto de consentimento (escrita da `admin-api`). Aceita transação. */
export async function setCasesConsentVersion(db: Database, version: number): Promise<number> {
  assertInteger(version, CASES_CONSENT_VERSION_MAX, 'body.version');
  await writeValue(db, CASES_CONSENT_VERSION_SETTING_KEY, version);
  return version;
}
