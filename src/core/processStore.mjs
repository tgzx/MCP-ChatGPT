import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendLog } from "./logger.mjs";
import { normalizePath } from "./paths.mjs";
import { ExecutionOutput, executionLocation } from "./executionOutput.mjs";

const exec = promisify(execFile);
const sessions = new Map();
const active = new Set();
const GRACE_MS = 750;
function shellArgs(config, command) {
  const executable = config.shell?.command || "powershell.exe";
  const args = Array.isArray(config.shell?.args) ? [...config.shell.args] : ["-NoLogo","-NoProfile","-Command"];
  // Only set console encoding for the native Windows PowerShell command form.
  if (/(^|[\\/])powershell(?:\.exe)?$/i.test(executable) && /^-command$/i.test(args.at(-1) || "")) {
    command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + command;
  }
  return { executable, args: [...args, command] };
}

export async function spawnExecution(command, options = {}, kind = "start_ps") {
  const config = options.config || {};
  const cwd = normalizePath(options.cwd || process.cwd());
  const location = await executionLocation(config, options);
  const output = new ExecutionOutput(location, kind);
  const { executable, args } = shellArgs(config, command);
  const child = spawn(executable, args, { cwd, windowsHide: config.shell?.windowsHide !== false });
  output.pid = child.pid;
  const session = {
    sessionId: output.id, pid: child.pid, cwd, command, startedAt: output.startedAt, config,
    exited: false, exitCode: null, parentExited: false, output, child, kind, activityId: output.activityId
  };
  active.add(session);
  // Attach listeners before awaiting spawn to avoid missing short-lived command output.
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => output.append("stdout", data));
  child.stderr.on("data", data => output.append("stderr", data));
  child.stdin.on("error", () => {});
  session.exit = new Promise(resolve => child.once("exit", (code, signal) => {
    session.parentExited = true;
    session.parentExitedAt = Date.now();
    output.parentExitedAt = new Date(session.parentExitedAt).toISOString();
    session.exitCode = code ?? signal;
    resolve(session.exitCode);
  }));
  session.close = new Promise(resolve => child.once("close", (code, signal) => {
    session.exited = true; session.parentExited = true;
    session.exitCode = code ?? signal;
    output.complete(session.exitCode, kind === "start_ps" || session.retained);
    active.delete(session);
    session.child = null;
    resolve(session.exitCode);
  }));
  try {
    await new Promise((resolve,reject) => { child.once("spawn",resolve); child.once("error",reject); });
  } catch (e) {
    active.delete(session);
    throw new Error("Falha ao iniciar shell em " + cwd + ": " + e.message);
  }
  child.on("error", e => { output.logError = e.message; });
  session.pid = child.pid;
  output.pid = child.pid;
  await appendLog(kind, { cwd, sessionId: session.sessionId, pid: session.pid, activityId: session.activityId });
  return session;
}
function retain(session) {
  session.retained = true;
  sessions.set(session.sessionId, session);
  if (session.exited && !session.output.spilled && !session.output.logError) {
    try { session.output.spill(); } catch (e) { session.output.logError = e.message; }
  }
}
export async function startShellProcess(command, options = {}) {
  const session = await spawnExecution(command, options);
  retain(session);
  return session;
}
export function readProcessSession(sessionId, config) {
  const session = sessions.get(String(sessionId));
  if (!session || config && session.config !== config) throw new Error("Sessão não encontrada: " + sessionId);
  return session;
}
export function sessionMetadata(s) {
  return { sessionId: s.sessionId, pid: s.pid, cwd: s.cwd, command: s.command,
    startedAt: s.startedAt, exited: s.exited, parentExited: s.parentExited, exitCode: s.exitCode,
    activityId: s.activityId, kind: s.kind, stdoutChars: s.output.lengths.stdout, stderrChars: s.output.lengths.stderr,
    logError: s.output.logError, logPath: s.output.spilled ? s.output.dir : undefined, descendantsStopped: s.descendantsStopped };
}
export function listProcessSessions({ detailed = true, activityId, config, includePs = false } = {}) {
  return [...sessions.values()].filter(s => (!config || s.config === config) && (includePs || s.kind === "start_ps") && (activityId === undefined || s.activityId === activityId)).map(s => {
    const meta = sessionMetadata(s);
    if (!detailed) return meta;
    try { return { ...meta, stdout: s.output.full("stdout"), stderr: s.output.full("stderr") }; }
    catch (e) { return { ...meta, outputUnavailable: e.message }; }
  });
}
export async function processPage(s, maxChars, stdoutOffset, stderrOffset) {
  const stdout = await s.output.page("stdout", maxChars, stdoutOffset);
  const stderr = await s.output.page("stderr", maxChars, stderrOffset);
  const {text: out, ...outInfo} = stdout;
  const {text: err, ...errInfo} = stderr;
  const partial = outInfo.truncated || errInfo.truncated || !s.exited;
  return { ...sessionMetadata(s), stdout: out, stderr: err, ...(partial || stdoutOffset !== undefined || stderrOffset !== undefined ? {
    stdoutInfo: outInfo, stderrInfo: errInfo,
    continuation: "Para recuperar o início, use stdoutOffset:0 e stderrOffset:0 em read_process; depois use endOffset de cada canal. Saída pode crescer enquanto ativo."
  } : {}) };
}
async function killOwnedTree(s) {
  if (s.parentExited || s.child.exitCode !== null || s.child.signalCode !== null) {
    if (process.platform !== "win32") {
      if (!s.exited) throw new Error("Processo pai encerrado; descendentes ainda mantêm canais abertos. Encerramento seguro não comprovado.");
      return;
    }
    // Resolve only descendants observed with a creation timestamp within their original
    // parent's lifetime. Never call taskkill against an already exited parent PID.
    const start = Date.parse(s.startedAt);
    const end = s.parentExitedAt ?? Date.now();
    const script = [
      "$ErrorActionPreference='Stop';",
      "$rootPid=" + Number(s.pid) + ";",
      "$start=[DateTimeOffset]::FromUnixTimeMilliseconds(" + start + ").LocalDateTime;",
      "$end=[DateTimeOffset]::FromUnixTimeMilliseconds(" + end + ").LocalDateTime;",
      "$rows=@(Get-CimInstance Win32_Process);",
      "$owned=@{}; $parents=@(@{pid=$rootPid;min=$start;max=$end});",
      "while($parents.Count -gt 0){$p=$parents[0];$parents=@($parents|Select-Object -Skip 1);foreach($row in $rows){",
      "if($row.ParentProcessId -eq $p.pid -and $row.ProcessId -ne $rootPid -and $row.CreationDate -ge $p.min -and $row.CreationDate -le $p.max -and -not $owned.ContainsKey([int]$row.ProcessId)){",
      "$owned[[int]$row.ProcessId]=$row;$parents+=@{pid=$row.ProcessId;min=$row.CreationDate;max=(Get-Date)} }}};",
      "$stopped=0; foreach($row in @($owned.Values|Sort-Object CreationDate -Descending)){",
      "$current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.ProcessId);",
      "if($current -and $current.CreationDate -eq $row.CreationDate){",
      "$proc=Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue;",
      "if($proc -and [Math]::Abs(($proc.StartTime-$row.CreationDate).TotalMilliseconds) -lt 100){$proc.Kill();$stopped++}}};",
      "Write-Output $stopped"
    ].join(" ");
    const encoded = Buffer.from(script,"utf16le").toString("base64");
    const r = await exec("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",encoded],{windowsHide:true,timeout:20000});
    s.descendantsStopped = Number(r.stdout.trim()) || 0;
    if (!s.exited && !s.descendantsStopped) throw new Error("Nenhum descendente identificado com segurança; canais ainda abertos.");
    return;
  }
  if (process.platform === "win32") {
    try { await exec("taskkill.exe", ["/PID", String(s.pid), "/T", "/F"], { windowsHide: true, timeout: 10000 }); }
    catch (e) {
      if (!s.parentExited && s.child.exitCode === null) throw new Error("Falha ao encerrar árvore: " + e.message);
    }
  } else s.child.kill();
}
export async function stopProcessSession(sessionId, config) {
  const session = readProcessSession(sessionId, config);
  await killOwnedTree(session);
  await appendLog("stop_process", { sessionId, pid: session.pid });
  return session;
}
export async function runManagedShell(command, options = {}) {
  const config = options.config || {};
  const timeoutMs = Math.min(Number(options.timeoutMs || config.defaultCommandTimeoutMs || 60000), Number(config.maxCommandTimeoutMs || 300000));
  const s = await spawnExecution(command, options, "ps");
  let timer, grace;
  const event = await Promise.race([
    s.close.then(code => ({ code })),
    s.exit.then(code => new Promise(resolve => { grace = setTimeout(() => resolve({ code, pending: !s.exited }), GRACE_MS); })),
    new Promise(resolve => { timer = setTimeout(() => resolve({ code: "TIMEOUT", timeout: true }), timeoutMs); })
  ]);
  clearTimeout(timer); clearTimeout(grace);
  if (event.timeout) {
    try { await killOwnedTree(s); } catch (e) { s.output.logError = e.message; }
  }
  const max = options.maxChars ?? config.maxOutputChars ?? 120000;
  if (!s.exited || s.output.spilled || s.output.lengths.stdout > max || s.output.lengths.stderr > max) retain(s);
  const page = await processPage(s, max);
  return {
    exitCode: event.code, stdout: page.stdout,
    stderr: page.stderr + (event.timeout ? "\nTimeout após " + timeoutMs + "ms." : ""),
    ...(s.retained ? { sessionId: s.sessionId, parentExited: s.parentExited, outputPending: !s.exited,
      stdoutInfo: page.stdoutInfo, stderrInfo: page.stderrInfo, logError: s.output.logError, logPath: s.output.spilled ? s.output.dir : undefined,
      continuation: "Use read_process com sessionId e offsets para recuperar a saída original." } : {})
  };
}
export async function shutdownTemporaryExecutions() {
  const targets = [...active].filter(s => s.kind === "ps" && !s.parentExited);
  return Promise.allSettled(targets.map(killOwnedTree));
}
