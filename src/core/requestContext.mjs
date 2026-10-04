import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

import { resolveRequestOwner } from "./ownerResolver.mjs";

const storage = new AsyncLocalStorage();
const OWNER_CANDIDATE_META_KEYS = ["openai/session"];

function hashIdentifier(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function scalarOrNull(value) {
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : null;
}

function safeKeys(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.keys(value).sort().slice(0, 50)
    : [];
}

function safeHeaderNames(headers) {
  if (!headers) return [];

  if (typeof headers.keys === "function") {
    return [...headers.keys()].map(String).sort().slice(0, 50);
  }

  return safeKeys(headers);
}

function ownerCandidateMetaHashes(meta) {
  const hashes = {};

  for (const key of OWNER_CANDIDATE_META_KEYS) {
    const value = scalarOrNull(meta?.[key]);

    if (value !== null) {
      hashes[key] = hashIdentifier(value);
    }
  }

  return hashes;
}

/**
 * Returns only structural transport diagnostics. Values from metadata, headers,
 * cookies and session identifiers are intentionally never persisted verbatim.
 */
export function createTransportProbe(extra = {}) {
  const sessionId = scalarOrNull(extra?.sessionId);
  const requestInfo = extra?.requestInfo;

  return Object.freeze({
    hasSessionId: sessionId !== null,
    sessionIdHash: sessionId === null ? null : hashIdentifier(sessionId),
    metaKeys: safeKeys(extra?._meta),
    ownerCandidateMetaHashes: ownerCandidateMetaHashes(extra?._meta),
    requestInfoKeys: safeKeys(requestInfo),
    requestInfoHeaderNames: safeHeaderNames(requestInfo?.headers)
  });
}

export function createRequestContext({ toolName, extra = {} }) {
  const requestId = scalarOrNull(extra?.requestId);
  const owner = resolveRequestOwner(extra);

  return Object.freeze({
    traceId: randomUUID(),
    toolName: String(toolName),
    requestId,
    ownerId: owner.id,
    ownerHash: owner.hash,
    ownerSource: owner.source,
    startedAt: new Date().toISOString(),
    transportProbe: createTransportProbe(extra)
  });
}

export function runWithRequestContext(context, callback) {
  return storage.run(context, callback);
}

export function getRequestContext() {
  return storage.getStore() || null;
}

export function getRequestContextLogFields(context = getRequestContext()) {
  if (!context) return {};

  return {
    requestTraceId: context.traceId,
    toolName: context.toolName,
    mcpRequestId: context.requestId,
    ownerHash: context.ownerHash,
    ownerSource: context.ownerSource
  };
}
