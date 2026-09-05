import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolveVault } from './activities.mjs';
import { exists, failure, locked } from './semantic.mjs';

const ROOT_INDEX = `# AI Memory Vault — índice

Vault local criado pelo MCP PC Controller.

## Áreas

- 01_PROFILE: preferências e forma de trabalho.
- 10_PROJECTS: contexto durável de projetos.
- 20_TECH_PATTERNS: padrões técnicos reutilizáveis.
- 30_DOMAINS: conhecimento de domínios de negócio.
- 80_MISC: notas diversas.
- 90_SYSTEM: protocolo, schema e controle do vault.
`;

const AREA_INDEXES = new Map([
  ['01_PROFILE/INDEX.md', '# 01_PROFILE — índice\n\nPreferências, forma de trabalho e contexto pessoal durável.\n'],
  ['10_PROJECTS/INDEX.md', '# 10_PROJECTS — índice\n\nContexto durável de projetos.\n'],
  ['20_TECH_PATTERNS/INDEX.md', '# 20_TECH_PATTERNS — índice\n\nPadrões técnicos reutilizáveis.\n'],
  ['30_DOMAINS/INDEX.md', '# 30_DOMAINS — índice\n\nConhecimento de domínios de negócio.\n'],
  ['80_MISC/INDEX.md', '# 80_MISC — índice\n\nNotas diversas.\n'],
  ['90_SYSTEM/INDEX.md', '# 90_SYSTEM — índice\n\nProtocolo, schema, identidade e manutenção do vault.\n']
]);

const PREINSTRUCTION = `# Pré-instrução ChatGPT + PC Controller — AI Memory Vault

Use um vault local de memória persistente quando a tarefa depender de continuidade, projetos, decisões anteriores, padrões de trabalho, ambientes, nomenclaturas ou fatos úteis no futuro.

Para tarefas longas, investigativas, de desenvolvimento, validação, deploy ou troubleshooting, crie ou reutilize uma memória viva operacional em AI_Planejamento_de_Trabalho.

## Regras mínimas

- Resolva Documents nativo sem chumbar nome de usuário.
- Leia índices antes de sair lendo tudo.
- Use caderno vivo por atividade quando houver continuidade real.
- Não importe memórias de outro PC automaticamente.
- Não popule o vault com histórico do ChatGPT.
- Preserve UTF-8.
- Consolide no vault apenas conhecimento durável.
`;

const PROTOCOL = `# Protocolo do AI Memory Vault

## Leitura

Aplicar: índice pequeno -> roteamento -> leitura seletiva -> execução -> atualização seletiva.

## Escrita

- Não sobrescrever notas existentes por padrão.
- Não inventar memória antiga.
- Não sincronizar computadores automaticamente.
- Registrar conhecimento durável de forma consolidada, não como log bruto.

## Caderno vivo

Criar uma pasta por atividade em AI_Planejamento_de_Trabalho quando a tarefa tiver continuidade real.
`;

const SCHEMA = `# Schema do AI Memory Vault

## Estrutura mínima

- 00_INDEX.md
- 01_PROFILE/INDEX.md
- 10_PROJECTS/INDEX.md
- 20_TECH_PATTERNS/INDEX.md
- 30_DOMAINS/INDEX.md
- 80_MISC/INDEX.md
- 90_SYSTEM/INDEX.md
- 90_SYSTEM/CHATGPT_PREINSTRUCTION.md
- 90_SYSTEM/PROTOCOL.md
- 90_SYSTEM/SCHEMA.md
- 90_SYSTEM/VAULT_ID.md
- 90_SYSTEM/CHANGELOG.md
`;

const FORMA_DE_TRABALHAR = `# Forma de trabalhar

- O usuário prefere planejamento explícito, execução incremental e validação contínua.
- Para tarefas longas, complexas, investigativas ou de desenvolvimento, a IA deve criar ou reutilizar caderno vivo operacional.
- A memória viva operacional fica em uma subpasta própria por atividade em AI_Planejamento_de_Trabalho quando não houver diretório melhor.
- A IA deve consultar e atualizar essa memória viva durante a execução.
- A IA deve consolidar no vault apenas conhecimento durável.
`;

const PLANNING_INDEX = `# AI Planejamento de Trabalho — índice

Cadernos vivos operacionais por atividade, investigação, desenvolvimento, validação, deploy ou troubleshooting.

Cada atividade deve ter sua própria subpasta.
`;

const CHANGELOG = `# Changelog do AI Memory Vault

Registro de criação, reparos e upgrades estruturais do vault.
`;

function toPosix(p) { return p.replaceAll('\\', '/'); }
function rel(root, p) { return toPosix(path.relative(root, p)) || '.'; }
function nowIso() { return new Date().toISOString(); }

