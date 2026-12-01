import fs from 'node:fs/promises';
import path from 'node:path';
import {instanceId,localLogRoot} from './executionOutput.mjs';

const exists=p=>fs.lstat(p).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
const plainDir=async p=>{try{const s=await fs.lstat(p);return s.isDirectory()&&!s.isSymbolicLink();}catch(e){if(e.code==='ENOENT')return false;throw e;}};
const plainJson=async p=>{try{const s=await fs.lstat(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink>1)return null;return JSON.parse(await fs.readFile(p,'utf8'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}};
// Batch results have explicit per-ID release semantics; ordinary process-log
// retention must not erase their replay tombstones or unknown results.
export async function inventoryBatches(config){
 const base=path.join(path.resolve(config.logs?.root||localLogRoot),'batches',instanceId);
 const result={managedRawBytes:0,batches:[],warnings:[]};
 if(!await plainDir(path.dirname(base))||!await plainDir(base))return result;
 for(const entry of await fs.readdir(base,{withFileTypes:true})){
  if(!entry.isDirectory()||entry.isSymbolicLink()||!(/^[0-9a-f-]{36}$/i.test(entry.name)))continue;
  const dir=path.join(base,entry.name);
  try{
   if(!await plainDir(dir))continue;
   const plan=await plainJson(path.join(dir,'plan.json'));
   const finished=await plainJson(path.join(dir,'finished.json'));
   const released=await plainJson(path.join(dir,'released.json'));
   const pinned=await exists(path.join(dir,'.keep'));
   let rawBytes=0,items=0,uncertain=0;
   for(const e of await fs.readdir(dir,{withFileTypes:true})){
    if(!e.isFile()||e.isSymbolicLink()||!/^item-\d+\.json$/.test(e.name))continue;
    const p=path.join(dir,e.name),st=await fs.lstat(p);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink>1){uncertain++;continue;}
    rawBytes+=st.size;items++;
   }
   result.managedRawBytes+=rawBytes;
   const known=plan?.schema===1&&plan.instanceId===instanceId&&plan.batchId===entry.name&&Array.isArray(plan.items);
   const complete=!!(known&&finished&&typeof finished.completedAt==='string'&&items===plan.items.length&&uncertain===0);
   result.batches.push({batchId:entry.name,activityId:known?plan.activityId??null:null,createdAt:known?plan.createdAt:null,completedAt:finished?.completedAt??null,rawBytes,items,pinned,state:released?'released':complete?'complete':'active_or_uncertain',releaseEligible:!pinned&&(complete||!!released),releaseMode:'execute_batch mode=release_results with confirm=RELEASE_BATCH_RESULTS'});
  }catch(e){result.warnings.push({batchId:entry.name,reason:e.code||'inventory_failed'});}
 }
 return result;
}
