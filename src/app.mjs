import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFile } from 'node:fs/promises';

import { loadConfig } from "./core/config.mjs";
import { INSTANCE_NAME, ROOT_DIR, SCREENSHOT_DIR } from "./core/paths.mjs";
import { registerAllTools } from "./tools/index.mjs";
import { closeDiagnosticLog } from "./core/logger.mjs";
import { stopTemporaryPrograms } from "./core/semantic.mjs";
import { shutdownTemporaryExecutions } from "./core/processStore.mjs";
import { closeScreenshotPools } from "./core/screenshotPool.mjs";
import { closeEphemeralBrowserSessions } from "./core/browserStore.mjs";

// This key is for tunnel-client polling. MCP tools and their child processes do not need it.
delete process.env.CONTROL_PLANE_API_KEY;

const config = await loadConfig();
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

if (process.argv.includes("--doctor")) {
  const tools = [];
  registerAllTools({ tool: name => tools.push(name) }, { config });
  console.log(JSON.stringify({
    ok: true,
    rootDir: ROOT_DIR,
    profileName: config.profileName,
    instanceName: INSTANCE_NAME || null,
    screenshotDir: SCREENSHOT_DIR,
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

registerAllTools(server, context);

const transport = new StdioServerTransport();
await server.connect(transport);
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.allSettled([shutdownTemporaryExecutions(),stopTemporaryPrograms(),closeScreenshotPools(true),closeEphemeralBrowserSessions()]);
  await server.close().catch(()=>{});
  await closeDiagnosticLog(config);
  // Do not force process.exit: intentionally persistent child processes and browser sessions
  // must not be killed or lose their output on an ordinary transport disconnect.
}
process.stdin.once("end", shutdown);
process.stdin.once("close", shutdown);
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
