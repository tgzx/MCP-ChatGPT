import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolvePath, readText, exists, failure, runProgram, atomicWrite, locked, readBytes, decode } from './semantic.mjs';
import {withFileLock,canonicalPath} from './fileCoordinator.mjs';
import {withRuntimeMutex} from './runtimeMutex.mjs';

export const activityFiles = {
  summary: '00_CONTROLE_ATIVIDADE.md', plan: '01_PLANO.md', lastProgress: '02_ANDAMENTO.md',
  openDecisions: '03_DECISOES_E_DESCOBERTAS.md', references: '04_REFERENCIAS.md', evidence: '05_EVIDENCIAS.md'
};
const activityTemplateFiles = {
  full: {
    validations: '06_VALIDACOES.md',
    backlog: '07_BACKLOG.md'
  }
};
const documentsCache = new WeakMap();
const legacyFiles = {
  '02_ANDAMENTO.md': ['08_ANDAMENTO.md'],
  '03_DECISOES_E_DESCOBERTAS.md': ['05_DECISOES_E_GUARDRAILS.md']
};
export async function selectedActivityFile(config, ids, preferred) {
  for (const file of [preferred, ...(legacyFiles[preferred] || [])]) {
    const result = await activityFile(config, ids, file);
    if (await exists(result.path)) return { ...result, file };
  }
  return { ...await activityFile(config, ids, preferred), file: preferred };
}
export async function resolveVault(config) {
  let documentsPath = config.semantic?.documentsPath;
  if (!documentsPath) {
    if (process.platform === 'win32') {
      if (!documentsCache.has(config)) documentsCache.set(config, runProgram('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('MyDocuments')"]));
      const r = await documentsCache.get(config);
      if (r.exitCode !== 0 || !r.stdout.trim()) throw failure('documents_unavailable', 'Não foi possível resolver Documents. Configure semantic.documentsPath explicitamente.');
      documentsPath = r.stdout.trim();
    } else documentsPath = path.join(os.homedir(), 'Documents');
  }
  documentsPath = await resolvePath(documentsPath);
  const vaultRoot = await resolvePath(config.semantic?.vaultRoot || path.join(documentsPath, 'AI_Memory_Vault'));
  const planningRoot = await resolvePath(config.semantic?.planningRoot || path.join(documentsPath, 'AI_Planejamento_de_Trabalho'));
  const canonical = path.join(vaultRoot, '90_SYSTEM', 'AI_PREINSTRUCTION.md');
  const legacy = path.join(vaultRoot, '90_SYSTEM', 'CHATGPT_PREINSTRUCTION.md');
  const preinstructionPath = await exists(canonical) ? canonical : await exists(legacy) ? legacy : canonical;
  return { documentsPath, vaultRoot, planningRoot, preinstructionPath, vaultExists: await exists(vaultRoot), planningExists: await exists(planningRoot), preinstructionExists: await exists(preinstructionPath) };
}
export async function activity(config, { activityId, subactivityId }) {
  const id = subactivityId || activityId;
  if (!id) throw failure('missing_activity_id', 'Informe activityId ou subactivityId explícito.');
  const { planningRoot } = await resolveVault(config);
  const dir = await resolvePath(path.join(planningRoot, id));
  if (!(await fs.stat(dir)).isDirectory()) throw failure('activity_not_found', 'Atividade não é um diretório.');
  const metadataPath = await resolvePath(path.join(dir, 'activity.json'));
  let metadata;
  if (await exists(metadataPath)) metadata = JSON.parse(await readText(metadataPath));
  else metadata = { activityId: id, title: path.basename(dir), status: 'legacy', summary: '', legacy: true };
  return { ...metadata, activityId: id, path: dir };
}
export async function activityFile(config, ids, file) {
  const a = await activity(config, ids);
  const p = await resolvePath(path.resolve(a.path, file));
  return { a, path: p };
}
async function withPlanningLock(root,fn) {
  // Resolve aliases even for a not-yet-created planning directory. Use a
  // distinct mutex namespace so notebook coordination never nests its own
  // ordinary file lock. Other writers cooperate on each actual file below.
  const canonical=await canonicalPath(root);
  const key='activity-root:'+(process.platform==='win32'?canonical.toLowerCase():canonical);
  return locked(key,()=>withRuntimeMutex(key,fn));
}
async function updateActivityMetadata(metadataPath,update){
  return withFileLock(metadataPath,async()=>{
    if(!await exists(metadataPath))return;
    const metadata=JSON.parse(decode(await readBytes(metadataPath)).text);
    update(metadata);
    await atomicWrite(metadataPath,JSON.stringify(metadata,null,2)+'\n');
  });
}
export async function appendActivity(config, ids, file, text) {
  const { planningRoot } = await resolveVault(config);
  return withPlanningLock(planningRoot, async () => {
    const result = await selectedActivityFile(config, ids, file);
    await withFileLock(result.path,()=>fs.appendFile(result.path, `\n## ${new Date().toISOString()}\n\n${text}\n`, 'utf8'));
    const metadataPath = await resolvePath(path.join(result.a.path, 'activity.json'));
    await updateActivityMetadata(metadataPath,metadata=>{metadata.updatedAt=new Date().toISOString();});
    return { activityId: result.a.activityId, path: result.path };
  });
}
export async function findActivities(config, { query = '', top = 20, status = [], tags = [], card, includeContent = false } = {}) {
  const { planningRoot } = await resolveVault(config);
  if (!(await exists(planningRoot))) return { matches: [], truncated: false, warnings: [] };
  const matches = [], warnings = []; let count = 0, truncated = false;
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  async function scan(root, prefix = '', depth = 0) {
    if (depth > 5) { truncated = true; return; }
    for await (const entry of await fs.opendir(root)) {
      if (++count > 2000) { truncated = true; break; }
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const id = prefix + entry.name;
      try {
        const a = await activity(config, { activityId: id });
        const haystack = [a.title, a.summary, a.objective, ...(a.tags || []), a.card || ''];
        if (includeContent) {
          for (const file of (await fs.readdir(a.path)).filter(f => f.endsWith('.md')).slice(0, 20)) {
            const p = await resolvePath(path.join(a.path, file));
            try { haystack.push(await readText(p)); } catch (e) { warnings.push(`${id}/${file}: ${e.reason || e.code}`); }
          }
        }
        const text = haystack.join(' ').toLocaleLowerCase();
        const score = words.length ? words.filter(w => text.includes(w)).length / words.length : 1;
        if (score > 0 && (!status.length || status.includes(a.status)) && tags.every(t => (a.tags || []).includes(t)) && (!card || String(a.card) === card)) matches.push({ ...a, score });
        const sub = path.join(a.path, 'subatividades');
        if (await exists(sub)) { await resolvePath(sub); await scan(sub, `${id}/subatividades/`, depth + 1); }
      } catch (e) { warnings.push(`${id}: ${e.reason || e.code || e.message}`); }
    }
  }
  await scan(planningRoot);
  return { matches: matches.sort((a, b) => b.score - a.score).slice(0, top), truncated: truncated || matches.length > top, warnings };
}
export async function createActivity(config, input, parentActivityId) {
  const roots = await resolveVault(config);
  return withPlanningLock(roots.planningRoot, async () => {
    const parent = parentActivityId ? await activity(config, { activityId: parentActivityId }) : null;
    const slug = input.slug || input.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'atividade';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(slug)) throw failure('invalid_slug', 'Slug inválido.');
    const container = parent ? path.join(parent.path, 'subatividades') : roots.planningRoot;
    await resolvePath(container);
    await fs.mkdir(container, { recursive: true });
    const name = `${slug}-${randomUUID().slice(0, 8)}`;
    const dir = await resolvePath(path.join(container, name));
    const id = parent ? `${parent.activityId}/subatividades/${name}` : name;
    const timestamp = new Date().toISOString();
    const template = input.template || 'standard';
    const extraFiles = activityTemplateFiles[template] || {};
    const metadata = { activityId: id, parentActivityId: parent?.activityId || null, title: input.title, objective: input.objective, summary: input.objective, mode: input.mode || 'planning', status: 'em andamento', tags: input.tags || [], card: input.card || null, template, createdAt: timestamp, updatedAt: timestamp, subactivities: [] };
    await fs.mkdir(dir);
    const filesToCreate = { ...activityFiles, ...extraFiles };
    for (const [key, name] of Object.entries(filesToCreate)) await fs.writeFile(path.join(dir, name), `# ${metadata.title} — ${key}\n\n${key === 'summary' ? metadata.objective : ''}\n`, { encoding: 'utf8', flag: 'wx' });
    await fs.writeFile(path.join(dir, 'activity.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
    if (parent) {
      const metadataPath=path.join(parent.path,'activity.json');
      await withFileLock(metadataPath,async()=>{
        const {path:ignored,...legacy}=parent;
        const parentMetadata=await exists(metadataPath)?JSON.parse(decode(await readBytes(metadataPath)).text):legacy;
        parentMetadata.subactivities=[...(parentMetadata.subactivities||[]),id];
        parentMetadata.updatedAt=timestamp;
        await atomicWrite(metadataPath,JSON.stringify(parentMetadata,null,2)+'\n');
      });
    }
    return { ...metadata, path: dir, files: ['activity.json', ...Object.values(filesToCreate)] };
  });
}