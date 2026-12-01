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
import { z } from "zod";
import { registerBatchTool } from "./batchTools.mjs";

export const compactAliases=Object.freeze({
  file_replace_exact:'file_apply_patch',
  project_current_branch:'project_git_status',
  project_safe_worktree_summary:'project_git_status',
  vault_append_progress:'vault_append_record',
  vault_append_discovery:'vault_append_record',
  vault_append_decision:'vault_append_record',
  vault_create_subactivity:'vault_create_activity',
  sf_query_tooling:'sf_query',
  evidence_create_note:'evidence_record',
  evidence_attach_file_reference:'evidence_record',
  evidence_capture_command_result:'evidence_record',
  evidence_summarize_test_run:'evidence_record'
});
export function registerAllTools(server, context) {
  const original = server;
  const registry = new Map();
  server = { tool(name, description, schema, handler) {
    const audited = auditedHandler(name, handler, context.config);
    if (registry.has(name)) throw new Error(`Duplicate MCP tool: ${name}`);
    registry.set(name, { schema: z.object(schema), handler: audited });
    // Hidden aliases remain callable through execute_batch with their original schema.
    // The public catalog is always consolidated. No configuration exposes aliases.
    if(Object.hasOwn(compactAliases,name))return;
    return original.tool(name, description, schema, audited);
  } };
  registerTerminalTools(server, context);
  registerFilesystemTools(server, context);
  registerBrowserTools(server, context);
  registerBrowserSessionTools(server, context);
  registerVaultTools(server, context);
  registerFileSemanticTools(server, context);
  registerProjectTools(server, context);
  registerSalesforceTools(server, context);
  registerEvidenceTools(server, context);
  registerBatchTool(server, context, registry);
}