import assert from "node:assert/strict";
import test from "node:test";

import { createToolFacade } from "../src/core/toolFacade.mjs";
import { registerTerminalTools } from "../src/tools/terminalTools.mjs";

function jsonResult(result) {
  const text = result.content.find(item => item.type === "text")?.text;
  return JSON.parse(text);
}

function createHarness() {
  const callbacks = new Map();
  const rawServer = {
    tool(name, ...args) {
      callbacks.set(name, args.at(-1));
    }
  };
  const config = {
    shell: { command: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-Command"], windowsHide: true },
    maxOutputChars: 120000,
    observability: { requestContextProbe: false }
  };

  registerTerminalTools(createToolFacade(rawServer, { config }), { config });

  return async function call(owner, name, args) {
    return callbacks.get(name)(args, {
      requestId: 0,
      _meta: { "openai/session": owner }
    });
  };
}

async function waitForExit(call, owner, sessionId, expectedNonce) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = jsonResult(await call(owner, "read_process", { sessionId, maxChars: 1000 }));
    if (result.exited) {
      assert.match(result.stdout, new RegExp(expectedNonce));
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  throw new Error(`Processo ${sessionId} não finalizou no prazo.`);
}

test("stress: concurrent owners cannot observe or control each other's process sessions", async () => {
  const call = createHarness();
  const owners = Array.from({ length: 5 }, (_, index) => `stress-owner-${index}`);
  const jobs = owners.flatMap((owner, ownerIndex) =>
    Array.from({ length: 4 }, async (_, jobIndex) => {
      const nonce = `stress-${ownerIndex}-${jobIndex}`;
      const result = jsonResult(await call(owner, "start_ps", {
        command: `Write-Output '${nonce}'; Start-Sleep -Milliseconds 250`,
        cwd: process.cwd()
      }));
      return { owner, nonce, sessionId: result.sessionId };
    })
  );

  const sessions = await Promise.all(jobs);
  assert.equal(new Set(sessions.map(item => item.sessionId)).size, sessions.length);

  const lists = await Promise.all(owners.map(async owner => ({
    owner,
    sessions: jsonResult(await call(owner, "list_processes", {}))
  })));

  for (const { owner, sessions: visible } of lists) {
    const expected = sessions.filter(item => item.owner === owner).map(item => item.sessionId).sort();
    assert.deepEqual(visible.map(item => item.sessionId).sort(), expected);
  }

  const crossOwner = sessions.find(item => item.owner === owners[1]);
  await assert.rejects(
    () => call(owners[0], "read_process", { sessionId: crossOwner.sessionId, maxChars: 1000 }),
    /Sessão não encontrada/
  );

  await Promise.all(sessions.map(item => waitForExit(call, item.owner, item.sessionId, item.nonce)));
});
