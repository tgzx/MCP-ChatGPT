import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { ExecutionOutput } from "../src/core/executionOutput.mjs";
import { auditedHandler } from "../src/core/logger.mjs";
if(!global.gc)throw new Error("Use node --expose-gc scripts/benchmark-1.5.mjs");
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"mcp15-bench-"));
const chunk=i=>Buffer.alloc(32768,i%256).toString("hex");
const memory=()=>{global.gc();return process.memoryUsage().heapUsed;};
const elapsed=start=>Math.round((performance.now()-start)*100)/100;
try {
  let original="";
  const expected=createHash("sha256");
  let start=performance.now(),heapBefore=memory();
  for(let i=0;i<512;i++){const c=chunk(i);expected.update(c);original+=c;}
  const baseline={chars:original.length,heapDeltaBytes:memory()-heapBefore,ms:elapsed(start)};
  original="";
  const output=new ExecutionOutput({base:path.join(dir,"logs"),activityId:null},"ps");
  start=performance.now();heapBefore=memory();
  for(let i=0;i<512;i++)output.append("stdout",chunk(i));
  output.complete(0,true);
  const optimized={chars:output.lengths.stdout,retainedBufferChars:output.buffers.stdout.length+output.buffers.stderr.length,heapDeltaBytes:memory()-heapBefore,ms:elapsed(start)};
  const file=path.join(output.dir,"stdout.log");
  optimized.diskBytes=(await fs.stat(file)).size;
  const actual=createHash("sha256");
  for await(const c of createReadStream(file))actual.update(c);
  optimized.identical=actual.digest("hex")===expected.digest("hex");
  if(!optimized.identical)throw new Error("Conteúdo diferente");
  const handler=async()=>({content:[{type:"text",text:"ok"}]});
  const percentile=(values,p)=>values.slice().sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))];
  const times={};
  for(const audit of [false,true]){
    const call=auditedHandler("fixture",handler,{logs:{root:path.join(dir,"audit"),audit}});
    const durations=[];
    for(let i=0;i<100;i++){const s=performance.now();await call();durations.push(performance.now()-s);}
    times[audit?"auditOn":"auditOff"]={p50ms:percentile(durations,.5),p95ms:percentile(durations,.95)};
  }
  console.log(JSON.stringify({benchmark:"synthetic 32 MiB, not end-to-end",baseline,optimized,audit:times},null,2));
}finally{await fs.rm(dir,{recursive:true,force:true});}
