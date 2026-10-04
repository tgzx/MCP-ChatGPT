import { randomUUID } from "node:crypto";

import { launchBrowserSession } from "./browser.mjs";
import { acquireLease, releaseLease, renewLease } from "./leaseManager.mjs";

const sessions = new Map();
const MAX_EVENTS = 200;

function requireOwner(owner) {
  if (!owner?.id || !owner?.hash) {
    throw new Error("Sessões de browser exigem um owner resolvido.");
  }

  return owner;
}

function nowIso() {
  return new Date().toISOString();
}

function pushLimited(list, item) {
  list.push(item);

  if (list.length > MAX_EVENTS) {
    list.splice(0, list.length - MAX_EVENTS);
  }
}

function createSessionId() {
  return `browser_${randomUUID().slice(0, 8)}`;
}

function sanitizeUrl(input) {
  try {
    const url = new URL(input);
    const sensitive = /pass|token|secret|key|authorization|auth|code|session/i;

    for (const key of [...url.searchParams.keys()]) {
      if (sensitive.test(key)) {
        url.searchParams.set(key, "[redacted]");
      }
    }

    return url.toString();
  } catch {
    return String(input || "");
  }
}

export async function createBrowserSession(config, options = {}) {
  const owner = requireOwner(options.owner);
  const width = options.width || config.browser?.width || 1440;
  const height = options.height || config.browser?.height || 1000;
  const mode = options.mode || "ephemeral";
  const headless = options.headless ?? true;
  const visualMode = options.visualMode || "operation";
  const actionPace = options.actionPace || (visualMode === "demo" ? "slow" : "normal");
  const cursorEnabled = options.cursor ?? (!headless && visualMode !== "ux");
  const requestedProfileName = options.profileName || (mode === "compatibility" ? "compatibility" : "default");
  const profileResource = mode === "ephemeral" ? null : `browser-profile:${requestedProfileName}`;
  const profileLease = profileResource
    ? acquireLease(owner, profileResource, config.browserSecurity?.idleTimeoutMs || 30 * 60 * 1000)
    : null;

  if (mode !== "ephemeral") {
    const existing = [...sessions.values()].find(session => session.profileName === requestedProfileName);

    if (existing) {
      throw new Error(`Perfil de browser ja esta em uso: ${requestedProfileName}`);
    }
  }

  let launched;
  try {
    launched = await launchBrowserSession(config, {
      ...options,
      mode,
      headless,
      profileName: requestedProfileName,
      width,
      height
    });
  } catch (error) {
    if (profileLease) releaseLease(owner, profileLease.leaseId);
    throw error;
  }

  const { browser, context, page, browserName, profileName, profileDir, ownedProcess, cdpPort } = launched;
  const sessionId = createSessionId();
  const createdAt = nowIso();

  const session = {
    sessionId,
    browser,
    context,
    page,
    browserName,
    mode,
    headless,
    viewport: { width, height },
    visualMode,
    actionPace,
    cursorEnabled,
    profileName,
    profileDir,
    allowedDomains: options.allowedDomains || config.browserSecurity?.allowedDomains || [],
    ownedProcess,
    cdpPort,
    createdAt,
    lastUsedAt: createdAt,
    consoleMessages: [],
    pageErrors: [],
    networkErrors: [],
    badResponses: [],
    refs: new Map(),
    lastSnapshotAt: null,
    ownerId: owner.id,
    ownerHash: owner.hash,
    profileLeaseId: profileLease?.leaseId || null
  };

  attachPageEvents(session, page);
  context.on("page", newPage => {
    attachPageEvents(session, newPage);
    session.page = newPage;
  });

  sessions.set(sessionId, session);
  return session;
}

