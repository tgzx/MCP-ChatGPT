import { registerTerminalTools } from "./terminalTools.mjs";
import { registerFilesystemTools } from "./filesystemTools.mjs";
import { registerBrowserTools } from "./browserTools.mjs";
import { registerBrowserSessionTools } from "./browserSessionTools.mjs";
import { registerVaultTools } from './vaultTools.mjs';
import { registerFileSemanticTools } from './fileSemanticTools.mjs';
import { registerProjectTools } from './projectTools.mjs';
import { registerSalesforceTools } from './salesforceTools.mjs';
import { registerEvidenceTools } from './evidenceTools.mjs';

import { auditedHandler } from "../core/logger.mjs";

export function registerAllTools(server, context) {
  const original = server;
  server = { tool(name, description, schema, handler) { return original.tool(name, description, schema, auditedHandler(name, handler, context.config)); } };
  registerTerminalTools(server, context);
  registerFilesystemTools(server, context);
  registerBrowserTools(server, context);
  registerBrowserSessionTools(server, context);
  registerVaultTools(server, context);
  registerFileSemanticTools(server, context);
  registerProjectTools(server, context);
  registerSalesforceTools(server, context);
  registerEvidenceTools(server, context);
}
