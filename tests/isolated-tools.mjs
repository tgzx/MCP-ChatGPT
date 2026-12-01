import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Run: node tests/isolated-tools.mjs <scratch-directory> <report.json>
// Each case gets a fresh MCP server and its own filesystem/browser fixtures.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv[2] || !process.argv[3]) throw new Error('Supply scratch directory and JSON report path.');
const scratch = path.resolve(process.argv[2]);
const reportPath = path.resolve(process.argv[3]);
await fs.mkdir(scratch, { recursive: true });
const runRoot = await fs.mkdtemp(path.join(scratch, 'isolated-mcp-'));
const cases = [];
const test = (tool, scenario, fn) => cases.push({ tool, scenario, fn });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const txt = r => r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
const json = r => JSON.parse(txt(r));
const html = `<!doctype html><title>MCP fixture</title>
<style>body{width:3200px;height:4000px}button,input{display:block;margin:16px}</style>
<button id="click" onclick="document.title='clicked'">Click fixture</button>
<input id="field" aria-label="Fixture field" oninput="document.title='value:'+this.value">
<button id="hover" onmouseenter="document.title='hovered'">Hover fixture</button>
<input id="check" type="checkbox" aria-label="Fixture checkbox">
<select id="select" aria-label="Fixture select"><option>A</option><option>B</option></select>
<div id="ready">Ready fixture</div>
<script>console.warn('fixture-warning'); console.log('fixture-info');
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.title='escaped'});
window.addEventListener('scroll',()=>document.title='scroll:'+scrollX+','+scrollY);
setTimeout(()=>{let e=document.createElement('p');e.id='delayed';e.textContent='Delayed fixture';document.body.append(e)},250);
setTimeout(()=>{throw new Error('fixture-page-error')},50);</script>`;
const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
const imageCheck = r => {
  const img = r.content.find(c => c.type === 'image');
  assert.ok(img, 'Image content missing');
  assert.equal(Buffer.from(img.data, 'base64').subarray(1, 4).toString(), 'PNG');
};
const title = async c => json(await c.call('browser_get_url', { sessionId: c.sid })).title;
const snapshot = c => c.call('browser_snapshot', { sessionId: c.sid });
async function browser(c) {
  c.sid = json(await c.call('browser_start', { headless: true, width: 800, height: 600 })).sessionId;
  await c.call('browser_open_url', { sessionId: c.sid, url, waitMs: 100 });
}
async function processFixture(c, long = false) {
  const result = json(await c.call('start_ps', { command: long ? "Write-Output 'process-ready'; Start-Sleep -Seconds 30" : "Write-Output 'process-ready'; exit 0", cwd: c.dir }));
  c.pid = result.sessionId;
  return result;
}
async function pollProcess(c, predicate) {
  for (let i = 0; i < 40; i++) {
    const p = json(await c.call('read_process', { sessionId: c.pid }));
    if (predicate(p)) return p;
    await pause(100);
  }
  throw new Error('Process state did not converge within 4 seconds');
}