function attachPageEvents(session, page) {
  if (page.__mcpEventsAttached) {
    return;
  }

  page.__mcpEventsAttached = true;

  page.on("console", message => {
    pushLimited(session.consoleMessages, {
      at: nowIso(),
      type: message.type(),
      text: message.text(),
      location: message.location()
    });
  });

  page.on("pageerror", error => {
    pushLimited(session.pageErrors, {
      at: nowIso(),
      message: error.message,
      stack: error.stack || null
    });
  });

  page.on("requestfailed", request => {
    pushLimited(session.networkErrors, {
      at: nowIso(),
      url: sanitizeUrl(request.url()),
      method: request.method(),
      failure: request.failure()?.errorText || null
    });
  });
  page.on("response", response => {
    const status = response.status();

    if (status >= 400) {
      pushLimited(session.badResponses, {
        at: nowIso(),
        url: sanitizeUrl(response.url()),
        status,
        statusText: response.statusText()
      });
    }
  });
}

export function getBrowserSession(sessionId, owner) {
  const session = sessions.get(sessionId);

  if (!session || session.ownerId !== requireOwner(owner).id) {
    throw new Error(`Sessao de browser nao encontrada: ${sessionId}`);
  }

  session.lastUsedAt = nowIso();
  if (session.profileLeaseId) {
    renewLease(owner, session.profileLeaseId, 30 * 60 * 1000);
  }
  return session;
}
export function listBrowserSessions(owner) {
  const ownerId = requireOwner(owner).id;
  return [...sessions.values()].filter(session => session.ownerId === ownerId).map(session => ({
    sessionId: session.sessionId,
    browserName: session.browserName,
    mode: session.mode,
    headless: session.headless,
    visualMode: session.visualMode,
    actionPace: session.actionPace,
    cursorEnabled: session.cursorEnabled,
    profileName: session.profileName,
    profileDir: session.profileDir,
    allowedDomains: session.allowedDomains,
    cdpPort: session.cdpPort,
    ownedProcess: session.ownedProcess
      ? {
          pid: session.ownedProcess.pid,
          executablePath: session.ownedProcess.executablePath
        }
      : null,
    url: session.page.url(),
    viewport: session.viewport,
    createdAt: session.createdAt,
    lastUsedAt: session.lastUsedAt,
    consoleCount: session.consoleMessages.length,
    pageErrorCount: session.pageErrors.length,
    networkErrorCount: session.networkErrors.length,
    badResponseCount: session.badResponses.length,
    lastSnapshotAt: session.lastSnapshotAt
  }));
}

export async function closeBrowserSession(sessionId, owner) {
  const session = getBrowserSession(sessionId, owner);
  sessions.delete(sessionId);

  if (session.mode === "persistent") {
    await session.context.close();
  } else if (session.browser) {
    await session.browser.close();
  }

  if (session.ownedProcess?.child && !session.ownedProcess.child.killed) {
    session.ownedProcess.child.kill();
  }

  if (session.profileLeaseId) {
    await releaseLease(owner, session.profileLeaseId);
  }

  return { closed: true, sessionId };
}
export async function closeAllBrowserSessions(owner) {
  const ownerId = requireOwner(owner).id;
  const ids = [...sessions.values()]
    .filter(session => session.ownerId === ownerId)
    .map(session => session.sessionId);

  for (const id of ids) {
    await closeBrowserSession(id, owner);
  }

  return {
    closed: ids.length,
    sessionIds: ids
  };
}

export async function killOwnedBrowserSessions(owner) {
  const ownerId = requireOwner(owner).id;
  const targets = [...sessions.values()].filter(session => session.ownerId === ownerId && session.ownedProcess?.child);
  const killed = [];

  for (const session of targets) {
    try {
      await closeBrowserSession(session.sessionId, owner);
      killed.push({
        sessionId: session.sessionId,
        pid: session.ownedProcess.pid
      });
    } catch (error) {
      killed.push({
        sessionId: session.sessionId,
        pid: session.ownedProcess.pid,
        error: error.message
      });
    }
  }

  return {
    killed: killed.length,
    sessions: killed
  };
}

export function setBrowserRefs(session, refs) {
  session.refs = new Map(refs.map(ref => [String(ref.ref), ref]));
  session.lastSnapshotAt = nowIso();
}

export function getBrowserRef(session, ref) {
  const target = session.refs.get(String(ref));

  if (!target) {
    throw new Error(`Referencia nao encontrada no ultimo snapshot: ${ref}`);
  }

  return target;
}
