import type { Contract, StandaloneSchema } from '@nuva-edu/api-kit';
import type { McpCatalog } from './catalog.ts';
import { toolAllowedFor } from './execute.ts';

// Descrição do catálogo para a documentação (spec 027: "a lista de ferramentas, com esquema de
// entrada e saída de cada uma, é gerada em `docs/` a partir do código do servidor MCP"). Funções
// puras: o que entra é o contrato e o catálogo, o que sai é dado ou texto.

/** Papéis que emitem chave (spec 027): a coluna "Papel" sai da matriz de permissões. */
const KEY_ROLES = ['manager', 'admin'] as const;

export interface CatalogEntry {
  name: string;
  title: string;
  description: string;
  /** As operações do contrato que a ferramenta executa. */
  operations: { operationId: string; method: string; path: string; permissions: string[] }[];
  /** Todas as ações exigidas: as das operações e as extras da ferramenta. */
  permissions: string[];
  /** Papéis, entre os que emitem chave, que veem e chamam a ferramenta. */
  roles: string[];
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  inputSchema: StandaloneSchema;
  outputSchema: StandaloneSchema;
}

/** O catálogo como dado, na ordem da tabela da spec 027. */
export function describeCatalog(contract: Contract, catalog: McpCatalog): CatalogEntry[] {
  return catalog.tools.map((tool) => {
    const operations = tool.variants.map((variant) => {
      const operation = contract.operation(variant.operationId);
      return {
        operationId: operation.operationId,
        method: operation.method.toUpperCase(),
        path: operation.path,
        permissions: [...variant.permissions],
      };
    });
    return {
      name: tool.name,
      title: tool.descriptor.title,
      description: tool.descriptor.description,
      operations,
      permissions: [
        ...new Set([...operations.flatMap((operation) => operation.permissions), ...tool.requires]),
      ],
      roles: KEY_ROLES.filter((role) => toolAllowedFor(tool, { id: '', role })),
      annotations: { ...tool.annotations },
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
    };
  });
}

const code = (text: string) => `\`${text}\``;

/** Texto de uma célula de tabela: sem quebra de linha e sem `|` solto. */
const cell = (text: string) => text.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');

function typeOf(schema: unknown): string {
  if (typeof schema !== 'object' || schema === null) {
    return '';
  }
  const node = schema as Record<string, unknown>;
  if (typeof node.$ref === 'string') {
    return node.$ref.slice(node.$ref.lastIndexOf('/') + 1);
  }
  if (Array.isArray(node.enum)) {
    return node.enum.map((value) => JSON.stringify(value)).join(' \\| ');
  }
  if (Array.isArray(node.oneOf)) {
    return node.oneOf.map(typeOf).join(' \\| ');
  }
  if (node.type === 'array') {
    return `${typeOf(node.items) || 'any'}[]`;
  }
  return Array.isArray(node.type) ? node.type.join(' \\| ') : String(node.type ?? '');
}

function argumentRows(schema: StandaloneSchema): string[] {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  return Object.entries(properties).map(([name, property]) => {
    const description = typeof property?.description === 'string' ? property.description : '';
    return `| ${code(name)} | ${typeOf(property)} | ${required.has(name) ? 'sim' : 'não'} | ${cell(description)} |`;
  });
}

/** O catálogo em Markdown: um resumo em tabela e uma seção por ferramenta. */
export function renderCatalogMarkdown(entries: readonly CatalogEntry[]): string {
  const lines: string[] = [
    '# Catálogo de ferramentas do MCP',
    '',
    '<!-- Gerado por `pnpm --filter @nuva-edu/admin-api mcp:catalog`. Não edite à mão. -->',
    '',
    `${entries.length} ferramentas. A permissão de cada uma é a da operação da API administrativa que ela executa.`,
    '',
    '| Ferramenta | Operação | Permissão | Papel | Tipo |',
    '| --- | --- | --- | --- | --- |',
  ];
  const kind = (entry: CatalogEntry) =>
    entry.annotations.readOnlyHint
      ? 'leitura'
      : entry.annotations.destructiveHint
        ? 'destrutiva'
        : 'escrita';
  for (const entry of entries) {
    lines.push(
      `| ${code(entry.name)} | ${entry.operations.map((operation) => code(operation.operationId)).join(', ')} | ${entry.permissions.map(code).join(', ')} | ${entry.roles.map(code).join(', ')} | ${kind(entry)} |`,
    );
  }
  for (const entry of entries) {
    lines.push('', `## ${entry.name}`, '', `**${entry.title}.** ${cell(entry.description)}`, '');
    for (const operation of entry.operations) {
      lines.push(
        `- Operação: ${code(operation.operationId)} (${code(`${operation.method} ${operation.path}`)})`,
      );
    }
    lines.push(
      `- Permissão: ${entry.permissions.map(code).join(', ')}`,
      `- Papel: ${entry.roles.map(code).join(', ')}`,
      `- Dicas: ${code(`readOnlyHint: ${entry.annotations.readOnlyHint}`)}, ${code(`destructiveHint: ${entry.annotations.destructiveHint}`)}`,
    );
    const rows = argumentRows(entry.inputSchema);
    if (rows.length === 0) {
      lines.push('', 'Sem argumentos.');
    } else {
      lines.push(
        '',
        '| Argumento | Tipo | Obrigatório | Descrição |',
        '| --- | --- | --- | --- |',
        ...rows,
      );
    }
    lines.push(
      '',
      '<details><summary>Esquema de entrada (JSON Schema)</summary>',
      '',
      '```json',
      JSON.stringify(entry.inputSchema, null, 2),
      '```',
      '',
      '</details>',
    );
  }
  return `${lines.join('\n')}\n`;
}
