import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {compactAliases} from '../src/tools/index.mjs';

const baseline=JSON.parse(await fs.readFile(new URL('./fixtures/f7-catalog-baseline.json',import.meta.url),'utf8'));
function normalize(v){
 if(Array.isArray(v))return v.map(normalize);
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().filter(k=>!(k==='description'&&typeof v[k]==='string')).map(k=>[k,normalize(v[k])]));
 return v;
}
const cwdKey=n=>['ps','start_ps','sf_deploy_metadata','sf_validate_deploy','sf_retrieve_metadata','sf_run_apex_anonymous','sf_omnistudio_export_datapack'].includes(n)?'cwd':n==='list_directory'?'targetPath':null;
function structuralHash(t){
 const schema=structuredClone(t.inputSchema);
 // F8 is the only approved structural addition; preserve original F6 hashes.
 if(t.name==='read_file'){
  const format=schema.properties.returnFormat;
  assert.deepEqual(format.enum,['text','json']);
  assert.equal(format.type,'string');
  assert.equal(format.default,undefined);
  assert.match(format.description,/text padrão legado/);
  assert.ok(!(schema.required||[]).includes('returnFormat'));
  delete schema.properties.returnFormat;
 }
 const key=cwdKey(t.name);
 if(key){assert.equal(schema.properties[key].default,process.cwd(),t.name);schema.properties[key].default='__PROCESS_CWD__';}
 return createHash('sha256').update(JSON.stringify(normalize(schema))).digest('hex');
}
async function fixture(t,profile){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-f7-'));
 const docs=path.join(root,'Documents');
 await fs.mkdir(path.join(docs,'AI_Memory_Vault','90_SYSTEM'),{recursive:true});
 await fs.writeFile(path.join(docs,'AI_Memory_Vault','90_SYSTEM','AI_PREINSTRUCTION.md'),'Fixture instructions\n');
 await fs.writeFile(path.join(docs,'AI_Memory_Vault','00_INDEX.md'),'Fixture index\n');
 const config=path.join(root,'settings.json');
 await fs.writeFile(config,JSON.stringify({toolProfile:profile,semantic:{documentsPath:docs},logs:{root:path.join(root,'logs')}}));
 const c=new Client({name:'f7-regression',version:'1'});
 await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/app.mjs')],cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:config},stderr:'pipe'}));
 t.after(async()=>{await c.close();await fs.rm(root,{recursive:true,force:true});});
 return {root,c,call:(name,args={})=>c.callTool({name,arguments:args}),tools:async()=>(await c.listTools()).tools};
}
const body=r=>JSON.parse(r.content[0].text);
test('F7 actual STDIO catalog retains every structural schema, profile and context budget',async t=>{
 const f=await fixture(t),tools=await f.tools();
 const old=baseline.profiles.compact;
 assert.deepEqual(tools.map(t=>t.name),old.names);
 for(const tool of tools){assert.equal(structuralHash(tool),old.hashes[tool.name],tool.name);assert.ok(tool.description.trim());}
 const normalized=structuredClone(tools);
 for(const t of normalized){const key=cwdKey(t.name);if(key)t.inputSchema.properties[key].default='__PROCESS_CWD__';}
 const bytes=Buffer.byteLength(JSON.stringify(normalized));
 t.diagnostic(JSON.stringify({count:tools.length,baselineBytes:old.normalizedBytes,bytes,deltaPercent:100*(bytes/old.normalizedBytes-1)}));
 assert.ok(bytes<=old.normalizedBytes*1.15,'catalog exceeds budget');
 for(const alias of Object.keys(compactAliases))assert.ok(!tools.some(x=>x.name===alias));
});
test('F7 tool selection and nested parameter descriptions are published',async t=>{
 const f=await fixture(t,'compact'),tools=await f.tools(),get=n=>tools.find(x=>x.name===n),p=n=>get(n).inputSchema.properties;
 assert.match(get('execute_batch').description,/argumentos já conhecidos/);
 assert.match(get('execute_batch').description,/QA intermediário/);
 assert.match(p('execute_batch').operations.items.properties.dependsOn.description,/não passam valores/);
 assert.match(p('execute_batch').operations.items.properties.tool.description,/sem prefixo/);
 assert.match(p('execute_batch').batchId.description,/UUID/);
 assert.match(p('execute_batch').confirm.description,/antirreplay/);
 assert.match(p('read_file').readMode.description,/reduz RAM/);
 assert.match(p('file_apply_patch').patches.items.properties.occurrence.description,/ambígua/);
 assert.match(p('file_search').queries.items.properties.offset.description,/nextOffset/);
 assert.match(p('project_detect').inspect.description,/Inspeção Git/);
 assert.match(p('vault_read_preinstruction').includeIndex.description,/00_INDEX/);
 assert.match(p('evidence_record').record.description,/note.*file.*command.*tests/);
 assert.equal(new Set(['sf_deploy_metadata','sf_validate_deploy','sf_retrieve_metadata'].map(n=>get(n).description)).size,3);
 assert.match(get('sf_validate_deploy').description,/dry-run/);
 assert.match(get('browser_run_actions').description,/checkpoint/i);
});
test('F7 documented grouped-read, multi-patch, recovery and bootstrap examples work',async t=>{
 const f=await fixture(t,'compact'),a=path.join(f.root,'a.txt'),b=path.join(f.root,'b.txt');
 await fs.writeFile(a,'alpha\nbeta\n');await fs.writeFile(b,'alpha\n');
 const result=body(await f.call('execute_batch',{operations:[{id:'a',tool:'read_file',arguments:{targetPath:a,startOffset:0}},{id:'b',tool:'read_file',arguments:{targetPath:b,startOffset:0}}]}));
 assert.equal(result.ok,true);assert.equal(result.items.length,2);
 const revision=JSON.parse(result.items[0].result.content[1].text).revision;
 const patch=body(await f.call('file_apply_patch',{path:a,expectedRevision:revision,patches:[{oldText:'alpha',newText:'one'},{oldText:'beta',newText:'two'}]}));
 assert.equal(patch.ok,true);assert.equal(await fs.readFile(a,'utf8'),'one\ntwo\n');
 const stale=await f.call('file_apply_patch',{path:a,expectedRevision:revision,patches:[{oldText:'one',newText:'bad'}]});
 assert.equal(stale.isError,true);assert.equal(await fs.readFile(a,'utf8'),'one\ntwo\n');
 const recovered=body(await f.call('execute_batch',{mode:'read_result',batchId:result.batchId,itemId:'b',contentIndex:0}));
 assert.equal(recovered.text,'alpha\n');
 const boot=body(await f.call('vault_read_preinstruction',{includeIndex:true}));
 assert.equal(boot.ok,true);assert.match(JSON.stringify(boot.data.index),/Fixture index/);
});