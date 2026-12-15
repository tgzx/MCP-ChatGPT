import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  assert.equal(classifyStatus({ attempt: { closedPipe: 2, pipeClosedAt: 99 } }), 'STDIO_PIPE_CLOSED');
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

test('official Windows client and real MCP recover from a killed stdio child and stop at the retry budget',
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
      timing: { sample: 250, startup: 12000, stale: 9000, stop: 12000, backoff: [150, 250] } });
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
      process.kill(third.mcpPid);
      assert.equal(await running, 1);
      const audit = events();
      assert.equal(audit.filter(item => item.event === 'tunnel-start').length, 3);
      assert.ok(audit.some(item => item.event === 'mcp-exit' && Number.isInteger(item.exitCode)));
      assert.ok(audit.some(item => item.event === 'TUNNEL_EXITED' && item.pid === second.pid));
      assert.ok(audit.some(item => item.event === 'BACKOFF' && item.replay === false));
      assert.ok(audit.some(item => item.event === 'RETRY_LIMIT'));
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

test('Windows supervisor shares the per-tunnel lock with the normal launcher',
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
  & (Join-Path $repo 'scripts/tunnel.ps1') supervise qa-locked
  exit $LASTEXITCODE
} finally { $lock.Dispose() }
`);
    assert.throws(() => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', harness, repo], {
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir }, stdio: 'pipe', timeout: 7000,
    }), error => error.status === 1 && /Tunnel ID ja esta em uso/.test(error.stderr.toString()));
  });