function vaultIdContent() {
  return `# Vault ID

- vaultSchemaVersion: 1.0
- vaultId: ${randomUUID()}
- createdBy: MCP PC Controller
- createdAt: ${nowIso()}
- machineScope: local
- syncPolicy: manual
`;
}

export function expectedVaultStructure(roots) {
  const dirs = [
    roots.vaultRoot,
    roots.planningRoot,
    path.join(roots.vaultRoot, '01_PROFILE'),
    path.join(roots.vaultRoot, '10_PROJECTS'),
    path.join(roots.vaultRoot, '20_TECH_PATTERNS'),
    path.join(roots.vaultRoot, '30_DOMAINS'),
    path.join(roots.vaultRoot, '80_MISC'),
    path.join(roots.vaultRoot, '90_SYSTEM')
  ];

  const files = new Map([
    [path.join(roots.vaultRoot, '00_INDEX.md'), ROOT_INDEX],
    [path.join(roots.vaultRoot, '01_PROFILE', 'forma-de-trabalhar.md'), FORMA_DE_TRABALHAR],
    [path.join(roots.vaultRoot, '90_SYSTEM', 'CHATGPT_PREINSTRUCTION.md'), PREINSTRUCTION],
    [path.join(roots.vaultRoot, '90_SYSTEM', 'PROTOCOL.md'), PROTOCOL],
    [path.join(roots.vaultRoot, '90_SYSTEM', 'SCHEMA.md'), SCHEMA],
    [path.join(roots.vaultRoot, '90_SYSTEM', 'VAULT_ID.md'), vaultIdContent],
    [path.join(roots.vaultRoot, '90_SYSTEM', 'CHANGELOG.md'), CHANGELOG],
    [path.join(roots.planningRoot, 'INDEX.md'), PLANNING_INDEX]
  ]);

  for (const [relativePath, content] of AREA_INDEXES) files.set(path.join(roots.vaultRoot, relativePath), content);

  return { dirs, files };
}

async function classifyPath(p, expectedType) {
  try {
    const stat = await fs.stat(p);
    const actualType = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
    return { exists: true, expectedType, actualType, ok: actualType === expectedType };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, expectedType, actualType: null, ok: false };
    throw error;
  }
}

async function findBootstrapSources() {
  const downloads = process.platform === 'win32' && process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Downloads') : path.join(os.homedir(), 'Downloads');
  const patterns = [/^CHATGPT_PREINSTRUCTION.*\.md$/i, /^AI_MEMORY_VAULT.*\.md$/i, /^AI_Memory_Vault.*\.md$/i, /^FORMA_DE_TRABALHAR.*\.md$/i, /^forma-de-trabalhar.*\.md$/i];
  if (!(await exists(downloads))) return { downloads, matches: [] };
  const entries = await fs.readdir(downloads, { withFileTypes: true }).catch(() => []);
  return {
    downloads,
    matches: entries.filter(e => e.isFile() && patterns.some(p => p.test(e.name))).slice(0, 20).map(e => path.join(downloads, e.name))
  };
}

export async function diagnoseVault(config) {
  const roots = await resolveVault(config);
  const structure = expectedVaultStructure(roots);
  const expected = [];
  const existing = [];
  const missing = [];
  const wrongTypes = [];

  for (const p of structure.dirs) {
    const status = await classifyPath(p, 'directory');
    const item = { path: p, relativePath: rel(roots.documentsPath, p), type: 'directory', status };
    expected.push(item);
    if (!status.exists) missing.push(item);
    else if (!status.ok) wrongTypes.push(item);
    else existing.push(item);
  }

  for (const p of structure.files.keys()) {
    const status = await classifyPath(p, 'file');
    const item = { path: p, relativePath: rel(roots.documentsPath, p), type: 'file', status };
    expected.push(item);
    if (!status.exists) missing.push(item);
    else if (!status.ok) wrongTypes.push(item);
    else existing.push(item);
  }

  const health = wrongTypes.length ? 'blocked' : missing.length ? (roots.vaultExists || roots.planningExists ? 'degraded' : 'missing') : 'healthy';
  const bootstrapSources = missing.some(i => i.relativePath.endsWith('forma-de-trabalhar.md')) ? await findBootstrapSources() : { downloads: null, matches: [] };

  return {
    roots,
    health,
    canRepair: wrongTypes.length === 0,
    expectedCount: expected.length,
    existing: existing.map(i => ({ path: i.path, relativePath: i.relativePath, type: i.type })),
    missing: missing.map(i => ({ path: i.path, relativePath: i.relativePath, type: i.type })),
    wrongTypes: wrongTypes.map(i => ({ path: i.path, relativePath: i.relativePath, expectedType: i.type, actualType: i.status.actualType })),
    bootstrapSources,
    summary: {
      expected: expected.length,
      existing: existing.length,
      missing: missing.length,
      wrongTypes: wrongTypes.length
    }
  };
}

