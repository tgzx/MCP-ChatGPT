import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { semanticTool, resolvePath, readText, runProgram, failure } from '../core/semantic.mjs';
import { textDiff } from './fileSemanticTools.mjs';

const org = z.string().min(1).max(200).regex(/^[A-Za-z0-9_@.+-]+$/).refine(v => !v.startsWith('-'), 'Alias não pode começar com hífen').describe('Alias/username da org confirmada; não inferir ambiente pelo nome.');
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const literal = v => `'${v.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

export function registerSalesforceTools(server, context) {
  const { config } = context;
  // Dependency injection is only available to in-process tests, never MCP inputs.
  const executor = context.runProgram || runProgram;
  const sfCommand = config.salesforce?.command || (process.platform === 'win32' ? 'sf.cmd' : 'sf');
  const vlocityCommand = config.salesforce?.vlocityCommand || (process.platform === 'win32' ? 'vlocity.cmd' : 'vlocity');
  const tool = (name, description, schema, fn) => semanticTool(server, `sf_${name}`, description, schema, fn, ['ps', 'start_ps', 'read_process']);
  async function sf(args, cwd) {
    const result = await executor(sfCommand, [...args, '--json'], { cwd, timeoutMs: 300000 });
    let parsed;
    try { parsed = JSON.parse(result.stdout); } catch { throw failure('invalid_cli_response', 'Salesforce CLI não retornou JSON válido.', { exitCode: result.exitCode, stderr: result.stderr }); }
    if (result.exitCode !== 0 || parsed.status !== 0 || parsed.result?.success === false) throw failure('salesforce_failed', parsed.message || 'Salesforce retornou falha.', parsed);
    return { ...parsed, stderr: result.stderr };
  }
  const project = { cwd: z.string().min(1).default(process.cwd()) };
  tool('org_list', 'Lista orgs e aliases configurados.', {}, () => sf(['org', 'list', '--skip-connection-status']));
  tool('current_org', 'Exibe os dados da org selecionada.', { targetOrg: org }, input => sf(['org', 'display', '--target-org', input.targetOrg]));
  const querySchema = { targetOrg: org, query: z.string().min(1).max(100000) };
  const query = (input,tooling) => sf(['data','query','--target-org',input.targetOrg,'--query',input.query,...(tooling?['--use-tooling-api']:[])]);
  tool('query','Consulta SOQL na org explícita; api=data (padrão) para dados, tooling para objetos da Tooling API. Priorize projeção/filtros adequados, confirme org/namespace.', {...querySchema,api:z.enum(['data','tooling']).default('data').describe('data: SOQL de dados; tooling: objetos Tooling API.')}, input=>query(input,input.api==='tooling'));
  tool('query_tooling','Alias legado de sf_query api=tooling; consulta Tooling API na org explícita.',querySchema,input=>query(input,true));
  const metadata = { ...project, targetOrg: org, components: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9]*:[^\r\n]+$/)).min(1).max(100), testLevel: z.enum(['NoTestRun', 'RunLocalTests', 'RunAllTestsInOrg', 'RunSpecifiedTests']).default('RunLocalTests'), tests: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.]*$/)).default([]) };
  const metadataDescriptions = {deploy_metadata:'Implanta metadata na org explícita (muta o ambiente); confirme DEV e autorização. Para apenas validar, sf_validate_deploy.',validate_deploy:'Valida deploy via dry-run sem implantar metadata; confirme DEV, autorização e resultado final do job.',retrieve_metadata:'Recupera metadata da org explícita para o projeto local; pode alterar arquivos locais. Confirme cwd e org.'};
  for (const mode of ['deploy_metadata', 'validate_deploy', 'retrieve_metadata']) tool(mode, metadataDescriptions[mode], metadata, async input => {
    const cwd = await resolvePath(input.cwd);
    if (input.testLevel === 'RunSpecifiedTests' && !input.tests.length) throw failure('missing_tests', 'Informe tests para RunSpecifiedTests.');
    const retrieve = mode === 'retrieve_metadata';
    const args = ['project', retrieve ? 'retrieve' : 'deploy', 'start', '--target-org', input.targetOrg, ...input.components.flatMap(c => ['--metadata', c]), '--wait', '1'];
    if (!retrieve) args.push('--test-level', input.testLevel, ...input.tests.flatMap(t => ['--tests', t]));
    if (mode === 'validate_deploy') args.push('--dry-run');
    return { operation: mode, targetOrg: input.targetOrg, cwd, result: await sf(args, cwd), note: 'A CLI pode retornar job pendente. Verifique o status retornado antes de considerar concluído.' };
  });
  tool('run_apex_anonymous', 'Executa Apex anônimo do arquivo na org explícita; pode alterar dados e chamar integrações. Confirme DEV e autorização.', { ...project, targetOrg: org, file: z.string().min(1) }, async input => {
    const cwd = await resolvePath(input.cwd); const file = await resolvePath(input.file);
    const args = ['apex', 'run', '--target-org', input.targetOrg, '--file', file];
    return { file, targetOrg: input.targetOrg, result: await sf(args, cwd) };
  });
  tool('omnistudio_compare_versions', 'Compara dois DataPacks JSON exportados localmente, normalizando ordem das chaves.', { leftPath: z.string(), rightPath: z.string() }, async input => {
    const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
    const left = canonical(JSON.parse(await readText(await resolvePath(input.leftPath))));
    const right = canonical(JSON.parse(await readText(await resolvePath(input.rightPath))));
    return textDiff(JSON.stringify(left, null, 2), JSON.stringify(right, null, 2));
  });
  tool('omnistudio_check_active_version', 'Consulta versões com nomes de objeto/campos explícitos, compatível com namespaces distintos.', { targetOrg: org, objectName: identifier, nameField: identifier.default('Name'), versionField: identifier, activeField: identifier, componentName: z.string().min(1), limit: z.number().int().min(1).max(100).default(20), tooling: z.boolean().default(false) }, async input => {
    const query = `SELECT Id, ${input.nameField}, ${input.versionField}, ${input.activeField} FROM ${input.objectName} WHERE ${input.nameField} = ${literal(input.componentName)} ORDER BY ${input.versionField} DESC LIMIT ${input.limit}`;
    const result = await sf(['data', 'query', '--target-org', input.targetOrg, '--query', query, ...(input.tooling ? ['--use-tooling-api'] : [])]);
    const records = result.result?.records || [];
    return { query, versions: records, activeVersions: records.filter(r => r[input.activeField] === true), truncated: records.length === input.limit };
  });
  tool('omnistudio_export_datapack', 'Exporta os DataPacks indicados via Vlocity Build.', { ...project, targetOrg: org, outputRoot: z.string(), keys: z.array(z.string().min(1)).min(1).max(100), depth: z.number().int().min(0).default(0) }, async input => {
    const cwd = await resolvePath(input.cwd); const outputRoot = await resolvePath(input.outputRoot);
    await fs.mkdir(outputRoot, { recursive: true });
    const destination = await fs.mkdtemp(path.join(outputRoot, 'datapack-'));
    const job = path.join(destination, `job-${randomUUID()}.yaml`);
    const body = `projectPath: ${JSON.stringify(destination.replaceAll('\\', '/'))}\ntempFolder: ${JSON.stringify(path.join(destination, 'temp').replaceAll('\\', '/'))}\nautoUpdateSettings: false\nmanifest:\n${input.keys.map(k => `  - ${JSON.stringify(k)}`).join('\n')}\n`;
    await fs.writeFile(job, body, { flag: 'wx' });
    // Vlocity joins job names to search folders, breaking Windows absolute paths.
    const result = await executor(vlocityCommand, ['-sfdx.username', input.targetOrg, '-job', path.basename(job), 'packExport', '-depth', String(input.depth)], { cwd: destination, timeoutMs: 300000 });
    if (result.exitCode !== 0) throw failure('datapack_export_failed', 'Vlocity Build retornou falha.', { destination, result });
    const exportedFiles = [];
    async function inspect(dir) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (dir === destination && entry.name === 'temp') continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) await inspect(file);
        else if (entry.isFile() && entry.name.endsWith('_DataPack.json')) {
          const value = JSON.parse(await fs.readFile(file, 'utf8'));
          if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw failure('invalid_datapack_artifact', 'DataPack gerado não contém um objeto JSON válido.', { file });
          exportedFiles.push(file);
        }
      }
    }
    await inspect(destination);
    if (!exportedFiles.length) throw failure('datapack_export_empty', 'A CLI encerrou sem gerar arquivos _DataPack.json.', { destination, result });
    return { destination, exportedFiles, result, note: 'Arquivos DataPack gerados e JSON validado; confira os componentes exportados.' };
  });
}