import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const bridge = fileURLToPath(new URL('./tunnel-stdio-health.mjs', import.meta.url));
const knownSignals = new Set(['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGHUP']);
const timings = { sample: 4000, startup: 40000, stale: 18000, stop: 12000, backoff: [5000, 15000, 45000] };

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

function read(file) {
  try { return readFileSync(file, 'utf8'); } catch (error) {
    if (!['ENOENT', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
    return undefined;
  }
}

async function readiness(file) {
  const base = read(file)?.trim();
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base ?? '')) return null;
  try {
    const response = await fetch(base + '/readyz', { redirect: 'error', signal: AbortSignal.timeout(1500) });
    await response.body?.cancel();
    return response.status;
  } catch { return null; }
}

export function tunnelEvent(line) {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  const message = `${event?.msg ?? ''} ${event?.message ?? ''}`;
  const detail = typeof event?.error === 'string' ? event.error : '';
  const status = Number(event?.status_code ?? /\b(?:HTTP\s+|status\s+)([45]\d\d)\b/i.exec(detail)?.[1]);
  const http = [401, 403, 429, 502, 503, 504].includes(status) ? status : undefined;
  if (/stdio MCP command exited/i.test(message)) return { event: 'client-stdio-exited' };
  if (status === 502 && (!event.channel || event.channel === 'main') && /file already closed|broken pipe/i.test(detail)) {
    return { event: 'client-stdio-pipe-closed', http };
  }
  if (/poller recovered/i.test(message)) return { event: 'poller-recovered' };
  if (/poll failed|failed to post response/i.test(message)) {
    if (status === 401 || status === 403) return { event: 'access-denied', http };
    return { event: /post response/i.test(message) ? 'response-unconfirmed' : 'poll-failed', http };
  }
  return null;
}

export function classify({ elapsed, state, http, attempt, now, timing }) {
  if (attempt.denied) return 'ACCESS_DENIED';
  if (attempt.exited) return 'TUNNEL_EXITED';
  if (state?.status === 'stdio-exited' || state?.status === 'spawn-error' || attempt.stdioExited) return 'STDIO_EXITED';
  if (attempt.closedPipe >= 2 && now - attempt.pipeClosedAt <= 30000) return 'STDIO_PIPE_CLOSED';
  if (state?.verifiedAt && now - state.verifiedAt < timing.stale) {
    if (http !== 200 || attempt.pollFailed) return 'TRANSPORT_UNAVAILABLE';
    return 'LOCAL_VERIFIED';
  }
  if (elapsed < timing.startup && !state?.verifiedAt) return 'STARTING';
  if (!state || state.outstanding > 0 || now - state.at > timing.stale) return 'STDIO_UNCONFIRMED';
  return 'STDIO_NO_RESPONSE';
}

