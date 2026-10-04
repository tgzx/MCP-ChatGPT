import { spawn } from "node:child_process";
import { appendLog } from "./logger.mjs";
import { normalizePath } from './paths.mjs';

const sessions = new Map();

function requireOwner(owner) {
  if (!owner?.id || !owner?.hash) {
    throw new Error("Processos persistentes exigem um owner resolvido.");
  }

  return owner;
}

function requireOwnedSession(sessionId, owner) {
  const session = sessions.get(String(sessionId));

  if (!session || session.ownerId !== requireOwner(owner).id) {
    throw new Error(`Sessão não encontrada: ${sessionId}`);
  }

  return session;
}

function publicSession(session) {
  return {
    sessionId: session.sessionId,
    pid: session.pid,
    cwd: session.cwd,
    command: session.command,
    stdout: session.stdout,
    stderr: session.stderr,
    startedAt: session.startedAt,
    exited: session.exited,
    exitCode: session.exitCode
  };
}

export async function startShellProcess(command, options = {}) {
  const config = options.config || {};
  const cwd = normalizePath(options.cwd || process.cwd());
  const owner = requireOwner(options.owner);

  await appendLog("start_ps", {
    cwd,
    command
  });

  const shellCommand = config.shell?.command || "powershell.exe";
  const shellArgs = Array.isArray(config.shell?.args)
    ? [...config.shell.args, command]
    : ["-NoLogo", "-NoProfile", "-Command", command];

  const windowsHide = config.shell?.windowsHide !== false;

  const child = spawn(shellCommand, shellArgs, {
    cwd,
    windowsHide
  });

  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  const sessionId = String(child.pid);

  const session = {
    sessionId,
    pid: child.pid,
    cwd,
    command,
    stdout: "",
    stderr: "",
    startedAt: new Date().toISOString(),
    exited: false,
    exitCode: null,
    ownerId: owner.id,
    ownerHash: owner.hash
  };

  sessions.set(sessionId, session);

  child.stdout.on("data", data => {
    session.stdout += data.toString();
  });

  child.stderr.on("data", data => {
    session.stderr += data.toString();
  });

  child.on("close", code => {
    session.exited = true;
    session.exitCode = code;
  });

  return session;
}

export function readProcessSession(sessionId, owner) {
  return requireOwnedSession(sessionId, owner);
}

export function listProcessSessions(owner) {
  const ownerId = requireOwner(owner).id;
  return [...sessions.values()]
    .filter(session => session.ownerId === ownerId)
    .map(publicSession);
}

export async function stopProcessSession(sessionId, owner) {
  const session = readProcessSession(sessionId, owner);

  try {
    process.kill(Number(session.pid));
    session.exited = true;
  } catch (error) {
    throw new Error(`Falha ao encerrar processo ${sessionId}: ${error.message}`);
  }

  await appendLog("stop_process", {
    sessionId,
    pid: session.pid
  });

  return session;
}
