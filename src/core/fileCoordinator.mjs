import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {withRuntimeMutex} from './runtimeMutex.mjs';

const queues=new Map();
const missing=e=>e.code==='ENOENT'||e.code==='ENOTDIR';
const normalized=p=>process.platform==='win32'?p.toLowerCase():p;
export const revisionOf=bytes=>createHash('sha256').update(bytes).digest('hex');
const conflict=(reason,message)=>Object.assign(new Error(message),{reason});
export async function canonicalPath(p){
  p=path.resolve(p);
  try{return await fs.realpath(p)}catch(e){if(!missing(e))throw e;}
  const parent=path.dirname(p);
  if(parent===p)return p;
  return path.join(await canonicalPath(parent),path.basename(p));
}
async function keysFor(p){
  const real=await canonicalPath(p);
  const keys=['path:'+normalized(real)];
  try{
    const st=await fs.stat(real,{bigint:true});
    if(st.isFile()&&st.nlink>1n&&st.ino!==0n)keys.push('inode:'+st.dev+':'+st.ino);
  }catch(e){if(!missing(e))throw e;}
  return {real,keys};
}
async function locked(key,fn){
  const previous=queues.get(key)||Promise.resolve();
  const current=previous.catch(()=>{}).then(fn);
  queues.set(key,current);
  try{return await current}finally{if(queues.get(key)===current)queues.delete(key)}
}
const acquire=(keys,fn,i=0)=>i===keys.length?fn():locked(keys[i],()=>withRuntimeMutex(keys[i],()=>acquire(keys,fn,i+1)));
export async function withFileLocks(paths,fn){
  for(let attempt=0;attempt<5;attempt++){
    const identities=await Promise.all(paths.map(keysFor));
    const keys=[...new Set(identities.flatMap(x=>x.keys))].sort();
    const result=await acquire(keys,async()=>{
      const latest=await Promise.all(paths.map(keysFor));
      if(latest.some(x=>x.keys.some(k=>!keys.includes(k))))return {retry:true};
      return {value:await fn(latest.map(x=>x.real))};
    });
    if(!result.retry)return result.value;
  }
  throw conflict('file_identity_changed','Identidade do arquivo mudou repetidamente. Releia e tente novamente.');
}
export const withFileLock=(p,fn)=>withFileLocks([p],([real])=>fn(real));
export async function assertGuardedTarget(p){
  const st=await fs.stat(p);
  if(!st.isFile())throw conflict('not_a_file','Esperado um arquivo.');
  if(st.nlink>1)throw conflict('hardlink_conflict','Substituicao atomica quebraria um hardlink. Operacao guardada cancelada; use uma operacao explicita adequada.');
}
export function assertRevision(bytes,expected){
  if(typeof expected!=='string'||revisionOf(bytes)!==expected.toLowerCase())throw conflict('revision_conflict','Arquivo mudou desde a leitura; releia antes de editar.');
}
// Stage once; re-read and verify immediately before every replacement attempt.
// This coordinates cooperative callers only; it is not an OS-wide compare-and-swap.
export async function publishChecked(p,after,verify){
  const tmp=path.join(path.dirname(p),'.'+path.basename(p)+'.'+randomUUID()+'.tmp');
  try{
    await fs.writeFile(tmp,after,{flag:'wx'});
    for(let i=0;;i++){
      await verify();
      try{await fs.rename(tmp,p);return}
      catch(e){
        if(!['EPERM','EBUSY','EACCES'].includes(e.code))throw e;
        if(i>=3)throw conflict('file_busy','Arquivo ocupado; nenhuma tentativa de sobrescrita direta foi feita.');
        await sleep(10*(i+1));
      }
    }
  }finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}
}
export async function publishNew(p,after){
  const tmp=path.join(path.dirname(p),'.'+path.basename(p)+'.'+randomUUID()+'.tmp');
  try{
    await fs.writeFile(tmp,after,{flag:'wx'});
    // Publish a complete file exclusively. No overwrite or partially visible write.
    try{await fs.link(tmp,p)}catch(e){if(e.code==='EEXIST')throw conflict('file_exists','Arquivo ja existe; criacao exclusiva cancelada.');throw e;}
  }finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e})}
}