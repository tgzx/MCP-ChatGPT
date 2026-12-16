import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { classify, supervise, tunnelEvent } from '../scripts/tunnel-supervise.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const binary = join(repo, 'tunnel-client.exe');

async function until(check, timeout = 16000) {
  const end = Date.now() + timeout;
  do {
    const result = check();
    if (result) return result;
    await delay(80);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for observed recovery state');
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tunnel-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  return dir;
}

function json(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

test('classifies actual event shapes, a transient 504, dead stdio and work in flight without leaking payload', () => {
  assert.deepEqual(tunnelEvent(JSON.stringify({ msg: 'poll failed; backing off', error: 'unexpected status 504; fixture-secret' })), { event: 'poll-failed', http: 504 });
  assert.deepEqual(tunnelEvent(JSON.stringify({ msg: 'failed to post response to control plane', status_code: 504 })), { event: 'response-unconfirmed', http: 504 });
  assert.deepEqual(tunnelEvent(JSON.stringify({ msg: 'dispatcher received MCP upstream error; posted error response to control plane', status_code: 502, error: 'write |1: file already closed' })), { event: 'client-stdio-pipe-closed', http: 502 });
  const classifyStatus = (args = {}) => classify({ now: 100, elapsed: 100, http: 200,
    state: { verifiedAt: 95, at: 98, outstanding: 0 }, attempt: {}, timing: { stale: 20, startup: 50 }, ...args });
  assert.equal(classifyStatus(), 'LOCAL_VERIFIED');
  assert.equal(classifyStatus({ attempt: { pollFailed: true } }), 'TRANSPORT_UNAVAILABLE');
  assert.equal(classifyStatus({ attempt: { denied: true } }), 'ACCESS_DENIED');
  assert.equal(classifyStatus({ state: { status: 'stdio-exited' } }), 'STDIO_EXITED');
  assert.equal(classifyStatus({ state: { verifiedAt: 30, at: 98, outstanding: 1 } }), 'STDIO_UNCONFIRMED');
  assert.equal(classifyStatus({ state: { verifiedAt: 30, at: 98, outstanding: 0 } }), 'STDIO_NO_RESPONSE');
  assert.equal(classifyStatus({ attempt: { exited: true } }), 'TUNNEL_EXITED');
});

test('bridge keeps real JSON-RPC calls intact and verifies a read-only operation on the same MCP', async t => {
  const dir = fixture(t);
  const state = join(dir, 'health.json');
  const connector = new Client({ name: 'qa', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [join(repo, 'scripts', 'tunnel-stdio-health.mjs'), 'qa-recovery'],
    cwd: repo, stderr: 'pipe', env: {
      ...process.env, LOCALAPPDATA: dir, MCP_RECOVERY_STATE: state, CONTROL_PLANE_API_KEY: 'test-secret',
    } });
  try {
    await connector.connect(transport);
    assert.equal(connector.getServerVersion().name, 'qa-recovery');
    const response = await connector.callTool({ name: 'ps', arguments: {
      command: "if ($env:CONTROL_PLANE_API_KEY) { exit 3 }; Write-Output 'REAL_READ_ONLY_MCP_CALL'",
    } });
    assert.equal(response.isError, undefined);
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.trim(), 'REAL_READ_ONLY_MCP_CALL');
    await until(() => json(state)?.verifiedAt);
    assert.equal(readFileSync(state, 'utf8').includes('test-secret'), false);
  } finally { await connector.close(); }
});

test('official Windows client recovers the real MCP and resets the budget after verification',
  { skip: process.platform !== 'win32', timeout: 55000 }, async t => {
    const dir = fixture(t);
    const control = new AbortController();
    const requests = [];
    let pollStatus = 204;
    const server = createServer((req, res) => {
      requests.push(req.method);
      req.resume();
      setTimeout(() => { res.writeHead(pollStatus).end(); }, 250).unref();
    }).listen(0, '127.0.0.1');
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const { port } = server.address();
    const profile = 'qa-recovery';
    const tunnelId = 'tunnel_0123456789abcdef0123456789abcdef';
    const profileFile = join(dir, `${profile}.yaml`);
    execFileSync(binary, ['init', '--sample', 'sample_mcp_stdio_local', '--profile-dir', dir,
      '--profile', profile, '--tunnel-id', tunnelId, '--health-listen-addr', '127.0.0.1:0',
      '--mcp-command', `"${process.execPath.replaceAll('\\', '/')}" --version`]);
    const original = readFileSync(profileFile, 'utf8');
    writeFileSync(profileFile, original.replace('https://api.openai.com', `http://127.0.0.1:${port}`));
    assert.match(readFileSync(profileFile, 'utf8'), /127\.0\.0\.1/);
    const savedKey = process.env.CONTROL_PLANE_API_KEY;
    process.env.CONTROL_PLANE_API_KEY = 'fixture-key-never-log-this';
    const healthFile = join(dir, `${profile}.url`);
    const auditFile = join(dir, 'recovery', profile, 'supervisor.jsonl');
    function events() {
      try { return readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; }
    }
    const running = supervise({ profile, profileFile, tunnelId, healthFile, signal: control.signal,
      timing: { sample: 250, startup: 12000, stale: 9000, stop: 12000, backoff: [150] } });
    try {
      const first = await until(() => events().find(event => event.event === 'LOCAL_VERIFIED' && event.mcpPid));
      assert.ok(requests.length > 0);
      pollStatus = 504;
      await until(() => events().find(event => event.event === 'TRANSPORT_UNAVAILABLE' && event.pid === first.pid));
      pollStatus = 204;
      await until(() => events().filter(event => event.event === 'LOCAL_VERIFIED' && event.pid === first.pid).length === 2);
      assert.equal(events().filter(event => event.event === 'tunnel-start').length, 1);
      process.kill(first.mcpPid);
      const second = await until(() => events().find(event => event.event === 'LOCAL_VERIFIED' && event.pid !== first.pid));
      assert.notEqual(second.mcpPid, first.mcpPid);
      assert.throws(() => process.kill(first.pid, 0), { code: 'ESRCH' });
      process.kill(second.pid);
      const third = await until(() => events().find(event => event.event === 'LOCAL_VERIFIED' && ![first.pid, second.pid].includes(event.pid)));
      assert.notEqual(third.mcpPid, second.mcpPid);
      await until(() => events().some(event => event.event === 'RECOVERY_CONFIRMED' && event.pid === third.pid));
      const audit = events();
      assert.equal(audit.filter(item => item.event === 'tunnel-start').length, 3);
      assert.ok(audit.some(item => item.event === 'mcp-exit' && Number.isInteger(item.exitCode)));
      assert.ok(audit.some(item => item.event === 'TUNNEL_EXITED' && item.pid === second.pid));
      const backoffs = audit.filter(item => item.event === 'BACKOFF');
      assert.deepEqual(backoffs.map(item => item.restarts), [1, 1]);
      assert.ok(backoffs.every(item => item.replay === false));
      assert.equal(audit.some(item => item.event === 'RETRY_LIMIT'), false);
      assert.equal(readFileSync(auditFile, 'utf8').includes('fixture-key-never-log-this'), false);
    } finally {
      control.abort();
      await running;
      if (savedKey === undefined) delete process.env.CONTROL_PLANE_API_KEY;
      else process.env.CONTROL_PLANE_API_KEY = savedKey;
      server.close();
      server.closeAllConnections();
    }
  });

test('pipe errors leave a responsive MCP and its pending call alone', async t => {
  const dir = fixture(t);
  const client = join(dir, 'healthy-tunnel.mjs');
  const healthFile = join(dir, 'healthy.url');
  const auditFile = join(dir, 'recovery', 'qa-pipe', 'supervisor.jsonl');
  const control = new AbortController();
  writeFileSync(client, [
    "import { createServer } from 'node:http';",
    "import { writeFileSync } from 'node:fs';",
    "const health = process.argv[process.argv.indexOf('--health.url-file') + 1];",
    "const server = createServer((_req, res) => res.writeHead(200).end());",
    "server.listen(0, '127.0.0.1', () => {",
    "  const now = Date.now();",
    "  writeFileSync(process.env.MCP_RECOVERY_STATE, JSON.stringify({ at: now, verifiedAt: now, outstanding: 1 }));",
    "  writeFileSync(health, 'http://127.0.0.1:' + server.address().port);",
    "  const emit = () => console.log(JSON.stringify({ status_code: 502, error: 'write |1: file already closed' }));",
    "  setTimeout(emit, 350); setTimeout(emit, 420);",
    "});",
  ].join('\n'));
  const running = supervise({ profile: 'qa-pipe', profileFile: client, tunnelId: 'fixture', healthFile,
    client: process.execPath, extraArgs: [client], signal: control.signal,
    timing: { sample: 60, startup: 1500, stale: 10000, stop: 3000, backoff: [30] } });
  const events = () => {
    try { return readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; }
  };
  try {
    const ready = await until(() => events().find(event => event.event === 'LOCAL_VERIFIED'));
    assert.equal(ready.outstanding, 1);
    await until(() => events().filter(event => event.event === 'client-stdio-pipe-closed').length === 2);
    await delay(225);
    assert.equal(events().filter(event => event.event === 'tunnel-start').length, 1);
    assert.equal(events().some(event => event.event === 'tunnel-exit'), false);
    const response = await fetch(readFileSync(healthFile, 'utf8') + '/readyz');
    assert.equal(response.status, 200);
    await response.body?.cancel();
  } finally {
    control.abort();
    await running;
  }
});

test('consecutive failed recoveries still stop at the configured budget', async t => {
  const dir = fixture(t);
  const client = join(dir, 'exiting-tunnel.mjs');
  const healthFile = join(dir, 'exiting.url');
  writeFileSync(client, 'process.exit(17);\n');
  assert.equal(await supervise({ profile: 'qa-fails', profileFile: client, tunnelId: 'fixture', healthFile,
    client: process.execPath, extraArgs: [client],
    timing: { sample: 45, startup: 750, stale: 900, stop: 1500, backoff: [10, 20] } }), 1);
  const audit = readFileSync(join(dir, 'recovery', 'qa-fails', 'supervisor.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(audit.filter(item => item.event === 'tunnel-start').length, 3);
  assert.deepEqual(audit.filter(item => item.event === 'BACKOFF').map(item => item.restarts), [1, 2]);
  assert.equal(audit.at(-1).event, 'RETRY_LIMIT');
});

test('Windows normal launcher respects the existing per-tunnel lock',
  { skip: process.platform !== 'win32' }, t => {
    const dir = fixture(t);
    const profiles = join(dir, 'tunnel-client');
    mkdirSync(profiles);
    const tunnelId = 'tunnel_0123456789abcdef0123456789abcdef';
    writeFileSync(join(profiles, 'qa-locked.yaml'), `control_plane:\n  tunnel_id: "${tunnelId}"\n`);
    const harness = join(dir, 'lock-fixture.ps1');
    writeFileSync(harness, `param($repo)
$tunnels = Join-Path $env:LOCALAPPDATA 'MCP-ChatGPT/tunnels'
[IO.Directory]::CreateDirectory($tunnels) | Out-Null
$lock = [IO.File]::Open((Join-Path $tunnels '${tunnelId}.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
  & (Join-Path $repo 'scripts/tunnel.ps1') run qa-locked
  exit $LASTEXITCODE
} finally { $lock.Dispose() }
`);
    assert.throws(() => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', harness, repo], {
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir }, stdio: 'pipe', timeout: 7000,
    }), error => error.status === 1 && /Tunnel ID ja esta em uso/.test(error.stderr.toString()));
  });

