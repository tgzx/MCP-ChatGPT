import assert from "node:assert/strict";
import test from "node:test";

import {
  createRequestContext,
  createTransportProbe,
  getRequestContext,
  runWithRequestContext
} from "../src/core/requestContext.mjs";
import { resolveRequestOwner } from "../src/core/ownerResolver.mjs";

test("transport probe preserves structure without persisting session values", () => {
  const secretSession = "session-secret-value";
  const probe = createTransportProbe({
    sessionId: secretSession,
    _meta: { client: "example", token: "must-not-appear", "openai/session": "candidate-secret-value" },
    requestInfo: {
      headers: new Headers({ authorization: "Bearer must-not-appear", "x-client": "fixture" }),
      remoteAddress: "127.0.0.1"
    }
  });

  assert.equal(probe.hasSessionId, true);
  assert.equal(probe.sessionIdHash.length, 16);
  assert.deepEqual(probe.metaKeys, ["client", "openai/session", "token"]);
  assert.equal(probe.ownerCandidateMetaHashes["openai/session"].length, 16);
  assert.deepEqual(probe.requestInfoHeaderNames, ["authorization", "x-client"]);
  assert.equal(JSON.stringify(probe).includes(secretSession), false);
  assert.equal(JSON.stringify(probe).includes("candidate-secret-value"), false);
  assert.equal(JSON.stringify(probe).includes("must-not-appear"), false);
});

test("request contexts remain isolated across concurrent async work", async () => {
  const first = createRequestContext({ toolName: "first", extra: { requestId: "request-a" } });
  const second = createRequestContext({ toolName: "second", extra: { requestId: "request-b" } });

  const seen = await Promise.all([
    runWithRequestContext(first, async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return getRequestContext();
    }),
    runWithRequestContext(second, async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return getRequestContext();
    })
  ]);

  assert.equal(seen[0].traceId, first.traceId);
  assert.equal(seen[0].requestId, "request-a");
  assert.equal(seen[1].traceId, second.traceId);
  assert.equal(seen[1].requestId, "request-b");
  assert.notEqual(first.traceId, second.traceId);
  assert.equal(first.ownerSource, "unresolved");
});

test("resolved owner is stable per tunnel session and distinct across sessions", () => {
  const ownerA = resolveRequestOwner({ _meta: { "openai/session": "opaque-session-a" } });
  const ownerARepeat = resolveRequestOwner({ _meta: { "openai/session": "opaque-session-a" } });
  const ownerB = resolveRequestOwner({ _meta: { "openai/session": "opaque-session-b" } });

  assert.equal(ownerA.source, "openai_meta_session");
  assert.equal(ownerA.id, ownerARepeat.id);
  assert.equal(ownerA.hash, ownerARepeat.hash);
  assert.notEqual(ownerA.id, ownerB.id);
  assert.equal(JSON.stringify(ownerA).includes("opaque-session-a"), false);
});

test("request context uses only the proven metadata owner candidate", () => {
  const context = createRequestContext({
    toolName: "stateful-tool",
    extra: { requestId: 0, sessionId: "do-not-use", _meta: { "openai/session": "owner-value" } }
  });

  assert.equal(context.requestId, "0");
  assert.equal(context.ownerSource, "openai_meta_session");
  assert.ok(context.ownerId.startsWith("openai_meta_session:"));
  assert.equal(JSON.stringify(context).includes("owner-value"), false);
  assert.equal(JSON.stringify(context).includes("do-not-use"), false);
});
