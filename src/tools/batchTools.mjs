import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {z} from 'zod';
import {jsonResult} from '../core/result.mjs';
import {instanceId, localLogRoot, executionLocation} from '../core/executionOutput.mjs';
import {appendLog} from '../core/logger.mjs';
import {atomicWrite} from '../core/semantic.mjs';
import {withFileLock} from '../core/fileCoordinator.mjs';

const uuid = z.string().uuid();
const idSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/);
const operation = z.object({
  id: idSchema, tool: z.string().min(1).max(100).describe('Nome MCP local exato, sem prefixo do cliente.'),
  arguments: z.record(z.unknown()).default({}).describe('Argumentos já conhecidos, conforme schema da ferramenta alvo.'),
  dependsOn: z.array(idSchema).max(200).default([]).describe('IDs anteriores que devem ter sucesso; não passam valores.')
});
const schema = {
  mode: z.enum(['execute','status','read_result','release_results']).default('execute').describe('execute: operations; demais: batchId; read_result: itemId, contentIndex para paginar bloco.'),
  activityId: z.string().min(1).optional(), subactivityId: z.string().min(1).optional(),
  batchId: uuid.optional().describe('UUID próprio antes de mutações; use o mesmo para recuperar, não novo para repetir.'), operations: z.array(operation).min(1).max(200).optional().describe('Itens ordenados de IDs únicos; obrigatório em execute.'),
  stopOnError: z.boolean().default(true).describe('false continua itens independentes; dependências falhas bloqueiam.'), maxDurationMs: z.number().int().min(1).max(3600000).optional().describe('Orçamento entre itens; não interrompe handler ativo.'),
  maxChars: z.number().int().min(1000).max(500000).default(120000).describe('Limite de resultado inline ou página recuperada; não apaga resultado salvo.'),
  itemId: idSchema.optional(), contentIndex: z.number().int().min(0).optional().describe('Índice zero-based do bloco retornado pelo status.'),
  startOffset: z.number().int().min(0).default(0).describe('Offset UTF-16 de texto, use nextOffset; imagens inteiras.'),
  confirm: z.literal('RELEASE_BATCH_RESULTS').optional().describe('Somente release_results de lote concluído, não protegido; mantém antirreplay.')
};
const absent = error => error.code === 'ENOENT';
const errResult = (reason,message,data={}) => ({...jsonResult({ok:false,reason,message,...data}),isError:true});
const errorInfo = error => ({code:error.code || error.reason || 'operation_failed',message:String(error.message || error)});
async function plainDir(p, create=false) {
  if(create)try{await fs.mkdir(p)}catch(e){if(e.code!=='EEXIST')throw e;}
  const st=await fs.lstat(p);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Diretorio de lotes nao seguro: '+p);
}
async function readJson(p) {
  try{
    const st=await fs.lstat(p);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink>1)throw new Error('Registro de lote nao seguro: '+p);
    return JSON.parse(await fs.readFile(p,'utf8'));
  }catch(e){if(absent(e))return null;throw e;}
}
async function saveJson(p,value){await atomicWrite(p,JSON.stringify(value));}
function page(text,offset,maxChars){
  if(offset>text.length)throw new Error('Offset excede o resultado.');
  if(offset>0&&/[\uD800-\uDBFF]/.test(text[offset-1])&&/[\uDC00-\uDFFF]/.test(text[offset]||''))throw new Error('Offset divide um caractere Unicode.');
  let end=Math.min(offset+maxChars,text.length);
  if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]||'')&&/[\uDC00-\uDFFF]/.test(text[end]))end--;
  return {text:text.slice(offset,end),startOffset:offset,endOffset:end,totalChars:text.length,hasMore:end<text.length,nextOffset:end<text.length?end:null,offsetUnit:'UTF-16 code units'};
}
function summarizeResult(result){
  return (result?.content||[]).map((block,index)=>({index,type:block.type,chars:typeof block.text==='string'?block.text.length:typeof block.data==='string'?block.data.length:undefined,mimeType:block.mimeType}));
}
// Only interpret known control-flow contracts. Never interpret arbitrary file text as a status.
function resultReason(tool,result){
  if(result?.isError)return 'tool_error';
  if(!['ps','browser_run_actions','project_require_known_repo'].includes(tool))return null;
  try{
    const value=JSON.parse(result.content[0].text);
    if(tool==='ps'&&value.exitCode!==0)return 'command_failed';
    if(tool==='ps'&&value.outputPending===true)return 'output_pending';
    if(tool==='browser_run_actions'&&value.ok===false)return 'browser_action_failed';
    if(tool==='project_require_known_repo'&&value.data?.matches===false)return 'repo_mismatch';
  }catch{}
  return null;
}
function summary(entry){
  const {result,...rest}=entry;
  return {...rest,resultAvailable:result!==undefined,blocks:summarizeResult(result)};
}