test('normal Windows launcher recovers the default profile and a named profile independently',
  { skip: process.platform !== 'win32', timeout: 45000 }, async t => {
    const dir = fixture(t);
    const profilesDir = join(dir, 'roaming', 'tunnel-client');
    const localDir = join(dir, 'local');
    const stateDir = join(localDir, 'MCP-ChatGPT', 'tunnels');
    const profiles = ['mcp-chatgpt-full-pc-dev', 'qa-clone'];
    const env = {
      ...process.env, APPDATA: join(dir, 'roaming'), LOCALAPPDATA: localDir,
      CONTROL_PLANE_API_KEY: 'fixture-launcher-key',
    };
    let pollStatus = 204;
    const server = createServer((req, res) => {
      req.resume();
      setTimeout(() => { res.writeHead(pollStatus).end(); }, 100).unref();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const controlUrl = `http://127.0.0.1:${server.address().port}`;
    const launchers = [];
    const launcherErrors = new Map();

    function events(profile) {
      const path = join(stateDir, 'recovery', profile, 'supervisor.jsonl');
      try {
        return readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse);
      } catch { return []; }
    }

    function verified(profile, formerPid) {
      return events(profile).find(event => event.event === 'LOCAL_VERIFIED' && event.pid !== formerPid);
    }

    try {
      const configs = new Map();
      for (const [index, profile] of profiles.entries()) {
        const args = index === 0 ? [] : [profile];
        const id = 'tunnel_' + String(index + 4).repeat(32);
        execFileSync('cmd.exe', ['/d', '/c', 'tunnel-init.cmd', ...args, '-TunnelId', id],
          { cwd: repo, env, windowsHide: true, timeout: 7000 });
        const profileFile = join(profilesDir, profile + '.yaml');
        const config = readFileSync(profileFile, 'utf8').replace('https://api.openai.com', controlUrl);
        assert.ok(config.includes(controlUrl));
        writeFileSync(profileFile, config);
        configs.set(profileFile, config);
        const child = spawn('cmd.exe', ['/d', '/c', 'tunnel-run.cmd', ...args],
          { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        launchers.push(child);
        child.stderr.setEncoding('utf8').on('data', chunk => {
          launcherErrors.set(profile, ((launcherErrors.get(profile) ?? '') + chunk).slice(-1500));
        });
        child.on('error', error => t.diagnostic(error.message));
      }

      const [main, clone] = await Promise.all(profiles.map(profile => until(() => verified(profile))));
      assert.notEqual(main.pid, clone.pid);
      assert.notEqual(main.mcpPid, clone.mcpPid);
      process.kill(main.mcpPid);
      const nextMain = await until(() => verified(profiles[0], main.pid));
      assert.notEqual(nextMain.mcpPid, main.mcpPid);
      assert.equal(events(profiles[1]).filter(event => event.event === 'tunnel-start').length, 1);

      process.kill(clone.pid);
      const nextClone = await until(() => verified(profiles[1], clone.pid));
      assert.notEqual(nextClone.mcpPid, clone.mcpPid);
      assert.equal(events(profiles[0]).filter(event => event.event === 'tunnel-start').length, 2);
      for (const [file, config] of configs) assert.equal(readFileSync(file, 'utf8'), config);

      pollStatus = 401;
      await until(() => launchers.every(child => child.exitCode === 1));
      for (const profile of profiles) assert.ok(events(profile).some(event => event.event === 'ACCESS_DENIED'));
    } catch (error) {
      for (const profile of profiles) {
        t.diagnostic(`${profile}: ${events(profile).map(event => event.event).join(', ')} ${launcherErrors.get(profile) ?? ''}`);
      }
      throw error;
    } finally {
      for (const child of launchers) {
        if (child.exitCode !== null || !child.pid) continue;
        try {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore', timeout: 4000 });
        } catch {}
      }
      server.close();
      server.closeAllConnections();
    }
  });
