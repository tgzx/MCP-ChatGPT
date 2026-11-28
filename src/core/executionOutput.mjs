import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { ROOT_DIR, isInside } from "./paths.mjs";
import { activity, resolveVault } from "./activities.mjs";

const hash = s => createHash("sha256").update(s).digest("hex").slice(0, 24);
export const instanceId = hash(os.hostname() + "|" + ROOT_DIR);
export const runtimeId = randomUUID();
export const localLogRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "MCP-ChatGPT", instanceId);
const MEMORY_CHARS = 120000;
export async function executionLocation(config, ids = {}) {
  if (ids.activityId || ids.subactivityId) {
    const roots = await resolveVault(config);
    const a = await activity(config, ids);
    const base = await fsp.realpath(roots.planningRoot);
    const dir = await fsp.realpath(a.path);
    if (dir === base || !isInside(dir, base)) throw new Error("Caderno fora da raiz de planejamento.");
    return { anchor: dir, base: path.join(dir, "_mcp_logs", "processes", instanceId, runtimeId), activityId: a.activityId };
  }
  const local = path.resolve(config?.logs?.root || localLogRoot);
  return { anchor: null, base: path.join(local, "unassigned", runtimeId), activityId: null };
}
function safeMkdir(p, anchor) {
  if (anchor) {
    if (!isInside(p, anchor)) throw new Error("Diretório fora do caderno.");
    let current = anchor;
    for (const part of path.relative(anchor, p).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try { fs.mkdirSync(current); } catch (e) { if (e.code !== "EEXIST") throw e; }
      const st = fs.lstatSync(current);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("Diretório de logs inválido: " + current);
    }
    return;
  }
  // Never use an existing symlink or junction as a generated log directory.
  const parent = path.dirname(p);
  if (parent !== p && !fs.existsSync(parent)) safeMkdir(parent);
  if (parent !== p && fs.lstatSync(parent).isSymbolicLink()) throw new Error("Diretório pai de logs é link: " + parent);
  try { fs.mkdirSync(p); } catch (e) { if (e.code !== "EEXIST") throw e; }
  const st = fs.lstatSync(p);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("Diretório de logs inválido: " + p);
}
export function summaryLocation(dir) {
  // activity/_mcp_logs/processes/instance/runtime/execution -> activity/_mcp_logs/summaries/instance/runtime/execution.json
  const runtime = path.dirname(dir), instance = path.dirname(runtime), kind = path.dirname(instance);
  if (path.basename(kind) === "processes") return path.join(path.dirname(kind),"summaries",path.basename(instance),path.basename(runtime),path.basename(dir)+".json");
  return path.join(path.dirname(path.dirname(runtime)),"summaries",path.basename(runtime),path.basename(dir)+".json");
}
export class ExecutionOutput {
  constructor(location, kind) {
    this.id = randomUUID();
    this.dir = path.join(location.base, this.id);
    this.anchor = location.anchor;
    this.activityId = location.activityId;
    this.kind = kind;
    this.startedAt = new Date().toISOString();
    this.buffers = { stdout: "", stderr: "" };
    this.lengths = { stdout: 0, stderr: 0 };
    this.spilled = false;
    this.closed = false;
    this.logError = null;
  }
  metadata(extra = {}) {
    return { schema: 1, executionId: this.id, instanceId, runtimeId, activityId: this.activityId,
      kind: this.kind, pid: this.pid, parentExitedAt: this.parentExitedAt || null, startedAt: this.startedAt, closedAt: this.closedAt || null,
      closed: this.closed, exitCode: this.exitCode ?? null, lengths: this.lengths, logError: this.logError, ...extra };
  }
  saveMetadata() {
    if (!this.spilled) return;
    const file = path.join(this.dir, "metadata.json");
    const tmp = file + "." + randomUUID() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.metadata()), { flag: "wx" });
    try { fs.renameSync(tmp, file); } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  spill() {
    if (this.spilled) return;
    safeMkdir(this.dir, this.anchor);
    for (const key of ["stdout","stderr"]) fs.writeFileSync(path.join(this.dir, key + ".log"), this.buffers[key], { flag: "wx", encoding: "utf8" });
    this.spilled = true;
    this.buffers = { stdout: "", stderr: "" };
    this.saveMetadata();
  }
  append(key, value) {
    if (!value) return;
    // StringDecoder is provided by setEncoding on each child stream.
    this.lengths[key] += value.length;
    if (this.spilled && !this.logError) {
      try { fs.appendFileSync(path.join(this.dir, key + ".log"), value, "utf8"); }
      catch (e) { this.logError = e.message; this.buffers[key] += value; }
    } else {
      this.buffers[key] += value;
      if (!this.spilled && !this.logError && this.buffers.stdout.length + this.buffers.stderr.length > MEMORY_CHARS) {
        try { this.spill(); } catch (e) { this.logError = e.message; }
      }
    }
  }
  complete(code, archive = false) {
    this.closed = true;
    this.closedAt = new Date().toISOString();
    this.exitCode = code;
    try {
      if (archive && !this.spilled && !this.logError) this.spill();
      this.saveMetadata();
    } catch (e) { this.logError = e.message; }
  }
  full(key) {
    // Disk-backed sessions preserve complete output; on write failure expose the error.
    const file = path.join(this.dir, key + ".log");
    let disk = "";
    if (this.spilled) {
      try { disk = fs.readFileSync(file, "utf8"); }
      catch (e) {
        const summary = summaryLocation(this.dir);
        if (e.code === "ENOENT" && fs.existsSync(summary)) throw new Error("Log bruto expirado; resumo: " + summary);
        throw e;
      }
    }
    return disk + this.buffers[key];
  }
  async page(key, maxChars, startOffset) {
    if (this.spilled && !this.logError) {
      const file = path.join(this.dir, key + ".log");
      const length = this.lengths[key];
      const from = startOffset ?? Math.max(0, length - maxChars);
      if (from > length) throw new Error("Offset excede a saída disponível.");
      const lower = Math.max(0, from-1), upper = Math.min(length, from+maxChars+1);
      let fd;
      try { fd = fs.openSync(file,"r"); }
      catch(e) {
        const summary = summaryLocation(this.dir);
        if(e.code==="ENOENT" && fs.existsSync(summary)) throw new Error("Log bruto expirado; resumo: " + summary);
        throw e;
      }
      const size=fs.fstatSync(fd).size;
      let window="",pos=0;
      if(size===0 || upper===0) fs.closeSync(fd);
      else {
        const stream=fs.createReadStream(file,{fd,autoClose:true,start:0,end:size-1,encoding:"utf8"});
        try {
          for await(const chunk of stream) {
            const next=pos+chunk.length;
            if(next>lower && pos<upper) window+=chunk.slice(Math.max(0,lower-pos),Math.min(chunk.length,upper-pos));
            pos=next;
            if(pos>=upper) break;
          }
        } finally { stream.destroy(); }
      }
      let a=from-lower,b=Math.min(window.length,from+maxChars-lower);
      if(a>0 && /[\uDC00-\uDFFF]/.test(window[a]||"") && /[\uD800-\uDBFF]/.test(window[a-1])) {
        if(startOffset!==undefined) throw new Error("Offset divide caractere Unicode.");
        a++;
      }
      if(b<window.length && /[\uD800-\uDBFF]/.test(window[b-1]||"") && /[\uDC00-\uDFFF]/.test(window[b])) b--;
      const start=lower+a,end=lower+b;
      return {text:window.slice(a,b),totalChars:length,returnedChars:end-start,startOffset:start,endOffset:end,
        truncated:start>0||end<length,hasBefore:start>0,hasMore:end<length,nextOffset:end<length?end:null};
    }
    const text = this.full(key);
    let from = startOffset ?? Math.max(0, text.length - maxChars);
    if (from > text.length) throw new Error("Offset excede a saída disponível.");
    if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from] || "") && /[\uD800-\uDBFF]/.test(text[from - 1])) {
      if (startOffset !== undefined) throw new Error("Offset divide caractere Unicode.");
      from++;
    }
    let end = Math.min(text.length, from + maxChars);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] || "") && /[\uDC00-\uDFFF]/.test(text[end])) end--;
    return { text: text.slice(from,end), totalChars: text.length, returnedChars: end-from, startOffset: from, endOffset: end,
      truncated: from > 0 || end < text.length, hasBefore: from > 0, hasMore: end < text.length,
      nextOffset: end < text.length ? end : null };
  }
}
