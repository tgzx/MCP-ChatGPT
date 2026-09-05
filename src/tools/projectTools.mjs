import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { semanticTool, resolvePath, exists, failure, runProgram, walk } from '../core/semantic.mjs';

export async function git(root, args) {
  const r = await runProgram('git', ['--no-optional-locks', '-C', root, ...args]);
  if (r.exitCode !== 0) throw failure('git_failed', r.stderr.trim() || 'Git falhou.');
  return r.stdout;
}
export async function detectProject(config, input) {
  let cursor = await resolvePath(input);
  if ((await fs.stat(cursor)).isFile()) cursor = path.dirname(cursor);
  while (true) {
    await resolvePath(cursor);
    const gitDir = await exists(path.join(cursor, '.git')), sfdx = await exists(path.join(cursor, 'sfdx-project.json')), pkg = await exists(path.join(cursor, 'package.json'));
    if (gitDir || sfdx || pkg) return { root: cursor, git: gitDir, sfdxProjectJson: sfdx, packageJson: pkg, type: sfdx ? 'salesforce-sfdx' : pkg ? 'node' : 'git' };
    const parent = path.dirname(cursor);
    if (parent === cursor) throw failure('project_not_found', 'Nenhum marcador de projeto encontrado.');
    cursor = parent;
  }
}
export async function gitSummary(config, input) {
  const p = await resolvePath(input);
  const root = (await git(p, ['rev-parse', '--show-toplevel'])).trim();
  await resolvePath(root);
  const branch = (await git(root, ['branch', '--show-current'])).trim() || null;
  const raw = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const records = raw.split('\0'); const changes = [];
  for (let i = 0; i < records.length; i++) {
    if (!records[i]) continue;
    const entry = records[i], code = entry.slice(0, 2);
    const change = { path: entry.slice(3), index: code[0], worktree: code[1], staged: ![' ', '?', '!'].includes(code[0]), unstaged: ![' ', '?', '!'].includes(code[1]), untracked: code === '??' };
    if (/[RC]/.test(code)) change.originalPath = records[++i];
    changes.push(change);
  }
  return { root, branch, detached: branch === null, clean: changes.length === 0, changes };
}
export function registerProjectTools(server, { config }) {
  const tool = (name, description, schema, fn) => semanticTool(server, `project_${name}`, description, schema, fn, ['ps', 'list_directory', 'search_names']);
  const inputPath = { path: z.string().min(1) };
  tool('detect', 'Detecta raiz e marcadores Git/Node/Salesforce.', inputPath, input => detectProject(config, input.path));
  tool('require_known_repo', 'Compara a raiz e a branch do repositório com os valores informados e retorna o diagnóstico.', { ...inputPath, expectedRoot: z.string().min(1), expectedBranch: z.string().optional(), requireSalesforce: z.boolean().default(false) }, async input => {
    const summary = await gitSummary(config, input.path);
    const expected = await fs.realpath(await resolvePath(input.expectedRoot));
    const actual = await fs.realpath(summary.root);
    const normalize = p => process.platform === 'win32' ? p.toLowerCase() : p;
    const rootMatches = normalize(expected) === normalize(actual);
    const branchMatches = !input.expectedBranch || summary.branch === input.expectedBranch;
    const salesforceMatches = !input.requireSalesforce || await exists(path.join(actual, 'sfdx-project.json'));
    return { ...summary, expectedRoot: expected, expectedBranch: input.expectedBranch, rootMatches, branchMatches, salesforceMatches, matches: rootMatches && branchMatches && salesforceMatches };
  });
  tool('git_status', 'Status Git somente leitura: staged, unstaged e untracked.', inputPath, input => gitSummary(config, input.path));
  tool('current_branch', 'Retorna branch atual e indicador de HEAD destacado.', inputPath, async input => { const r = await gitSummary(config, input.path); return { root: r.root, branch: r.branch, detached: r.detached }; });
  tool('safe_worktree_summary', 'Consolida status e contagens sem alterar Git.', inputPath, async input => { const r = await gitSummary(config, input.path); return { ...r, counts: { staged: r.changes.filter(c => c.staged).length, unstaged: r.changes.filter(c => c.unstaged).length, untracked: r.changes.filter(c => c.untracked).length } }; });
  tool('find_file', 'Busca nomes dentro da raiz detectada do projeto, com limite.', { ...inputPath, query: z.string().min(1), top: z.number().int().min(1).max(200).default(20) }, async input => {
    const project = await detectProject(config, input.path); const scan = await walk(project.root, config); const matches = scan.files.filter(p => path.basename(p).toLowerCase().includes(input.query.toLowerCase()));
    return { root: project.root, matches: matches.slice(0, input.top), truncated: scan.truncated || matches.length > input.top, skipped: scan.skipped };
  });
}
