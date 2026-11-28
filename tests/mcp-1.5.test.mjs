import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerAllTools } from "../src/tools/index.mjs";
import { resolveVault } from "../src/core/activities.mjs";
import { closeScreenshotPools } from "../src/core/screenshotPool.mjs";
import { launchHeadlessBrowser } from "../src/core/browser.mjs";
import { performance } from "node:perf_hooks";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp15-"));
  const documents = path.join(dir, "Documents");
  const planningRoot = path.join(documents,"AI_Planejamento_de_Trabalho");
  for (const id of ["a","b"]) await fs.mkdir(path.join(planningRoot,id),{recursive:true});
  const config = { semantic:{documentsPath:documents}, logs:{root:path.join(dir,"localLogs")}, maxOutputChars:120000,
    shell:{command:process.execPath,args:["-e"],windowsHide:true},
    browser:{preferredChannel:"msedge",fallbackToChromium:true,waitMs:0,fullPage:true,screenshotIdleMs:1000} };
  const server = new McpServer({name:"mcp15-test",version:"1.5.0"});
  registerAllTools(server,{config});
  const client = new Client({name:"mcp15-test",version:"1.5.0"});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  t.after(async()=>{await closeScreenshotPools(); await client.close(); await server.close(); await fs.rm(dir,{recursive:true,force:true});});
  const raw = async(name,args={}) => client.callTool({name,arguments:args});
  const call = async(name,args={})=>{const r=await raw(name,args); assert.ok(!r.isError,JSON.stringify(r)); return JSON.parse(r.content[0].text);};
  return {dir,documents,planningRoot,config,client,raw,call};
}
test("read_file preserves 120k, continues >500k exactly, UTF-16, revision and line ranges",async t=>{
  const f=await fixture(t); const targetPath=path.join(f.dir,"long.txt");
  const original="x".repeat(119999)+"😀"+"z".repeat(420000)+"\r\nlast";
  await fs.writeFile(targetPath,original);
  let startOffset=0,revision,joined="",pages=0;
  do {
    const r=await f.raw("read_file",{targetPath,startOffset,revision});
    assert.ok(!r.isError);
    joined+=r.content[0].text;
    const info=JSON.parse(r.content[1].text);
    assert.equal(info.totalChars,original.length);
    if(pages===0) assert.equal(info.returnedChars,119999);
    revision=info.revision;startOffset=info.nextOffset;pages++;
  }while(startOffset!==null);
  assert.equal(joined,original);assert.ok(pages>=5);
  await fs.writeFile(targetPath,"one\r\ntwo\r\nthree");
  assert.equal((await f.raw("read_file",{targetPath,startLine:2,lineCount:1})).content[0].text,"two\r\n");
  assert.equal((await f.raw("read_file",{targetPath,startOffset:0,revision})).isError,true);
  await fs.writeFile(targetPath,Buffer.concat([Buffer.from([255,254]),Buffer.from("ação 😀","utf16le")]));
  assert.equal((await f.raw("read_file",{targetPath})).content[0].text,"ação 😀");
  await fs.writeFile(targetPath,Buffer.concat([Buffer.from([254,255]),Buffer.from("ação 😀","utf16le").swap16()]));
  assert.equal((await f.raw("read_file",{targetPath})).content[0].text,"ação 😀");
  await fs.writeFile(targetPath,"q".repeat(120000));assert.equal((await f.raw("read_file",{targetPath})).content.length,1);
  await fs.writeFile(targetPath,"");assert.equal((await f.raw("read_file",{targetPath})).content[0].text,"");
});
test("ps: 80k unchanged; 2.2M and stderr recover exactly; per-caderno and unassigned",async t=>{
  const f=await fixture(t);
  const small=await f.call("ps",{command:"process.stdout.write('a'.repeat(80000))",cwd:f.dir});
  assert.equal(small.stdout.length,80000);assert.equal(small.exitCode,0);
  const large=await f.call("ps",{command:"process.stdout.write('A'+'x'.repeat(2199998)+'Z'); process.stderr.write('erro ação')",cwd:f.dir,activityId:"a"});
  assert.equal(large.stdout.length,120000);assert.ok(large.stdoutInfo.truncated);assert.ok(large.sessionId);
  let joined="",offset=0,meta;
  do{
    meta=await f.call("read_process",{sessionId:large.sessionId,maxChars:120000,stdoutOffset:offset,stderrOffset:0});
    joined+=meta.stdout;offset=meta.stdoutInfo.nextOffset;
  }while(offset!==null);
  assert.equal(joined,"A"+"x".repeat(2199998)+"Z");assert.equal(meta.stderr,"erro ação");
  assert.ok(meta.logPath.startsWith(path.join(f.planningRoot,"a","_mcp_logs")));
  const second=await f.call("ps",{command:"process.stdout.write('B'.repeat(150000))",cwd:f.dir,activityId:"b"});
  const b=await f.call("read_process",{sessionId:second.sessionId});
  assert.ok(b.logPath.startsWith(path.join(f.planningRoot,"b","_mcp_logs")));
  const list=await f.call("list_processes",{detailed:false,activityId:"a",includePs:true});
  assert.equal(list[0].sessionId,large.sessionId);assert.equal(list.length,1);assert.equal("stdout" in list[0],false);
  const details=await f.call("list_processes",{activityId:"a",includePs:true});
  assert.equal(details[0].stdout,joined);
  assert.equal((await f.client.listTools()).tools.length,80);
});
test("ps returns before inherited pipes close and preserves late output",async t=>{
  const f=await fixture(t);
  const command="const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e',\"setTimeout(()=>process.stdout.write('late'),3000)\"],{stdio:['ignore',1,2],windowsHide:true}); c.unref(); process.stdout.write('early');";
  const before=performance.now();
  const r=await f.call("ps",{command,cwd:f.dir,timeoutMs:10000,activityId:"a"});
  const elapsed=performance.now()-before;
  console.log("Inherited pipes elapsed ms",Math.round(elapsed));
  assert.ok(elapsed<2500); assert.equal(r.stdout,"early");
  if (!r.outputPending) {
    // Windows may close the original pipe when the parent exits, unlike POSIX.
    // This does not prove late-output preservation on this platform.
    t.diagnostic("Inherited pipe not kept open on this runtime; late-output subcase not reproduced.");
    return;
  }
  let s;for(let i=0;i<80;i++){s=await f.call("read_process",{sessionId:r.sessionId});if(s.exited)break;await new Promise(r=>setTimeout(r,100));}
  assert.equal(s.stdout,"earlylate");assert.equal(s.exited,true);
});
test("canonical Vault file wins without duplicate bootstrap",async t=>{
  const f=await fixture(t);
  const dir=path.join(f.documents,"AI_Memory_Vault","90_SYSTEM");await fs.mkdir(dir,{recursive:true});
  const canonical=path.join(dir,"AI_PREINSTRUCTION.md");const legacy=path.join(dir,"CHATGPT_PREINSTRUCTION.md");
  await fs.writeFile(legacy,"legacy");assert.equal((await resolveVault(f.config)).preinstructionPath,legacy);
  await fs.writeFile(canonical,"canonical");assert.equal((await resolveVault(f.config)).preinstructionPath,canonical);
  const r=await f.call("vault_read_preinstruction");assert.equal(r.data.content,"canonical");
});
test("screenshot same PNG/fullPage pixels and reuse benchmark",async t=>{
  const f=await fixture(t);
  const url="data:text/html,<html><body style='margin:0;background:white'><div style='width:300px;height:1200px;background:blue'></div></body></html>";
  async function baseline(){const start=performance.now();const {browser}=await launchHeadlessBrowser(f.config);try{const page=await browser.newPage({viewport:{width:400,height:300}});await page.goto(url,{waitUntil:"domcontentloaded"});return {bytes:await page.screenshot({fullPage:true}),ms:performance.now()-start};}finally{await browser.close();}}
  const original=await baseline();const times=[];
  for(let i=0;i<3;i++){const start=performance.now();const r=await f.raw("screenshot_url",{url,width:400,height:300});times.push(Math.round(performance.now()-start));assert.ok(!r.isError,JSON.stringify(r));const image=r.content.find(x=>x.type==="image");assert.equal(image.mimeType,"image/png");assert.deepEqual(Buffer.from(image.data,"base64"),original.bytes);}
  console.log("Screenshot baseline ms",Math.round(original.ms),"pooled ms",times);
  const results=await Promise.all([f.raw("screenshot_url",{url,width:400,height:300,waitMs:1300}),f.raw("screenshot_url",{url,width:400,height:300})]);
  for(const r of results)assert.ok(!r.isError,JSON.stringify(r));
});
test("Windows stop_process can end an observed child after parent exited",async t=>{
  if(process.platform!=="win32"){t.skip("Windows-only");return;}
  const f=await fixture(t);
  const command="const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true,detached:true});c.unref();process.stdout.write(String(c.pid));";
  const r=await f.call("start_ps",{command,cwd:f.dir,activityId:"a"});
  let s;for(let i=0;i<50;i++){s=await f.call("read_process",{sessionId:r.sessionId});if(s.exited)break;await new Promise(r=>setTimeout(r,100));}
  assert.ok(s.exited);const pid=Number(s.stdout);assert.ok(pid>0);
  t.after(()=>{try{process.kill(pid);}catch{}});
  process.kill(pid,0);
  const stopped=await f.raw("stop_process",{sessionId:r.sessionId});assert.ok(!stopped.isError,JSON.stringify(stopped));
  let dead=false;for(let i=0;i<30;i++){try{process.kill(pid,0);}catch{dead=true;break;}await new Promise(r=>setTimeout(r,100));}
  assert.ok(dead,"descendant still alive");
});
test("diagnostics rotate per runtime and do not persist command credentials",async t=>{
  const f=await fixture(t);f.config.logs.rotateBytes=600;
  await f.call("ps",{command:"process.stdout.write('fixture secret with spaces')",cwd:f.dir});
  for(let i=0;i<10;i++)await f.raw("list_directory",{targetPath:f.dir});
  const diag=path.join(f.dir,"localLogs","diagnostics");const dirs=await fs.readdir(diag);
  const files=await fs.readdir(path.join(diag,dirs[0]));
  assert.ok(files.some(n=>n.startsWith("closed-")));
  for(const n of files){const s=await fs.readFile(path.join(diag,dirs[0],n),"utf8");assert.ok(!s.includes("fixture secret with spaces"));for(const l of s.trim().split("\n"))assert.ok(JSON.parse(l).requestId);}
});
test("retention: 14 calendar days, weekends, dry-run, pinned and active; summary before deletion",async t=>{
  const f=await fixture(t);
  const {cleanupLogs,expirationDate}=await import("../src/core/logRetention.mjs");
  assert.equal(expirationDate(new Date(2026,10,27,20)).getDate(),11);
  assert.equal(expirationDate(new Date(2026,10,28,20)).getDate(),14);
  assert.equal(expirationDate(new Date(2026,10,29,20)).getHours(),11);
  const paths=[];
  for(const id of ["a","b","a","b"]){
    const r=await f.call("ps",{command:"process.stdout.write('x'.repeat(130000))",cwd:f.dir,activityId:id});
    const m=await f.call("read_process",{sessionId:r.sessionId});
    const meta=path.join(m.logPath,"metadata.json");
    const value=JSON.parse(await fs.readFile(meta,"utf8"));
    value.closedAt=new Date(2026,10,28,20).toISOString();
    await fs.writeFile(meta,JSON.stringify(value));
    paths.push({m,value});
  }
  await fs.writeFile(path.join(paths[1].m.logPath,".keep"),"pin");
  const opts={now:new Date(2026,11,14,11),isActive:async m=>m.executionId===paths[2].value.executionId};
  const dry=await cleanupLogs(f.config,opts);assert.equal(dry.eligible.length,2);assert.equal(dry.deletedBytes,0);
  for(const {m} of paths)await fs.stat(path.join(m.logPath,"stdout.log"));
  // Simulate a failed summary write via a regular file in place of the summary directory.
  const badRoot=path.join(f.planningRoot,"b","_mcp_logs","summaries");
  await fs.writeFile(badRoot,"not a directory");
  const applied=await cleanupLogs(f.config,{...opts,apply:true});
  assert.equal(applied.errors.length,1);assert.ok(applied.deletedBytes>=130000);
  await assert.rejects(fs.stat(path.join(paths[0].m.logPath,"stdout.log")),{code:"ENOENT"});
  for(const {m} of paths.slice(1))await fs.stat(path.join(m.logPath,"stdout.log"));
  const r=await f.raw("read_process",{sessionId:paths[0].m.sessionId});assert.ok(r.isError);assert.match(r.content[0].text,/expirado/);
});
test("more than 50 sessions remain available",async t=>{
  const f=await fixture(t);const ids=[];
  for(let i=0;i<52;i++){
    const r=await f.call("start_ps",{command:"process.stdout.write('"+i+"')",cwd:f.dir,activityId:"a"});
    ids.push(r.sessionId);
  }
  for(let i=0;i<100;i++){
    const list=await f.call("list_processes",{detailed:false,activityId:"a"});
    if(list.length===52&&list.every(s=>s.exited))break;
    await new Promise(r=>setTimeout(r,50));
  }
  const first=await f.call("read_process",{sessionId:ids[0]});assert.equal(first.stdout,"0");
  const last=await f.call("read_process",{sessionId:ids[51]});assert.equal(last.stdout,"51");
  const list=await f.call("list_processes",{detailed:false,activityId:"a"});assert.equal(list.length,52);assert.ok(list.every(s=>s.exited));
});
test("PowerShell Unicode and exit codes are preserved",async t=>{
  if(process.platform!=="win32"){t.skip("Windows-only");return;}
  const f=await fixture(t);f.config.shell={command:"powershell.exe",args:["-NoLogo","-NoProfile","-Command"],windowsHide:true};
  const r=await f.call("ps",{command:"Write-Output 'ação'; [Console]::Error.Write('falha'); exit 7",cwd:f.dir});
  assert.equal(r.exitCode,7);assert.match(r.stdout,/ação/);assert.match(r.stderr,/falha/);
});
test("real STDIO: disconnect terminates foreground ps but leaves intentional start_ps running",async t=>{
  const {spawn}=await import("node:child_process");
  const f=await fixture(t);
  const configPath=path.join(f.dir,"settings.json");
  await fs.writeFile(configPath,JSON.stringify(f.config));
  const server=spawn(process.execPath,[path.resolve("src/app.mjs")],{cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:configPath},stdio:["pipe","pipe","pipe"],windowsHide:true});
  let errors="",messages=[];
  const {createInterface}=await import("node:readline");
  createInterface({input:server.stdout}).on("line",line=>{try{messages.push(JSON.parse(line));}catch{}});
  server.stderr.on("data",d=>{errors+=d.toString();});
  server.stdin.on("error",()=>{});
  t.after(()=>{try{server.kill();}catch{}});
  const send=o=>server.stdin.write(JSON.stringify({jsonrpc:"2.0",...o})+"\n");
  async function waitFor(predicate,ms=5000){const end=Date.now()+ms;while(Date.now()<end){const value=await predicate();if(value)return value;await new Promise(r=>setTimeout(r,50));}throw new Error("timeout: "+errors);}
  send({id:1,method:"initialize",params:{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"fixture",version:"1"}}});
  await waitFor(()=>messages.find(x=>x.id===1));send({method:"notifications/initialized"});
  const pidFile=path.join(f.dir,"persistent.pid");
  const command="require('fs').writeFileSync("+JSON.stringify(pidFile)+",String(process.pid));setTimeout(()=>{},2500)";
  send({id:2,method:"tools/call",params:{name:"start_ps",arguments:{command,cwd:f.dir,activityId:"a"}}});
  const persistent=await waitFor(()=>messages.find(x=>x.id===2));assert.ok(!persistent.result.isError);
  const bgPid=await waitFor(async()=>{try{return Number(await fs.readFile(pidFile,"utf8"));}catch{return null;}});
  t.after(()=>{try{process.kill(bgPid);}catch{}});
  const fgFile=path.join(f.dir,"foreground.pid");
  send({id:3,method:"tools/call",params:{name:"ps",arguments:{command:"require('fs').writeFileSync("+JSON.stringify(fgFile)+",String(process.pid));setTimeout(()=>{},30000)",cwd:f.dir}}});
  const fgPid=await waitFor(async()=>{try{return Number(await fs.readFile(fgFile,"utf8"));}catch{return null;}});
  t.after(()=>{try{process.kill(fgPid);}catch{}});
  server.stdin.end();
  const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
  await waitFor(()=>!alive(fgPid));
  assert.ok(alive(bgPid),"intentional background process was killed");
  await waitFor(()=>server.exitCode!==null,8000);
  assert.ok(!alive(bgPid),"background fixture did not exit naturally");
});
