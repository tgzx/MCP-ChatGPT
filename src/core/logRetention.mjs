import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { instanceId, localLogRoot, summaryLocation } from "./executionOutput.mjs";
import { resolveVault } from "./activities.mjs";
import { inventoryBatches } from "./batchInventory.mjs";

export function expirationDate(closedAt, days=14) {
  const value=new Date(closedAt);
  if(!Number.isFinite(value.getTime())) throw new Error("Data de encerramento inválida");
  value.setDate(value.getDate()+days); value.setHours(11,0,0,0);
  while(value.getDay()===0||value.getDay()===6)value.setDate(value.getDate()+1);
  return value;
}
async function entries(dir) {
  try {
    const st=await fs.lstat(dir);
    if(!st.isDirectory()||st.isSymbolicLink())return [];
    return await fs.readdir(dir,{withFileTypes:true});
  }catch(e){if(e.code==="ENOENT")return [];throw e;}
}
async function plainFile(p) {
  try{const s=await fs.lstat(p);return s.isFile()&&!s.isSymbolicLink()?s:null;}
  catch(e){if(e.code==="ENOENT")return null;throw e;}
}
async function exists(p){try{await fs.lstat(p);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
const dirs=async p=>(await entries(p)).filter(e=>e.isDirectory()&&!e.isSymbolicLink()).map(e=>path.join(p,e.name));
async function safeCreateUnder(root,dir) {
  const relative=path.relative(root,dir);
  if(relative.startsWith("..")||path.isAbsolute(relative))throw new Error("Resumo fora da raiz gerenciada");
  let current=root;
  for(const part of relative.split(path.sep).filter(Boolean)){
    current=path.join(current,part);
    try{await fs.mkdir(current);}catch(e){if(e.code!=="EEXIST")throw e;}
    const st=await fs.lstat(current);
    if(!st.isDirectory()||st.isSymbolicLink())throw new Error("Diretório de resumo não seguro");
  }
}
async function writeVerified(root,file,summary) {
  await safeCreateUnder(root,path.dirname(file));
  const text=JSON.stringify(summary);
  const temp=file+"."+randomUUID()+".tmp";
  try{
    await fs.writeFile(temp,text,{flag:"wx"});
    if(await fs.readFile(temp,"utf8")!==text)throw new Error("Resumo não verificado");
    await fs.rename(temp,file);
    if(await fs.readFile(file,"utf8")!==text)throw new Error("Resumo final não verificado");
  }finally{await fs.unlink(temp).catch(e=>{if(e.code!=="ENOENT")throw e;});}
}
async function candidates(config, inventory) {
  const roots=await resolveVault(config), result=[];
  const local=path.resolve(config.logs?.root||localLogRoot);
  async function inspect(base,summaryRoot){
    for(const runtime of await dirs(base))for(const exec of await dirs(runtime)){
      const metaFile=path.join(exec,"metadata.json");
      if(!await plainFile(metaFile))continue;
      try{
        const m=JSON.parse(await fs.readFile(metaFile,"utf8"));
        if(m.schema!==1||m.instanceId!==instanceId||m.runtimeId!==path.basename(runtime)||m.executionId!==path.basename(exec))continue;
        const files=[];
        for(const name of ["stdout.log","stderr.log"]){const p=path.join(exec,name),s=await plainFile(p);if(s)files.push({path:p,bytes:s.size});}
        inventory.managedRawBytes += files.reduce((sum,f)=>sum+f.bytes,0);
        if(files.length&&m.closed&&m.closedAt&&!m.logError)result.push({kind:"process",dir:exec,summaryRoot,summaryPath:summaryLocation(exec),metaFile,m,files,closedAt:m.closedAt});
      }catch(e){if(e instanceof SyntaxError)continue;throw e;}
    }
  }
  async function visitCadernos(parent){
    for(const notebook of await dirs(parent)){
      const managed=path.join(notebook,"_mcp_logs");
      if((await dirs(notebook)).includes(managed)){
        const processRoot=path.join(managed,"processes");
        if((await dirs(managed)).includes(processRoot)){
          const owned=path.join(processRoot,instanceId);
          if((await dirs(processRoot)).includes(owned))await inspect(owned,managed);
        }
      }
      const sub=path.join(notebook,"subatividades");
      if((await dirs(notebook)).includes(sub))await visitCadernos(sub);
    }
  }
  await visitCadernos(roots.planningRoot);
  await inspect(path.join(local,"unassigned"),local);
  for(const runtime of await dirs(path.join(local,"diagnostics")))for(const entry of await entries(runtime)){
    const match=/^closed-(\d+)-[0-9a-f-]+\.jsonl$/i.exec(entry.name);
    if((!match&&entry.name!=="activity.jsonl")||!entry.isFile()||entry.isSymbolicLink())continue;
    const file=path.join(runtime,entry.name),stat=await plainFile(file);
    if(stat)inventory.managedRawBytes+=stat.size;
    if(stat&&match)result.push({kind:"diagnostic",dir:runtime,summaryRoot:local,summaryPath:path.join(local,"summaries","diagnostics",path.basename(runtime),entry.name+".json"),
      files:[{path:file,bytes:stat.size}],closedAt:new Date(Number(match[1])).toISOString()});
  }
  for(const root of [roots.planningRoot,local]){try{const s=await fs.statfs(root);inventory.volumes.push({path:root,freeBytes:s.bavail*s.bsize});}catch(e){if(e.code!=="ENOENT")inventory.warnings.push("Espaço livre não disponível: "+e.code);}}
  return result;
}
async function diagnosticCounts(file){
  const counts={calls:0,failed:0,byTool:{}};
  const stream=createReadStream(file,{encoding:"utf8"});
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  try{for await(const line of lines){try{const e=JSON.parse(line);if(e.kind!=="tool"||typeof e.tool!=="string")continue;counts.calls++;if(!e.ok)counts.failed++;if(/^[a-z_]+$/.test(e.tool))counts.byTool[e.tool]=(counts.byTool[e.tool]||0)+1;}catch{}}}finally{lines.close();stream.destroy();}
  return counts;
}
export async function cleanupLogs(config,{apply=false,now=new Date(),days=14,isActive=async()=>true}={}) {
  if(!Number.isInteger(days)||days<1)throw new Error("Retenção inválida");
  const result={dryRun:!apply,eligible:[],skipped:[],deletedBytes:0,closedLogBytes:0,managedRawBytes:0,volumes:[],warnings:[],errors:[]};
  for(const c of await candidates(config,result)){
    const bytes=c.files.reduce((sum,f)=>sum+f.bytes,0);
    result.closedLogBytes+=bytes;
    const expiry=expirationDate(c.closedAt,days);
    const label={kind:c.kind,path:c.dir,summaryPath:c.summaryPath,bytes,expiresAt:expiry.toISOString()};
    const pin=path.join(c.dir,".keep");
    if(c.m?.pinned||await exists(pin)||c.kind==="process"&&await isActive(c.m)){result.skipped.push({...label,reason:"ativo ou preservado"});continue;}
    if(now<expiry){result.skipped.push({...label,reason:"não expirado"});continue;}
    result.eligible.push(label);
    if(!apply)continue;
    const lock=c.kind==="process"?path.join(c.dir,".cleanup-lock"):c.files[0].path+".cleanup-lock";
    let handle;
    try{
      handle=await fs.open(lock,"wx");
      if(await exists(pin)||c.kind==="process"&&await isActive(c.m))continue;
      if(c.metaFile){
        const current=JSON.parse(await fs.readFile(c.metaFile,"utf8"));
        if(!current.closed||current.pinned||current.logError||current.closedAt!==c.m.closedAt)throw new Error("Estado mudou; limpeza cancelada");
      }
      for(const f of c.files){const s=await plainFile(f.path);if(!s||s.size!==f.bytes)throw new Error("Log mudou; limpeza cancelada");}
      const summary={schema:1,kind:c.kind,reason:"retention_expired",closedAt:c.closedAt,expiredAt:now.toISOString(),
        originalBytes:bytes,files:c.files.map(f=>({name:path.basename(f.path),bytes:f.bytes})),
        ...(c.m?{executionId:c.m.executionId,activityId:c.m.activityId,tool:c.m.kind,startedAt:c.m.startedAt,
          durationMs:Date.parse(c.m.closedAt)-Date.parse(c.m.startedAt),exitCode:c.m.exitCode,lengths:c.m.lengths,
          stderrPresent:(c.m.lengths?.stderr||0)>0}:{}),
        note:"Resumo operacional sem conteúdo bruto ou credenciais; não substitui o log original."};
      if(c.kind==="diagnostic")summary.diagnostics=await diagnosticCounts(c.files[0].path);
      if (await plainFile(c.summaryPath)) {
        const previous=JSON.parse(await fs.readFile(c.summaryPath,"utf8"));
        if(previous.reason!=="retention_expired"||previous.closedAt!==c.closedAt||previous.executionId!==summary.executionId)throw new Error("Resumo anterior não corresponde ao log.");
      } else await writeVerified(c.summaryRoot,c.summaryPath,summary);
      for(const f of c.files){await fs.unlink(f.path);result.deletedBytes+=f.bytes;}
    }catch(e){result.errors.push({...label,error:e.code||e.message});}
    finally{if(handle){await handle.close();await fs.unlink(lock).catch(()=>{});}}
  }
  const batches=await inventoryBatches(config);
  result.batchInventory=batches;
  result.managedRawBytes+=batches.managedRawBytes;
  // Never auto-release batches by age: explicit UUID confirmation preserves
  // uncertain outcomes and replay protection, even on manual process-log cleanup.
  const warnTotal=config.logs?.warnRawBytes ?? 1024*1024*1024;
  const warnFree=config.logs?.warnFreeBytes ?? 1024*1024*1024;
  if(result.managedRawBytes-result.deletedBytes>warnTotal)result.warnings.push("Volume de logs brutos acima do limiar de aviso; revisar retenção.");
  if(result.volumes.some(v=>v.freeBytes<warnFree))result.warnings.push("Espaço livre abaixo do limiar de aviso; nenhuma exclusão extra foi feita.");
  return result;
}