test('ps', 'stdout, stderr, cwd and exit code', async c => {
  const r = json(await c.call('ps', { command: "[Console]::Out.WriteLine((Get-Location).Path); [Console]::Error.WriteLine('fixture-error'); exit 7", cwd: c.dir }));
  assert.equal(r.exitCode, 7); assert.ok(r.stdout.includes(c.dir)); assert.match(r.stderr, /fixture-error/);
});
test('ps', 'timeout', async c => assert.equal(json(await c.call('ps', { command: 'Start-Sleep -Seconds 5', cwd: c.dir, timeoutMs: 1000 })).exitCode, 'TIMEOUT'));
test('start_ps', 'starts background command', async c => { const r = await processFixture(c); assert.ok(Number(r.pid) > 0); assert.match((await pollProcess(c, p => p.exited)).stdout, /process-ready/); });
test('read_process', 'captures completed output and status', async c => { await processFixture(c); const r = await pollProcess(c, p => p.exited); assert.equal(r.exitCode, 0); assert.match(r.stdout, /process-ready/); });
test('stop_process', 'terminates owned live process', async c => { const p = await processFixture(c, true); await pollProcess(c, p => p.stdout.includes('process-ready')); await c.call('stop_process', { sessionId: c.pid }); await pause(150); assert.throws(() => process.kill(p.pid, 0)); });
test('list_processes', 'lists only current server sessions', async c => { assert.deepEqual(json(await c.call('list_processes')), []); await processFixture(c); assert.equal(json(await c.call('list_processes'))[0].sessionId, c.pid); });
test('list_directory', 'lists file and directory', async c => { await fs.writeFile(c.p('sample.txt'), 'sample'); await fs.mkdir(c.p('sub')); const r = txt(await c.call('list_directory', { targetPath: c.dir })); assert.match(r, /\[FILE\] sample.txt/); assert.match(r, /\[DIR\] sub/); });
test('get_file_info', 'file size and type', async c => { await fs.writeFile(c.p('file'), 'abc'); const r = json(await c.call('get_file_info', { targetPath: c.p('file') })); assert.equal(r.size, 3); assert.equal(r.type, 'file'); });
test('create_directory', 'recursive creation', async c => { await c.call('create_directory', { targetPath: c.p('a/b') }); assert.ok((await fs.stat(c.p('a/b'))).isDirectory()); });
test('read_file', 'UTF-8 and truncation', async c => { const text='ação'.repeat(50),targetPath=c.p('file'); await fs.writeFile(targetPath,text); const first=await c.call('read_file',{targetPath,maxChars:100}); assert.equal(first.content[0].text,text.slice(0,100)); const meta=JSON.parse(first.content[1].text); assert.equal(meta.nextOffset,100); assert.equal(meta.totalChars,200); const rest=await c.call('read_file',{targetPath,startOffset:meta.nextOffset,revision:meta.revision}); assert.equal(first.content[0].text+rest.content[0].text,text); });
test('write_file', 'create parents and overwrite', async c => { for (const content of ['first', 'ação']) await c.call('write_file', { targetPath: c.p('a/file'), content }); assert.equal(await fs.readFile(c.p('a/file'), 'utf8'), 'ação'); });
test('append_file', 'append existing content', async c => { await fs.writeFile(c.p('file'), 'a'); await c.call('append_file', { targetPath: c.p('file'), content: 'b' }); assert.equal(await fs.readFile(c.p('file'), 'utf8'), 'ab'); });
test('delete_path', 'file and recursive directory', async c => { await fs.mkdir(c.p('remove')); await fs.writeFile(c.p('remove/file'), 'a'); await c.call('delete_path', { targetPath: c.p('remove/file') }); await fs.writeFile(c.p('remove/other'), 'b'); await c.call('delete_path', { targetPath: c.p('remove'), recursive: true }); await assert.rejects(fs.stat(c.p('remove')), { code: 'ENOENT' }); });
test('delete_path', 'empty directory without recursive flag', async c => { await fs.mkdir(c.p('empty')); await c.call('delete_path', { targetPath: c.p('empty') }); await assert.rejects(fs.stat(c.p('empty')), { code: 'ENOENT' }); });
test('move_path', 'move into new parent', async c => { await fs.writeFile(c.p('from'), 'moved'); await c.call('move_path', { sourcePath: c.p('from'), destinationPath: c.p('new/to') }); assert.equal(await fs.readFile(c.p('new/to'), 'utf8'), 'moved'); await assert.rejects(fs.stat(c.p('from')), { code: 'ENOENT' }); });
test('search_names', 'case-insensitive recursion, exclusion, limit', async c => { await fs.mkdir(c.p('sub')); await fs.mkdir(c.p('node_modules')); await fs.writeFile(c.p('sub/Needle.txt'), ''); await fs.writeFile(c.p('node_modules/needle.txt'), ''); const r = txt(await c.call('search_names', { rootPath: c.dir, pattern: 'needle', maxResults: 1 })); assert.equal(r, c.p('sub/Needle.txt')); });
test('screenshot_url', 'renders local fixture and returns PNG', async c => imageCheck(await c.call('screenshot_url', { url, waitMs: 0, width: 800, height: 600, fullPage: false })));
test('browser_start', 'creates headless session', async c => { c.sid = json(await c.call('browser_start', { headless: true })).sessionId; assert.ok(c.sid.startsWith('browser_')); });
test('browser_start', 'keeps old default as ephemeral headless session', async c => {
  c.sid = json(await c.call('browser_start', {})).sessionId;
  const listed = json(await c.call('browser_list_sessions'))[0];
  assert.equal(listed.mode, 'ephemeral');
  assert.equal(listed.headless, true);
});
test('browser_start', 'starts persistent profile through existing start tool', async c => {
  c.sid = json(await c.call('browser_start', { mode: 'persistent', headless: true, profileName: 'fixture-persistent' })).sessionId;
  const listed = json(await c.call('browser_list_sessions'))[0];
  assert.equal(listed.mode, 'persistent');
  assert.equal(listed.profileName, 'fixture-persistent');
  assert.ok(listed.profileDir.includes('browser-profiles'));
});
test('browser_start', 'blocks two sessions using the same persistent profile', async c => {
  c.sid = json(await c.call('browser_start', { mode: 'persistent', headless: true, profileName: 'fixture-lock' })).sessionId;
  const duplicated = await c.raw('browser_start', { mode: 'persistent', headless: true, profileName: 'fixture-lock' });
  assert.ok(duplicated.isError);
});
test('browser_start', 'starts compatibility session through existing start tool', async c => {
  c.sid = json(await c.call('browser_start', { mode: 'compatibility', headless: true, profileName: 'fixture-cdp', allowedDomains: ['*'] })).sessionId;
  const listed = json(await c.call('browser_list_sessions'))[0];
  assert.equal(listed.mode, 'compatibility');
  assert.equal(listed.profileName, 'fixture-cdp');
  assert.ok(Number(listed.cdpPort) > 0);
  assert.ok(Number(listed.ownedProcess.pid) > 0);
});
test('browser_list_sessions', 'empty then populated', async c => { assert.deepEqual(json(await c.call('browser_list_sessions')), []); await browser(c); assert.equal(json(await c.call('browser_list_sessions'))[0].sessionId, c.sid); });
test('browser_open_url', 'navigates and returns title', async c => { await browser(c); assert.equal(await title(c), 'MCP fixture'); });
test('browser_open_url', 'blocks domains outside session allowlist', async c => {
  c.sid = json(await c.call('browser_start', { headless: true, allowedDomains: ['example.com'] })).sessionId;
  await c.call('browser_open_url', { sessionId: c.sid, url });
  const blocked = await c.raw('browser_open_url', { sessionId: c.sid, url: 'https://not-allowed.invalid/path?token=secret' });
  assert.ok(blocked.isError);
});
test('browser_get_url', 'returns URL and title', async c => { await browser(c); const r = json(await c.call('browser_get_url', { sessionId: c.sid })); assert.equal(r.url, url); assert.equal(r.title, 'MCP fixture'); });
test('browser_screenshot', 'returns PNG', async c => { await browser(c); imageCheck(await c.call('browser_screenshot', { sessionId: c.sid, fullPage: false })); });
test('browser_cursor', 'enables moves and reports overlay status', async c => {
  await browser(c);
  await c.call('browser_cursor', { sessionId: c.sid, action: 'enable' });
  const moved = json(await c.call('browser_cursor', { sessionId: c.sid, action: 'move', x: 42, y: 84 }));
  assert.equal(moved.cursorEnabled, true);
  assert.equal(moved.status.exists, true);
  assert.equal(moved.status.visible, true);
  const disabled = json(await c.call('browser_cursor', { sessionId: c.sid, action: 'disable' }));
  assert.equal(disabled.cursorEnabled, false);
});
test('browser_run_actions', 'executes planned batch for form-like screens', async c => {
  await browser(c);
  const r = json(await c.call('browser_run_actions', {
    sessionId: c.sid,
    pace: 'normal',
    actions: [
      { action: 'fill', selector: '#field', value: 'batch input' },
      { action: 'select', selector: '#select', value: 'B' },
      { action: 'check', selector: '#check' },
      { action: 'click', selector: '#click' }
    ]
  }));
  assert.equal(r.ok, true);
  assert.equal(r.requested, 4);
  assert.equal(r.completed, 4);
  assert.equal(await title(c), 'clicked');
  const checked = await c.raw('browser_run_actions', {
    sessionId: c.sid,
    actions: [{ action: 'uncheck', selector: '#check' }]
  });
  assert.ok(!checked.isError);
});
test('browser_console', 'warning, page error and info filtering', async c => { await browser(c); const r = json(await c.call('browser_console', { sessionId: c.sid })); assert.ok(r.consoleMessages.some(e => e.text === 'fixture-warning')); assert.ok(!r.consoleMessages.some(e => e.text === 'fixture-info')); assert.ok(r.pageErrors.some(e => e.message === 'fixture-page-error')); const all = json(await c.call('browser_console', { sessionId: c.sid, includeInfo: true })); assert.ok(all.consoleMessages.some(e => e.text === 'fixture-info')); });
test('browser_resize', 'changes actual viewport', async c => { await browser(c); await c.call('browser_resize', { sessionId: c.sid, width: 390, height: 844 }); assert.match(txt(await snapshot(c)), /Viewport: 390x844/); });
test('browser_close', 'removes session and rejects further access', async c => { await browser(c); await c.call('browser_close', { sessionId: c.sid }); assert.deepEqual(json(await c.call('browser_list_sessions')), []); assert.ok((await c.raw('browser_get_url', { sessionId: c.sid })).isError); c.sid = null; });
test('browser_kill_owned', 'closes only the owned compatibility browser in the fixture runtime', async c => { c.sid = json(await c.call('browser_start', {mode:'compatibility',headless:true,profileName:'fixture-kill-owned',allowedDomains:['*']})).sessionId; const result=json(await c.call('browser_kill_owned')); assert.equal(result.killed,1); assert.equal(result.sessions[0].sessionId,c.sid); assert.ok(!result.sessions[0].error); assert.deepEqual(json(await c.call('browser_list_sessions')),[]); c.sid=null; });
test('browser_snapshot', 'discovers button and editable field refs', async c => { await browser(c); const r = txt(await snapshot(c)); assert.match(r, /\[\d+\] button "Click fixture"/); assert.match(r, /\[\d+\] field "Fixture field"/); });
test('browser_snapshot', 'discovers native checkbox', async c => { await browser(c); assert.match(txt(await snapshot(c)), /Fixture checkbox/); });
test('browser_click', 'click by fresh snapshot ref', async c => { await browser(c); const ref = txt(await snapshot(c)).match(/\[(\d+)\] button "Click fixture"/)[1]; await c.call('browser_click', { sessionId: c.sid, ref }); assert.equal(await title(c), 'clicked'); });
test('browser_fill', 'fills text and emits input event', async c => { await browser(c); await c.call('browser_fill', { sessionId: c.sid, selector: '#field', value: 'fixture input' }); assert.equal(await title(c), 'value:fixture input'); });
test('browser_scroll', 'scroll down', async c => { await browser(c); await c.call('browser_scroll', { sessionId: c.sid, direction: 'down', amount: 700 }); await pause(400); assert.ok(Number(txt(await snapshot(c)).match(/Scroll: (\d+)/)[1]) > 0); });
test('browser_scroll', 'scroll right on horizontally overflowing page', async c => { await browser(c); await c.call('browser_scroll', { sessionId: c.sid, direction: 'right', amount: 700 }); await pause(400); const t = await title(c); assert.ok(t.startsWith('scroll:') && Number(t.slice(7).split(',')[0]) > 0, `Expected horizontal movement; title=${t}`); });
test('browser_key', 'dispatches Escape', async c => { await browser(c); await c.call('browser_key', { sessionId: c.sid, key: 'Escape' }); assert.equal(await title(c), 'escaped'); });
test('browser_hover', 'dispatches mouseenter', async c => { await browser(c); await c.call('browser_hover', { sessionId: c.sid, selector: '#hover' }); assert.equal(await title(c), 'hovered'); });
test('browser_wait', 'waits for delayed selector and text', async c => { await browser(c); await c.call('browser_wait', { sessionId: c.sid, selector: '#delayed', timeoutMs: 2000 }); await c.call('browser_wait', { sessionId: c.sid, text: 'Delayed fixture', timeoutMs: 2000 }); });
test('browser_click', 'rejects missing target', async c => { await browser(c); assert.ok((await c.raw('browser_click', { sessionId: c.sid })).isError); });
test('read_file', 'missing file returns MCP error', async c => assert.ok((await c.raw('read_file', { targetPath: c.p('absent') })).isError));
test('read_process', 'unknown process returns MCP error', async c => assert.ok((await c.raw('read_process', { sessionId: 'missing' })).isError));
for (const tool of ['ps', 'start_ps']) {
  test(tool, 'invalid cwd returns error without crashing server', async c => {
    const r = await c.raw(tool, { command: "Write-Output 'safe-fixture'", cwd: c.p('nonexistent-directory') });
    await pause(150);
    assert.ok((await clientHealth(c)).length > 0);
    assert.ok(r.isError, 'Expected tool error for nonexistent cwd');
  });
}
async function clientHealth(c) { return txt(await c.call('list_directory', { targetPath: c.dir })); }

