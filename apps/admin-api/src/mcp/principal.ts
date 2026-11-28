import type { ClientAddress } from '@nuva-edu/api-kit';
import type { Role } from '@nuva-edu/core';

// Quem responde por uma chamada MCP (spec 027, "Autenticação de uma chamada"): a chave e o
// emissor dela, com o papel lido na requisição a `/mcp`. Nada daqui sobrevive à requisição.

/** O principal das chamadas internas desta API (`app.invokeOperation`, ADR 0031). */
export interface McpPrincipal {
  /** O emissor da chave. */
  userId: string;
  /** Papel do emissor lido nesta requisição (RF-06). */
  role: Role;
  /** A chave usada: vai para a auditoria como `mcp_key_id`. Nunca o valor dela. */
  mcpKeyId: string;
  /** `User-Agent` da requisição a `/mcp`, para a auditoria. */
  userAgent: string | null;
}

declare module '@nuva-edu/api-kit' {
  interface InternalPrincipal extends McpPrincipal {}
}

/** Uma requisição autenticada a `/mcp`, como as ferramentas a enxergam. */
export interface McpCall {
  principal: McpPrincipal;
  /** `request.id` da requisição a `/mcp`: o mesmo nos logs e na auditoria. */
  requestId: string;
  /** IP real de quem chamou `/mcp`. */
  client: ClientAddress;
}
