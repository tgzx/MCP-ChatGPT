import fs from "node:fs/promises";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { localLogRoot, runtimeId } from "./executionOutput.mjs";

const requests = new AsyncLocalStorage();
const queues = new Map();
const sizes = new Map();
const MAX_BYTES = 10 * 1024 * 1024;
const fields = new Set(["pid","sessionId","activityId","browserName","width","height","fullPage","waitUntil","chars","timeoutMs","exitCode","count","mode","headless","closed","type","batchId","itemId","tool"]);
function safeDetails(payload) {
  return Object.fromEntries(Object.entries(payload).filter(([key,value]) => fields.has(key) &&
    (typeof value === "number" || typeof value === "boolean" || value === null ||
      (typeof value === "string" && /^[\w./:-]{1,180}$/.test(value)))));
}
async function record(entry, config = {}) {
  if (config.logs?.audit === false) return;
  const dir = path.join(config.logs?.root || localLogRoot, "diagnostics",runtimeId);
  const file = path.join(dir,"activity.jsonl");
  const line = JSON.stringify(entry) + "\n";
  const prior = queues.get(dir) || Promise.resolve();
  const next = prior.catch(()=>{}).then(async()=>{
    await fs.mkdir(dir,{recursive:true});
    let size = sizes.get(dir);
    if (size === undefined) {
      try { size = (await fs.stat(file)).size; } catch(e) { if(e.code !== "ENOENT") throw e; size=0; }
    }
    const bytes = Buffer.byteLength(line);
    if (size > 0 && size + bytes > (config.logs?.rotateBytes ?? MAX_BYTES)) {
      const rotated = path.join(dir, "closed-" + Date.now() + "-" + randomUUID() + ".jsonl");
      try { await fs.rename(file,rotated); } catch(e) { if(e.code !== "ENOENT") throw e; }
      size=0;
    }
    await fs.appendFile(file,line,"utf8");
    sizes.set(dir,size+bytes);
  });
  queues.set(dir,next);
  try { await next; }
  catch(e) { sizes.delete(dir); console.error("MCP: falha de diagnóstico (" + (e.code || "IO") + ")"); }
  finally { if (queues.get(dir) === next) queues.delete(dir); }
}
export async function appendLog(kind,payload={}) {
  const req=requests.getStore();
  const details={kind,...safeDetails(payload)};
  if(req) { req.details.push(details); return; }
  await record({ts:new Date().toISOString(),...details});
}
export function auditedHandler(name, handler, config) {
  return async (...args)=>{
    const req={requestId:randomUUID(),details:[]};
    return requests.run(req,async()=>{
      const started=performance.now();
      let result,error;
      try { result=await handler(...args); return result; }
      catch(e){error=e;throw e;}
      finally {
        const chars=(result?.content || []).reduce((n,c)=>n+(typeof c.text==="string"?c.text.length:typeof c.data==="string"?c.data.length:0),0);
        await record({ts:new Date().toISOString(),kind:"tool",tool:name,requestId:req.requestId,
          durationMs:Math.round((performance.now()-started)*100)/100,ok:!error&&!result?.isError,
          outputChars:chars,details:req.details},config);
      }
    });
  };
}
export async function closeDiagnosticLog(config={}) {
  const dir=path.join(config.logs?.root||localLogRoot,"diagnostics",runtimeId);
  await queues.get(dir)?.catch(()=>{});
  const file=path.join(dir,"activity.jsonl");
  try { await fs.rename(file,path.join(dir,"closed-"+Date.now()+"-"+randomUUID()+".jsonl")); }
  catch(e){if(e.code!=="ENOENT")console.error("MCP: falha ao fechar diagnóstico ("+(e.code||"IO")+")");}
  sizes.delete(dir);
}