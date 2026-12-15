import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const stateFile = process.env.MCP_RECOVERY_STATE;
const instance = process.argv[2] ?? '';
if (!stateFile || !/^(?:[a-z0-9][a-z0-9-]{0,47})?$/.test(instance)) process.exit(2);

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:CONTROL_PLANE_|OPENAI_API_KEY$|MCP_RECOVERY_STATE$)/i.test(key)) delete env[key];
}
const app = fileURLToPath(new URL('../src/app.mjs', import.meta.url));
const child = spawn(process.execPath, [app, '--instance=' + instance], {
  env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
});
const pending = new Set();
let probe;
let verifiedAt = null;
let stderrBytes = 0;
let stopping = false;
let cleanup;

function publish(status, detail = {}) {
  const tmp = stateFile + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify({ status, pid: child.pid, bridgePid: process.pid,
      at: Date.now(), verifiedAt, outstanding: pending.size, stderrBytes, ...detail }));
    renameSync(tmp, stateFile);
  } catch {
    // A transient sharing violation must not break the production pipe.
    try { rmSync(tmp, { force: true }); } catch {}
  }
}

function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  child.stdin.end();
  cleanup = setTimeout(() => child.kill(), 8000);
}

function parse(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function requestProbe() {
  if (stopping || child.stdin.destroyed) return;
  if (probe) {
    publish('probe-timeout');
    return;
  }
  const id = 'supervisor:' + randomUUID();
  probe = id;
  // The list response traverses the same stdio server as production traffic.
  // No tool arguments, credentials or tool side effects are involved.
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list' }) + '\n');
}

const timer = setInterval(requestProbe, 5000);
publish('starting');
child.on('spawn', requestProbe);
child.on('error', error => publish('spawn-error', { error: error.code ?? 'UNKNOWN' }));
child.on('close', (exitCode, signal) => {
  clearInterval(timer);
  clearTimeout(cleanup);
  publish('stdio-exited', { exitCode, signal });
  process.stdin.destroy();
  process.exitCode = exitCode ?? 1;
});
child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
child.stdin.on('error', stop);
process.stdout.on('error', stop);
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

async function forwardInput() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (stopping || child.stdin.destroyed) break;
    const request = parse(line);
    if (request?.method && request.id != null) {
      const first = pending.size === 0;
      pending.add(request.id);
      if (first) publish('observing');
    }
    if (!child.stdin.write(line + '\n')) await once(child.stdin, 'drain');
  }
  stop();
}

async function forwardOutput() {
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    const response = parse(line);
    if (probe && response?.id === probe && !response.method) {
      probe = undefined;
      const verified = response.result?.tools?.some(tool => tool.name === 'ps');
      if (verified) verifiedAt = Date.now();
      publish(verified ? 'verified' : 'probe-rejected');
      continue;
    }
    if (response?.id != null && !response.method && pending.delete(response.id) && pending.size === 0) publish('observing');
    if (!process.stdout.write(line + '\n')) await once(process.stdout, 'drain');
  }
}

forwardInput().catch(stop);
forwardOutput().catch(stop);
