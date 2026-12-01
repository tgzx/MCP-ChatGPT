import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {registerAllTools} from '../src/tools/index.mjs';
import {publishChecked,withFileLock,revisionOf} from '../src/core/fileCoordinator.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const body=r=>JSON.parse(r.content[0].text);
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-patch-'));
 const server=new McpServer({name:'patch-test',version:'1.6.0'}),client=new Client({name:'patch-client',version:'1.0.0'});
 registerAllTools(server,{config:{logs:{root:path.join(dir,'logs')},semantic:{documentsPath:dir}}});
 const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
 t.after(async()=>{await client.close();await server.close();await fs.rm(dir,{recursive:true,force:true})});
 const raw=(name,args)=>client.callTool({name,arguments:args});
 return {dir,p:n=>path.join(dir,n),raw,patch:async args=>body(await raw('file_apply_patch',args))};
}
test('multi-patch is ordered, atomic per file and preserves UTF-16LE BOM, CRLF and Unicode',async t=>{
 const f=await fixture(t),p=f.p('file');const original=Buffer.concat([Buffer.from([255,254]),Buffer.from('a\r\nb\r\nc\r\n','utf16le')]);await fs.writeFile(p,original);
 const result=await f.patch({path:p,expectedRevision:hash(original),patches:[{oldText:'a\r\n',newText:'ação 😀\r\nnew\r\n'},{oldText:'new\r\n',newText:'updated\r\n'},{oldText:'c\r\n',newText:''}],backup:true});
 assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.data.patchCount,3);assert.equal(result.data.patches.length,3);
 const expected=Buffer.concat([Buffer.from([255,254]),Buffer.from('ação 😀\r\nupdated\r\nb\r\n','utf16le')]);assert.deepEqual(await fs.readFile(p),expected);assert.equal(result.data.revision,hash(expected));assert.deepEqual(await fs.readFile(result.data.backupPath),original);
});
test('multi-patch requires revision; invalid middle, ambiguous match and stale revision leave file unchanged',async t=>{
 const f=await fixture(t),p=f.p('file'),original=Buffer.from('A A B C');await fs.writeFile(p,original);
 for(const args of [{patches:[{oldText:'B',newText:'X'}]},{expectedRevision:hash(original),patches:[{oldText:'B',newText:'X'},{oldText:'absent',newText:'Y'}]},{expectedRevision:hash(original),patches:[{oldText:'A',newText:'X'}]},{expectedRevision:'0'.repeat(64),patches:[{oldText:'B',newText:'X'}]}]){
   const r=await f.patch({path:p,...args});assert.equal(r.ok,false,JSON.stringify(r));assert.deepEqual(await fs.readFile(p),original);
 }
 const r=await f.patch({path:p,expectedRevision:hash(original),patches:[{oldText:'A',newText:'X',occurrence:2}]});assert.equal(r.ok,true);assert.equal(await fs.readFile(p,'utf8'),'A X B C');
});
test('two coordinated operations using one revision: only one can replace the file',async t=>{
 const f=await fixture(t),p=f.p('file'),original=Buffer.from('A B');await fs.writeFile(p,original);
 const revision=hash(original),r=await Promise.all([f.patch({path:p,expectedRevision:revision,patches:[{oldText:'A',newText:'X'}]}),f.patch({path:p,expectedRevision:revision,patches:[{oldText:'B',newText:'Y'}]})]);
 assert.equal(r.filter(x=>x.ok).length,1);assert.equal(r.filter(x=>x.reason==='revision_conflict').length,1);assert.ok(['X B','A Y'].includes(await fs.readFile(p,'utf8')));
});
test('guarded writes preserve encoding and refuse stale revisions; exclusive creates never overwrite',async t=>{
 const f=await fixture(t),p=f.p('file'),original=Buffer.concat([Buffer.from([239,187,191]),Buffer.from('old\r\n')]);await fs.writeFile(p,original);
 const result=await f.raw('write_file',{targetPath:p,mode:'replace',expectedRevision:hash(original),content:'new 😀\r\n'});assert.ok(!result.isError,JSON.stringify(result));
 assert.deepEqual(await fs.readFile(p),Buffer.concat([Buffer.from([239,187,191]),Buffer.from('new 😀\r\n')]));
 assert.equal((await f.raw('write_file',{targetPath:p,mode:'replace',expectedRevision:hash(original),content:'lost'})).isError,true);
 const newPath=f.p('nested/new'),writes=await Promise.all([f.raw('write_file',{targetPath:newPath,mode:'create',content:'one'}),f.raw('write_file',{targetPath:newPath,mode:'create',content:'two'})]);
 assert.equal(writes.filter(r=>!r.isError).length,1);assert.equal(writes.filter(r=>r.isError).length,1);assert.ok(['one','two'].includes(await fs.readFile(newPath,'utf8')));
});
test('case aliases and junctions share file locks; hardlink replacements are explicitly rejected',async t=>{
 const f=await fixture(t),dir=f.p('real'),alias=f.p('alias');await fs.mkdir(dir);await fs.symlink(dir,alias,process.platform==='win32'?'junction':'dir');
 const p=path.join(dir,'file.txt'),q=path.join(alias,'file.txt'),b=Buffer.from('A B');await fs.writeFile(p,b);
 const r=await Promise.all([f.patch({path:p,expectedRevision:hash(b),patches:[{oldText:'A',newText:'X'}]}),f.patch({path:q,expectedRevision:hash(b),patches:[{oldText:'B',newText:'Y'}]})]);
 assert.equal(r.filter(x=>x.ok).length,1);assert.equal(r.filter(x=>x.reason==='revision_conflict').length,1);
 const hard=f.p('hard.txt');await fs.link(p,hard);const current=await fs.readFile(p);
 const conflict=await f.patch({path:hard,expectedRevision:hash(current),patches:[{oldText:' ',newText:'_'}]});assert.equal(conflict.reason,'hardlink_conflict');assert.deepEqual(await fs.readFile(p),current);assert.deepEqual(await fs.readFile(hard),current);
});
test('100 coordinated reads/writes preserve complete bytes and avoid sharing conflicts',async t=>{
 const f=await fixture(t),p=f.p('file'),A='a'.repeat(262144),B='b'.repeat(262144);await fs.writeFile(p,A);
 let stop=false,readCount=0;const reader=(async()=>{while(!stop){const r=await f.raw('read_file',{targetPath:p,maxChars:500000});assert.ok(!r.isError,JSON.stringify(r));assert.ok(r.content[0].text===A||r.content[0].text===B);readCount++}})();
 try{let rev=revisionOf(Buffer.from(A));for(let i=0;i<100;i++){const r=await f.raw('write_file',{targetPath:p,mode:'replace',expectedRevision:rev,content:i%2?A:B});assert.ok(!r.isError,JSON.stringify(r));rev=body(r).revision}}finally{stop=true;await reader}
 assert.ok(readCount>0);assert.equal((await fs.readdir(f.dir)).filter(n=>n.endsWith('.tmp')).length,0);
});
test('staging before final validation detects external changes and preserves new external bytes',async t=>{
 const f=await fixture(t),p=f.p('file');await fs.writeFile(p,'old');
 await assert.rejects(()=>withFileLock(p,()=>publishChecked(p,Buffer.from('planned'),async()=>{await fs.writeFile(p,'external');if((await fs.readFile(p,'utf8'))!=='old')throw Error('external_change')})),/external_change/);
 assert.equal(await fs.readFile(p,'utf8'),'external');assert.equal((await fs.readdir(f.dir)).filter(n=>n.endsWith('.tmp')).length,0);
});
test('legacy first exact match and overwrite contracts are retained',async t=>{
 const f=await fixture(t),p=f.p('file');let r=await f.raw('write_file',{targetPath:p,content:'a a'});assert.match(r.content[0].text,/Arquivo gravado/);
 r=await f.raw('file_apply_patch',{path:p,oldText:'a',newText:'b'});assert.equal(body(r).ok,true);assert.equal(await fs.readFile(p,'utf8'),'b a');
 r=await f.raw('file_apply_patch',{path:p,oldText:'a',newText:'c'});assert.equal(body(r).ok,true);assert.equal(await fs.readFile(p,'utf8'),'b c');
});
test('guarded UTF-8 replacement from legacy read does not duplicate BOM; double-BOM patch preserves literal BOM',async t=>{
 const f=await fixture(t),p=f.p('bom'),original=Buffer.concat([Buffer.from([239,187,191]),Buffer.from('A\r\n')]);await fs.writeFile(p,original);
 const read=await f.raw('read_file',{targetPath:p,startOffset:0});assert.equal(read.content[0].text.charCodeAt(0),0xfeff);
 const r=await f.raw('write_file',{targetPath:p,mode:'replace',expectedRevision:hash(original),content:read.content[0].text.replace('A','B')});assert.ok(!r.isError,JSON.stringify(r));
 assert.deepEqual(await fs.readFile(p),Buffer.concat([Buffer.from([239,187,191]),Buffer.from('B\r\n')]));
 const double=Buffer.concat([Buffer.from([239,187,191,239,187,191]),Buffer.from('C\r\n')]);await fs.writeFile(p,double);
 const m=await f.patch({path:p,expectedRevision:hash(double),patches:[{oldText:'C',newText:'D'}]});assert.equal(m.ok,true,JSON.stringify(m));
 assert.deepEqual(await fs.readFile(p),Buffer.concat([Buffer.from([239,187,191,239,187,191]),Buffer.from('D\r\n')]));
});
test('100 distributed edits on a large file retain exact bytes, and guarded UTF-16BE preserves BOM',async t=>{
 const f=await fixture(t),p=f.p('big');const lines=Array.from({length:50000},(_,i)=>'LINE_'+String(i).padStart(6,'0')+' '+('x'.repeat(60))+'\r\n');const before=Buffer.from(lines.join(''));await fs.writeFile(p,before);
 const edits=Array.from({length:100},(_,i)=>{const n=Math.floor(i*49999/99);return {oldText:lines[n],newText:'EDIT_'+i+' 😀\r\n',n}});
 const result=await f.patch({path:p,expectedRevision:hash(before),patches:edits.map(({n,...e})=>e)});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.data.patchCount,100);edits.forEach(e=>lines[e.n]=e.newText);assert.deepEqual(await fs.readFile(p),Buffer.from(lines.join('')));
 const original=Buffer.concat([Buffer.from([254,255]),Buffer.from('a\r\nb\r\n','utf16le').swap16()]);await fs.writeFile(p,original);
 const be=await f.patch({path:p,expectedRevision:hash(original),patches:[{oldText:'a',newText:'ação 😀'}]});assert.equal(be.ok,true,JSON.stringify(be));assert.deepEqual(await fs.readFile(p),Buffer.concat([Buffer.from([254,255]),Buffer.from('ação 😀\r\nb\r\n','utf16le').swap16()]));
});
