import assert from "node:assert/strict";
import test from "node:test";

import {
  listProcessSessions,
  readProcessSession,
  startShellProcess
} from "../src/core/processStore.mjs";

const ownerA = { id: "owner-a", hash: "aaaaaaaaaaaaaaaa", source: "fixture" };
const ownerB = { id: "owner-b", hash: "bbbbbbbbbbbbbbbb", source: "fixture" };

test("process sessions are listed and read only by their explicit owner", async () => {
  const session = await startShellProcess("console.log('process-owner-test')", {
    config: { shell: { command: process.execPath, args: ["-e"], windowsHide: true } },
    owner: ownerA
  });

  await new Promise(resolve => setTimeout(resolve, 50));

  assert.equal(readProcessSession(session.sessionId, ownerA).sessionId, session.sessionId);
  assert.equal(listProcessSessions(ownerA).some(item => item.sessionId === session.sessionId), true);
  assert.equal(listProcessSessions(ownerB).some(item => item.sessionId === session.sessionId), false);
  assert.throws(() => readProcessSession(session.sessionId, ownerB), /Sessão não encontrada/);
});
