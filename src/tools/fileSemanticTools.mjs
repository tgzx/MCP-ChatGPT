import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { semanticTool, resolvePath, readBytes, readText, decode, encode, failure, atomicWrite, locked, walk } from '../core/semantic.mjs';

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
  async function patch(input) {
    const p = await resolvePath(input.path);
    return locked(p, async () => {
      const before = await readBytes(p); const info = decode(before);
      if (input.encoding !== 'preserve' && info.encoding !== input.encoding) throw failure('encoding_mismatch', 'Encoding diferente do solicitado; nenhuma conversão automática.');
      const at = info.text.indexOf(input.oldText);
      if (at < 0) throw failure('old_text_not_found', 'Trecho exato não encontrado. Leia ou busque antes de tentar novamente.');
      const after = info.text.slice(0, at) + input.newText + info.text.slice(at + input.oldText.length);
      let backupPath = null;
      if (input.backup) { backupPath = `${p}.${randomUUID()}.bak`; await fs.writeFile(backupPath, before, { flag: 'wx' }); }
      if (!(await readBytes(p)).equals(before)) throw failure('file_changed', 'Arquivo mudou durante o patch. Releia antes de tentar novamente.');
      await atomicWrite(p, encode(after, info));
      return { path: p, encoding: info.encoding, backupPath, ...textDiff(info.text, after) };
    });
  }
  tool('file_apply_patch', 'Substitui um trecho exato, preservando BOM/encoding. Backup opcional.', patchSchema, patch);
  tool('file_replace_exact', 'Substitui a primeira ocorrência do trecho exato.', patchSchema, patch);
  tool('file_compare', 'Compara dois arquivos de texto sem escrever.', { leftPath: z.string(), rightPath: z.string() }, async input => textDiff(await readText(await resolvePath(input.leftPath)), await readText(await resolvePath(input.rightPath))));
  const searchSchema = { root: z.string(), query: z.string().min(1), includeContent: z.boolean().default(false), top: z.number().int().min(1).max(200).default(20), maxDepth: z.number().int().min(0).max(20).default(8), maxBytes: z.number().int().min(1).max(5242880).default(1048576) };
  tool('file_search', 'Busca por nome/conteúdo, com limites e exclusão de links/pastas geradas.', searchSchema, async input => {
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
    await locked(p, () => atomicWrite(p, content));
    return { path: p, bytes: Buffer.byteLength(content), encoding: 'utf-8' };
  });
  tool('encoding_detect', 'Detecta UTF-8/UTF-16 com BOM; outros encodings são reportados como desconhecidos.', fileSchema, async input => {
    const bytes = await readBytes(await resolvePath(input.path));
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