export async function supervise({ profile, profileFile, tunnelId, healthFile, parentPid,
  client = join(repo, 'tunnel-client.exe'), timing = timings, signal, extraArgs = [] }) {
  const workDir = join(dirname(healthFile), 'recovery', profile);
  mkdirSync(workDir, { recursive: true });
  const logFile = join(workDir, 'supervisor.jsonl');
  const session = randomUUID();
  function log(event, fields = {}) {
    const record = { at: new Date().toISOString(), profile, session, event, ...fields };
    const line = JSON.stringify(record);
    // Only caller-supplied enums and numeric process/health diagnostics are persisted.
    if (statSync(logFile, { throwIfNoEntry: false })?.size > 1024 * 1024) {
      rmSync(logFile + '.1', { force: true });
      const previous = read(logFile);
      appendFileSync(logFile + '.1', previous ?? '', { mode: 0o600 });
      rmSync(logFile);
    }
    appendFileSync(logFile, line + '\n', { mode: 0o600 });
    const consoleLine = event === 'LOCAL_VERIFIED' ? JSON.stringify({ indicator: '🟢', ...record }) : line;
    process.stdout.write(consoleLine + '\n');
  }

  const stopping = () => signal?.aborted || (parentPid && !alive(parentPid));
  const wait = async ms => { await delay(ms, undefined, { signal }).catch(error => {
    if (error.name !== 'AbortError') throw error;
  }); };
  let restarts = 0;
  while (!stopping()) {
    const stateFile = join(workDir, session + '.json');
    const readState = () => JSON.parse(read(stateFile) ?? 'null');
    rmSync(healthFile, { force: true });
    const instanceArg = profile === 'mcp-chatgpt-full-pc-dev' ? '' : ` ${profile}`;
    // Native client receives the existing authorized profile and credential source.
    const command = `command="${process.execPath.replaceAll('\\', '/')}" "${bridge.replaceAll('\\', '/')}"${instanceArg},channel=main`;
    const child = spawn(client, [...extraArgs, 'run', '--profile-file', profileFile,
      '--control-plane.tunnel-id', tunnelId, '--health.url-file', healthFile,
      '--health.listen-addr', '127.0.0.1:0', '--open-web-ui=false', '--allow-remote-ui=false',
      '--log.file=', '--log.format', 'json', '--log.level', 'info',
      '--log.http-raw-unsafe=false', '--harpoon.capture-payloads=false', '--mcp.command', command], {
      cwd: repo, env: { ...process.env, MCP_RECOVERY_STATE: stateFile },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const attempt = { exited: false, closed: false, denied: false, stdioExited: false, closedPipe: 0, pipeClosedAt: 0, pollFailed: false };
    const stdout = createInterface({ input: child.stdout });
    const stderr = createInterface({ input: child.stderr });
    function observe(line) {
      const observation = tunnelEvent(line);
      if (!observation) return;
      if (observation.event === 'access-denied') attempt.denied = true;
      if (observation.event === 'client-stdio-exited') attempt.stdioExited = true;
      if (observation.event === 'client-stdio-pipe-closed') {
        const now = Date.now();
        attempt.closedPipe = now - attempt.pipeClosedAt <= 30000 ? attempt.closedPipe + 1 : 1;
        attempt.pipeClosedAt = now;
      }
      if (observation.event === 'poll-failed') attempt.pollFailed = true;
      if (observation.event === 'poller-recovered') attempt.pollFailed = false;
      log(observation.event, { http: observation.http });
    }
    stdout.on('line', observe);
    stderr.on('line', observe);
    child.on('error', () => { attempt.exited = true; log('tunnel-spawn-error'); });
    child.on('exit', (exitCode, signal) => {
      attempt.exited = true;
      log('tunnel-exit', { pid: child.pid, exitCode, signal: knownSignals.has(signal) ? signal : undefined });
    });
    child.once('close', () => { attempt.closed = true; });

    let status;
    let state;
    let exitReported = false;
    const started = Date.now();
    log('tunnel-start', { pid: child.pid, restarts });
    try {
      while (!stopping()) {
        state = readState() ?? state;
        const http = await readiness(healthFile);
        const now = Date.now();
        const next = classify({ elapsed: now - started, state, http, attempt, now, timing });
        if (state?.status === 'stdio-exited' && !exitReported) {
          exitReported = true;
          log('mcp-exit', { mcpPid: state.pid, exitCode: state.exitCode,
            signal: knownSignals.has(state.signal) ? state.signal : undefined, stderrBytes: state.stderrBytes });
        }
        if (next !== status) {
          status = next;
          log(status, { http, pid: child.pid, mcpPid: state?.pid, outstanding: state?.outstanding });
        }
        if (['ACCESS_DENIED', 'STDIO_EXITED', 'STDIO_PIPE_CLOSED', 'TUNNEL_EXITED', 'STDIO_NO_RESPONSE'].includes(status)) break;
        await wait(timing.sample);
      }
    } finally {
      if (!attempt.exited && child.pid) child.kill();
      const deadline = Date.now() + timing.stop;
      do {
        state = readState() ?? state;
        if (attempt.closed && !alive(child.pid) && !alive(state?.pid) && !alive(state?.bridgePid)) break;
        await delay(150);
      } while (Date.now() < deadline);
      stdout.close();
      stderr.close();
      rmSync(healthFile, { force: true });
    }
    if (!attempt.closed || alive(child.pid) || alive(state?.pid) || alive(state?.bridgePid)) {
      log('OWNED_PROCESS_STILL_PRESENT', { pid: child.pid, mcpPid: state?.pid, bridgePid: state?.bridgePid });
      return 1;
    }
    rmSync(stateFile, { force: true });
    rmSync(stateFile + '.tmp', { force: true });
    if (stopping()) break;
    if (status === 'ACCESS_DENIED') return 1;
    if (restarts === timing.backoff.length) {
      log('RETRY_LIMIT', { restarts });
      return 1;
    }
    const delayMs = timing.backoff[restarts++];
    log('BACKOFF', { restarts, delayMs, reason: status, replay: false });
    await wait(delayMs);
  }
  log('STOPPED');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [profile, profileFile, tunnelId, healthFile, parent] = process.argv.slice(2);
  const control = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => control.abort());
  try {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(profile ?? '') || !profileFile || !healthFile || !/^\d+$/.test(parent ?? '')) {
      throw new Error('Invalid launcher arguments');
    }
    process.exitCode = await supervise({ profile, profileFile, tunnelId, healthFile, parentPid: Number(parent), signal: control.signal });
  } catch {
    process.stderr.write('Tunnel supervisor failed. Inspect local supervisor diagnostics.\n');
    process.exitCode = 1;
  }
}
