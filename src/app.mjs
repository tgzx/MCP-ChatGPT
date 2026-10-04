import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFile } from 'node:fs/promises';

import { loadConfig } from "./core/config.mjs";
import { ROOT_DIR } from "./core/paths.mjs";
import { createToolFacade } from "./core/toolFacade.mjs";
import { registerAllTools } from "./tools/index.mjs";

const config = await loadConfig();
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

if (process.argv.includes("--doctor")) {
  const tools = [];
  registerAllTools({ tool: name => tools.push(name) }, { config });
  console.log(JSON.stringify({
    ok: true,
    rootDir: ROOT_DIR,
    profileName: config.profileName,
    version,
    toolCount: tools.length,
    tools,
    note: "Servidor MCP carregado. Use tools/list via MCP para ver a lista completa de ferramentas.",
    config
  }, null, 2));

  process.exit(0);
}

const server = new McpServer({
  name: config.profileName || "mcp-chatgpt-full-pc-dev",
  version
});

const context = { config };

registerAllTools(createToolFacade(server, context), context);

const transport = new StdioServerTransport();
await server.connect(transport);
