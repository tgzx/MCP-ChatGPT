import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {registerAllTools,compactAliases} from '../src/tools/index.mjs';
import {runProgram} from '../src/core/semantic.mjs';
const body=r=>JSON.parse(r.content[0].text);
async function fixture(t,{profile=undefined,stdio=false}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-consolidation-'));
 const documents=path.join(root,'Documents'),vault=path.join(documents,'AI_Memory_Vault');
 await fs.mkdir(path.join(vault,'90_SYSTEM'),{recursive:true});
 await fs.writeFile(path.join(vault,'90_SYSTEM','AI_PREINSTRUCTION.md'),'Instructions\nsecond line');
 await fs.writeFile(path.join(vault,'00_INDEX.md'),'Index root\n'+('a'.repeat(400)));
 const config={toolProfile:profile,semantic:{documentsPath:documents},logs:{root:path.join(root,'logs')}};
 const calls=[],client=new Client({name:'fixture',version:'1'});
 let server;
 if(stdio){
   const settings=path.join(root,'settings.json');await fs.writeFile(settings,JSON.stringify(config));
   await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/app.mjs')],cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:settings},stderr:'pipe'}));
 }else{
   server=new McpServer({name:'test',version:'1.6.0'});
   registerAllTools(server,{config,runProgram:async(command,args,options)=>{calls.push({command,args,options});return {exitCode:0,stdout:JSON.stringify({status:0,result:{records:[{Id:'fixture'}]}}),stderr:''}}});
   const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
 }
 t.after(async()=>{await client.close();await server?.close();await fs.rm(root,{recursive:true,force:true});});
 const raw=(name,args={})=>client.callTool({name,arguments:args});
 const call=async(name,args={})=>{const r=await raw(name,args),v=body(r);assert.equal(v.ok,true,JSON.stringify(v));return v.data;};
 const batch=async(name,args={})=>{const r=body(await raw('execute_batch',{operations:[{id:'alias',tool:name,arguments:args}]}));assert.equal(r.ok,true,JSON.stringify(r));return body(r.items[0].result).data;};
 return {root,vault,calls,raw,call,batch,list:()=>client.listTools(),p:n=>path.join(root,n)};
}
async function repo(f){
 const root=f.p('repo');await fs.mkdir(root);
 for(const args of [['init','--initial-branch=fixture'],['config','user.name','Fixture'],['config','user.email','fixture@example.invalid']])assert.equal((await runProgram('git',args,{cwd:root})).exitCode,0);
 await fs.writeFile(path.join(root,'package.json'),'{"name":"fixture"}');
 assert.equal((await runProgram('git',['add','.'],{cwd:root})).exitCode,0);
 assert.equal((await runProgram('git',['commit','-m','fixture'],{cwd:root})).exitCode,0);
 await fs.writeFile(path.join(root,'package.json'),'{"name":"changed"}');await fs.writeFile(path.join(root,'untracked'),'new');
 return root;
}
const create=(f,args={})=>f.call('vault_create_activity',{title:'Fixture',objective:'Parity',...args});
const stripTimes=s=>s.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g,'TIME');
test('single public STDIO catalog: 71 tools regardless of obsolete toolProfile settings',async t=>{
 const full=await fixture(t,{stdio:true}),compact=await fixture(t,{profile:'compact',stdio:true}),old=await fixture(t,{profile:'compatible',stdio:true}),invalid=await fixture(t,{profile:'obsolete',stdio:true});
 const a=(await full.list()).tools,b=(await compact.list()).tools;
 assert.equal(a.length,71);assert.deepEqual(b,a);assert.deepEqual((await old.list()).tools,a);assert.deepEqual((await invalid.list()).tools,a);
 for(const n of Object.keys(compactAliases))assert.ok(!a.some(x=>x.name===n));
 for(const n of Object.values(compactAliases))assert.ok(b.some(x=>x.name===n));
 const p=compact.p('fixture');await fs.writeFile(p,'x x');
 assert.equal((await compact.raw('file_replace_exact',{path:p,oldText:'x',newText:'a'})).isError,true);
 assert.equal((await compact.batch('file_replace_exact',{path:p,oldText:'x',newText:'b'})).path,p);
 assert.equal(await fs.readFile(p,'utf8'),'b x');
 assert.equal((await compact.call('file_apply_patch',{path:p,oldText:'x',newText:'c'})).path,p);
 assert.equal(await fs.readFile(p,'utf8'),'b c');
 t.diagnostic(JSON.stringify({catalogBytes:Buffer.byteLength(JSON.stringify(a)),count:a.length}));
});
test('Git modes preserve exact legacy contracts and project inspection uses explicit selection',async t=>{
 const f=await fixture(t),root=await repo(f);
 const legacy=await f.batch('project_current_branch',{path:root});
 assert.deepEqual(await f.call('project_git_status',{path:root,mode:'branch'}),legacy);
 assert.deepEqual(await f.call('project_git_status',{path:root,mode:'summary'}),await f.batch('project_safe_worktree_summary',{path:root}));
 const summary=await f.call('project_git_status',{path:root});
 const inspected=await f.call('project_detect',{path:root,inspect:'status'});assert.deepEqual(inspected.gitInspection,summary);
 const marker=f.p('node-only');await fs.mkdir(marker);await fs.writeFile(path.join(marker,'package.json'),'{}');
 assert.equal((await f.call('project_detect',{path:marker,inspect:'branch'})).gitInspection,null);
 assert.equal((await runProgram('git',['checkout','--detach'],{cwd:root})).exitCode,0);
 assert.equal((await f.call('project_git_status',{path:root,mode:'branch'})).detached,true);
 assert.deepEqual(await f.call('project_git_status',{path:root,mode:'branch'}),await f.batch('project_current_branch',{path:root}));
});
test('SF data/tooling API parity uses original separated argv, never runs real CLI',async t=>{
 const f=await fixture(t);
 const args={targetOrg:'fixture-org',query:"SELECT Id FROM Account WHERE Name = 'x; $(echo never)'"};
 const a=await f.call('sf_query',args);const argv=f.calls.at(-1);
 assert.deepEqual(await f.call('sf_query',{...args,api:'data'}),a);assert.deepEqual(f.calls.at(-1),argv);
 const b=await f.batch('sf_query_tooling',args),tooling=f.calls.at(-1);
 assert.deepEqual(await f.call('sf_query',{...args,api:'tooling'}),b);assert.deepEqual(f.calls.at(-1),tooling);
 assert.ok(tooling.args.includes('--use-tooling-api'));assert.ok(!argv.args.includes('--use-tooling-api'));assert.ok(tooling.args.includes(args.query));
 const n=f.calls.length;assert.equal((await f.raw('sf_query',{...args,targetOrg:'--bad',api:'tooling'})).isError,true);assert.equal(f.calls.length,n);
});
test('vault bootstrap and create/subactivity retain legacy results and bounded selective index',async t=>{
 const f=await fixture(t),legacy=await f.call('vault_read_preinstruction');
 const actual=await f.call('vault_read_preinstruction',{includeIndex:true,indexMaxChars:100});
 const {index,...rest}=actual;assert.deepEqual(rest,legacy);assert.equal(index.content.length,100);assert.equal(index.truncated,true);
 const a=await create(f),old=await f.batch('vault_create_subactivity',{parentActivityId:a.activityId,title:'Child A',objective:'Parity'}),next=await create(f,{parentActivityId:a.activityId,title:'Child B',template:'full'});
 assert.equal(old.parentActivityId,a.activityId);assert.equal(next.parentActivityId,a.activityId);
 assert.ok(next.files.includes('06_VALIDACOES.md'));const parent=JSON.parse(await fs.readFile(path.join(a.path,'activity.json'),'utf8'));assert.deepEqual(parent.subactivities,[old.activityId,next.activityId]);
});
test('typed activity records have matching formatting and destinations, ordered checkpoint, explicit mixed input error',async t=>{
 const f=await fixture(t),a=await create(f),b=await create(f);
 const records=['progress','discovery','decision'].map(type=>({type,text:'Text '+type}));
 for(const r of records)await f.batch('vault_append_'+r.type,{activityId:a.activityId,text:r.text});
 const checkpoint=await f.call('vault_append_record',{activityId:b.activityId,records});
 assert.equal(checkpoint.complete,true);assert.deepEqual(checkpoint.results.map(x=>x.status),['success','success','success']);
 for(const file of ['02_ANDAMENTO.md','03_DECISOES_E_DESCOBERTAS.md']){
   const x=stripTimes(await fs.readFile(path.join(a.path,file),'utf8')),y=stripTimes(await fs.readFile(path.join(b.path,file),'utf8'));assert.equal(y,x);
 }
 assert.equal((await f.raw('vault_append_record',{activityId:b.activityId,type:'progress',text:'bad',records})).isError,true);
 const before=await fs.readFile(path.join(b.path,'02_ANDAMENTO.md'),'utf8');
 assert.equal((await f.raw('vault_append_record',{activityId:b.activityId,records:[records[0],{type:'wrong',text:'bad'}]})).isError,true);
 assert.equal(await fs.readFile(path.join(b.path,'02_ANDAMENTO.md'),'utf8'),before);
});
test('typed evidence preserves all four legacy formatting/summary contracts and validation',async t=>{
 const f=await fixture(t),a=await create(f),b=await create(f),p=f.p('file');await fs.writeFile(p,'fixture');
 const records=[
 ['evidence_create_note',{type:'note',title:'Note',text:'body'}],
 ['evidence_attach_file_reference',{type:'file',path:p,reason:'ref'}],
 ['evidence_capture_command_result',{type:'command',title:'CLI',commandSummary:'not executed',exitCode:7}],
 ['evidence_summarize_test_run',{type:'tests',title:'Tests',tests:[{name:'case',status:'passed'}]}]];
 for(const [name,record] of records){
   const {type,...args}=record,legacy=await f.batch(name,{activityId:a.activityId,...args});
   const modern=await f.call('evidence_record',{record:{activityId:b.activityId,...record}});
   assert.deepEqual(modern.summary,legacy.summary);
 }
 const file='05_EVIDENCIAS.md',x=stripTimes(await fs.readFile(path.join(a.path,file),'utf8')),y=stripTimes(await fs.readFile(path.join(b.path,file),'utf8'));assert.equal(x,y);
 assert.equal(f.calls.length,0);
 for(const record of [{type:'note',title:'Missing text'},{type:'file',path:f.p('absent'),reason:'absent'},{type:'tests',title:'invalid',tests:[]}]){
   assert.equal((await f.raw('evidence_record',{record:{activityId:b.activityId,...record}})).isError,true);
 }
 assert.equal(stripTimes(await fs.readFile(path.join(b.path,file),'utf8')),y);
});
test('all twelve aliases callable inside compact batch with original arguments',async t=>{
 const f=await fixture(t,{profile:'compact'}),a=await create(f),root=await repo(f),p=f.p('text');await fs.writeFile(p,'A A');
 const cases={
 file_replace_exact:{path:p,oldText:'A',newText:'B'},
 project_current_branch:{path:root},project_safe_worktree_summary:{path:root},
 vault_append_progress:{activityId:a.activityId,text:'progress'},vault_append_discovery:{activityId:a.activityId,text:'discovery'},vault_append_decision:{activityId:a.activityId,text:'decision'},
 vault_create_subactivity:{parentActivityId:a.activityId,title:'Child',objective:'test'},
 sf_query_tooling:{targetOrg:'fixture',query:'SELECT Id FROM Account'},
 evidence_create_note:{activityId:a.activityId,title:'Note',text:'evidence'},
 evidence_attach_file_reference:{activityId:a.activityId,path:p,reason:'reference'},
 evidence_capture_command_result:{activityId:a.activityId,title:'Command',commandSummary:'fake',exitCode:0},
 evidence_summarize_test_run:{activityId:a.activityId,title:'Tests',tests:[{name:'t',status:'passed'}]}
 };
 assert.deepEqual(Object.keys(cases).sort(),Object.keys(compactAliases).sort());
 for(const [name,args] of Object.entries(cases))assert.ok(await f.batch(name,args));
});

