// Diretório de membros e presença (spec 019, "Diretório", "Presença" e "Decisões da Fase 6").

import { sql } from 'kysely';
import type { Database } from '../../db/database.ts';
import { type FieldError, validationFailed } from '../../errors/domain-error.ts';
import {
  cursorTimestamp,
  cursorUuid,
  decodeProfileCursor,
  encodeProfileCursor,
  isProfileUserId,
  loadProfileViewer,
  MEMBER_EXISTS,
  type MemberCard,
  type MemberCardRow,
  memberCardColumns,
  notBlockedBy,
  PRESENCE_ONLINE_MINUTES,
  type ProfilePage,
  readProfilePageLimit,
  toMemberCard,
} from './common.ts';

export const DIRECTORY_FILTERS = ['students', 'online', 'available', 'staff', 'all'] as const;
export type DirectoryFilter = (typeof DIRECTORY_FILTERS)[number];

export const DIRECTORY_QUERY_MAX_LENGTH = 100;
/** Membros na faixa "Destaques da semana". */
export const DIRECTORY_HIGHLIGHTS_LIMIT = 5;

export interface DirectoryQuery {
  /** Trecho do nome (sem acento, sem diferenciar maiúsculas) ou do handle (com ou sem `@`). */
  q?: unknown;
  /** Padrão: `students`. */
  filter?: unknown;
  limit?: unknown;
  cursor?: unknown;
}

function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Quem aparece no diretório para quem olha: perfil com `directory_visible`, conta com e-mail
 * confirmado, não removida e sem suspensão `full` (a `posting` continua aparecendo), e que não
 * bloqueou quem olha.
 */
function listed(viewer: Parameters<typeof notBlockedBy>[0]) {
  return sql`p.directory_visible AND u.email_verified_at IS NOT NULL AND ${MEMBER_EXISTS}
    AND ${notBlockedBy(viewer, sql.ref('p.user_id'))}`;
}

/**
 * `GET /members`: o diretório. Busca por trecho do nome e do handle; filtros `students`
 * (padrão), `online`, `available`, `staff` e `all`; ordem: online primeiro, pontos da semana,
 * nome e `user_id`. "Online" é avaliado no instante da primeira página, que vai no cursor, para
 * a lista não embaralhar entre páginas; a presença de cada cartão é a de agora. Quem tem a
 * presença oculta nunca conta como online. Parâmetro fora do formato: `400 validation_failed`.
 */
export async function listMembers(
  db: Database,
  viewerId: string,
  input: DirectoryQuery = {},
): Promise<ProfilePage<MemberCard>> {
  const viewer = await loadProfileViewer(db, viewerId);
  const errors: FieldError[] = [];
  const filter = (input.filter ?? 'students') as DirectoryFilter;
  if (!DIRECTORY_FILTERS.includes(filter)) {
    errors.push({ path: 'query.filter', message: 'Filtro desconhecido.' });
  }
  let q: string | undefined;
  if (input.q !== undefined) {
    q = typeof input.q === 'string' ? input.q.trim().replace(/^@/, '') : '';
    if (!q || q.length > DIRECTORY_QUERY_MAX_LENGTH) {
      errors.push({
        path: 'query.q',
        message: `Use de 1 a ${DIRECTORY_QUERY_MAX_LENGTH} caracteres.`,
      });
    }
  }
  if (errors.length > 0) throw validationFailed(errors);
  const limit = readProfilePageLimit(input.limit);
  const scope = `members:${filter}:${q ?? ''}`;

  // O instante de referência do "online": agora na primeira página, o do cursor nas seguintes.
  let at = sql`now()`;
  let after = sql`TRUE`;
  let atText: string | undefined;
  if (input.cursor !== undefined) {
    const [instant, rank, points, name, id] = decodeProfileCursor(input.cursor, scope, 5);
    atText = cursorTimestamp(instant);
    at = sql`${atText}::timestamptz`;
    if (
      (rank !== 0 && rank !== 1) ||
      typeof points !== 'number' ||
      !Number.isInteger(points) ||
      typeof name !== 'string'
    ) {
      throw validationFailed([{ path: 'query.cursor', message: 'Cursor inválido.' }]);
    }
    after = sql`(d.online_rank, -d.points_week, d.name, d.user_id)
      > (${rank}::int, ${-points}::int, ${name}::text, ${cursorUuid(id)}::uuid)`;
  }
  const onlineAt = sql`(NOT p.presence_hidden AND p.last_seen_at IS NOT NULL
    AND p.last_seen_at > ${at} - make_interval(mins => ${sql.lit(PRESENCE_ONLINE_MINUTES)}))`;

  const conditions = [listed(viewer)];
  if (filter === 'students') conditions.push(sql`u.role = 'student'`);
  if (filter === 'staff') conditions.push(sql`u.role IN ('instructor', 'manager', 'admin')`);
  // Os dois filtros repetem o predicado do índice parcial (profiles_online_idx e
  // profiles_available_idx, migration 0024).
  if (filter === 'online') {
    conditions.push(sql`p.directory_visible AND NOT p.presence_hidden
      AND p.last_seen_at > ${at} - make_interval(mins => ${sql.lit(PRESENCE_ONLINE_MINUTES)})`);
  }
  if (filter === 'available') conditions.push(sql`p.directory_visible AND p.available`);
  if (q !== undefined) {
    const escaped = likeEscape(q);
    conditions.push(sql`(
      search_normalize(u.name) LIKE '%' || search_normalize(${escaped}) || '%'
      OR p.handle LIKE '%' || ${likeEscape(q.toLowerCase())} || '%')`);
  }

  const result = await sql<MemberCardRow & { onlineRank: number; cursorAt: string }>`
    SELECT d.* FROM (
      SELECT ${memberCardColumns(viewer.id)},
             CASE WHEN ${onlineAt} THEN 0 ELSE 1 END AS online_rank,
             to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
        FROM profiles p JOIN users u ON u.id = p.user_id
       WHERE ${sql.join(conditions, sql` AND `)}
    ) d
     WHERE ${after}
     ORDER BY d.online_rank, d.points_week DESC, d.name, d.user_id
     LIMIT ${limit + 1}`.execute(db);
  const page = result.rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toMemberCard),
    nextCursor:
      result.rows.length > limit && last
        ? encodeProfileCursor(scope, [
            last.cursorAt,
            last.onlineRank,
            last.pointsWeek,
            last.name,
            last.userId,
          ])
        : null,
  };
}

