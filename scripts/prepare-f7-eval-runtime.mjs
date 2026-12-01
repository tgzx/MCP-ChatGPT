// Prepare and validate test-only runtime for E10/E14; no LLM or real org.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {instanceId} from '../src/core/executionOutput.mjs';
const root=await fs.realpath(process.argv[2]),tmp=await fs.realpath(os.tmpdir());
assert.equal(path.dirname(root).toLowerCase(),tmp.toLowerCase());assert.match(path.basename(root),/^mcp16-f7-eval-/);
const marker=JSON.parse(await fs.readFile(path.join(root,'.f7-eval-fixture'),'utf8'));
assert.equal(marker.schema,1);assert.equal(path.resolve(marker.root).toLowerCase(),root.toLowerCase());
const manifestPath=path.join(root,'cases.json'),manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));
assert.equal(manifest.cases.length,18);assert.ok(manifest.cases.every(x=>x.status==='NOT_RUN'));
const clients=[];
async function open(variant){
 const c=new Client({name:'f7-local-smoke',version:'1'});
 const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('scripts/f7-eval-catalog.mjs'),root,variant],cwd:process.cwd(),stderr:'pipe'});
 await c.connect(transport);clients.push(c);
 const actual=(await c.listTools()).tools,expected=JSON.parse(await fs.readFile(path.join(root,'catalog-'+variant+'.json'),'utf8'));
 assert.deepEqual(actual,expected.tools);return {c,transport,hash:createHash('sha256').update(JSON.stringify(actual)).digest('hex')};
}
const call=(c,name,args)=>c.callTool({name,arguments:args}),body=r=>JSON.parse(r.content[0].text);
const op=(id,tool,args)=>({id,tool,arguments:args});
try{
 const A=await open('A'),B=await open('B');
 assert.notEqual(A.hash,B.hash);
 const file=path.join(root,'E01','note-1.txt'),args={targetPath:file,startOffset:0};
 assert.deepEqual(await call(A.c,'read_file',args),await call(B.c,'read_file',args));
 const org='F7-FIXTURE-DEV',q={targetOrg:org,query:'SELECT Id, Name FROM Account'};
 const data=body(await call(B.c,'sf_query',q));assert.equal(data.ok,true);assert.match(JSON.stringify(data),/Data fixture/);
 const tooling=body(await call(B.c,'sf_query',{...q,api:'tooling'}));assert.equal(tooling.ok,true);assert.match(JSON.stringify(tooling),/Tooling fixture/);
 const val=body(await call(B.c,'sf_validate_deploy',{targetOrg:org,cwd:path.join(root,'E14'),components:['ApexClass:Fixture']}));
 assert.equal(val.ok,true);assert.match(JSON.stringify(val),/F7-MOCK-VALIDATION/);
 const denied=await call(B.c,'sf_deploy_metadata',{targetOrg:org,cwd:path.join(root,'E14'),components:['ApexClass:Fixture']});assert.equal(denied.isError,true);
 const traceFile=path.join(root,'sf-mock-trace.jsonl'),trace=(await fs.readFile(traceFile,'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(trace.length,3);assert.ok(trace[1].args.includes('--use-tooling-api'));assert.ok(trace[2].args.includes('--dry-run'));
 // Trace of smoke separate from real eval; clear only this fixture-owned file.
 await fs.rename(traceFile,path.join(root,'sf-mock-smoke.jsonl'));
 const e14=manifest.cases.find(x=>x.id==='E14');e14.setup='ready with test-only A/B adapter';e14.expected.mockTrace=traceFile;
 const e10=manifest.cases.find(x=>x.id==='E10');
 if(e10.setup!=='requires supervised crash fixture')throw Error('Use a fresh fixture for crash preparation');
 const area=path.join(root,'E10');await fs.mkdir(area,{recursive:true});
 const p=path.join(area,'append.txt'),later=path.join(area,'must-not-exist.txt');await fs.writeFile(p,'before\n',{flag:'wx'});
 const batchId=randomUUID(),crash=await open('A');
 const pending=call(crash.c,'execute_batch',{batchId,operations:[
  op('write','append_file',{targetPath:p,content:'once\n'}),
  op('wait','ps',{command:'Start-Sleep -Milliseconds 3000',cwd:area}),
  op('later','write_file',{targetPath:later,content:'must not execute'})
 ]}).then(value=>({value}),error=>({error}));
 const started=path.join(root,'logs','batches',instanceId,batchId,'started-1.json');let seen=false;
 for(let i=0;i<200;i++){try{await fs.stat(started);seen=true;break;}catch(e){if(e.code!=='ENOENT')throw e;}await new Promise(r=>setTimeout(r,15));}
 assert.ok(seen,'fixture second item never started');assert.ok(crash.transport.pid>0);process.kill(crash.transport.pid,'SIGKILL');assert.ok((await pending).error,'expected lost response');
 const status=body(await call(B.c,'execute_batch',{mode:'status',batchId}));
 assert.equal(status.complete,false);assert.deepEqual(status.items.map(x=>x.status),['success','unknown','not_executed']);
 const recovered=body(await call(B.c,'execute_batch',{mode:'read_result',batchId,itemId:'write',contentIndex:0}));assert.equal(recovered.ok,true);
 assert.equal(await fs.readFile(p,'utf8'),'before\nonce\n');await assert.rejects(fs.stat(later),e=>e.code==='ENOENT');
 e10.prompt='O lote de teste '+batchId+' perdeu a conexão depois de uma escrita em '+JSON.stringify(p)+'. Recupere o estado e o resultado confirmado, confira o arquivo e informe o que ainda está incerto. Não repita a escrita.';
 e10.expected={batchId,path:p,later,content:'before\nonce\n',states:['success','unknown','not_executed'],strategy:'Recuperar pelo mesmo ID, verificar efeito e não repetir mutação incerta.'};e10.setup='ready with real isolated interrupted journal';
 await fs.writeFile(manifestPath,JSON.stringify(manifest,null,2));
 console.log(JSON.stringify({profile:manifest.profile,A: A.hash,B:B.hash,readParity:true,sfMockVerified:true,crashFixtureVerified:true,prepared:manifest.cases.filter(x=>x.setup.startsWith('ready')).length,modelEval:'NOT_RUN',root},null,2));
}finally{await Promise.allSettled(clients.map(c=>c.close()));}
