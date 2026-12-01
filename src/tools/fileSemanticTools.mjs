import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLock, revisionOf, assertRevision, assertGuardedTarget, publishChecked } from '../core/fileCoordinator.mjs';
import { z } from 'zod';
import { searchMany } from '../core/searchMany.mjs';
import { semanticTool, resolvePath, readBytes, readText, decode, encode, failure, atomicWrite, walk } from '../core/semantic.mjs';

export function textDiff(left, right) {
  if (left === right) return { equal: true, diff: '', changedLines: 0 };
  const a = left.split('\n'), b = right.split('\n'); let start = 0, endA = a.length, endB = b.length;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const diff = [`--- before`, '+++ after', `@@ -${start + 1},${endA - start} +${start + 1},${endB - start} @@`, ...a.slice(start, endA).map(s => '-' + s), ...b.slice(start, endB).map(s => '+' + s)].join('\n');
  return { equal: false, changedLines: endA + endB - 2 * start, diff: diff.slice(0, 120000), truncated: diff.length > 120000 };
}
const mojibake = /Ã[\u0080-\u00bf]|Â[\u0080-\u00bf]|â[€\u0080-\u00bf]|\ufffd/g;
export function suspiciousLines(text) {
  return text.split(/\r?\n/).flatMap((line, i) => { mojibake.lastIndex = 0; return mojibake.test(line) ? [{ line: i + 1, excerpt: line.slice(0, 250) }] : []; });
}
export function registerFileSemanticTools(server, { config }) {
  const tool = (name, description, schema, fn) => semanticTool(server, name, description, schema, fn);
  const fileSchema = { path: z.string().min(1) };
  const patchSchema = { ...fileSchema, oldText: z.string().min(1), newText: z.string(), backup: z.boolean().default(false), encoding: z.enum(['preserve', 'utf-8']).default('preserve') };
  const revisionSchema = z.string().regex(/^[a-fA-F0-9]{64}$/).describe('SHA-256 da leitura atual (read_file startOffset=0).');
  const editSchema = z.object({ oldText: z.string().min(1), newText: z.string(), occurrence: z.number().int().min(1).optional().describe('Ocorrência 1-based no texto após patches anteriores; necessária se ambígua.') });
  const multiSchema = { ...patchSchema, oldText: patchSchema.oldText.optional(), newText: patchSchema.newText.optional(), patches: z.array(editSchema).min(1).max(200).optional().describe('Edições ordenadas no mesmo arquivo; exclui oldText/newText e exige expectedRevision.'), expectedRevision: revisionSchema.optional() };
  function applyEdit(text,edit,legacy) {
    let at=text.indexOf(edit.oldText);
    if(at<0)throw failure('old_text_not_found','Trecho exato nao encontrado. Leia ou busque antes de tentar novamente.');
    if(!legacy){
      if(edit.occurrence!==undefined){
        for(let n=1;n<edit.occurrence&&at>=0;n++)at=text.indexOf(edit.oldText,at+1);
        if(at<0)throw failure('occurrence_not_found','Ocorrencia solicitada nao encontrada.');
      }else if(text.indexOf(edit.oldText,at+1)>=0)throw failure('ambiguous_match','Trecho repetido. Informe occurrence ou contexto mais preciso.');
    }
    return text.slice(0,at)+edit.newText+text.slice(at+edit.oldText.length);
  }
  async function patch(input) {
    const requested=await resolvePath(input.path);
    const multi=input.patches!==undefined;
    if(multi&&(input.oldText!==undefined||input.newText!==undefined))throw failure('invalid_patch','Use patches OU oldText/newText.');
    if(!multi&&(input.oldText===undefined||input.newText===undefined))throw failure('invalid_patch','Informe oldText e newText.');
    if(multi&&!input.expectedRevision)throw failure('revision_required','Multi-patch exige expectedRevision da leitura atual (read_file startOffset=0).');
    const guarded=multi||input.expectedRevision!==undefined;
    return withFileLock(requested,async real=>{
      const p=guarded?real:requested;
      if(guarded)await assertGuardedTarget(p);
      const before=await readBytes(p);
      if(guarded)assertRevision(before,input.expectedRevision);
      const info=decode(before);
      if(input.encoding!=='preserve'&&info.encoding!==input.encoding)throw failure('encoding_mismatch','Encoding diferente do solicitado; nenhuma conversao automatica.');
      const edits=multi?input.patches:[{oldText:input.oldText,newText:input.newText}];
      let text=info.text;
      const results=[];
      for(let i=0;i<edits.length;i++){
        const previous=text;
        try{text=applyEdit(text,edits[i],!guarded);}
        catch(e){if(multi)throw failure(e.reason||'patch_failed',e.message,{index:i,applied:0});throw e;}
        if(multi)results.push({index:i,...textDiff(previous,text)});
      }
      const after=encode(text,info);
      let backupPath=null;
      if(input.backup){backupPath=p+'.'+randomUUID()+'.bak';await fs.writeFile(backupPath,before,{flag:'wx'});}
      await publishChecked(p,after,async()=>{
        if(guarded){
          await assertGuardedTarget(p);
          if(await fs.realpath(requested)!==real)throw failure('file_identity_changed','O destino do caminho mudou durante o patch.');
        }
        if(!(await readBytes(p)).equals(before))throw failure('file_changed','Arquivo mudou durante o patch. Releia antes de tentar novamente.');
      });
      const result={path:requested,encoding:info.encoding,backupPath,...textDiff(info.text,text)};
      return guarded?{...result,resolvedPath:p,revision:revisionOf(after),...(multi?{patchCount:edits.length,patches:results}: {})}:result;
    });
  }
  tool('file_apply_patch', 'Altera trechos exatos preservando BOM/encoding. Prefira patches ordenados para várias edições conhecidas no mesmo arquivo: uma publicação atômica, expectedRevision atual obrigatório, occurrence se ambíguo. oldText/newText é modo simples. Em conflito, releia; para arquivos distintos, considere execute_batch.', multiSchema, patch);
  tool('file_replace_exact', 'Alias legado de file_apply_patch com oldText/newText; substitui primeira ocorrência exata.', patchSchema, patch);
  tool('file_compare', 'Compara dois arquivos de texto sem escrever.', { leftPath: z.string(), rightPath: z.string() }, async input => textDiff(await readText(await resolvePath(input.leftPath)), await readText(await resolvePath(input.rightPath))));
  const searchSchema = { root: z.string(), query: z.string().min(1), includeContent: z.boolean().default(false), top: z.number().int().min(1).max(200).default(20).describe('Limite de matches por consulta no modo agrupado.'), maxDepth: z.number().int().min(0).max(20).default(8), maxBytes: z.number().int().min(1).max(5242880).default(1048576).describe('Limite de bytes por arquivo para busca de conteúdo.') };
  const queryItem = z.object({id:z.string().min(1).max(100).describe('Identificador único da consulta.'),query:z.string().min(1),field:z.enum(['name','content','both']).default('both').describe('Nome de arquivo, conteúdo ou ambos.'),caseSensitive:z.boolean().default(false),offset:z.number().int().min(0).default(0).describe('Offset de matches desta consulta; use nextOffset retornado.')});
  tool('file_search', 'Busca nome/conteúdo com limites, excluindo links/pastas geradas. Prefira queries para vários termos na mesma raiz: lê cada arquivo uma vez, retorna matches por linha, contexto e paginação por consulta. query é modo simples legado. root pode ser arquivo em queries; páginas relidas não são snapshot. Para diretórios por nome, search_names.', {...searchSchema,query:searchSchema.query.optional(),queries:z.array(queryItem).min(1).max(32).optional().describe('Termos agrupados; exclui query legado.'),contextLines:z.number().int().min(0).max(20).default(0).describe('Linhas de contexto de cada match; solicite só o necessário.'),maxExcerptChars:z.number().int().min(100).max(5000).default(300),maxResultChars:z.number().int().min(1000).max(500000).default(120000).describe('Orçamento agregado de matches; metadados adicionais, continue pela consulta.')}, async input => {
    if(input.queries){
      if(input.query!==undefined)throw failure('invalid_search','Use query OU queries.');
      return searchMany(input,config);
    }
    if(input.query===undefined)throw failure('invalid_search','Informe query ou queries.');
    const scan = await walk(input.root, config, input); const matches = [], warnings = [];
    for (const p of scan.files) {
      if (path.basename(p).toLowerCase().includes(input.query.toLowerCase())) matches.push({ path: p, by: 'name' });
      else if (input.includeContent) try {
        const text = await readText(p); const lines = text.split(/\r?\n/);
        const index = lines.findIndex(l => l.toLowerCase().includes(input.query.toLowerCase()));
        if (index >= 0) matches.push({ path: p, by: 'content', line: index + 1, excerpt: lines[index].slice(0, 300) });
      } catch (e) { warnings.push({ path: p, reason: e.reason || e.code }); }
    }
    return { matches: matches.slice(0, input.top), truncated: scan.truncated || matches.length > input.top, skipped: scan.skipped, warnings };
  });
  tool('file_read_json', 'Lê JSON validado, aceita BOM UTF-8/UTF-16.', fileSchema, async input => ({ path: input.path, value: JSON.parse(await readText(await resolvePath(input.path))) }));
  tool('file_write_json_pretty', 'Cria ou substitui arquivo JSON formatado.', { ...fileSchema, value: z.unknown().refine(v => v !== undefined, 'value obrigatório'), indent: z.number().int().min(1).max(8).default(2) }, async input => {
    const p = await resolvePath(input.path);
    const content = JSON.stringify(input.value, null, input.indent) + '\n';
    await fs.mkdir(path.dirname(p), { recursive: true });
    await withFileLock(p, () => atomicWrite(p, content));
    return { path: p, bytes: Buffer.byteLength(content), encoding: 'utf-8' };
  });
  tool('encoding_detect', 'Detecta UTF-8/UTF-16 com BOM; outros encodings são reportados como desconhecidos.', fileSchema, async input => {
    const p = await resolvePath(input.path); const bytes = await withFileLock(p, () => readBytes(p));
    try { const info = decode(bytes); return { path: input.path, encoding: info.encoding, bom: info.bom.length > 0, confidence: info.bom.length ? 1 : 0.8 }; }
    catch (e) { if (e.reason !== 'unsupported_encoding') throw e; return { path: input.path, encoding: 'unknown-or-binary', confidence: 0 }; }
  });
  tool('encoding_check_mojibake', 'Lista linhas suspeitas; heurística, sem correção automática.', fileSchema, async input => {
    const p = await resolvePath(input.path); const issues = suspiciousLines(await readText(p));
    return { path: p, issues: issues.slice(0, 200), total: issues.length, truncated: issues.length > 200, heuristic: true };
  });
  tool('encoding_scan_folder_mojibake', 'Varre extensões textuais com limite de tamanho/profundidade.', { root: z.string(), extensions: z.array(z.string()).default(['.json', '.md', '.xml', '.cls', '.js', '.mjs', '.html', '.css', '.yaml', '.yml']), maxDepth: searchSchema.maxDepth, maxBytes: searchSchema.maxBytes }, async input => {
    const scan = await walk(input.root, config, input); const matches = [], skipped = [...scan.skipped];
    for (const p of scan.files.filter(p => input.extensions.includes(path.extname(p).toLowerCase()))) {
      try { const issues = suspiciousLines(await readText(p)); if (issues.length) matches.push({ path: p, issues: issues.slice(0, 20), total: issues.length }); }
      catch (e) { skipped.push(`${p}: ${e.reason || e.code}`); }
    }
    return { matches, skipped, truncated: scan.truncated, heuristic: true };
  });
}