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
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-search-')), root=path.join(dir,'data');
 await fs.mkdir(root);
 const server=new McpServer({name:'search-fixture',version:'1.6.0'}),client=new Client({name:'fixture',version:'1.0.0'});
 registerAllTools(server,{config:{logs:{root:path.join(dir,'logs')},search:{skipDirs:['node_modules','.git','generated']}}});
 const[a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
 t.after(async()=>{await client.close();await server.close();await fs.rm(dir,{recursive:true,force:true})});
 return {root,p:n=>path.join(root,n),call:async args=>JSON.parse((await client.callTool({name:'file_search',arguments:{root,...args}})).content[0].text)};
}
const query=(id,q,extra={})=>({id,query:q,field:'content',...extra});
test('grouped queries read each file once, preserve context, exact file revision and unicode',async t=>{
 const f=await fixture(t),a=Buffer.concat([Buffer.from([255,254]),Buffer.from('before\r\nAÇÃO 😀\r\nfoo\r\nação\r\nafter','utf16le')]);
 await fs.writeFile(f.p('b.txt'),a);await fs.writeFile(f.p('a.txt'),'foo\nAÇÃO\nfoo');
 const r=await f.call({queries:[query('ac','ação'),query('foo','foo'),query('case','AÇÃO',{caseSensitive:true}),query('name','b.txt',{field:'name'})],contextLines:1});
 assert.equal(r.ok,true,JSON.stringify(r));const d=r.data;assert.equal(d.filesRead,2);assert.equal(d.results[0].totalMatches,3);assert.equal(d.results[1].totalMatches,3);assert.equal(d.results[2].totalMatches,2);
 assert.deepEqual(d.results[0].matches.map(x=>[path.basename(x.path),x.line]),[['a.txt',2],['b.txt',2],['b.txt',4]]);
 const m=d.results[0].matches[1];assert.equal(m.revision,hash(a));assert.equal(m.excerpt,'AÇÃO 😀');assert.deepEqual(m.context.map(x=>x.text),['before','AÇÃO 😀','foo']);assert.equal(d.results[3].matches[0].by,'name');
});
test('grouped pagination does not skip matching lines and each call reads current data',async t=>{
 const f=await fixture(t),p=f.p('a');await fs.writeFile(p,'x\nx\nx\nx\nx\n');
 let offset=0,lines=[];
 do{const r=await f.call({root:p,queries:[query('x','x',{offset})],top:2});assert.ok(r.ok);const q=r.data.results[0];lines.push(...q.matches.map(x=>x.line));offset=q.nextOffset;}while(offset!==null);
 assert.deepEqual(lines,[1,2,3,4,5]);
 const first=(await f.call({queries:[query('x','x')]})).data.results[0].matches[0];
 await fs.writeFile(p,'y\ny\n');
 const second=await f.call({queries:[query('x','x'),query('y','y')]});assert.equal(second.data.results[0].totalMatches,0);assert.equal(second.data.results[1].totalMatches,2);assert.notEqual(second.data.results[1].matches[0].revision,first.revision);
});
test('legacy search retains first content match and name priority; invalid mixed input is explicit',async t=>{
 const f=await fixture(t);await fs.writeFile(f.p('x.txt'),'x\nx');await fs.writeFile(f.p('a.md'),'x\nx');
 const r=await f.call({query:'x',includeContent:true});assert.equal(r.ok,true);assert.equal(r.data.matches.length,2);assert.equal(r.data.matches.find(x=>x.path===f.p('x.txt')).by,'name');assert.equal(r.data.matches.find(x=>x.path===f.p('a.md')).line,1);
 assert.equal((await f.call({query:'x',queries:[query('a','x')]})).reason,'invalid_search');
 assert.equal((await f.call({queries:[query('a','x'),query('a','y')]})).reason,'duplicate_query_id');
});
test('search exposes skipped files, decode warnings, excerpt and aggregate budget continuation',async t=>{
 const f=await fixture(t);await fs.mkdir(f.p('node_modules'));await fs.writeFile(f.p('node_modules/x'),'target');await fs.writeFile(f.p('binary'),Buffer.from([0,255]));await fs.writeFile(f.p('large'),'a'.repeat(5000));await fs.writeFile(f.p('text'),('target '+('x'.repeat(400))+'\n').repeat(5));
 const r=await f.call({queries:[query('q','target')],maxBytes:4096,top:20,contextLines:1,maxExcerptChars:300,maxResultChars:1000});
 assert.ok(r.ok);assert.ok(r.data.skipped.some(p=>p.endsWith('large')));assert.ok(r.data.skipped.some(p=>p.endsWith('node_modules')));assert.ok(r.data.warnings.some(w=>w.path.endsWith('binary')));const q=r.data.results[0];assert.equal(q.totalMatches,5);assert.equal(q.budgetLimited,true);assert.equal(q.nextOffset,q.matches.length);assert.ok(q.nextMatchRequiredChars>0);assert.ok(q.matches.every(x=>x.excerptTruncated));
 const next=await f.call({queries:[query('q','target',{offset:q.nextOffset})],maxBytes:4096,top:20,contextLines:0,maxExcerptChars:100,maxResultChars:500000});assert.deepEqual(next.data.results[0].matches.map(x=>x.line),Array.from({length:5-q.nextOffset},(_,i)=>i+1+q.nextOffset));
});
test('name-only mode does not read content and explicit file root works',async t=>{
 const f=await fixture(t);await fs.writeFile(f.p('abc.txt'),'content');const r=await f.call({root:f.p('abc.txt'),queries:[query('n','abc',{field:'name'})]});assert.equal(r.ok,true);assert.equal(r.data.filesRead,0);assert.equal(r.data.results[0].totalMatches,1);
});