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
import {streamReadFile} from '../src/core/streamReadFile.mjs';

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-stream-'));
 const server=new McpServer({name:'stream-test',version:'1.6.0'}),client=new Client({name:'fixture',version:'1'});
 registerAllTools(server,{config:{logs:{root:path.join(root,'logs')}}});
 const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
 t.after(async()=>{await client.close();await server.close();await fs.rm(root,{recursive:true,force:true});});
 const p=path.join(root,'data');
 return {p,raw:args=>client.callTool({name:'read_file',arguments:{targetPath:p,...args}})};
}
const version=b=>createHash('sha256').update(b).digest('hex');
async function parity(f,args){
 const a=await f.raw({...args,readMode:'full'}),b=await f.raw({...args,readMode:'stream'});
 assert.deepEqual(b,a,JSON.stringify(args));
 return a;
}
test('stream mode preserves full result and metadata across BOMs, Unicode, CRLF/LF and EOF',async t=>{
 const f=await fixture(t),text='ação 😀\r\nline two\n\n'+'x'.repeat(300)+'\r\nfinal 😀';
 const utf8=Buffer.from(text),le=Buffer.from(text,'utf16le');
 for(const data of [utf8,Buffer.concat([Buffer.from([239,187,191]),utf8]),Buffer.concat([Buffer.from([255,254]),le]),Buffer.concat([Buffer.from([254,255]),Buffer.from(le).swap16()]),Buffer.alloc(0),Buffer.from('a\n'),Buffer.from([255,254]),Buffer.from([254,255])]){
  await fs.writeFile(f.p,data);
  for(const args of [{},{startOffset:0},{maxChars:100},{startLine:2,lineCount:2},{startLine:500,lineCount:1},{startOffset:1,lineCount:1,maxChars:100},{startOffset:99999},{startOffset:0,revision:version(data)},{startOffset:0,revision:'bad'}])await parity(f,args);
 }
});
test('chunk boundaries, long lines and continuation preserve UTF16 offsets exactly',async t=>{
 const f=await fixture(t),text='a'.repeat(262141)+'😀\r\n'+'z'.repeat(600000)+'\nlast';
 const data=Buffer.from(text);await fs.writeFile(f.p,data);
 for(const args of [{startOffset:262140,maxChars:100},{startOffset:262142,maxChars:100},{startOffset:262042,maxChars:100},{startLine:2,lineCount:1,maxChars:500000},{startLine:3,lineCount:2},{startOffset:text.length},{startOffset:text.length+1}]){
  const expected=await parity(f,args);
  if(!expected.isError){
   const actual=await streamReadFile(f.p,{maxChars:args.maxChars??120000,...args},{chunkBytes:31});
   assert.deepEqual(actual,expected);
  }
 }
 let off=0,full='';
 do{const r=await f.raw({readMode:'stream',startOffset:off,maxChars:120000,revision:version(data)});assert.ok(!r.isError);full+=r.content[0].text;off=JSON.parse(r.content[1].text).nextOffset;}while(off!==null);
 assert.equal(full,text);
});
test('malformed input follows legacy replacement or code-unit behavior even across small chunks',async t=>{
 const f=await fixture(t);
 const cases=[
  Buffer.from([0xef,0xbb,0xbf,0xf0,0x9f,0x98,0x80,0xe0,0x80,0x80,0xff,0xc3,0x0a,0xe2,0x82]),
  Buffer.from([255,254,0,216,65,0,0,220,0,216,1]), // isolated surrogates and odd tail
  Buffer.from([254,255,216,0,0,65,220,0,216,0,1]),
  Buffer.from([254,255,254,255,0,65,0,10]),Buffer.from([255,254,255,254,65,0])
 ];
 for(const data of cases){
  await fs.writeFile(f.p,data);
  const args={startOffset:0,maxChars:100},expected=await parity(f,args);
  for(const chunkBytes of [3,4,5,7,16])assert.deepEqual(await streamReadFile(f.p,args,{chunkBytes}),expected,'hex='+data.toString('hex')+' chunk='+chunkBytes);
 }
});
test('stream revision rejects external modification and path replacement during read',async t=>{
 const f=await fixture(t),before=Buffer.alloc(1024*1024,65);
 await fs.writeFile(f.p,before);
 let changed=false;
 await assert.rejects(streamReadFile(f.p,{startOffset:0,maxChars:100},{chunkBytes:65536,onChunk:async()=>{if(!changed){changed=true;await fs.appendFile(f.p,'change');}}}),/alterado durante/);
 const stale=await f.raw({readMode:'stream',startOffset:0,revision:version(before)});assert.equal(stale.isError,true);
 await fs.writeFile(f.p,before);
 const replacement=f.p+'.new';await fs.writeFile(replacement,Buffer.alloc(before.length,66));
 changed=false;
 let blocked=false,replaced=false;
 const reading=streamReadFile(f.p,{startOffset:0,maxChars:100},{chunkBytes:65536,onChunk:async()=>{
  if(changed)return;changed=true;
  try{await fs.rename(replacement,f.p);replaced=true;}
  catch(e){if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(e.code))throw e;blocked=true;}
 }});
 if(process.platform==='win32'){
  try{const result=await reading;assert.ok(blocked&&!replaced);assert.equal(result.content[0].text,'A'.repeat(100));assert.deepEqual(await fs.readFile(f.p),before);t.diagnostic('Windows blocked replacement while handle open; no replacement occurred.');}
  catch(e){if(!replaced)throw e;assert.match(e.message,/alterado durante/);}
 }else await assert.rejects(reading,/alterado durante/);
});
test('randomized valid Unicode and byte fixtures preserve result boundaries',async t=>{
 const f=await fixture(t);
 let seed=7;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed};
 const alphabet=['a','\r\n','\n','é','😀','\ufeff','\u0000','中'];
 for(let i=0;i<45;i++){
  const text=Array.from({length:80},()=>alphabet[random()%alphabet.length]).join('');
  const encoding=i%3;
  const data=encoding===0?Buffer.from(text):encoding===1?Buffer.concat([Buffer.from([255,254]),Buffer.from(text,'utf16le')]):Buffer.concat([Buffer.from([254,255]),Buffer.from(text,'utf16le').swap16()]);
  await fs.writeFile(f.p,data);
  const args=i%2?{startLine:1+random()%30,lineCount:1+random()%8,maxChars:100}:{startOffset:random()%150,maxChars:100,lineCount:1+random()%9};
  const expected=await parity(f,args);
  if(!expected.isError)assert.deepEqual(await streamReadFile(f.p,args,{chunkBytes:3+random()%29}),expected);
 }
});