/**
 * "Destaques da semana": os 5 primeiros do ranking semanal (`points_week`, desempate por
 * `points_week_at` e `user_id`, spec 020), só alunos visíveis no diretório e com pontos na
 * semana.
 */
export async function listMemberHighlights(db: Database, viewerId: string): Promise<MemberCard[]> {
  const viewer = await loadProfileViewer(db, viewerId);
  const result = await sql<MemberCardRow>`
    SELECT ${memberCardColumns(viewer.id)}
      FROM profiles p JOIN users u ON u.id = p.user_id
     WHERE ${listed(viewer)} AND u.role = 'student' AND p.points_week > 0
     ORDER BY p.points_week DESC, p.points_week_at ASC NULLS LAST, p.user_id
     LIMIT ${sql.lit(DIRECTORY_HIGHLIGHTS_LIMIT)}`.execute(db);
  return result.rows.map(toMemberCard);
}

/** Intervalo mínimo entre duas escritas de `last_seen_at` do mesmo usuário. */
export const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;

/**
 * Memória, por processo, de quando cada usuário teve o `last_seen_at` gravado: evita ir ao
 * banco a cada requisição. A garantia entre processos é a condição do próprio `UPDATE`.
 */
export interface LastSeenMemo {
  /** `true` se já houve escrita deste usuário há menos de um minuto. */
  recent(userId: string, now: number): boolean;
  mark(userId: string, now: number): void;
}

const LAST_SEEN_MEMO_MAX = 20_000;

export function createLastSeenMemo(): LastSeenMemo {
  const seen = new Map<string, number>();
  return {
    recent(userId, now) {
      const at = seen.get(userId);
      return at !== undefined && now - at < LAST_SEEN_WRITE_INTERVAL_MS;
    },
    mark(userId, now) {
      // Limite simples: ao encher, descarta tudo (o banco continua limitando a escrita).
      if (seen.size >= LAST_SEEN_MEMO_MAX && !seen.has(userId)) seen.clear();
      seen.set(userId, now);
    },
  };
}

/**
 * Presença (spec 019, "Presença"): grava `last_seen_at = now()` no máximo uma vez por minuto
 * por usuário. A classroom-api chama a cada requisição autenticada e na conexão SSE (a cada
 * 60 s e no fechamento), passando o mesmo `memo` do processo. Devolve `true` quando gravou.
 * Não publica evento (ADR 0032) e não falha para conta sem perfil.
 */
export async function touchLastSeen(
  db: Database,
  userId: string,
  memo?: LastSeenMemo,
): Promise<boolean> {
  if (!isProfileUserId(userId)) return false;
  const now = Date.now();
  if (memo?.recent(userId, now)) return false;
  const result = await sql`
    UPDATE profiles SET last_seen_at = now()
     WHERE user_id = ${userId}::uuid
       AND (last_seen_at IS NULL OR last_seen_at <= now() - interval '1 minute')`.execute(db);
  memo?.mark(userId, now);
  return (result.numAffectedRows ?? 0n) > 0n;
}
