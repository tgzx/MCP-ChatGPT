import { z } from 'zod';
import path from 'node:path';
import { semanticTool, resolvePath, readText, readLineRange, exists, failure } from '../core/semantic.mjs';
import { resolveVault, activity, activityFile, activityFiles, selectedActivityFile, appendActivity, findActivities, createActivity } from '../core/activities.mjs';
import { diagnoseVault, planVaultBootstrap, ensureVaultStructure, applyVaultBootstrap } from '../core/vaultBootstrap.mjs';

export const destination = { activityId: z.string().optional(), subactivityId: z.string().optional() };
const range = { mode: z.enum(['full', 'range']).optional(), startLine: z.number().int().min(1).optional(), lineCount: z.number().int().min(1).max(10000).optional(), maxChars: z.number().int().min(100).max(500000).default(120000) };
async function readSelected(p, input) {
  if (input.mode !== 'full' && (input.mode === 'range' || input.startLine !== undefined || input.lineCount !== undefined)) return readLineRange(p, input);
  return sliceText(await readText(p), { ...input, mode: 'full', startLine: 1 });
}
function sliceText(content, input) {
  const lines = content.split(/\r?\n/);
  const ranged = input.mode === 'range' || input.startLine > 1;
  const start = ranged ? input.startLine - 1 : 0;
  const selected = ranged ? lines.slice(start, start + input.lineCount).join('\n') : content;
  const text = selected.slice(0, input.maxChars);
  const consumedLines = text ? text.split('\n').length : 0;
  const truncated = selected.length > text.length;
  return { content: text, totalLines: lines.length, startLine: start + 1, hasBefore: start > 0, hasAfter: truncated || start + consumedLines < lines.length, truncated, nextLine: truncated ? start + consumedLines : start + consumedLines + 1, continuationNote: truncated ? 'Retome em nextLine; a última linha pode se repetir. Aumente maxChars se uma única linha exceder o limite.' : null };
}
export function registerVaultTools(server, { config }) {
  const tool = (name, description, schema, fn) => semanticTool(server, `vault_${name}`, description, schema, fn, ['list_directory', 'read_file', 'write_file', 'ps']);
  tool('resolve', 'Resolve Documents nativo e raízes do vault/cadernos; não varre nem cria memórias.', {}, () => resolveVault(config));
  tool('doctor', 'Diagnostica a estrutura mínima do vault/cadernos; somente leitura e sem reparo automático.', {}, () => diagnoseVault(config));
  tool('bootstrap_plan', 'Monta plano dry-run para criar/reparar a estrutura mínima do vault; somente leitura.', {}, () => planVaultBootstrap(config));
  tool('ensure_structure', 'Garante/repara a estrutura mínima do vault de forma idempotente, criando apenas itens ausentes.', {}, () => ensureVaultStructure(config));
  tool('bootstrap_apply', 'Aplica o bootstrap do vault após aprovação explícita, sem sobrescrever arquivos existentes.', { approval: z.string().min(1) }, input => applyVaultBootstrap(config, input));
  tool('read_preinstruction', 'Lê pré-instrução completa ou por linhas. No bootstrap, includeIndex=true traz também só o índice raiz com limite próprio; selecione outras notas depois de interpretar o índice.', {...range,includeIndex:z.boolean().default(false).describe('Inclui apenas 00_INDEX.md junto à pré-instrução.'),indexMaxChars:z.number().int().min(100).max(500000).default(120000).describe('Limite independente para o índice raiz.')}, async input => {
    const { preinstructionPath,vaultRoot } = await resolveVault(config);
    await resolvePath(preinstructionPath);
    const result={path:preinstructionPath,...await readSelected(preinstructionPath,input)};
    if(input.includeIndex){
      const indexPath=path.join(vaultRoot,'00_INDEX.md');
      result.index=await exists(indexPath)?{path:indexPath,...await readSelected(indexPath,{mode:'full',maxChars:input.indexMaxChars})}:{path:indexPath,missing:true};
    }
    return result;
  });
  tool('find_activity', 'Busca atividades por metadados e opcionalmente conteúdo; não escreve.', { query: z.string().default(''), top: z.number().int().min(1).max(100).default(20), status: z.array(z.string()).default([]), tags: z.array(z.string()).default([]), card: z.string().optional(), includeContent: z.boolean().default(false) }, input => findActivities(config, input));
  const create = { title: z.string().min(1).max(200), objective: z.string().min(1).max(10000), slug: z.string().optional(), mode: z.string().default('planning'), tags: z.array(z.string()).default([]), card: z.string().optional(), template: z.enum(['standard', 'full']).default('standard') };
  tool('create_activity', 'Cria um caderno UTF-8 com ID proprio; parentActivityId opcional cria subatividade vinculada.', {...create,parentActivityId:z.string().min(1).optional()}, input => createActivity(config, input,input.parentActivityId));
  tool('create_subactivity', 'Alias legado de vault_create_activity com parentActivityId; cria subatividade vinculada.', { ...create, parentActivityId: z.string().min(1) }, input => createActivity(config, input, input.parentActivityId));
  tool('resume_activity', 'Retorna contexto de atividade existente sem alterar arquivos.', { ...destination, include: z.array(z.enum(['summary', 'plan', 'lastProgress', 'openDecisions'])).default(['summary', 'plan', 'lastProgress', 'openDecisions']) }, async input => {
    const a = await activity(config, input); const context = {};
    for (const key of input.include) {
      const { path, file } = await selectedActivityFile(config, input, activityFiles[key]);
      if (await exists(path)) { const text = await readText(path); context[key] = { sourceFile: file, content: key === 'lastProgress' ? text.slice(-20000) : text.slice(0, 20000), truncated: text.length > 20000 }; }
      else context[key] = { missing: true, expectedFile: activityFiles[key] };
    }
    return { activity: a, context };
  });
  tool('read_activity_file', 'Lê arquivo explícito de uma atividade com indicadores de continuação.', { ...destination, file: z.string(), ...range }, async input => {
    const { path } = await activityFile(config, input, input.file);
    return { path, ...await readSelected(path, input) };
  });
  const recordType=z.enum(['progress','discovery','decision']);
  const recordText=z.string().min(1).max(100000);
  const appendRecord=(input,kind,text)=>appendActivity(config,input,kind==='progress'?activityFiles.lastProgress:activityFiles.openDecisions,`**${kind}**\n\n${text}`);
  for(const kind of ['progress','discovery','decision'])tool(`append_${kind}`,`Alias legado de vault_append_record type=${kind}; acrescenta registro com timestamp.`,{...destination,text:recordText},input=>appendRecord(input,kind,input.text));
  tool('append_record','Registra progress/discovery/decision em caderno com ID real. Prefira records ordenados para checkpoint com vários registros ou type/text para um. Falha parcial: confira efeitos antes de repetir. Caderno legado sem ID: use arquivos explícitos.',{...destination,type:recordType.optional(),text:recordText.optional(),records:z.array(z.object({type:recordType,text:recordText})).min(1).max(100).optional().describe('Registros ordenados; exclui type/text no nível externo.')},async input=>{
    if(!input.records){
      if(input.type===undefined||input.text===undefined)throw failure('invalid_record','Informe type e text ou records.');
      return appendRecord(input,input.type,input.text);
    }
    if(input.type!==undefined||input.text!==undefined)throw failure('invalid_record','Use records OU type/text.');
    const results=[];
    for(let i=0;i<input.records.length;i++){
      const record=input.records[i];
      try{results.push({index:i,type:record.type,status:'success',...await appendRecord(input,record.type,record.text)});}
      catch(e){throw failure(e.reason||e.code||'append_failed',e.message,{results,failedIndex:i,failedStatus:'unknown',notExecuted:input.records.length-i-1});}
    }
    return {results,complete:true};
  });
  tool('link_reference', 'Registra referência e motivo sem copiar o caderno consultado.', { ...destination, referencedActivityId: z.string().min(1), reason: z.string().min(1).max(10000) }, async input => {
    const referenced = await activity(config, { activityId: input.referencedActivityId });
    return appendActivity(config, input, activityFiles.references, `Referência: ${referenced.activityId}\nCaminho: ${referenced.path}\nMotivo: ${input.reason}`);
  });
}