import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {withRuntimeMutex} from '../src/core/runtimeMutex.mjs';
import {instanceId} from '../src/core/executionOutput.mjs';
import {cleanupLogs} from '../src/core/logRetention.mjs';
const body=r=>JSON.parse(r.content[0].text);
const hash=b=>createHash('sha256').update(b).digest('hex');
const op=(id,tool,args,dependsOn=[])=>({id,tool,arguments:args,dependsOn});
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-f6-')),docs=path.join(root,'docs');
 await fs.mkdir(docs);
 const config={semantic:{documentsPath:docs},logs:{root:path.join(root,'logs')},shell:{command:process.execPath,args:['-e']}};
 const settings=path.join(root,'settings.json');await fs.writeFile(settings,JSON.stringify(config));const clients=[],transports=new Map();
 async function connect(){
  const c=new Client({name:'fixture',version:'1'});clients.push(c);
  const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('src/app.mjs')],cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:settings},stderr:'pipe'});transports.set(c,transport);await c.connect(transport);
  return c;
 }
 t.after(async()=>{await Promise.allSettled(clients.map(c=>c.close()));await fs.rm(root,{recursive:true,force:true});});
 const call=(c,name,args={})=>c.callTool({name,arguments:args});
 return {root,docs,config,settings,connect,call,transports,p:n=>path.join(root,n),journal:id=>path.join(config.logs.root,'batches',instanceId,id),batch:async(c,args)=>body(await call(c,'execute_batch',args))};
}
test('cross-runtime guarded revisions serialize competing writes and preserve refreshed edits', {skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),a=await f.connect(),b=await f.connect(),p=f.p('file');
 for(let i=0;i<20;i++){
  await fs.writeFile(p,'A B');
  const rev=hash('A B'),args={targetPath:p,mode:'replace',expectedRevision:rev};
  const results=await Promise.all([f.call(a,'write_file',{...args,content:'X B'}),f.call(b,'write_file',{...args,content:'A Y'})]);
  assert.equal(results.filter(x=>!x.isError).length,1);
  const current=await fs.readFile(p,'utf8');assert.ok(['X B','A Y'].includes(current));
  const r=await f.call(b,'write_file',{...args,expectedRevision:hash(current),content:'X Y'});assert.ok(!r.isError,JSON.stringify(r));
  assert.equal(await fs.readFile(p,'utf8'),'X Y');
 }
});
test('named pipe mutex is exclusive across processes and automatically releases after owner crash', {skip:process.platform!=='win32'},async t=>{
 const key='test:'+randomUUID();
 const code="import {withRuntimeMutex} from './src/core/runtimeMutex.mjs'; await withRuntimeMutex(process.argv[1],async()=>{console.log('held');await new Promise(r=>setTimeout(r,60000));});";
 const p=spawn(process.execPath,['--input-type=module','-e',code,key],{cwd:process.cwd(),windowsHide:true});
 t.after(()=>{if(p.exitCode===null&&!p.killed)p.kill()});
 await new Promise((resolve,reject)=>{p.stdout.once('data',d=>String(d).includes('held')?resolve():reject(Error(String(d))));p.once('error',reject);p.once('exit',code=>reject(Error('early exit '+code)));});
 await assert.rejects(withRuntimeMutex(key,async()=>assert.fail('acquired while owner alive'),{timeoutMs:100}),e=>e.reason==='file_busy');
 const exited=once(p,'exit');p.kill();await exited;
 assert.equal(await withRuntimeMutex(key,async()=>42),42);
});
test('batch notebook association persists across reconnect and release; no raw result in notebook reference',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('data');await fs.writeFile(p,'fixture-secret');
 const activity=body(await f.call(a,'vault_create_activity',{title:'Fixture',objective:'Test'})).data;
 const args={batchId:randomUUID(),activityId:activity.activityId,operations:[op('read','read_file',{targetPath:p})]};
 const r=await f.batch(a,args);assert.ok(r.ok);assert.equal(r.activityId,activity.activityId);
 const ref=JSON.parse(await fs.readFile(path.join(activity.path,'_mcp_logs','batches',instanceId,r.batchId+'.json'),'utf8'));
 assert.equal(ref.journalPath,f.journal(r.batchId));assert.equal(ref.activityId,activity.activityId);assert.ok(!JSON.stringify(ref).includes('fixture-secret'));
 await a.close();const b=await f.connect();
 assert.equal((await f.batch(b,{mode:'status',batchId:r.batchId})).activityId,activity.activityId);
 const recovered=await f.batch(b,{mode:'read_result',batchId:r.batchId,itemId:'read',contentIndex:0});assert.equal(recovered.text,'fixture-secret');
 assert.equal((await f.batch(b,args)).reason,'batch_exists');
 await fs.writeFile(path.join(f.journal(r.batchId),'.keep'),'preserve');
 assert.equal((await f.batch(b,{mode:'release_results',batchId:r.batchId,confirm:'RELEASE_BATCH_RESULTS'})).reason,'batch_pinned');
 await fs.unlink(path.join(f.journal(r.batchId),'.keep'));
 const status=await f.batch(b,{mode:'release_results',batchId:r.batchId,confirm:'RELEASE_BATCH_RESULTS'});assert.ok(status.released);
 assert.equal((await f.batch(b,args)).reason,'batch_exists');
 const tomb=await fs.readFile(path.join(f.journal(r.batchId),'released.json'),'utf8');assert.ok(!tomb.includes('fixture-secret'));
 await assert.rejects(fs.stat(path.join(f.journal(r.batchId),'item-0.json')));
 assert.equal(JSON.parse(await fs.readFile(path.join(activity.path,'_mcp_logs','batches',instanceId,r.batchId+'.json'),'utf8')).batchId,r.batchId);
});
test('invalid notebook or linked journal reference stops before side effects',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('absent');
 const input={batchId:randomUUID(),activityId:'not-found',operations:[op('create','write_file',{targetPath:p,content:'no'})]};
 assert.equal((await f.batch(a,input)).ok,false);await assert.rejects(fs.stat(p));
 const activity=body(await f.call(a,'vault_create_activity',{title:'Fixture',objective:'Test'})).data;
 const elsewhere=f.p('elsewhere');await fs.mkdir(elsewhere);
 await fs.symlink(elsewhere,path.join(activity.path,'_mcp_logs'),process.platform==='win32'?'junction':'dir');
 const result=await f.batch(a,{...input,batchId:randomUUID(),activityId:activity.activityId});assert.equal(result.ok,false);
 await assert.rejects(fs.stat(p));assert.deepEqual(await fs.readdir(elsewhere),[]);
});
test('manual retention inventory includes batch bytes but never erases unknown or complete journals by age',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('data');await fs.writeFile(p,'hello');
 const done=await f.batch(a,{operations:[op('read','read_file',{targetPath:p})]});
 const uncertain=randomUUID(),dir=f.journal(uncertain);await fs.mkdir(dir);
 await fs.writeFile(path.join(dir,'plan.json'),JSON.stringify({schema:1,instanceId,batchId:uncertain,items:[{id:'x',tool:'write_file'}]}));
 await fs.writeFile(path.join(dir,'started-0.json'),'{}');
 const r=await cleanupLogs(f.config,{apply:true,now:new Date('2099-01-01'),days:1});
 const completed=r.batchInventory.batches.find(x=>x.batchId===done.batchId),unknown=r.batchInventory.batches.find(x=>x.batchId===uncertain);
 assert.equal(completed.state,'complete');assert.equal(completed.releaseEligible,true);assert.ok(completed.rawBytes>0);
 assert.equal(unknown.state,'active_or_uncertain');assert.equal(unknown.releaseEligible,false);
 assert.ok(r.managedRawBytes>=completed.rawBytes);
 assert.equal((await f.batch(a,{mode:'status',batchId:done.batchId})).complete,true);
 assert.equal((await f.batch(a,{mode:'release_results',batchId:uncertain,confirm:'RELEASE_BATCH_RESULTS'})).reason,'batch_not_complete');
});
test('concurrent same UUID across real STDIO servers executes mutation at most once',async t=>{
 const f=await fixture(t),a=await f.connect(),b=await f.connect(),p=f.p('append');
 const input={batchId:randomUUID(),operations:[op('append','append_file',{targetPath:p,content:'once'})]};
 const results=await Promise.all([f.batch(a,input),f.batch(b,input)]);
 assert.equal(results.filter(r=>r.ok).length,1);assert.equal(results.filter(r=>r.reason==='batch_exists').length,1);
 assert.equal(await fs.readFile(p,'utf8'),'once');
 const saved=await f.batch(b,{mode:'status',batchId:input.batchId});assert.equal(saved.complete,true);
});
test('real server crash after one committed item preserves journal and blocks replay',async t=>{
 const f=await fixture(t),a=await f.connect(),b=await f.connect(),p=f.p('append'),later=f.p('later'),batchId=randomUUID();
 const input={batchId,operations:[op('append','append_file',{targetPath:p,content:'once'}),op('pause','ps',{command:'setTimeout(()=>{},2500)',cwd:f.root}),op('later','write_file',{targetPath:later,content:'must not execute'})]};
 const pending=f.batch(a,input).then(value=>({value}),error=>({error}));
 const marker=path.join(f.journal(batchId),'started-1.json');
 let seen=false;for(let i=0;i<200;i++){try{await fs.stat(marker);seen=true;break;}catch(e){if(e.code!=='ENOENT')throw e;}await new Promise(r=>setTimeout(r,20));}
 assert.ok(seen,'second item started');
 const pid=f.transports.get(a).pid;assert.ok(pid>0);process.kill(pid,'SIGKILL');
 const lost=await pending;assert.ok(lost.error,'transport disconnected before response');
 const status=await f.batch(b,{mode:'status',batchId});
 assert.equal(status.complete,false);assert.deepEqual(status.items.map(x=>x.status),['success','unknown','not_executed']);
 const recovered=await f.batch(b,{mode:'read_result',batchId,itemId:'append',contentIndex:0});assert.ok(recovered.ok);assert.match(recovered.text,/adicionado/i);
 assert.equal((await f.batch(b,input)).reason,'batch_exists');assert.equal(await fs.readFile(p,'utf8'),'once');await assert.rejects(fs.stat(later));
 assert.equal((await f.batch(b,{mode:'release_results',batchId,confirm:'RELEASE_BATCH_RESULTS'})).reason,'batch_not_complete');
});
test('200-item batch retains all result entries and paginates deferred content',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('data'),value='x'.repeat(1000)+'😀';await fs.writeFile(p,value);
 const r=await f.batch(a,{maxChars:1000,operations:Array.from({length:200},(_,i)=>op('read'+i,'read_file',{targetPath:p}))});
 assert.ok(r.ok);assert.equal(r.items.length,200);assert.ok(r.items.every(x=>x.status==='success'&&x.resultDeferred));
 const status=await f.batch(a,{mode:'status',batchId:r.batchId});assert.equal(status.items.length,200);assert.ok(status.complete);
 const p1=await f.batch(a,{mode:'read_result',batchId:r.batchId,itemId:'read199',contentIndex:0,maxChars:1000});
 const p2=await f.batch(a,{mode:'read_result',batchId:r.batchId,itemId:'read199',contentIndex:0,maxChars:1000,startOffset:p1.nextOffset});
 assert.equal(p1.text+p2.text,value);
});
test('missing journal entry after completion is uncertain and cannot be released',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('data');await fs.writeFile(p,'fixture');
 const r=await f.batch(a,{operations:[op('r','read_file',{targetPath:p})]});
 await fs.unlink(path.join(f.journal(r.batchId),'item-0.json'));
 const status=await f.batch(a,{mode:'status',batchId:r.batchId});assert.equal(status.complete,false);assert.equal(status.items[0].status,'unknown');
 assert.equal((await f.batch(a,{mode:'release_results',batchId:r.batchId,confirm:'RELEASE_BATCH_RESULTS'})).reason,'batch_not_complete');
});

