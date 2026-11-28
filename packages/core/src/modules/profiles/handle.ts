// Handle do perfil (spec 019, "Handle" e "Decisões da Fase 6"): formato, reservados, geração a
// partir do nome no cadastro e troca pelo usuário com a regra dos 30 dias.

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { businessRule, conflict, DomainError, notFound } from '../../errors/domain-error.ts';
import { refreshProfileCompleteness } from './completeness.ts';

export const PROFILE_HANDLE_MIN_LENGTH = 3;
export const PROFILE_HANDLE_MAX_LENGTH = 30;
/** O mesmo formato do `CHECK` `profiles_handle_format` (migration 0024). */
export const PROFILE_HANDLE_PATTERN = /^[a-z0-9-]{3,30}$/;
/** Dias entre duas trocas de handle feitas pelo usuário. */
export const PROFILE_HANDLE_CHANGE_DAYS = 30;

/**
 * Handles que ninguém usa: os quatro da spec 019, os do backfill da migration 0024 e os
 * primeiros segmentos de rota do classroom (e os de serviço do mesmo host).
 */
export const PROFILE_RESERVED_HANDLES: readonly string[] = [
  'admin',
  'equipe',
  'suporte',
  'todos',
  // Backfill da migration 0024.
  'cadastro',
  'calendario',
  'confirmar',
  'conta',
  'cursos',
  'ebooks',
  'forum',
  'meus-cursos',
  'pacotes',
  'privacidade',
  'redefinir',
  'termos',
  'membros',
  'perfil',
  'ranking',
  'mensagens',
  'cases',
  'entrar',
  'sair',
  // Demais rotas do classroom.
  'inicio',
  'meus-ebooks',
  'progresso',
  'anotacoes',
  'planos',
  'cesta',
  'checkout',
  'pedidos',
  'certificados',
  'notificacoes',
  'descadastro',
  'novidades',
  'conquistas',
  'medalhas',
  // Serviço e nomes que se confundem com a escola.
  'api',
  'config',
  'healthz',
  'img',
  'assets',
  'mcp',
  'moderacao',
  'sistema',
  'escola',
  'usuario-removido',
];

const RESERVED: ReadonlySet<string> = new Set(PROFILE_RESERVED_HANDLES);
const PROVISIONAL_PATTERN = /^membro-[0-9a-f]{12}$/;
const NUMERIC_SUFFIX_PATTERN = /-\d+$/;

export function isReservedProfileHandle(handle: string): boolean {
  return RESERVED.has(handle);
}

/** O valor padrão do banco (`membro-` e 12 hexadecimais): ninguém escolheu este handle. */
export function isProvisionalProfileHandle(handle: string): boolean {
  return PROVISIONAL_PATTERN.test(handle);
}

/**
 * Item "Handle sem sufixo numérico" da completude: o provisório conta como "com sufixo"
 * (spec 019, "Decisões da Fase 6").
 */
export function profileHandleHasSuffix(handle: string): boolean {
  return isProvisionalProfileHandle(handle) || NUMERIC_SUFFIX_PATTERN.test(handle);
}

/** `422 handle_invalid`: fora de 3 a 30 caracteres `a-z`, `0-9` e hífen. */
export function profileHandleInvalid(): DomainError {
  return businessRule(
    'handle_invalid',
    'Use de 3 a 30 caracteres: letras minúsculas sem acento, números e hífen.',
  );
}

/** `422 handle_reserved`. */
export function profileHandleReserved(): DomainError {
  return businessRule('handle_reserved', 'Este handle é reservado. Escolha outro.');
}

/** `409 handle_taken`. */
export function profileHandleTaken(): DomainError {
  return conflict('handle_taken', 'Este handle já está em uso.');
}

/** `422 handle_change_too_soon`, com `nextChangeAt` (ISO 8601) nos extras. */
export function profileHandleChangeTooSoon(nextChangeAt: Date): DomainError {
  return new DomainError({
    code: 'handle_change_too_soon',
    status: 422,
    title: 'Regra de negócio não atendida',
    detail: `O handle só pode ser trocado uma vez a cada ${PROFILE_HANDLE_CHANGE_DAYS} dias.`,
    extras: { nextChangeAt: nextChangeAt.toISOString() },
  });
}

/** `403 posting_suspended`: conta com suspensão `posting` editando conteúdo publicado. */
export function profilePostingSuspended(): DomainError {
  return new DomainError({
    code: 'posting_suspended',
    status: 403,
    title: 'Publicação suspensa',
    detail: 'A conta está com a publicação suspensa e não pode alterar os textos do perfil.',
  });
}

/** Tira o `@` inicial e os espaços; não muda a caixa (maiúscula é erro de formato). */
export function normalizeProfileHandle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const handle = value.trim().replace(/^@/, '');
  return PROFILE_HANDLE_PATTERN.test(handle) ? handle : null;
}