export async function planVaultBootstrap(config) {
  const diagnostic = await diagnoseVault(config);
  const actions = [];
  const structure = expectedVaultStructure(diagnostic.roots);

  for (const p of structure.dirs) {
    const status = await classifyPath(p, 'directory');
    actions.push({
      type: status.exists && status.ok ? 'skip_existing' : status.exists ? 'conflict' : 'create_directory',
      path: p,
      relativePath: rel(diagnostic.roots.documentsPath, p),
      mode: status.exists ? 'preserve' : 'create_only',
      willOverwrite: false,
      reason: status.exists && status.ok ? 'Diretório já existe.' : status.exists ? `Esperado diretório, encontrado ${status.actualType}.` : 'Diretório ausente.'
    });
  }

  for (const p of structure.files.keys()) {
    const status = await classifyPath(p, 'file');
    actions.push({
      type: status.exists && status.ok ? 'skip_existing' : status.exists ? 'conflict' : 'create_file',
      path: p,
      relativePath: rel(diagnostic.roots.documentsPath, p),
      mode: status.exists ? 'preserve' : 'create_only',
      willOverwrite: false,
      reason: status.exists && status.ok ? 'Arquivo já existe e será preservado.' : status.exists ? `Esperado arquivo, encontrado ${status.actualType}.` : 'Arquivo ausente.'
    });
  }

  const writes = actions.filter(a => a.type === 'create_directory' || a.type === 'create_file');
  const conflicts = actions.filter(a => a.type === 'conflict');

  return {
    diagnostic,
    actions,
    willOverwrite: false,
    requiresApproval: writes.length > 0,
    canApply: conflicts.length === 0,
    counts: {
      createDirectory: actions.filter(a => a.type === 'create_directory').length,
      createFile: actions.filter(a => a.type === 'create_file').length,
      skipExisting: actions.filter(a => a.type === 'skip_existing').length,
      conflicts: conflicts.length
    },
    nextSteps: conflicts.length ? ['Resolver conflitos de tipo antes de aplicar bootstrap.'] : writes.length ? ['Revisar ações de criação e executar vault_ensure_structure ou vault_bootstrap_apply.'] : ['Nenhuma ação necessária.']
  };
}

async function createFileOnly(p, content, result) {
  try {
    await fs.mkdir(path.dirname(p), { recursive: true });
    const value = typeof content === 'function' ? content() : content;
    await fs.writeFile(p, value, { encoding: 'utf8', flag: 'wx' });
    result.created.push({ type: 'file', path: p });
  } catch (error) {
    if (error.code === 'EEXIST') result.skipped.push({ type: 'file', path: p, reason: 'exists' });
    else throw error;
  }
}

async function applyMissingStructure(config) {
  const plan = await planVaultBootstrap(config);
  if (!plan.canApply) throw failure('vault_bootstrap_conflict', 'Bootstrap bloqueado por conflito de tipo. Nada foi escrito.', { conflicts: plan.actions.filter(a => a.type === 'conflict') });
  const structure = expectedVaultStructure(plan.diagnostic.roots);
  const result = { created: [], skipped: [], warnings: [], errors: [] };

  for (const dir of structure.dirs) {
    const status = await classifyPath(dir, 'directory');
    if (status.exists && status.ok) { result.skipped.push({ type: 'directory', path: dir, reason: 'exists' }); continue; }
    if (status.exists && !status.ok) throw failure('vault_bootstrap_conflict', `Esperado diretório, encontrado ${status.actualType}: ${dir}`);
    await fs.mkdir(dir, { recursive: true });
    result.created.push({ type: 'directory', path: dir });
  }

  for (const [file, content] of structure.files) await createFileOnly(file, content, result);

  const after = await diagnoseVault(config);
  return { before: plan.diagnostic, result, after, idempotent: result.created.length === 0, nextSteps: after.health === 'healthy' ? ['Vault estruturalmente saudável.'] : ['Revisar itens pendentes do diagnóstico.'] };
}

export async function ensureVaultStructure(config) {
  const roots = await resolveVault(config);
  return locked(roots.documentsPath, () => applyMissingStructure(config));
}

export async function applyVaultBootstrap(config, { approval } = {}) {
  if (approval !== 'APPLY_VAULT_BOOTSTRAP') throw failure('vault_bootstrap_approval_required', 'Informe approval="APPLY_VAULT_BOOTSTRAP" para aplicar o plano de bootstrap. Nada foi escrito.');
  const roots = await resolveVault(config);
  return locked(roots.documentsPath, () => applyMissingStructure(config));
}
