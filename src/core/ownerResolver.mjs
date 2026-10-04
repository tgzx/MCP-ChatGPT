import { createHash } from "node:crypto";

const OPENAI_SESSION_META_KEY = "openai/session";

function scalarOrNull(value) {
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : null;
}

function digest(value) {
  return createHash("sha256")
    .update(`pc-controller-owner/v1:${value}`)
    .digest("hex");
}

/**
 * Resolves only identities proven by the live Secure MCP Tunnel probe. The
 * returned id is a digest, never raw transport metadata. Callers must pass
 * this object explicitly to stateful stores; AsyncLocalStorage is not an
 * authorization mechanism.
 */
export function resolveRequestOwner(extra = {}) {
  const session = scalarOrNull(extra?._meta?.[OPENAI_SESSION_META_KEY]);

  if (!session) {
    return Object.freeze({ id: null, hash: null, source: "unresolved" });
  }

  const valueDigest = digest(session);

  return Object.freeze({
    id: `openai_meta_session:${valueDigest}`,
    hash: valueDigest.slice(0, 16),
    source: "openai_meta_session"
  });
}

export function requireResolvedOwner(owner) {
  if (!owner?.id || !owner?.hash || owner.source === "unresolved") {
    throw new Error("A operação stateful exige uma identidade de owner resolvida pelo transporte.");
  }

  return owner;
}
