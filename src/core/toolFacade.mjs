import { appendLog } from "./logger.mjs";
import {
  createRequestContext,
  getRequestContextLogFields,
  runWithRequestContext
} from "./requestContext.mjs";

async function appendCorrelationLog(kind, payload) {
  try {
    await appendLog(kind, payload);
  } catch (error) {
    // Observability cannot be allowed to interrupt a user tool call.
    console.error(`Falha ao registrar ${kind}: ${error?.name || "Error"}`);
  }
}

export function createToolFacade(server, { config = {} } = {}) {
  if (!server || typeof server.tool !== "function") {
    throw new Error("createToolFacade exige um servidor MCP com server.tool().");
  }

  return {
    tool(name, ...registrationArgs) {
      const callback = registrationArgs.at(-1);

      if (typeof callback !== "function") {
        return server.tool(name, ...registrationArgs);
      }

      const wrappedCallback = async (...callArgs) => {
        const extra = callArgs.at(-1) || {};
        const requestContext = createRequestContext({ toolName: name, extra });
        const startedAtMs = Date.now();

        return runWithRequestContext(requestContext, async () => {
          const correlation = getRequestContextLogFields(requestContext);
          const probe = config.observability?.requestContextProbe === true
            ? { transportProbe: requestContext.transportProbe }
            : {};

          await appendCorrelationLog("tool_begin", {
            ...correlation,
            ...probe
          });

          try {
            const result = await callback(...callArgs);
            await appendCorrelationLog("tool_end", {
              ...correlation,
              durationMs: Date.now() - startedAtMs
            });
            return result;
          } catch (error) {
            await appendCorrelationLog("tool_error", {
              ...correlation,
              durationMs: Date.now() - startedAtMs,
              errorName: error?.name || "Error"
            });
            throw error;
          }
        });
      };

      return server.tool(name, ...registrationArgs.slice(0, -1), wrappedCallback);
    }
  };
}