export function registerBatchTool(server,context,registry){
  const config=context.config||{};
  const root=path.resolve(config.logs?.root||localLogRoot);
  const group=path.join(root,'batches');
  const base=path.join(group,instanceId);
  const active=new Set();
  async function baseDir(create){
    if(create)await fs.mkdir(root,{recursive:true});
    await plainDir(root);
    await plainDir(group,create);await plainDir(base,create);
  }
  async function openBatch(batchId){
    if(!batchId)throw new Error('Informe batchId.');
    await baseDir(false);
    const dir=path.join(base,batchId);
    await plainDir(dir);
    const plan=await readJson(path.join(dir,'plan.json'));
    if(!plan||plan.batchId!==batchId||plan.instanceId!==instanceId)throw new Error('Lote inexistente ou incompleto; nao reexecute mutacoes automaticamente.');
    return {dir,plan};
  }
  const resultPath=(dir,i)=>path.join(dir,'item-'+i+'.json');
  const startedPath=(dir,i)=>path.join(dir,'started-'+i+'.json');
  async function inspect(dir,plan){
    const released=await readJson(path.join(dir,'released.json'));
    if(released)return released;
    const finished=await readJson(path.join(dir,'finished.json'));
    const items=[];let stored=0;
    for(let i=0;i<plan.items.length;i++){
      const entry=await readJson(resultPath(dir,i));
      if(entry){stored++;items.push(summary(entry));continue;}
      const started=await readJson(startedPath(dir,i));
      items.push({...plan.items[i],index:i,status:started?(active.has(plan.batchId)?'running':'unknown'):'not_executed',resultAvailable:false});
    }
    return {batchId:plan.batchId,activityId:plan.activityId??null,complete:!!finished&&stored===plan.items.length,active:active.has(plan.batchId),stopReason:finished?.stopReason,items};
  }
  async function execute(input,extra){
    if(!input.operations?.length)return errResult('invalid_batch','Informe operations para executar.');
    const operations=input.operations;
    const seen=new Set();
    for(const op of operations){
      if(seen.has(op.id))return errResult('duplicate_item','IDs de operacoes devem ser unicos.');
      if(!registry.has(op.tool)||op.tool==='execute_batch')return errResult('unknown_tool','Ferramenta inexistente ou recursiva: '+op.tool);
      if(op.dependsOn.some(id=>!seen.has(id)))return errResult('invalid_dependency','Dependencias devem referenciar itens anteriores: '+op.id);
      seen.add(op.id);
    }
    // Use the same Zod input shape as the ordinary SDK calls, including defaults.
    const parsed=await Promise.all(operations.map(op=>registry.get(op.tool).schema.safeParseAsync(op.arguments)));
    const batchId=input.batchId||randomUUID();
    const location=await executionLocation(config,input);
    await baseDir(true);
    const dir=path.join(base,batchId);
    try{await fs.mkdir(dir)}catch(e){if(e.code==='EEXIST')return errResult('batch_exists','Lote ja existe. Consulte status; nenhuma operacao foi reexecutada.',{batchId});throw e;}
    const plan={schema:1,instanceId,batchId,activityId:location.activityId,createdAt:new Date().toISOString(),items:operations.map(({id,tool,dependsOn})=>({id,tool,dependsOn}))};
    await saveJson(path.join(dir,'plan.json'),plan);
    // Keep one authoritative journal for replay protection, even if a caller
    // supplies different activity IDs. The caderno gets a durable reference.
    if(location.anchor){
      let reference=location.anchor;
      for(const part of ['_mcp_logs','batches',instanceId]){
        reference=path.join(reference,part);await plainDir(reference,true);
      }
      await fs.writeFile(path.join(reference,batchId+'.json'),JSON.stringify({schema:1,instanceId,batchId,activityId:location.activityId,createdAt:plan.createdAt,journalPath:dir}),{flag:'wx'});
    }
    active.add(batchId);
    const states=new Map(),items=[];
    let budget=input.maxChars,stopReason=null;
    const t0=performance.now();
    try{
      for(let index=0;index<operations.length;index++){
        const op=operations[index];
        const item={id:op.id,tool:op.tool,index};
        if(!stopReason&&extra?.signal?.aborted)stopReason='cancelled';
        if(!stopReason&&input.maxDurationMs!==undefined&&performance.now()-t0>=input.maxDurationMs)stopReason='duration_budget';
        const blocked=op.dependsOn.filter(id=>states.get(id)!=='success');
        let entry;
        if(stopReason||blocked.length){
          entry={...item,status:'not_executed',reason:stopReason||'dependency_failed',blockedBy:blocked};
        }else if(!parsed[index].success){
          entry={...item,status:'failed',reason:'invalid_arguments',error:{message:parsed[index].error.message}};
        }else{
          // Persist intent before the handler so a lost response cannot justify blindly replaying a mutation.
          await saveJson(startedPath(dir,index),{id:op.id,startedAt:new Date().toISOString()});
          const t=performance.now();
          try{
            const result=await registry.get(op.tool).handler(parsed[index].data,extra);
            const reason=resultReason(op.tool,result);
            entry={...item,status:reason==='output_pending'?'pending':reason?'failed':'success',reason:reason||undefined,durationMs:performance.now()-t,result};
          }catch(e){entry={...item,status:'failed',reason:'tool_exception',durationMs:performance.now()-t,error:errorInfo(e)};}
        }
        try{await saveJson(resultPath(dir,index),entry);}
        catch(e){
          // Effects may have happened; never silently repeat or claim rollback.
          return errResult('batch_storage_failed','Falha ao persistir resultado; nao repita mutacoes automaticamente.',{batchId,itemId:op.id,status:'unknown',error:errorInfo(e),items,observedResult:entry.result??entry.error});
        }
        states.set(op.id,entry.status);
        await appendLog('batch_item',{batchId,itemId:op.id,tool:op.tool,mode:entry.status});
        const itemSummary=summary(entry);
        const serialized=entry.result===undefined?'':JSON.stringify(entry.result);
        if(serialized&&serialized.length<=budget&&!(entry.result.content||[]).some(b=>b.type!=='text')){
          itemSummary.result=entry.result;budget-=serialized.length;
        }else if(serialized)itemSummary.resultDeferred=true;
        items.push(itemSummary);
        if(entry.status==='failed'&&input.stopOnError&&!stopReason)stopReason='stop_on_error';
      }
      await saveJson(path.join(dir,'finished.json'),{completedAt:new Date().toISOString(),stopReason});
      return jsonResult({ok:items.every(x=>x.status==='success'),batchId,activityId:location.activityId,complete:true,stopReason,durationMs:performance.now()-t0,items,inlineBudgetChars:input.maxChars,continuation:'Use execute_batch mode=status ou read_result com batchId/itemId. Resultados nao sao reexecutados.'});
    }finally{active.delete(batchId);}
  }
  async function readResult(input){
    const {dir,plan}=await openBatch(input.batchId);
    if(await readJson(path.join(dir,'released.json')))return errResult('results_released','Resultados liberados explicitamente; ID nao pode ser reutilizado.',{batchId:input.batchId});
    const index=plan.items.findIndex(x=>x.id===input.itemId);
    if(index<0)return errResult('item_not_found','Informe itemId existente.');
    const entry=await readJson(resultPath(dir,index));
    if(!entry)return errResult('result_unavailable','Resultado ainda nao disponivel ou desconhecido; nao reexecute automaticamente.');
    const meta={batchId:input.batchId,...summary(entry)};
    if(entry.result===undefined)return jsonResult({ok:true,...meta});
    if(input.contentIndex===undefined){
      const paged=page(JSON.stringify(entry.result),input.startOffset,input.maxChars);
      return jsonResult({ok:true,...meta,format:'result_json',...paged});
    }
    const block=entry.result.content?.[input.contentIndex];
    if(!block)return errResult('content_not_found','contentIndex inexistente.');
    if(block.type==='text'){
      return jsonResult({ok:true,...meta,format:'text',contentIndex:input.contentIndex,...page(block.text,input.startOffset,input.maxChars)});
    }
    if(input.startOffset!==0)return errResult('invalid_offset','Bloco nao textual deve ser recuperado inteiro.');
    // Native image/resource blocks retain the same quality and data as a direct call.
    return {content:[{type:'text',text:JSON.stringify({ok:true,...meta,contentIndex:input.contentIndex,format:block.type})},block]};
  }
  async function release(input){
    if(input.confirm!=='RELEASE_BATCH_RESULTS')return errResult('confirmation_required','Informe confirm=RELEASE_BATCH_RESULTS.');
    const {dir,plan}=await openBatch(input.batchId);
    return withFileLock(path.join(dir,'released.json'),async()=>{
    const status=await inspect(dir,plan);
    if(!status.complete||status.active||status.items.some(x=>x.status==='unknown'||x.status==='running'))return errResult('batch_not_complete','Nao liberar lote ativo ou incerto.');
    // Keep the ID tombstone so retrying the same mutation batch can never replay it.
    if(await fs.lstat(path.join(dir,'.keep')).then(()=>true,e=>{if(absent(e))return false;throw e;}))return errResult('batch_pinned','Lote preservado por .keep.');
    const released={batchId:plan.batchId,activityId:plan.activityId??null,complete:true,active:false,stopReason:status.stopReason,released:true,items:status.items.map(x=>({id:x.id,tool:x.tool,index:x.index,status:x.status,resultAvailable:false,released:true}))};
    if(!status.released)await saveJson(path.join(dir,'released.json'),released);
    for(let i=0;i<plan.items.length;i++){
      await fs.unlink(resultPath(dir,i)).catch(e=>{if(!absent(e))throw e;});
      await fs.unlink(startedPath(dir,i)).catch(e=>{if(!absent(e))throw e;});
    }
    return jsonResult({ok:true,...released});
    });
  }
  server.tool('execute_batch','Prefira agrupar operações MCP com argumentos já conhecidos (arquivos distintos, inspeções, validações). Lote sequencial, até 200 itens; dependsOn exige sucesso anterior, não interpola saídas. Separe etapas que exigem interpretar resultados ou QA intermediário. Use UUID próprio para mutações; após falha/desconexão, status/read_result antes de repetir. Não é transação multi-arquivo. maxChars limita inline; resultados recuperáveis incluem imagens. activityId vincula caderno; release_results explícito.',schema,async(input,extra)=>{
    const request=input.mode==='execute'?{...input,batchId:(input.batchId||randomUUID()).toLowerCase()}:{...input,batchId:input.batchId?.toLowerCase()};
    input=request;
    try{
      if(input.mode==='status'){const {dir,plan}=await openBatch(input.batchId);return jsonResult({ok:true,...await inspect(dir,plan)});}
      if(input.mode==='read_result')return await readResult(input);
      if(input.mode==='release_results')return await release(input);
      return await execute(input,extra);
    }catch(e){return errResult('batch_failed',String(e.message||e),{batchId:input.batchId,warning:'Se houve mutacoes, consulte status antes de repetir.'});}
  });
}