function withSuffix(base: string, n: number): string {
  if (n === 1) return base;
  const suffix = `-${n}`;
  return `${base.slice(0, PROFILE_HANDLE_MAX_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/** Tentativas de sufixo antes de desistir e ficar com o provisório do banco. */
const MAX_SUFFIX_ATTEMPTS = 200;

export interface NewProfileHandle {
  handle: string;
  /** `false` quando o handle é o derivado do nome, sem sufixo (5% da completude). */
  suffixed: boolean;
}

/**
 * Insere a linha de `profiles` da conta nova com o handle derivado do nome (`nome-sobrenome`,
 * pela mesma normalização do backfill: `search_normalize`, o que não é `a-z0-9` vira hífen,
 * cortado em 30); na colisão e quando o derivado é reservado, sufixo numérico a partir de `-2`.
 * Nome que não gera 3 caracteres válidos fica com o provisório do banco. A inserção usa
 * `ON CONFLICT DO NOTHING` no handle: dois cadastros simultâneos com o mesmo nome não quebram.
 * Grava a completude inicial (nome 15, handle sem sufixo 5). Exige transação.
 */
export async function insertProfileWithHandle(
  trx: Database,
  input: { userId: string; name: string },
): Promise<NewProfileHandle> {
  if (!trx.isTransaction) {
    throw new TypeError('insertProfileWithHandle exige uma transação aberta.');
  }
  const derived = await sql<{ base: string }>`
    SELECT rtrim(left(btrim(regexp_replace(search_normalize(${input.name}), '[^a-z0-9]+', '-', 'g'),
                            '-'), ${PROFILE_HANDLE_MAX_LENGTH}), '-') AS base`.execute(trx);
  const base = derived.rows[0]?.base ?? '';
  if (base.length >= PROFILE_HANDLE_MIN_LENGTH) {
    const taken = new Set(
      (
        await trx
          .selectFrom('profiles')
          .select('handle')
          .where((eb) => eb.or([eb('handle', '=', base), eb('handle', 'like', `${base}-%`)]))
          .execute()
      ).map((row) => row.handle),
    );
    for (let n = 1; n <= MAX_SUFFIX_ATTEMPTS; n += 1) {
      const candidate = withSuffix(base, n);
      if (taken.has(candidate) || isReservedProfileHandle(candidate)) continue;
      const inserted = await trx
        .insertInto('profiles')
        .values({ userId: input.userId, handle: candidate, completeness: n === 1 ? 20 : 15 })
        .onConflict((oc) => oc.constraint('profiles_handle_unique').doNothing())
        .returning('handle')
        .executeTakeFirst();
      if (inserted) return { handle: inserted.handle, suffixed: n > 1 };
    }
  }
  const provisional = await trx
    .insertInto('profiles')
    .values({ userId: input.userId, completeness: 15 })
    .returning('handle')
    .executeTakeFirstOrThrow();
  return { handle: provisional.handle, suffixed: true };
}

export interface ProfileHandleChange {
  handle: string;
  handleChangedAt: Date | null;
  /** Quando a próxima troca passa a ser aceita; `null` para quem nunca trocou. */
  nextChangeAt: Date | null;
}

export function nextProfileHandleChangeAt(handleChangedAt: Date | null): Date | null {
  return handleChangedAt === null
    ? null
    : new Date(handleChangedAt.getTime() + PROFILE_HANDLE_CHANGE_DAYS * 86_400_000);
}

/**
 * `PATCH /me/handle`: troca o handle do próprio usuário. Ordem: formato (`422 handle_invalid`),
 * reservado (`422 handle_reserved`), suspensão `posting` (`403 posting_suspended`), a regra dos
 * 30 dias contada de `handle_changed_at` (`422 handle_change_too_soon`; nulo = nunca trocou,
 * pode trocar na hora) e a unicidade (`409 handle_taken`). O mesmo handle de hoje não é troca:
 * devolve o estado atual sem gastar a vez. Recalcula a completude na mesma transação.
 */
export async function changeMyProfileHandle(
  db: Database,
  userId: string,
  value: unknown,
): Promise<ProfileHandleChange> {
  const handle = normalizeProfileHandle(value);
  if (handle === null) throw profileHandleInvalid();
  if (isReservedProfileHandle(handle)) throw profileHandleReserved();
  return db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('profiles')
      .innerJoin('users', 'users.id', 'profiles.userId')
      .select([
        'profiles.handle',
        'profiles.handleChangedAt',
        'users.suspendedKind',
        sql<Date>`now()`.as('now'),
      ])
      .where('profiles.userId', '=', userId)
      .where('users.deletedAt', 'is', null)
      .forUpdate('profiles')
      .executeTakeFirst();
    if (!current) throw notFound();
    if (current.handle === handle) {
      return {
        handle,
        handleChangedAt: current.handleChangedAt,
        nextChangeAt: nextProfileHandleChangeAt(current.handleChangedAt),
      };
    }
    if (current.suspendedKind !== null) throw profilePostingSuspended();
    const next = nextProfileHandleChangeAt(current.handleChangedAt);
    if (next !== null && next.getTime() > current.now.getTime()) {
      throw profileHandleChangeTooSoon(next);
    }
    const updated = await trx
      .updateTable('profiles')
      .set({ handle, handleChangedAt: sql<Date>`now()` })
      .where('userId', '=', userId)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('profiles as other')
              .select('other.userId')
              .where('other.handle', '=', handle),
          ),
        ),
      )
      .returning('handleChangedAt')
      .executeTakeFirst()
      .catch((error: unknown) => {
        if ((error as { constraint?: string }).constraint === 'profiles_handle_unique') {
          throw profileHandleTaken();
        }
        throw error;
      });
    if (!updated) throw profileHandleTaken();
    await refreshProfileCompleteness(trx, userId);
    return {
      handle,
      handleChangedAt: updated.handleChangedAt,
      nextChangeAt: nextProfileHandleChangeAt(updated.handleChangedAt),
    };
  });
}
