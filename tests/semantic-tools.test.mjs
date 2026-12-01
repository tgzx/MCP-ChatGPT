import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { registerAllTools } from '../src/tools/index.mjs';
import { runProgram } from '../src/core/semantic.mjs';

const scratch = path.resolve(process.env.MCP_TEST_SCRATCH || 'work');
await fs.mkdir(scratch, { recursive: true });
const runRoot = await fs.mkdtemp(path.join(scratch, 'semantic-'));
const tested = new Set();
let toolNames = [];
async function fixture(t, responder) {
  const dir = await fs.mkdtemp(path.join(runRoot, 'case-'));
  const documents = path.join(dir, 'OneDrive Documentos ação');
  await fs.mkdir(path.join(documents, 'AI_Memory_Vault', '90_SYSTEM'), { recursive: true });
  await fs.writeFile(path.join(documents, 'AI_Memory_Vault', '90_SYSTEM', 'CHATGPT_PREINSTRUCTION.md'), 'Instrução\nlinha 2\nlinha 3');
  const config = { allowedRoots: [dir], semantic: { documentsPath: documents }, search: { skipDirs: ['node_modules', '.git'] }, browser: { preferredChannel: 'msedge', fallbackToChromium: true } };
  const calls = [];
  const fake = async (command, args, options) => {
    calls.push({ command, args, options });
    if (responder) return responder(command, args, options);
    return { exitCode: 0, stdout: JSON.stringify({ status: 0, result: { success: true, accessToken: 'secret-value', records: [{ Id: '001', Name: 'fixture', Version__c: 2, Active__c: true }] } }), stderr: '' };
  };
  const server = new McpServer({ name: 'semantic-tests', version: '1.1.0' });
  registerAllTools(server, { config, runProgram: fake });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  if (process.env.MCP_TEST_TRANSPORT === 'stdio') {
    const configPath = path.join(dir, 'settings.json');
    await fs.writeFile(configPath, JSON.stringify(config));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('src/app.mjs')], cwd: process.cwd(), env: { ...process.env, MCP_SETTINGS_PATH: configPath }, stderr: 'pipe' }));
  } else {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a); await client.connect(b);
  }
  t.after(async () => { await client.close(); await server.close(); });
  if (!toolNames.length) toolNames = (await client.listTools()).tools.map(t => t.name);
  const raw = async (name, args = {}) => { tested.add(name); const r = await client.callTool({ name, arguments: args }); const text = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'); try { return { ...JSON.parse(text), isError: r.isError }; } catch { return { isError: r.isError, message: text }; } };
  const call = async (name, args) => { const r = await raw(name, args); assert.equal(r.ok, true, JSON.stringify(r)); assert.ok(!r.isError); return r.data; };
  return { dir, documents, config, calls, raw, call, p: p => path.join(dir, p) };
}
async function create(c, title = 'Atividade fixture') { return c.call('vault_create_activity', { title, objective: 'Testar ação sem misturar cadernos', tags: ['teste'], card: '460' }); }
async function repo(c) {
  const root = c.p('repo ação'); await fs.mkdir(root);
  for (const args of [['init', '--initial-branch=fixture'], ['config', 'user.name', 'MCP Fixture'], ['config', 'user.email', 'fixture@example.invalid']]) assert.equal((await runProgram('git', args, { cwd: root })).exitCode, 0);
  await fs.writeFile(path.join(root, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"65.0"}\n');
  await fs.writeFile(path.join(root, 'package.json'), '{"name":"fixture"}\n');
  assert.equal((await runProgram('git', ['add', '.'], { cwd: root })).exitCode, 0);
  assert.equal((await runProgram('git', ['commit', '-m', 'fixture'], { cwd: root })).exitCode, 0);
  return root;
}

test('vault resolves explicit OneDrive root and reads only preinstruction with ranges', async t => {
  const c = await fixture(t); const r = await c.call('vault_resolve');
  assert.equal(r.documentsPath, c.documents); assert.equal(r.vaultExists, true); assert.equal(r.planningExists, false);
  const read = await c.call('vault_read_preinstruction', { mode: 'range', startLine: 2, lineCount: 1 }); assert.equal(read.content, 'linha 2'); assert.equal(read.hasBefore, true); assert.equal(read.hasAfter, true);
  assert.equal((await c.call('vault_read_preinstruction')).content, 'Instrução\nlinha 2\nlinha 3');
});
test('vault bootstrap doctor/plan/ensure/apply uses isolated fixtures and preserves existing files', async t => {
  const c = await fixture(t);
  await fs.rm(c.documents, { recursive: true, force: true });
  await fs.mkdir(c.documents, { recursive: true });

  const missing = await c.call('vault_doctor');
  assert.equal(missing.health, 'missing');
  assert.equal(missing.canRepair, true);
  assert.ok(missing.missing.some(i => i.relativePath.endsWith('AI_Memory_Vault/00_INDEX.md')));

  const plan = await c.call('vault_bootstrap_plan');
  assert.equal(plan.willOverwrite, false);
  assert.equal(plan.canApply, true);
  assert.ok(plan.counts.createDirectory > 0);
  assert.ok(plan.counts.createFile > 0);
  await assert.rejects(fs.stat(path.join(c.documents, 'AI_Planejamento_de_Trabalho')), { code: 'ENOENT' });

  const denied = await c.raw('vault_bootstrap_apply', { approval: 'NO' });
  assert.equal(denied.reason, 'vault_bootstrap_approval_required');
  await assert.rejects(fs.stat(path.join(c.documents, 'AI_Memory_Vault')), { code: 'ENOENT' });

  const ensured = await c.call('vault_ensure_structure');
  assert.equal(ensured.after.health, 'healthy');
  assert.ok(ensured.result.created.some(i => i.path.endsWith('VAULT_ID.md')));
  const rootIndex = path.join(c.documents, 'AI_Memory_Vault', '00_INDEX.md');
  const rootBefore = await fs.readFile(rootIndex, 'utf8');

  const again = await c.call('vault_ensure_structure');
  assert.equal(again.idempotent, true);
  assert.equal(again.result.created.length, 0);
  assert.equal(await fs.readFile(rootIndex, 'utf8'), rootBefore);

  const applied = await c.call('vault_bootstrap_apply', { approval: 'APPLY_VAULT_BOOTSTRAP' });
  assert.equal(applied.after.health, 'healthy');
  assert.equal(applied.result.created.length, 0);
});

test('vault bootstrap reports degraded partial vault and full activity template extends existing tools', async t => {
  const c = await fixture(t);
  const diagnostic = await c.call('vault_doctor');
  assert.equal(diagnostic.health, 'degraded');
  assert.ok(diagnostic.missing.some(i => i.relativePath.endsWith('AI_Planejamento_de_Trabalho/INDEX.md')));

  const full = await c.call('vault_create_activity', { title: 'Atividade full', objective: 'Criar caderno completo', template: 'full' });
  assert.equal(full.template, 'full');
  assert.ok(full.files.includes('06_VALIDACOES.md'));
  assert.ok(full.files.includes('07_BACKLOG.md'));
  assert.match(await fs.readFile(path.join(full.path, '06_VALIDACOES.md'), 'utf8'), /Atividade full/);
});

test('activity creation assigns distinct IDs for repeated titles and supports metadata filters', async t => {
  const c = await fixture(t); const a = await create(c); const another = await create(c);
  assert.notEqual(a.activityId, another.activityId);
  const matches = await c.call('vault_find_activity', { query: 'fixture', tags: ['teste'], card: '460', status: ['em andamento'] });
  assert.equal(matches.matches.length, 2);
  assert.ok((await fs.readFile(path.join(a.path, '00_CONTROLE_ATIVIDADE.md'), 'utf8')).includes('ação'));
});
test('subactivity links parent and can be found; writes stay at explicit destination', async t => {
  const c = await fixture(t); const a = await create(c);
  const sub = await c.call('vault_create_activity', { parentActivityId: a.activityId, title: 'Rodada UAT', objective: 'Verificar' });
  const metadata = JSON.parse(await fs.readFile(path.join(a.path, 'activity.json'), 'utf8')); assert.ok(metadata.subactivities.includes(sub.activityId));
  assert.equal((await c.call('vault_find_activity', { query: 'UAT' })).matches[0].activityId, sub.activityId);
  for (const kind of ['progress', 'discovery', 'decision']) await c.call('vault_append_record', { type: kind, subactivityId: sub.activityId, text: `Registro ${kind} ação` });
  const child = await c.call('vault_read_activity_file', { subactivityId: sub.activityId, file: '02_ANDAMENTO.md' }); assert.match(child.content, /Registro progress ação/);
  const parent = await c.call('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md' }); assert.ok(!parent.content.includes('Registro'));
  assert.equal((await c.raw('vault_append_record', { type: 'progress', text: 'sem destino' })).reason, 'missing_activity_id');
  assert.ok((await c.call('vault_append_record', { type: 'progress', activityId: 'unused-parent', subactivityId: sub.activityId, text: 'subactivity selected' })).path.startsWith(sub.path));
});
test('resume is read-only; link reference preserves provenance; full and range reads', async t => {
  const c = await fixture(t); const a = await create(c); const other = await create(c, 'Referência independente');
  const p = path.join(a.path, '02_ANDAMENTO.md'); const before = await fs.stat(p);
  const resumed = await c.call('vault_resume_activity', { activityId: a.activityId }); assert.ok(resumed.context.plan.content); assert.equal((await fs.stat(p)).mtimeMs, before.mtimeMs);
  await c.call('vault_link_reference', { activityId: a.activityId, referencedActivityId: other.activityId, reason: 'Conferir contrato' });
  assert.match((await c.call('vault_read_activity_file', { activityId: a.activityId, file: '04_REFERENCIAS.md' })).content, /Conferir contrato/);
  await fs.writeFile(p, 'one\ntwo\nthree');
  assert.equal((await c.call('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md', mode: 'range', startLine: 2, lineCount: 1 })).content, 'two');
  assert.equal((await c.call('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md', mode: 'full' })).content, 'one\ntwo\nthree');
  await fs.writeFile(path.join(a.path, '../outside.md'), 'outside fixture'); assert.equal((await c.call('vault_read_activity_file', { activityId: a.activityId, file: '../outside.md' })).content, 'outside fixture');
});
test('legacy activities can be found by Markdown content and resumed without migration', async t => {
  const c = await fixture(t); const root = path.join(c.documents, 'AI_Planejamento_de_Trabalho', 'old-activity'); await fs.mkdir(root, { recursive: true }); await fs.writeFile(path.join(root, '01_PLANO.md'), 'Plano card 123 legado');
  const found = await c.call('vault_find_activity', { query: '123', includeContent: true }); assert.equal(found.matches[0].activityId, 'old-activity');
  const resumed = await c.call('vault_resume_activity', { activityId: 'old-activity' }); assert.equal(resumed.context.plan.content, 'Plano card 123 legado');
  assert.deepEqual(await fs.readdir(root), ['01_PLANO.md']);
  await fs.writeFile(path.join(root, '08_ANDAMENTO.md'), 'Andamento antigo');
  const legacy = await c.call('vault_resume_activity', { activityId: 'old-activity' }); assert.equal(legacy.context.lastProgress.sourceFile, '08_ANDAMENTO.md');
  await c.call('vault_append_record', { type: 'progress', activityId: 'old-activity', text: 'Rodada nova' });
  assert.match(await fs.readFile(path.join(root, '08_ANDAMENTO.md'), 'utf8'), /Andamento antigo[\s\S]*Rodada nova/);
  await assert.rejects(fs.stat(path.join(root, '02_ANDAMENTO.md')), { code: 'ENOENT' });
});
test('patch preserves UTF-16 BOM and CRLF, reports missing text and replaces first exact match', async t => {
  const c = await fixture(t); const p = c.p('text.txt'); const original = Buffer.concat([Buffer.from([255, 254]), Buffer.from('ação\r\nkeep\r\n', 'utf16le')]); await fs.writeFile(p, original);
  const result = await c.call('file_apply_patch', { path: p, oldText: 'ação', newText: 'edição', backup: true }); assert.deepEqual(await fs.readFile(result.backupPath), original);
  const after = await fs.readFile(p); assert.equal(after.subarray(2).toString('utf16le'), 'edição\r\nkeep\r\n');
  assert.equal((await c.raw('file_apply_patch', { path: p, oldText: 'absent', newText: 'oops' })).reason, 'old_text_not_found'); assert.deepEqual(await fs.readFile(p), after);
  await fs.writeFile(p, 'a a'); await c.call('file_apply_patch', { path: p, oldText: 'a', newText: 'b' }); assert.equal(await fs.readFile(p, 'utf8'), 'b a');
  await c.call('file_apply_patch', { path: p, oldText: 'b a', newText: 'b' }); assert.equal(await fs.readFile(p, 'utf8'), 'b');
});
test('search honors generated folders, depth/content/limits; compare is read-only', async t => {
  const c = await fixture(t); await fs.mkdir(c.p('node_modules')); await fs.writeFile(c.p('node_modules/needle.txt'), 'needle'); await fs.writeFile(c.p('a.txt'), 'needle'); await fs.writeFile(c.p('b.txt'), 'different');
  const found = await c.call('file_search', { root: c.dir, query: 'needle', includeContent: true }); assert.equal(found.matches.length, 1); assert.equal(found.matches[0].path, c.p('a.txt'));
  const diff = await c.call('file_compare', { leftPath: c.p('a.txt'), rightPath: c.p('b.txt') }); assert.equal(diff.equal, false); assert.match(diff.diff, /-needle/); assert.match(diff.diff, /\+different/);
});
test('JSON read/write validation and encoding detection/mojibake scans', async t => {
  const c = await fixture(t); const p = c.p('value.json'); await c.call('file_write_json_pretty', { path: p, value: { ação: 1 } }); assert.deepEqual((await c.call('file_read_json', { path: p })).value, { ação: 1 });
  await c.call('file_write_json_pretty', { path: p, value: { changed: true } }); assert.deepEqual(JSON.parse(await fs.readFile(p, 'utf8')), { changed: true });
  assert.equal((await c.call('encoding_detect', { path: p })).encoding, 'utf-8');
  const mojibake = Buffer.from('ação', 'utf8').toString('latin1'); await fs.writeFile(c.p('bad.md'), `${mojibake}\nnormal ação`); const check = await c.call('encoding_check_mojibake', { path: c.p('bad.md') }); assert.equal(check.total, 1); assert.equal(check.issues[0].line, 1);
  await fs.writeFile(c.p('binary.md'), Buffer.from([0xff, 0x00, 0xf0])); assert.equal((await c.call('encoding_detect', { path: c.p('binary.md') })).encoding, 'unknown-or-binary');
  const scan = await c.call('encoding_scan_folder_mojibake', { root: c.dir }); assert.equal(scan.matches.length, 1); assert.ok(scan.skipped.some(p => p.includes('binary.md')));
});
test('explicit file paths and junctions work independently of folder names and legacy root config', async t => {
  const c = await fixture(t); await fs.mkdir(c.p('.ssh')); await fs.writeFile(c.p('.ssh/fixture.json'), '{"fixture":1}');
  assert.deepEqual((await c.call('file_read_json', { path: c.p('.ssh/fixture.json') })).value, { fixture: 1 });
  const outside = await fs.mkdtemp(path.join(runRoot, 'other-fixture-')); await fs.writeFile(path.join(outside, 'value.json'), '{"fixture":2}');
  await fs.symlink(outside, c.p('linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual((await c.call('file_read_json', { path: c.p('linked/value.json') })).value, { fixture: 2 });
  const a = await create(c);
  assert.equal((await c.call('vault_read_activity_file', { activityId: a.activityId, file: path.join(outside, 'value.json') })).content, '{"fixture":2}');
});
test('Git tools detect actual root, stage/unstaged/untracked and validate expected repo/branch', async t => {
  const c = await fixture(t); const root = await repo(c); await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'package.json'), '{"name":"changed"}'); await fs.writeFile(path.join(root, 'staged.txt'), 'staged'); await runProgram('git', ['add', 'staged.txt'], { cwd: root }); await fs.writeFile(path.join(root, 'untracked.txt'), 'new');
  assert.equal((await c.call('project_detect', { path: path.join(root, 'sub') })).root, root);
  const status = await c.call('project_git_status', { path: root }); assert.ok(status.changes.some(e => e.path === 'package.json' && e.unstaged)); assert.ok(status.changes.some(e => e.path === 'staged.txt' && e.staged)); assert.ok(status.changes.some(e => e.path === 'untracked.txt' && e.untracked));
  assert.equal((await c.call('project_git_status', { path: root, mode: 'branch' })).branch, 'fixture');
  assert.deepEqual((await c.call('project_git_status', { path: root, mode: 'summary' })).counts, { staged: 1, unstaged: 1, untracked: 1 });
  assert.equal((await c.call('project_require_known_repo', { path: root, expectedRoot: root, expectedBranch: 'fixture', requireSalesforce: true })).root.replaceAll('/', '\\'), root.replaceAll('/', '\\'));
  assert.equal((await c.call('project_require_known_repo', { path: root, expectedRoot: c.dir })).rootMatches, false);
  assert.equal((await c.call('project_require_known_repo', { path: root, expectedRoot: root, expectedBranch: 'wrong' })).branchMatches, false);
  assert.deepEqual((await c.call('project_find_file', { path: root, query: 'staged.txt' })).matches.sort(), [path.join(root, 'staged.txt')]);
});
test('Salesforce read adapters isolate argv and preserve responses and CLI errors', { skip: process.env.MCP_TEST_TRANSPORT === 'stdio' }, async t => {
  const c = await fixture(t);
  for (const name of ['sf_org_list', 'sf_current_org', 'sf_query', 'sf_query_tooling']) {
    const r = await c.call(name === 'sf_query_tooling' ? 'sf_query' : name, { ...(name === 'sf_query_tooling' ? {api:'tooling'} : {}), targetOrg: 'fixture-org', query: "SELECT Name FROM Account WHERE Name = 'x; $(echo nope)'" }); assert.equal(r.result.accessToken, 'secret-value');
  }
  assert.ok(c.calls.at(-1).args.includes('--use-tooling-api')); assert.ok(c.calls.at(-1).args.includes("SELECT Name FROM Account WHERE Name = 'x; $(echo nope)'"));
  assert.equal((await c.raw('sf_query', { query: 'SELECT Id FROM Account' })).isError, true);
  const bad = await fixture(t, async () => ({ exitCode: 1, stdout: JSON.stringify({ status: 1, message: 'fixture failed', accessToken: 'secret-value' }), stderr: '' }));
  assert.equal((await bad.raw('sf_org_list')).reason, 'salesforce_failed');
  const broken = await fixture(t, async () => ({ exitCode: 0, stdout: 'not JSON', stderr: 'Bearer secret' })); assert.equal((await broken.raw('sf_org_list')).reason, 'invalid_cli_response');
});
test('metadata adapters execute in one call with the supplied component types and working directory', { skip: process.env.MCP_TEST_TRANSPORT === 'stdio' }, async t => {
  const c = await fixture(t);
  const base = { cwd: c.dir, targetOrg: 'fixture-org', components: ['ApexClass:Fixture'] };
  for (const name of ['sf_deploy_metadata', 'sf_validate_deploy', 'sf_retrieve_metadata']) {
    const before = c.calls.length; await c.call(name, base); assert.equal(c.calls.length, before + 1);
    assert.ok(c.calls.at(-1).args.includes('ApexClass:Fixture'));
    assert.equal(c.calls.at(-1).options.cwd, c.dir);
    assert.equal(c.calls.at(-1).args.includes('--dry-run'), name === 'sf_validate_deploy');
    if (name === 'sf_retrieve_metadata') assert.ok(c.calls.at(-1).args.includes('retrieve'));
  }
});
test('Apex executes directly with file and org arguments, independently of repository metadata', { skip: process.env.MCP_TEST_TRANSPORT === 'stdio' }, async t => {
  const c = await fixture(t); const file = c.p('test.apex'); await fs.writeFile(file, "System.debug('fixture');");
  const input = { cwd: c.dir, targetOrg: 'fixture-org', file };
  await c.call('sf_run_apex_anonymous', input); assert.equal(c.calls.length, 1);
  assert.deepEqual(c.calls[0].args.slice(0, 2), ['apex', 'run']); assert.ok(c.calls[0].args.includes(file));
  await fs.writeFile(file, "System.debug('changed');"); await c.call('sf_run_apex_anonymous', input); assert.equal(c.calls.length, 2);
});
test('OmniStudio compares exports, queries explicit schema and builds bounded export job', { skip: process.env.MCP_TEST_TRANSPORT === 'stdio' }, async t => {
  const c = await fixture(t, async (command, args, options) => {
    if (args.includes('packExport')) {
      const jobName = args[args.indexOf('-job') + 1];
      assert.equal(path.isAbsolute(jobName), false);
      const jobPath = path.join(options.cwd, jobName);
      const body = await fs.readFile(jobPath, 'utf8');
      assert.match(body, /autoUpdateSettings: false/);
      const dest = JSON.parse(body.split('\n')[0].slice('projectPath: '.length));
      await fs.mkdir(path.join(dest, 'FlexCard', 'fixture'), { recursive: true });
      await fs.writeFile(path.join(dest, 'FlexCard', 'fixture', 'fixture_DataPack.json'), '{"Name":"fixture"}');
      return { exitCode: 0, stdout: 'Export complete', stderr: '' };
    }
    return { exitCode: 0, stdout: JSON.stringify({ status: 0, result: { records: [{ Id: '001', Version__c: 2, Active__c: true }] } }), stderr: '' };
  }); const root = await repo(c);
  await fs.writeFile(c.p('a.json'), '{"b":2,"a":1}'); await fs.writeFile(c.p('b.json'), '{"a":1,"b":2}'); assert.equal((await c.call('sf_omnistudio_compare_versions', { leftPath: c.p('a.json'), rightPath: c.p('b.json') })).equal, true);
  const active = await c.call('sf_omnistudio_check_active_version', { targetOrg: 'fixture-org', objectName: 'Omni__c', nameField: 'Name', versionField: 'Version__c', activeField: 'Active__c', componentName: "O'Brien" }); assert.equal(active.activeVersions.length, 1); assert.match(active.query, /O\\'Brien/);
  const input = { cwd: root, expectedRoot: root, targetOrg: 'fixture-org', outputRoot: c.p('exports'), keys: ['FlexCard/fixture'] };
  const before = c.calls.length; const output = await c.call('sf_omnistudio_export_datapack', input); assert.equal(c.calls.length, before + 1);
  assert.ok(c.calls.at(-1).args.includes('packExport')); const job = (await fs.readdir(output.destination)).find(f => f.endsWith('.yaml')); assert.match(await fs.readFile(path.join(output.destination, job), 'utf8'), /FlexCard\/fixture/);
  assert.equal(output.exportedFiles.length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(output.exportedFiles[0], 'utf8')), { Name: 'fixture' });
  const empty = await fixture(t, async () => ({ exitCode: 0, stdout: 'Success', stderr: '' }));
  assert.equal((await empty.raw('sf_omnistudio_export_datapack', { ...input, cwd: empty.dir, outputRoot: empty.p('exports') })).reason, 'datapack_export_empty');
});
test('evidence tools preserve supplied content, summarize counts and read logs', async t => {
  const c = await fixture(t); const a = await create(c); const ids = { activityId: a.activityId }; const p = c.p('run.log'); await fs.writeFile(p, 'one\nwarning: password=secret\nthree');
  await c.call('vault_append_record', { ...ids, type: 'progress', text: 'checkpoint canonical' });
  await c.call('evidence_record', { record: { ...ids, type: 'note', title: 'Canonical', text: 'note canonical' } });
  await c.call('evidence_record', { record: { ...ids, type: 'note', title: 'Execução', text: 'Bearer secret-token' } });
  await c.call('evidence_record', { record: { ...ids, type: 'file', path: p, reason: 'Log da execução' } });
  await c.call('evidence_record', { record: { ...ids, type: 'command', title: 'Teste', commandSummary: 'sf apex run', exitCode: 1, stdoutExcerpt: 'accessToken=secret-value', stderrExcerpt: 'compile error' } });
  const summary = await c.call('evidence_record', { record: { ...ids, type: 'tests', title: 'Rodada', tests: [{ name: 'A', status: 'passed' }, { name: 'B', status: 'failed' }, { name: 'C', status: 'skipped' }] } }); assert.deepEqual(summary.summary, { passed: 1, failed: 1, skipped: 1 });
  const content = await fs.readFile(path.join(a.path, '05_EVIDENCIAS.md'), 'utf8'); assert.ok(content.includes('secret-token')); assert.ok(content.includes('secret-value')); assert.match(content, /compile error/);
  const tail = await c.call('log_tail_file', { path: p, lines: 2 }); assert.match(tail.content, /password=secret/); assert.equal(tail.truncated, true);
  const search = await c.call('log_search', { path: p, query: 'warning' }); assert.equal(search.matches[0].line, 2); assert.ok(search.matches[0].excerpt.includes('secret'));
});
test('process helper rejects spawn failure and handles timeout without crashing caller', async () => {
  await assert.rejects(runProgram('mcp-fixture-not-an-executable', []), e => e.reason === 'executable_unavailable');
  await assert.rejects(runProgram(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { timeoutMs: 50 }), e => e.reason === 'command_timeout');
});
test('large activity supports streamed ranges, first-line ranges and continuation', async t => {
  const c = await fixture(t); const a = await create(c); const file = path.join(a.path, '02_ANDAMENTO.md');
  await fs.writeFile(file, 'linha de teste ação\n'.repeat(300000));
  assert.equal((await c.raw('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md', mode: 'full' })).reason, 'file_too_large');
  const r = await c.call('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md', startLine: 1, lineCount: 2 });
  assert.equal(r.content, 'linha de teste ação\nlinha de teste ação'); assert.equal(r.hasAfter, true); assert.equal(r.nextLine, 3);
  const later = await c.call('vault_read_activity_file', { activityId: a.activityId, file: '02_ANDAMENTO.md', startLine: 200000, lineCount: 1 }); assert.equal(later.content, 'linha de teste ação');
});
test('JSON and patch preserve supplied fixture content including credential-shaped keys', async t => {
  const c = await fixture(t); const p = c.p('fixture.json');
  await c.call('file_write_json_pretty', { path: p, value: { password: 'synthetic-fixture' } });
  assert.deepEqual(JSON.parse(await fs.readFile(p, 'utf8')), { password: 'synthetic-fixture' });
  await c.call('file_apply_patch', { path: p, oldText: 'synthetic-fixture', newText: 'second-fixture' });
  assert.deepEqual((await c.call('file_read_json', { path: p })).value, { password: 'second-fixture' });
});
test('invalid explicit settings return a configuration error', async () => {
  const dir = await fs.mkdtemp(path.join(runRoot, 'bad-config-')); const p = path.join(dir, 'settings.json'); await fs.writeFile(p, 'invalid-json');
  const result = await runProgram(process.execPath, ['--input-type=module', '-e', `process.env.MCP_SETTINGS_PATH=${JSON.stringify(p)}; const {loadConfig}=await import('./src/core/config.mjs'); await loadConfig();`], { cwd: process.cwd() });
  assert.notEqual(result.exitCode, 0); assert.match(result.stderr, /Configuração MCP inválida/);
});
test('Windows CLI wrapper is bypassed; hostile quoting remains literal argv', { skip: process.platform !== 'win32' }, async t => {
  const c = await fixture(t); const root = c.p('fake cli'); await fs.mkdir(path.join(root, 'bin'), { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@salesforce/cli', bin: { sf: 'bin/run.cjs' } }));
  await fs.writeFile(path.join(root, 'bin', 'sf.cmd'), '@echo SHOULD_NOT_RUN');
  await fs.writeFile(path.join(root, 'bin', 'run.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  const args = ['a b', 'ação', '" & echo BAD & "', '%PATH%', '$(echo BAD)', "O'Brien", '`echo BAD`'];
  const result = await runProgram(path.join(root, 'bin', 'sf.cmd'), args); assert.equal(result.exitCode, 0); assert.deepEqual(JSON.parse(result.stdout), args);
});
test('concurrent progress appends preserve all records and update metadata', async t => {
  const c = await fixture(t); const a = await create(c);
  await Promise.all(Array.from({ length: 8 }, (_, i) => c.call('vault_append_record', { type: 'progress', activityId: a.activityId, text: `parallel-record-${i}` })));
  const text = await fs.readFile(path.join(a.path, '02_ANDAMENTO.md'), 'utf8');
  for (let i = 0; i < 8; i++) assert.equal(text.split(`parallel-record-${i}`).length - 1, 1);
  const meta = JSON.parse(await fs.readFile(path.join(a.path, 'activity.json'), 'utf8')); assert.ok(meta.updatedAt >= meta.createdAt);
});
test('filesystem deletion uses the selected fixture path and terminal accepts literal command names', async t => {
  const c = await fixture(t); const dir = c.p('discard'); await fs.mkdir(path.join(dir, 'sub'), { recursive: true }); await fs.writeFile(path.join(dir, 'sub', 'file'), 'fixture');
  const deleted = await c.raw('delete_path', { targetPath: dir }); assert.ok(!deleted.isError); await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
  const result = await c.raw('ps', { command: "Write-Output 'format-volume'", cwd: c.dir }); assert.equal(result.exitCode, 0); assert.match(result.stdout, /format-volume/);
});
test('tool schemas expose operational arguments', async t => {
  const c = await fixture(t);
  // These removed parameters must not reappear in the published API.
  const removed = ['confirmed', 'planHash', 'execute', 'overwrite', 'forceNew', 'noApexClasses', 'blockedTypes'];
  const server = new McpServer({ name: 'schema-fixture', version: '1.1.0' });
  registerAllTools(server, { config: c.config });
  const client = new Client({ name: 'schema-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  for (const tool of tools) for (const key of removed) assert.ok(!(key in (tool.inputSchema.properties || {})), tool.name + ':' + key);

  const byName = new Map(tools.map(tool => [tool.name, tool]));
  assert.match(byName.get('browser_run_actions').description, /Padrao operacional/);
  assert.match(byName.get('browser_run_actions').description, /QA funcional\/UX/);
  assert.match(byName.get('browser_run_actions').description, /nao como unica evidencia/);
  assert.match(byName.get('browser_screenshot').description, /Evidencia visual de QA/);
  assert.match(byName.get('browser_screenshot').description, /visualMode=ux/);
  assert.match(byName.get('browser_console').description, /Evidencia de QA\/debug/);
  assert.match(byName.get('browser_snapshot').description, /QA/);
  assert.match(byName.get('browser_click').description, /QA passo a passo/);
  assert.match(byName.get('browser_fill').description, /QA passo a passo/);
  assert.match(byName.get('browser_key').description, /QA de teclado/);
  assert.match(byName.get('browser_hover').description, /QA passo a passo/);
  assert.match(byName.get('browser_wait').description, /Checkpoint de QA/);
});
test('all semantic tool names have an exercised contract', { skip: process.env.MCP_TEST_TRANSPORT === 'stdio' }, () => {
  const semantic = toolNames.filter(n => /^(vault_|file_|encoding_|project_|sf_|evidence_|log_)/.test(n));
  assert.equal(semantic.length, 37);
  assert.deepEqual(semantic.filter(n => !tested.has(n)), []);
});

test('local stdio coverage includes all 27 non-Salesforce semantic tools', { skip: process.env.MCP_TEST_TRANSPORT !== 'stdio' }, () => {
  const local = toolNames.filter(n => /^(vault_|file_|encoding_|project_|evidence_|log_)/.test(n));
  assert.equal(local.length, 27);
  assert.deepEqual(local.filter(n => !tested.has(n)), []);
});
test('stdio server exposes all 71 tools and executes semantic calls with isolated config', async t => {
  const dir = await fs.mkdtemp(path.join(runRoot, 'stdio-')); const configPath = path.join(dir, 'settings.json');
  await fs.writeFile(configPath, JSON.stringify({ allowedRoots: [dir], semantic: { documentsPath: dir } }));
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve('src/app.mjs')], cwd: process.cwd(), env: { ...process.env, MCP_SETTINGS_PATH: configPath }, stderr: 'pipe' });
  const client = new Client({ name: 'stdio-semantic-test', version: '1.0.0' });
  t.after(() => client.close()); await client.connect(transport);
  assert.equal((await client.listTools()).tools.length,71);
  const r = await client.callTool({ name: 'vault_resolve', arguments: {} }); assert.equal(JSON.parse(r.content[0].text).data.documentsPath, dir);
  const created = await client.callTool({ name: 'vault_create_activity', arguments: { title: 'stdio fixture', objective: 'Real stdio contract' } }); assert.equal(JSON.parse(created.content[0].text).ok, true);
});