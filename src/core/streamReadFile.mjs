import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {formatReadFileResult} from './readFileResult.mjs';

const high=c=>c>=0xd800&&c<=0xdbff;
const low=c=>c>=0xdc00&&c<=0xdfff;
const sameStat=(a,b)=>a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.ino===b.ino&&a.dev===b.dev;

// Collect only the requested window plus one code unit of lookahead. The whole
// stream still participates in the SHA-256 and character count. No shared cache.
export async function streamReadFile(p,options,{chunkBytes=256*1024,onChunk}={}){
 const {startOffset,startLine,lineCount,maxChars,revision,returnFormat}=options;
 const handle=await fs.open(p,'r');
 try{
  const before=await handle.stat({bigint:true});
  if(!before.isFile())throw Error('Esperado um arquivo.');
  const hash=createHash('sha256');
  const buffer=Buffer.allocUnsafe(Math.max(3,chunkBytes));
  let bytes=0,total=0,from=startOffset??(startLine===undefined||startLine===1?0:null);
  let skipLines=from===null?startLine-1:0,remainingLines=lineCount;
  let requestedEnd=null,previous=NaN,invalidBoundary=false,windowLength=0;
  const parts=[];
  function consume(text){
   if(!text.length)return;
   const base=total;total+=text.length;
   let at=0;
   if(from===null){
    while(skipLines>0){
     const newline=text.indexOf('\n',at);
     if(newline<0){previous=text.charCodeAt(text.length-1);return;}
     at=newline+1;skipLines--;
    }
    from=base+at;
   }
   at=Math.max(0,from-base);
   if(at<text.length){
    if(base+at===from&&low(text.charCodeAt(at))&&high(at?text.charCodeAt(at-1):previous))invalidBoundary=true;
    if(requestedEnd===null&&remainingLines!==undefined){
     let cursor=at;
     while(remainingLines>0){
      const newline=text.indexOf('\n',cursor);
      if(newline<0)break;
      cursor=newline+1;remainingLines--;
     }
     if(remainingLines===0)requestedEnd=base+cursor;
    }
    const take=Math.min(text.length-at,maxChars+1-windowLength);
    if(take>0){parts.push(text.slice(at,at+take));windowLength+=take;}
   }
   previous=text.charCodeAt(text.length-1);
  }
  // Read the first chunk completely enough to recognize a BOM even on a short read.
  let first=0;
  while(first<3){
   const {bytesRead}=await handle.read(buffer,first,3-first,first);
   if(!bytesRead)break;first+=bytesRead;
  }
  const le=first>=2&&buffer[0]===255&&buffer[1]===254;
  const be=first>=2&&buffer[0]===254&&buffer[1]===255;
  const decoder=be?new TextDecoder('utf-16be'):new StringDecoder(le?'utf16le':'utf8');
  const feed=chunk=>consume(be?decoder.decode(chunk,{stream:true}):decoder.write(chunk));
  hash.update(buffer.subarray(0,first));bytes+=first;
  feed(buffer.subarray(le||be?2:0,first));
  while(true){
   const {bytesRead}=await handle.read(buffer,0,buffer.length,bytes);
   if(!bytesRead)break;
   const chunk=buffer.subarray(0,bytesRead);
   hash.update(chunk);bytes+=bytesRead;feed(chunk);
   if(onChunk)await onChunk({bytes,totalChars:total});
   if(BigInt(bytes)>before.size)throw Error('Arquivo alterado durante a leitura; reinicie a leitura.');
  }
  consume(be?decoder.decode():decoder.end());
  const after=await handle.stat({bigint:true});
  const named=await fs.stat(p,{bigint:true});
  if(BigInt(bytes)!==before.size||!sameStat(before,after)||!sameStat(after,named))throw Error('Arquivo alterado durante a leitura; reinicie a leitura.');
  const version=hash.digest('hex');
  if(revision!==undefined&&revision!==version)throw Error('Arquivo alterado desde a leitura anterior; reinicie a leitura.');
  if(from===null)from=total;
  if(from>total)throw Error('startOffset excede o tamanho do arquivo.');
  if(invalidBoundary)throw Error('startOffset divide um caractere Unicode.');
  requestedEnd??=total;
  let end=Math.min(requestedEnd,from+maxChars);
  const window=parts.join('');
  if(end<total&&high(window.charCodeAt(end-from-1))&&low(window.charCodeAt(end-from)))end--;
  const includeMetadata=end<total||from>0||startLine!==undefined||startOffset!==undefined||lineCount!==undefined;
  return formatReadFileResult(window.slice(0,end-from),{
    truncated:end<requestedEnd,hasMore:end<total,
    totalChars:total,returnedChars:end-from,startOffset:from,endOffset:end,
    nextOffset:end<total?end:null,revision:version,
    offsetUnit:'UTF-16 code units',
    note:end<total?'Leitura parcial. Para continuar, chame read_file com targetPath, nextOffset como startOffset e revision.':'Fim do arquivo.'
  },returnFormat,includeMetadata);
 }finally{await handle.close();}
}
