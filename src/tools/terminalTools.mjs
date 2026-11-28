import { z } from "zod";
import { jsonResult, textResult } from "../core/result.mjs";
import { runShellCommand } from "../core/shell.mjs";
import {
  startShellProcess,
  readProcessSession,
  stopProcessSession,
  listProcessSessions,
  processPage
} from "../core/processStore.mjs";

const destination = { activityId: z.string().optional(), subactivityId: z.string().optional() };

export function registerTerminalTools(server, context) {
  server.tool(
    "ps",
    "Executa PowerShell; informe activityId do caderno quando aplicável.",
    {
      command: z.string(),
      cwd: z.string().default(process.cwd()),
      timeoutMs: z.number().int().min(1000).max(300000).default(60000),
      maxChars: z.number().int().min(1000).max(500000).optional(),
      ...destination
    },
    async ({ command, cwd, timeoutMs, maxChars, activityId, subactivityId }) => {
      const result = await runShellCommand(command, {
        cwd,
        timeoutMs, maxChars, activityId, subactivityId,
        config: context.config
      });

      return jsonResult(result);
    }
  );

  server.tool(
    "start_ps",
    "Inicia PowerShell longo; informe activityId do caderno quando aplicável.",
    {
      command: z.string(),
      cwd: z.string().default(process.cwd()),
      ...destination
    },
    async ({ command, cwd, activityId, subactivityId }) => {
      const session = await startShellProcess(command, {
        cwd, activityId, subactivityId,
        config: context.config
      });

      return jsonResult({
        sessionId: session.sessionId,
        pid: session.pid,
        cwd: session.cwd,
        command: session.command,
        startedAt: session.startedAt
      });
    }
  );

  server.tool(
    "read_process",
    "Lê stdout/stderr de start_ps ou ps com sessionId; offsets 0 recuperam o início.",
    {
      sessionId: z.string(),
      maxChars: z.number().int().min(1000).max(120000).default(30000),
      stdoutOffset: z.number().int().min(0).optional(),
      stderrOffset: z.number().int().min(0).optional()
    },
    async ({ sessionId, maxChars, stdoutOffset, stderrOffset }) => {
      const session = readProcessSession(sessionId, context.config);

      return jsonResult(await processPage(session, maxChars, stdoutOffset, stderrOffset));
    }
  );

  server.tool(
    "stop_process",
    "Encerra um processo iniciado por start_ps.",
    {
      sessionId: z.string()
    },
    async ({ sessionId }) => {
      const session = await stopProcessSession(sessionId, context.config);

      return textResult(session.exited ? `Processo principal encerrado: ${session.sessionId}. Descendentes identificados encerrados: ${session.descendantsStopped ?? "não contabilizados"}.` : `Encerramento solicitado: ${session.sessionId}. Consulte read_process para confirmar.`);
    }
  );

  server.tool(
    "list_processes",
    "Lista processos criados por start_ps nesta sessão MCP.",
    { detailed: z.boolean().default(true), activityId: z.string().optional(), includePs: z.boolean().default(false) },
    async ({ detailed, activityId, includePs }) => {
      return jsonResult(listProcessSessions({ detailed, activityId, includePs, config: context.config }));
    }
  );
}