const results = [];
let discovered = [];
for (let index = 0; index < cases.length; index++) {
  const item = cases[index];
  if (process.env.MCP_TEST_FILTER && !`${item.tool} ${item.scenario}`.includes(process.env.MCP_TEST_FILTER)) continue;
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(repo, 'src/app.mjs')], cwd: repo, stderr: 'pipe' });
  const client = new Client({ name: 'isolated-tools-test', version: '1.0.0' });
  let stderr = '';
  transport.stderr?.on('data', b => { stderr += b.toString(); });
  const dir = path.join(runRoot, String(index).padStart(2, '0'));
  await fs.mkdir(dir);
  const c = { dir, sid: null, pid: null, p: p => {
    const dest = path.resolve(dir, p);
    assert.ok(dest.startsWith(dir + path.sep), 'Fixture path must stay within case directory');
    return dest;
  }, raw: (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 20000 }) };
  c.call = async (name, args) => { const r = await c.raw(name, args); assert.ok(!r.isError, `${name}: ${txt(r)}`); return r; };
  const started = Date.now();
  let result;
  try {
    await client.connect(transport);
    if (!discovered.length) discovered = (await client.listTools()).tools.map(t => t.name);
    await item.fn(c);
    result = { tool: item.tool, scenario: item.scenario, status: 'PASS' };
  } catch (error) {
    result = { tool: item.tool, scenario: item.scenario, status: 'FAIL', error: error.message, stderr };
  } finally {
    if (c.sid) await c.raw('browser_close', { sessionId: c.sid }).catch(() => {});
    if (c.pid) {
      try { const p = json(await c.raw('read_process', { sessionId: c.pid })); if (!p.exited) await c.raw('stop_process', { sessionId: c.pid }); } catch {}
    }
    await client.close();
  }
  result.durationMs = Date.now() - started;
  results.push(result);
  console.log(`${result.status} ${item.tool}: ${item.scenario}${result.error ? ' | ' + result.error : ''}`);
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, JSON.stringify({ generatedAt: new Date().toISOString(), repo, runRoot, discovered, untested: discovered.filter(n => !results.some(c => c.tool === n)), results }, null, 2));
}
const failed = results.filter(r => r.status === 'FAIL');
console.log(JSON.stringify({ tools: discovered.length, cases: results.length, passed: results.length - failed.length, failed: failed.length, reportPath }));
process.exitCode = failed.length ? 1 : 0;