test('checkpoint reports partial effects explicitly when a destination fails',async t=>{
 const f=await fixture(t),a=await create(f);
 const decisions=path.join(a.path,'03_DECISOES_E_DESCOBERTAS.md');await fs.unlink(decisions);await fs.mkdir(decisions);
 const r=body(await f.raw('vault_append_record',{activityId:a.activityId,records:[{type:'progress',text:'completed'},{type:'decision',text:'blocked'},{type:'progress',text:'must not run'}]}));
 assert.equal(r.ok,false);assert.equal(r.data.failedIndex,1);assert.equal(r.data.failedStatus,'unknown');assert.equal(r.data.notExecuted,1);assert.equal(r.data.results[0].status,'success');
 const progress=await fs.readFile(path.join(a.path,'02_ANDAMENTO.md'),'utf8');assert.match(progress,/completed/);assert.doesNotMatch(progress,/must not run/);
});
test('guarded checkpoint of explicit notebook files through execute_batch preserves revisions and recovered partial results',async t=>{
 const f=await fixture(t),a=await create(f),summary=path.join(a.path,'00_CONTROLE_ATIVIDADE.md'),plan=path.join(a.path,'01_PLANO.md');
 const revision=async targetPath=>JSON.parse((await f.raw('read_file',{targetPath,startOffset:0})).content[1].text).revision;
 const beforeSummary=await revision(summary),beforePlan=await revision(plan);
 await fs.appendFile(plan,'external change');
 const r=body(await f.raw('execute_batch',{operations:[
 {id:'summary',tool:'write_file',arguments:{targetPath:summary,mode:'replace',expectedRevision:beforeSummary,content:'# updated summary\n'}},
 {id:'plan',tool:'write_file',arguments:{targetPath:plan,mode:'replace',expectedRevision:beforePlan,content:'must not overwrite'}},
 {id:'later',tool:'vault_append_record',arguments:{activityId:a.activityId,type:'progress',text:'must not execute'},dependsOn:['plan']}
 ]}));
 assert.deepEqual(r.items.map(x=>x.status),['success','failed','not_executed']);
 assert.equal(await fs.readFile(summary,'utf8'),'# updated summary\n');assert.match(await fs.readFile(plan,'utf8'),/external change$/);
 const status=body(await f.raw('execute_batch',{mode:'status',batchId:r.batchId}));assert.deepEqual(status.items.map(x=>x.status),['success','failed','not_executed']);
 const result=body(await f.raw('execute_batch',{mode:'read_result',batchId:r.batchId,itemId:'summary',contentIndex:0}));assert.equal(JSON.parse(result.text).revision,await revision(summary));
});