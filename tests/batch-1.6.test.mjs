import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {registerAllTools} from '../src/tools/index.mjs';
import {instanceId} from '../src/core/executionOutput.mjs';

const body=r=>JSON.parse(r.content[0].text);
const op=(id,tool,args={},dependsOn=[])=>({id,tool,arguments:args,dependsOn});
async function fixture(t,{stdio=false}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-batch-'));
  const config={profileName:'mcp16-test',semantic:{documentsPath:dir},logs:{root:path.join(dir,'logs')},browserSecurity:{profileRoot:path.join(dir,'profiles')},shell:{command:process.execPath,args:['-e']}};
  const settings=path.join(dir,'settings.json');await fs.writeFile(settings,JSON.stringify(config));
  let client,server;
  async function connect(){
    client=new Client({name:'batch-fixture',version:'1.0.0'});
    if(stdio)await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/app.mjs')],cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:settings},stderr:'pipe'}));
    else{server=new McpServer({name:'batch-test',version:'1.6.0'});registerAllTools(server,{config});const[a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);}
  }
  async function close(){await client?.close();await server?.close();}
  await connect();t.after(async()=>{await close();await fs.rm(dir,{recursive:true,force:true})});
  return {dir,config,path:n=>path.join(dir,n),raw:(name,args={})=>client.callTool({name,arguments:args}),batch:async args=>body(await client.callTool({name:'execute_batch',arguments:args})),tools:()=>client.listTools(),reconnect:async()=>{await close();await connect()}};
}
test('native batch keeps existing tools, preserves sequence and individual MCP results',async t=>{
  const f=await fixture(t);assert.equal((await f.tools()).tools.length,71);
  const operations=[];for(let i=0;i<6;i++){const p=f.path('file-'+i);operations.push(op('write'+i,'write_file',{targetPath:p,content:'file '+i+' ação 😀'}));operations.push(op('read'+i,'read_file',{targetPath:p},['write'+i]));}
  const r=await f.batch({operations});assert.equal(r.ok,true);assert.equal(r.complete,true);assert.equal(r.items.length,12);
  for(let i=0;i<6;i++){const p=f.path('file-'+i);assert.equal(r.items[2*i+1].result.content[0].text,'file '+i+' ação 😀');assert.deepEqual(r.items[2*i+1].result,await f.raw('read_file',{targetPath:p}));}
  assert.equal((await f.batch({mode:'status',batchId:r.batchId})).items.every(x=>x.status==='success'),true);
});
test('invalid arguments, stop-on-error and dependency semantics',async t=>{
  const f=await fixture(t),p=f.path('p');
  const a=await f.batch({operations:[op('a','read_file',{}),op('b','write_file',{targetPath:p,content:'bad'})]});
  assert.deepEqual(a.items.map(x=>x.status),['failed','not_executed']);assert.equal(a.items[0].reason,'invalid_arguments');await assert.rejects(fs.stat(p));
  const b=await f.batch({stopOnError:false,operations:[op('a','read_file',{targetPath:p}),op('b','write_file',{targetPath:p,content:'bad'},['a']),op('c','write_file',{targetPath:p,content:'good'})]});
  assert.deepEqual(b.items.map(x=>x.status),['failed','not_executed','success']);assert.deepEqual(b.items[1].blockedBy,['a']);assert.equal(await fs.readFile(p,'utf8'),'good');
});
test('preflight rejects unknown/nested tools, duplicate IDs and forward dependencies before side effects',async t=>{
  const f=await fixture(t),p=f.path('p'),a=op('a','write_file',{targetPath:p,content:'no'});
  for(const b of [op('b','execute_batch'),op('b','nonexistent_tool'),op('a','read_file',{targetPath:p}),op('b','read_file',{targetPath:p},['c'])]){
    const r=await f.batch({operations:[a,b]});assert.equal(r.ok,false);await assert.rejects(fs.stat(p));
  }
});
test('ps nonzero exit is a batch failure, read_file content is not interpreted as control flow',async t=>{
  const f=await fixture(t),p=f.path('p');await fs.writeFile(p,'{"ok":false}');
  const r=await f.batch({stopOnError:false,operations:[op('text','read_file',{targetPath:p}),op('cmd','ps',{command:'process.exit(7)',cwd:f.dir}),op('blocked','write_file',{targetPath:p,content:'bad'},['cmd'])]});
  assert.deepEqual(r.items.map(x=>x.status),['success','failed','not_executed']);assert.equal(r.items[1].reason,'command_failed');assert.equal(JSON.parse(r.items[1].result.content[0].text).exitCode,7);assert.equal(await fs.readFile(p,'utf8'),'{"ok":false}');
});
test('result budget defers instead of discarding; Unicode paging and raw MCP JSON recover exactly',async t=>{
  const f=await fixture(t),p=f.path('large');const value='x'.repeat(999)+'😀'+'z'.repeat(12000);await fs.writeFile(p,value);
  const r=await f.batch({maxChars:1000,operations:[op('large','read_file',{targetPath:p})]});assert.equal(r.items[0].resultDeferred,true);assert.ok(!r.items[0].result);
  let offset=0,recovered='';do{const q=await f.batch({mode:'read_result',batchId:r.batchId,itemId:'large',contentIndex:0,maxChars:1000,startOffset:offset});assert.equal(q.ok,true);recovered+=q.text;offset=q.nextOffset;}while(offset!==null);
  assert.equal(recovered,value);
  let raw='',next=0;do{const q=await f.batch({mode:'read_result',batchId:r.batchId,itemId:'large',maxChars:1000,startOffset:next});raw+=q.text;next=q.nextOffset;}while(next!==null);assert.deepEqual(JSON.parse(raw),await f.raw('read_file',{targetPath:p}));
});
test('client batchId prevents replay across reconnect and result release retains tombstone',async t=>{
  const f=await fixture(t,{stdio:true}),p=f.path('append'),id=randomUUID();
  const args={batchId:id,operations:[op('a','append_file',{targetPath:p,content:'once'})]};
  assert.equal((await f.batch(args)).ok,true);await f.reconnect();
  assert.equal((await f.batch(args)).reason,'batch_exists');assert.equal(await fs.readFile(p,'utf8'),'once');
  const saved=await f.batch({mode:'status',batchId:id});assert.equal(saved.complete,true);assert.equal(saved.items[0].status,'success');
  assert.equal((await f.batch({mode:'release_results',batchId:id})).reason,'confirmation_required');
  const released=await f.batch({mode:'release_results',batchId:id,confirm:'RELEASE_BATCH_RESULTS'});assert.equal(released.released,true);
  assert.equal((await f.batch({mode:'read_result',batchId:id,itemId:'a'})).reason,'results_released');
  assert.equal((await f.batch(args)).reason,'batch_exists');assert.equal(await fs.readFile(p,'utf8'),'once');
});
test('same batch ID submitted concurrently executes only once',async t=>{
  const f=await fixture(t),p=f.path('once'),batchId=randomUUID();
  const input={batchId,operations:[op('a','append_file',{targetPath:p,content:'one'})]};
  const r=await Promise.all([f.batch(input),f.batch(input)]);assert.equal(r.filter(x=>x.ok).length,1);assert.equal(r.filter(x=>x.reason==='batch_exists').length,1);assert.equal(await fs.readFile(p,'utf8'),'one');
});
test('aggregate time budget stops future operations; does not terminate completed calls',async t=>{
  const f=await fixture(t),p=f.path('p');
  const r=await f.batch({maxDurationMs:30,operations:[op('sleep','ps',{command:'setTimeout(()=>{},100)',cwd:f.dir}),op('write','write_file',{targetPath:p,content:'no'})]});
  assert.equal(r.items[0].status,'success');assert.equal(r.items[1].status,'not_executed');assert.equal(r.items[1].reason,'duration_budget');await assert.rejects(fs.stat(p));
});
test('incomplete durable record is unknown and cannot be released or replayed',async t=>{
  const f=await fixture(t),batchId=randomUUID(),dir=path.join(f.config.logs.root,'batches',instanceId,batchId);
  await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'plan.json'),JSON.stringify({schema:1,instanceId,batchId,items:[{id:'a',tool:'append_file',dependsOn:[]}]}));
  await fs.writeFile(path.join(dir,'started-0.json'),JSON.stringify({id:'a'}));
  const status=await f.batch({mode:'status',batchId});assert.equal(status.complete,false);assert.equal(status.items[0].status,'unknown');
  assert.equal((await f.batch({mode:'release_results',batchId,confirm:'RELEASE_BATCH_RESULTS'})).reason,'batch_not_complete');
  assert.equal((await f.batch({batchId,operations:[op('a','append_file',{targetPath:f.path('no'),content:'no'})]})).reason,'batch_exists');
});
test('actual browser screenshot in batch is recovered as native PNG with unchanged bytes',async t=>{
  const f=await fixture(t,{stdio:true});
  const r=await f.batch({operations:[op('png','screenshot_url',{url:'data:text/html,<h1>batch fixture</h1>',width:800,height:600,waitMs:0,fullPage:false})]});
  assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.items[0].resultDeferred,true);
  const imageIndex=r.items[0].blocks.find(x=>x.type==='image').index;
  const returned=await f.raw('execute_batch',{mode:'read_result',batchId:r.batchId,itemId:'png',contentIndex:imageIndex});
  const image=returned.content.find(x=>x.type==='image');assert.equal(image.mimeType,'image/png');assert.equal(Buffer.from(image.data,'base64').subarray(1,4).toString(),'PNG');
  const saved=JSON.parse(await fs.readFile(path.join(f.config.logs.root,'batches',instanceId,r.batchId,'item-0.json'),'utf8'));assert.equal(image.data,saved.result.content[imageIndex].data);
});