test('two MCP runtimes preserve all notebook records and both child links', {skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),a=await f.connect(),b=await f.connect();
 const parent=body(await f.call(a,'vault_create_activity',{title:'Fixture',objective:'Concurrent records'})).data;
 const jobs=Array.from({length:30},(_,i)=>f.call(i%2?a:b,'vault_append_record',{activityId:parent.activityId,type:'progress',text:'record-'+String(i).padStart(2,'0')+'-end'}));
 jobs.push(...[a,b].map((c,i)=>f.call(c,'vault_create_activity',{parentActivityId:parent.activityId,title:'Child '+i,objective:'Link'})));
 const responses=await Promise.all(jobs);assert.ok(responses.every(r=>!r.isError),JSON.stringify(responses.filter(r=>r.isError)));
 const progress=await fs.readFile(path.join(parent.path,'02_ANDAMENTO.md'),'utf8');
 for(let i=0;i<30;i++){const value='record-'+String(i).padStart(2,'0')+'-end';assert.equal(progress.split(value).length,2);}
 const metadata=JSON.parse(await fs.readFile(path.join(parent.path,'activity.json'),'utf8'));
 assert.deepEqual(metadata.subactivities.sort(),responses.slice(-2).map(r=>body(r).data.activityId).sort());
});

test('cancelled request stops scheduling subsequent mutations, without claiming rollback',async t=>{
 const f=await fixture(t),a=await f.connect(),b=await f.connect(),p=f.p('later'),batchId=randomUUID(),controller=new AbortController();
 const input={batchId,operations:[op('pause','ps',{command:'setTimeout(()=>{},600)',cwd:f.root}),op('later','write_file',{targetPath:p,content:'must not execute'})]};
 const pending=a.callTool({name:'execute_batch',arguments:input},undefined,{signal:controller.signal}).then(value=>({value}),error=>({error}));
 let seen=false;for(let i=0;i<100;i++){try{await fs.stat(path.join(f.journal(batchId),'started-0.json'));seen=true;break;}catch(e){if(e.code!=='ENOENT')throw e;}await new Promise(r=>setTimeout(r,10));}
 assert.ok(seen);controller.abort();assert.ok((await pending).error);
 let status;for(let i=0;i<100;i++){status=await f.batch(b,{mode:'status',batchId});if(status.complete)break;await new Promise(r=>setTimeout(r,30));}
 assert.ok(status.complete,JSON.stringify(status));assert.deepEqual(status.items.map(x=>x.status),['success','not_executed']);assert.equal(status.stopReason,'cancelled');await assert.rejects(fs.stat(p));
});
test('journal write failure after a mutation reports unknown and forbids replay',async t=>{
 const f=await fixture(t),a=await f.connect(),p=f.p('mutation'),batchId=randomUUID(),blocked=path.join(f.journal(batchId),'item-0.json');
 // Fixture injects a directory at the publication target after the side effect.
 const command='const fs=require("fs");fs.writeFileSync('+JSON.stringify(p)+',"once");fs.mkdirSync('+JSON.stringify(blocked)+');';
 const input={batchId,operations:[op('mutate','ps',{command,cwd:f.root}),op('later','write_file',{targetPath:f.p('later'),content:'no'})]};
 const r=await f.batch(a,input);assert.equal(r.reason,'batch_storage_failed');assert.equal(r.status,'unknown');assert.equal(await fs.readFile(p,'utf8'),'once');
 await assert.rejects(fs.stat(f.p('later')));assert.equal((await f.batch(a,input)).reason,'batch_exists');
 // Restore the fixture directory so status can report the missing record.
 await fs.rmdir(blocked);
 const status=await f.batch(a,{mode:'status',batchId});assert.equal(status.complete,false);assert.equal(status.items[0].status,'unknown');
});
