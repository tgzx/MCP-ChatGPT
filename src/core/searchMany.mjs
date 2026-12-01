import fs from 'node:fs/promises';
import path from 'node:path';
import {readBytes,decode,walk,failure,resolvePath} from './semantic.mjs';
import {withFileLock,revisionOf} from './fileCoordinator.mjs';

const compare=(a,b)=>a<b?-1:a>b?1:0;
const fold=(text,sensitive)=>sensitive?text:text.toLowerCase();
function excerpt(text,maxChars){
  let end=Math.min(text.length,maxChars);
  if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]||'')&&/[\uDC00-\uDFFF]/.test(text[end]))end--;
  return {text:text.slice(0,end),truncated:end<text.length};
}
export async function searchMany(input,config){
  const queries=input.queries.map(q=>({...q,needle:fold(q.query,q.caseSensitive),matches:[],total:0,remaining:Math.floor(input.maxResultChars/input.queries.length),budgetBlocked:false}));
  if(new Set(queries.map(q=>q.id)).size!==queries.length)throw failure('duplicate_query_id','IDs de consultas devem ser unicos.');
  const root=await resolvePath(input.root),stat=await fs.stat(root);
  let scan;
  if(stat.isFile())scan={files:stat.size<=input.maxBytes?[root]:[],skipped:stat.size>input.maxBytes?[root]:[],truncated:false};
  else if(stat.isDirectory())scan=await walk(root,config,input);
  else throw failure('invalid_search_root','Esperado arquivo ou diretorio.');
  const warnings=[];let filesRead=0,bytesRead=0;
  const add=(q,make)=>{
    const index=q.total++;
    if(index<q.offset||q.matches.length>=input.top||q.budgetBlocked)return;
    const match=make(),cost=JSON.stringify(match).length+1;
    if(cost>q.remaining){q.budgetBlocked=true;q.requiredChars=cost;return;}
    q.remaining-=cost;q.matches.push(match);
  };
  for(const p of [...scan.files].sort(compare)){
    const name=path.basename(p);
    for(const q of queries)if(q.field!=='content'&&fold(name,q.caseSensitive).includes(q.needle))add(q,()=>({path:p,by:'name'}));
    const contentQueries=queries.filter(q=>q.field!=='name');
    if(!contentQueries.length)continue;
    try{
      const data=await withFileLock(p,async()=>{
        const bytes=await readBytes(p,input.maxBytes);
        filesRead++;bytesRead+=bytes.length;
        return {text:decode(bytes).text,revision:revisionOf(bytes)};
      });
      const lines=data.text.split(/\r?\n/);
      for(let i=0;i<lines.length;i++){
        let lower;
        for(const q of contentQueries){
          const candidate=q.caseSensitive?lines[i]:(lower??=lines[i].toLowerCase());
          if(!candidate.includes(q.needle))continue;
          add(q,()=>{
            const found=excerpt(lines[i],input.maxExcerptChars);
            const context=[];
            if(input.contextLines)for(let j=Math.max(0,i-input.contextLines);j<=Math.min(lines.length-1,i+input.contextLines);j++){
              const row=excerpt(lines[j],input.maxExcerptChars);
              context.push({line:j+1,text:row.text,truncated:row.truncated,match:j===i});
            }
            return {path:p,by:'content',line:i+1,excerpt:found.text,excerptTruncated:found.truncated,revision:data.revision,...(input.contextLines?{context}:{})};
          });
        }
      }
    }catch(e){warnings.push({path:p,reason:e.reason||e.code||'read_failed'});}
  }
  const results=queries.map(q=>({id:q.id,query:q.query,field:q.field,offset:q.offset,totalMatches:q.total,matches:q.matches,nextOffset:q.offset+q.matches.length<q.total?q.offset+q.matches.length:null,truncated:q.offset+q.matches.length<q.total||scan.truncated,budgetLimited:q.budgetBlocked,...(q.budgetBlocked?{nextMatchRequiredChars:q.requiredChars}: {})}));
  return {root,results,scanTruncated:scan.truncated,skipped:scan.skipped,warnings,filesScanned:scan.files.length,filesRead,bytesRead,matchUnit:'one result per matching line or file name',continuation:'Repetir consultas com nextOffset por id. Cada chamada relê arquivos atuais; se mudarem, reinicie a busca. Se budgetLimited impedir progresso, reduza contextLines/maxExcerptChars, consultas por chamada ou aumente maxResultChars. revision identifica os bytes lidos por arquivo.'};
}