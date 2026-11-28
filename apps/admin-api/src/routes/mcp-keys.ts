import type { FastifyInstance } from '@nuva-edu/api-kit';
import {
  type Config,
  type Database,
  issueMcpKey,
  listMcpKeys,
  listUserMcpKeys,
  type McpKeyView,
  revokeMcpKey,
} from '@nuva-edu/core';
import { managementRequest } from '../session.ts';

// Chaves MCP (spec 027, "Chaves"). Aqui só transporte: o contrato valida a entrada e confere
// `mcp_key.own` ou `mcp_key.manage_all`; o nome, a validade, o limite de chaves ativas, o
// alcance da revogação e a auditoria (`mcp_key.create`, `mcp_key.revoke`) ficam no núcleo.
// O valor da chave só existe na resposta de `createMcpKey`; nada daqui o escreve em log.

export interface McpKeyRoutesOptions {
  db: Database;
  config: Config;
}

type IdParams = { id: string };

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => (value === null ? null : iso(value));

/** `McpKey` do contrato. Montado campo a campo: nem o valor nem o hash cabem aqui. */
export function mcpKeyBody(key: McpKeyView) {
  return {
    id: key.id,
    userId: key.userId,
    name: key.name,
    keyPrefix: key.keyPrefix,
    status: key.status,
    createdAt: iso(key.createdAt),
    expiresAt: isoOrNull(key.expiresAt),
    revokedAt: isoOrNull(key.revokedAt),
    revokedBy: key.revokedBy === null ? null : { id: key.revokedBy.id, name: key.revokedBy.name },
    lastUsedAt: isoOrNull(key.lastUsedAt),
    lastUsedIp: key.lastUsedIp,
  };
}

export function registerMcpKeyRoutes(app: FastifyInstance, options: McpKeyRoutesOptions): void {
  const { db, config } = options;

  app.operation('listMcpKeys', async (request) => {
    const { items } = await listMcpKeys(db, managementRequest(request));
    return { items: items.map(mcpKeyBody) };
  });

  // `POST /api/v1/mcp-keys`: a única resposta com o valor da chave (`key`). `no-store` também
  // nas respostas de erro.
  app.operation(
    'createMcpKey',
    async (request, reply) => {
      const { name, expiresAt } = request.body as { name: string; expiresAt?: string | null };
      const issued = await issueMcpKey(
        db,
        managementRequest(request),
        { name, expiresAt },
        { maxKeys: config.mcp.maxKeys },
      );
      reply.status(201);
      return { ...mcpKeyBody(issued), key: issued.key };
    },
    { noStore: true },
  );

  app.operation('revokeMcpKey', async (request, reply) => {
    const { id } = request.params as IdParams;
    await revokeMcpKey(db, managementRequest(request), id);
    return reply.status(204).send();
  });

  app.operation('listUserMcpKeys', async (request) => {
    const { id } = request.params as IdParams;
    const { items } = await listUserMcpKeys(db, managementRequest(request), id);
    return { items: items.map(mcpKeyBody) };
  });
}
