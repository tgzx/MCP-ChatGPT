import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { jsonResult } from './result.mjs';
import { isInside, normalizePath } from './paths.mjs';
import { terminateLiveTree } from './temporaryProcess.mjs';
import { withFileLock } from './fileCoordinator.mjs';
const temporaryPrograms = new Set();
export async function stopTemporaryPrograms() { return Promise.allSettled([...temporaryPrograms].map(terminateLiveTree)); }

export function failure(reason, message, data) {
  return Object.assign(new Error(message), { reason, data });
}
export function semanticTool(server, name, description, schema, handler, fallbacks = ['read_file', 'ps']) {
  server.tool(name, description, schema, async args => {
    try {
      const data = await handler(args);
      return jsonResult({ ok: true, warnings: [], errors: [], data });
    } catch (error) {
      return { ...jsonResult({ ok: false, reason: error.reason || error.code || 'operation_failed', message: error.message, warnings: [], errors: [error.message], data: error.data, suggestedFallbacks: fallbacks }), isError: true };
    }
  });
}

export async function resolvePath(input) { return normalizePath(input); }
export async function exists(p) { try { await fs.access(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
export async function readBytes(p, maxBytes = 5 * 1024 * 1024) {
  const handle = await fs.open(p, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw failure('not_a_file', 'Esperado um arquivo.');
    if (stat.size > BigInt(maxBytes)) throw failure('file_too_large', `Arquivo excede ${maxBytes} bytes; use uma leitura por blocos.`);
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw failure('file_too_large', 'Arquivo cresceu além do limite.');
    const after = await handle.stat({ bigint: true });
    if (BigInt(offset) !== stat.size || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) {
      throw failure('file_changed', 'Arquivo mudou durante a leitura; releia antes de continuar.');
    }
    return buffer.subarray(0, offset);
  } finally { await handle.close(); }
}
export function decode(buffer) {
  let encoding = 'utf-8', bom = Buffer.alloc(0), body = buffer;
  if (buffer.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) { bom = buffer.subarray(0, 3); body = buffer.subarray(3); }
  else if (buffer.subarray(0, 2).equals(Buffer.from([255, 254]))) { encoding = 'utf-16le'; bom = buffer.subarray(0, 2); body = buffer.subarray(2); }
  else if (buffer.subarray(0, 2).equals(Buffer.from([254, 255]))) { encoding = 'utf-16be'; bom = buffer.subarray(0, 2); body = buffer.subarray(2); }
  try { const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(body); if (text.includes('\0')) throw new Error('binary'); return { text, encoding, bom }; }
  catch { throw failure('unsupported_encoding', 'Arquivo binário ou encoding não reconhecido. Nenhuma conversão automática realizada.'); }
}
export function encode(text, info) {
  let body = Buffer.from(text, info.encoding === 'utf-8' ? 'utf8' : 'utf16le');
  if (info.encoding === 'utf-16be') body = body.swap16();
  return Buffer.concat([info.bom, body]);
}
export async function readText(p) { return withFileLock(p, async () => decode(await readBytes(p)).text); }
export async function readLineRange(p, options) { return withFileLock(p, () => readLineRangeUnlocked(p, options)); }
async function readLineRangeUnlocked(p, { startLine = 1, lineCount = 200, maxChars = 120000 }) {
  const handle = await fs.open(p, 'r'); const header = Buffer.alloc(3);
  try { await handle.read(header, 0, 3, 0); } finally { await handle.close(); }
  const utf16le = header[0] === 255 && header[1] === 254, utf16be = header[0] === 254 && header[1] === 255;
  const offset = utf16le || utf16be ? 2 : header.equals(Buffer.from([239, 187, 191])) ? 3 : 0;
  const decoder = new TextDecoder(utf16le ? 'utf-16le' : utf16be ? 'utf-16be' : 'utf-8', { fatal: true });
  const stream = createReadStream(p, { start: offset, highWaterMark: 65536 });
  let pending = '', currentLine = 1, content = '', count = 0, bytes = 0, hasAfter = false, truncated = false, nextLine = null;
  function accept(line) {
    if (currentLine < startLine) { currentLine++; return true; }
    if (count >= lineCount) { hasAfter = true; nextLine = currentLine; return false; }
    const text = (count ? '\n' : '') + line.replace(/\r$/, '');
    const remaining = maxChars - content.length;
    if (text.length > remaining) {
      // Keep a whole-line continuation when possible; a long single line is explicit.
      if (count === 0) { content = text.slice(0, remaining); truncated = true; }
      hasAfter = true; nextLine = currentLine; return false;
    }
    content += text; count++; currentLine++; return true;
  }
  try {
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > 256 * 1024 * 1024) throw failure('range_scan_limit', 'Leitura excedeu 256 MiB. Restrinja o arquivo de entrada.');
      pending += decoder.decode(chunk, { stream: true });
      let at;
      while ((at = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, at); pending = pending.slice(at + 1);
        if (!accept(line)) return { content, startLine, totalLines: null, hasBefore: startLine > 1, hasAfter, truncated, nextLine, continuationNote: truncated ? 'Uma linha excedeu maxChars; aumente o limite para ler a linha inteira.' : null };
      }
      if (pending.length > 5242880) throw failure('line_too_large', 'Linha excede 5 MiB. Use uma ferramenta binária/em blocos de bytes.');
    }
    pending += decoder.decode(); accept(pending);
    return { content, startLine, totalLines: hasAfter ? null : currentLine - 1, hasBefore: startLine > 1, hasAfter, truncated, nextLine };
  } finally { stream.destroy(); }
}
const locks = new Map();
export async function locked(key, fn) {
  const previous = locks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(fn);
  locks.set(key, current);
  try { return await current; } finally { if (locks.get(key) === current) locks.delete(key); }
}
export async function atomicWrite(p, content) {
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${randomUUID()}.tmp`);
  try { await fs.writeFile(tmp, content, { flag: 'wx' }); await fs.rename(tmp, p); }
  finally { await fs.unlink(tmp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}
export async function walk(root, config = {}, { maxDepth = 8, maxFiles = 2000, maxBytes = 1048576 } = {}) {
  root = await resolvePath(root);
  const files = [], skipped = []; let visited = 0, truncated = false;
  const skip = new Set([...(config.search?.skipDirs || []), '.git', 'node_modules']);
  async function visit(dir, depth) {
    const entries = await fs.opendir(dir);
    for await (const entry of entries) {
      if (++visited > maxFiles) { truncated = true; break; }
      const p = path.join(dir, entry.name);
      if (skip.has(entry.name) || entry.isSymbolicLink()) { skipped.push(p); continue; }
      try {
        await resolvePath(p, config, { root });
        if (entry.isDirectory()) { if (depth < maxDepth) await visit(p, depth + 1); else { skipped.push(p); truncated = true; } }
        else if (entry.isFile()) { if ((await fs.stat(p)).size <= maxBytes) files.push(p); else skipped.push(p); }
      } catch (error) { skipped.push(`${p}: ${error.reason || error.code || error.message}`); }
      if (truncated && visited > maxFiles) break;
    }
  }
  await visit(root, 0);
  return { files, skipped, truncated };
}
async function resolveNodeWrapper(command) {
  const name = path.basename(command, path.extname(command)).toLowerCase();
  const packageName = ['sf', 'sfdx'].includes(name) ? '@salesforce/cli' : name === 'vlocity' ? 'vlocity' : null;
  if (!packageName) throw failure('unsupported_command_wrapper', 'Use executável nativo. Wrappers batch genéricos não são executados pelas ferramentas semânticas.');
  const locations = path.isAbsolute(command) ? [command] : (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(p => path.join(p.replace(/^"|"$/g, ''), command));
  const launcher = await (async () => { for (const p of locations) if (await exists(p)) return p; return null; })();
  if (!launcher) throw failure('executable_unavailable', `CLI não encontrada: ${command}`);
  const binDir = path.dirname(launcher);
  const candidates = [path.resolve(binDir, '..', 'package.json'), path.resolve(binDir, '..', 'client', 'package.json'), path.join(binDir, 'node_modules', packageName, 'package.json')];
  // The official Windows launcher prioritizes a locally updated Salesforce client.
  if (packageName === '@salesforce/cli' && process.env.LOCALAPPDATA && !path.isAbsolute(command)) candidates.unshift(path.join(process.env.LOCALAPPDATA, 'sf', 'client', 'package.json'));
  for (const candidate of candidates) {
    if (!(await exists(candidate))) continue;
    const pkg = JSON.parse(await fs.readFile(candidate, 'utf8'));
    if (pkg.name !== packageName) continue;
    const root = path.dirname(candidate);
    const entry = path.resolve(root, typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[name] || pkg.bin?.sf || '');
    if (!isInside(entry, root) || entry === root || !(await exists(entry))) throw failure('invalid_cli_entrypoint', 'Entrypoint inválido no pacote da CLI.');
    const bundledNode = path.join(root, 'bin', 'node.exe');
    return { command: await exists(bundledNode) ? bundledNode : process.execPath, prefix: ['--no-deprecation', entry] };
  }
  throw failure('cli_entrypoint_not_found', 'Pacote Node da CLI não localizado. Configure salesforce.command com a instalação completa.');
}
export async function runProgram(command, args, { cwd, timeoutMs = 60000, maxBytes = 2 * 1024 * 1024 } = {}) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)) {
    const resolved = await resolveNodeWrapper(command);
    command = resolved.command;
    args = [...resolved.prefix, ...args];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true });
    temporaryPrograms.add(child);
    let stdout = '', stderr = '', size = 0, terminating = false;
    const terminate = () => { if (!terminating) { terminating = true; void terminateLiveTree(child).catch(()=>{}); } };
    const timer = setTimeout(() => { terminate(); reject(failure('command_timeout', 'Tempo limite do comando excedido.')); }, timeoutMs);
    const collect = (data, err) => { size += data.length; if (size > maxBytes) { terminate(); clearTimeout(timer); reject(failure('output_too_large', 'Saída do comando excedeu o limite.')); return; } if (err) stderr += data; else stdout += data; };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => collect(d, false)); child.stderr.on('data', d => collect(d, true));
    child.once('error', e => { temporaryPrograms.delete(child); clearTimeout(timer); reject(failure('executable_unavailable', e.message)); });
    child.once('close', exitCode => { temporaryPrograms.delete(child); clearTimeout(timer); resolve({ exitCode, stdout, stderr }); });
  });
}