import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {streamReadFile} from '../src/core/streamReadFile.mjs';

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mcp16-f8-'));
 const cfg=path.join(root,'settings.json');
 await fs.writeFile(cfg,JSON.stringify({logs:{root:path.join(root,'logs')},semantic:{documentsPath:root},browserSecurity:{profileRoot:path.join(root,'profiles')}}));
 const c=new Client({name:'f8-read',version:'1'});
 await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('src/app.mjs')],cwd:process.cwd(),env:{...process.env,MCP_SETTINGS_PATH:cfg},stderr:'pipe'}));
 t.after(async()=>{await c.close();await fs.rm(root,{recursive:true,force:true});});
 const p=path.join(root,'data.txt');
 return {root,p,read:args=>c.callTool({name:'read_file',arguments:{targetPath:p,...args}}),batch:args=>c.callTool({name:'execute_batch',arguments:args})};
}
const hash=b=>createHash('sha256').update(b).digest('hex');
const body=r=>JSON.parse(r.content[0].text);
const decode=b=>b[0]===255&&b[1]===254?b.subarray(2).toString('utf16le'):b[0]===254&&b[1]===255?new TextDecoder('utf-16be').decode(b.subarray(2)):b.toString('utf8');
function exact(r,expected,bytes,from=0,total=expected.length){
 assert.ok(!r.isError,JSON.stringify(r));assert.equal(r.content.length,1);
 // Simulate client trim of textual block, without trimming the parsed text.
 const x=JSON.parse(r.content[0].text.trim());
 assert.equal(x.text,expected);assert.equal(x.returnedChars,expected.length);
 assert.equal(x.startOffset,from);assert.equal(x.endOffset,from+expected.length);assert.equal(x.totalChars,total);
 assert.equal(x.revision,hash(bytes));assert.equal(x.offsetUnit,'UTF-16 code units');
 assert.equal(x.hasMore,x.endOffset<total);assert.equal(x.nextOffset,x.hasMore?x.endOffset:null);
 return x;
}
const cases=['abc','abc\n','abc\r\n','abc\n\n','  abc  ','\tabc\t','\n  abc \t\r\n',' \t\r\n',''];
test('F8 raw/default/text and JSON preserve nine whitespace fixtures in full and stream',async t=>{
 const f=await fixture(t);
 for(const s of cases){
  const bytes=Buffer.from(s);await fs.writeFile(f.p,bytes);
  for(const readMode of ['full','stream']){
   const raw=await f.read({readMode}),explicit=await f.read({readMode,returnFormat:'text'});
   assert.deepEqual(raw,{content:[{type:'text',text:s}]});assert.deepEqual(explicit,raw);
   const j=exact(await f.read({readMode,returnFormat:'json'}),s,bytes);assert.equal(j.truncated,false);
   const old=await f.read({readMode,startOffset:0}),legacy=await f.read({readMode,startOffset:0,returnFormat:'text'});
   assert.deepEqual(old,legacy);assert.equal(old.content[0].text,s);assert.equal(old.content.length,2);
   const {text:content,...meta}=j;assert.equal(content,s);assert.deepEqual(meta,JSON.parse(old.content[1].text));
  }
 }
});
test('F8 JSON encoding parity for BOMs, malformed bytes, literal JSON, control characters and Unicode',async t=>{
 const f=await fixture(t),s=' \t{"literal":"\\\\quote"}\r\n\u0000\u0001😀中é\u2028\u2029\n ';
 const utf8=Buffer.from(s),le=Buffer.from(s,'utf16le');
 const inputs=[utf8,Buffer.concat([Buffer.from([239,187,191]),utf8]),Buffer.concat([Buffer.from([255,254]),le]),Buffer.concat([Buffer.from([254,255]),Buffer.from(le).swap16()]),Buffer.from([0xf0,0x9f,0x98,0x80,0xff,0xc3,0x0a]),Buffer.from([255,254,0,216,65,0,0,220,0,216,1]),Buffer.from([254,255,216,0,0,65,220,0,216,0,1]),Buffer.from([255,254]),Buffer.from([254,255])];
 for(const bytes of inputs){
  await fs.writeFile(f.p,bytes);const s=decode(bytes);
  const full=await f.read({returnFormat:'json'}),stream=await f.read({returnFormat:'json',readMode:'stream'});
  assert.deepEqual(stream,full);exact(full,s,bytes);
  for(const chunkBytes of [3,5,31])assert.deepEqual(await streamReadFile(f.p,{maxChars:120000,returnFormat:'json'},{chunkBytes}),full);
 }
});
test('F8 exact pages including whitespace, surrogate boundary, line windows and EOF',async t=>{
 const f=await fixture(t),s=' '.repeat(99)+'😀\r\n  yaml:\n\t value\n\n'+('  abc \t\r\n😀'.repeat(70))+' \n',bytes=Buffer.from(s);
 await fs.writeFile(f.p,bytes);
 for(const readMode of ['full','stream']){
  let offset=0,text='',pages=0;
  do{
   const r=await f.read({readMode,returnFormat:'json',startOffset:offset,maxChars:100,revision:hash(bytes)});
   const x=body(r);exact(r,s.slice(offset,x.endOffset),bytes,offset,s.length);assert.ok(x.returnedChars<=100);assert.ok(x.endOffset>offset);
   if(pages++===0)assert.equal(x.endOffset,99);
   text+=x.text;offset=x.nextOffset;
  }while(offset!==null);
  assert.equal(text,s);
  const line=await f.read({readMode,returnFormat:'json',startLine:2,lineCount:2});
  const begin=s.indexOf('\n')+1,end=s.indexOf('\n',s.indexOf('\n',begin)+1)+1;
  exact(line,s.slice(begin,end),bytes,begin,s.length);
  const precedence=await f.read({readMode,returnFormat:'json',startOffset:0,startLine:2,lineCount:1});
  exact(precedence,s.slice(0,begin),bytes,0,s.length);
  exact(await f.read({readMode,returnFormat:'json',startOffset:s.length}),'',bytes,s.length,s.length);
  for(const args of [{startOffset:s.length+1},{startOffset:100},{revision:'bad'},{returnFormat:'invalid'},{maxChars:99},{maxChars:500001}]){
   const r=await f.read({readMode,returnFormat:'json',...args});assert.equal(r.isError,true,JSON.stringify(args));
  }
 }
});
test('F8 max window and escape-heavy 64 MiB streaming retain exact characters and metadata',async t=>{
 const f=await fixture(t);const unit=' \t\r\n"\\\u0000'.repeat(1024);
 const block=Buffer.from(unit);const h=await fs.open(f.p,'w');try{for(let i=0;i<Math.ceil(64*1024*1024/block.length);i++)await h.write(block);}finally{await h.close();}
 const bytes=await fs.readFile(f.p),startOffset=bytes.length-500000;
 const args={returnFormat:'json',startOffset,maxChars:500000};
 const full=await f.read(args),stream=await f.read({...args,readMode:'stream'});
 assert.deepEqual(stream,full);exact(stream,bytes.toString('utf8',startOffset),bytes,startOffset,bytes.length);
});
test('F8 streaming JSON rejects mutation during read',async t=>{
 const f=await fixture(t);const bytes=Buffer.alloc(1024*1024,65);await fs.writeFile(f.p,bytes);let changed=false;
 await assert.rejects(streamReadFile(f.p,{returnFormat:'json',maxChars:100},{chunkBytes:65536,onChunk:async()=>{if(!changed){changed=true;await fs.appendFile(f.p,'x')}}}),/alterado durante/);
 assert.equal((await f.read({returnFormat:'json',readMode:'stream',revision:hash(bytes)})).isError,true);
});
test('F8 JSON in batch and deferred recovery preserves one block and exact text',async t=>{
 const f=await fixture(t),s=' \t\r\n😀'.repeat(600)+' ',bytes=Buffer.from(s);await fs.writeFile(f.p,bytes);
 const direct=await f.read({returnFormat:'json'}),batchId=randomUUID();
 const b=body(await f.batch({batchId,maxChars:1000,operations:[{id:'r',tool:'read_file',arguments:{targetPath:f.p,returnFormat:'json'}}]}));
 assert.equal(b.ok,true);assert.equal(b.items[0].resultDeferred,true);
 let off=0,rest='';do{const p=body(await f.batch({mode:'read_result',batchId,itemId:'r',contentIndex:0,startOffset:off,maxChars:1000}));rest+=p.text;off=p.nextOffset;}while(off!==null);
 assert.equal(rest,direct.content[0].text);exact({content:[{type:'text',text:rest}]},s,bytes);
 const st=body(await f.batch({mode:'status',batchId}));assert.equal(st.complete,true);
});
