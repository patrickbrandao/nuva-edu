// Comando `mcp:catalog` (spec 027, "Interfaces e contratos"; task 823):
//   node src/mcp/print-catalog.ts [--json]
// Imprime o catálogo de ferramentas do MCP lido do código e do contrato: em Markdown (padrão) ou
// em JSON (`--json`). Não sobe o serviço, não lê variável de ambiente e não toca o banco; a
// saída depende só do código e do `openapi.yaml`, então duas execuções dão o mesmo texto.
import { loadAdminContract } from '../contract.ts';
import { buildMcpCatalog } from './catalog.ts';
import { describeCatalog, renderCatalogMarkdown } from './describe.ts';

const contract = loadAdminContract();
const entries = describeCatalog(contract, buildMcpCatalog(contract));
const json = process.argv.slice(2).includes('--json');
process.stdout.write(
  json ? `${JSON.stringify({ tools: entries }, null, 2)}\n` : renderCatalogMarkdown(entries),
);
