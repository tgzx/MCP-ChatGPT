import { loadConfig } from "../src/core/config.mjs";
import { cleanupLogs } from "../src/core/logRetention.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const args=process.argv.slice(2);
if(args.some(a=>!["--apply","--dry-run"].includes(a)&&!/^--days=\d+$/.test(a))||args.includes("--apply")&&args.includes("--dry-run"))throw new Error("Use --dry-run (padrão) ou --apply explicitamente, e --days=14 opcional.");
const days=Number(args.find(a=>a.startsWith("--days="))?.split("=")[1]||14);
const config=await loadConfig();
let rows=[];
if(process.platform==="win32"){
  // Fail closed if process inventory cannot be obtained.
  const cmd="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='created';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress";
  const r=await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-Command",cmd],{windowsHide:true,timeout:20000,maxBuffer:16*1024*1024});
  rows=JSON.parse(r.stdout);if(!Array.isArray(rows))rows=[rows];
}
const result=await cleanupLogs(config,{apply:args.includes("--apply"),days,isActive:async m=>{
  // Missing process identity is uncertain: protect it rather than guess.
  if(!Number.isInteger(m.pid)||!m.parentExitedAt)return true;
  if(process.platform!=="win32"){try{process.kill(m.pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
  const start=Date.parse(m.startedAt),end=Date.parse(m.parentExitedAt);
  return rows.some(r=>Number(r.ProcessId)===m.pid&&Date.parse(r.created)>=start&&Date.parse(r.created)<=end ||
    Number(r.ParentProcessId)===m.pid&&Date.parse(r.created)>=start&&Date.parse(r.created)<=end);
}});
console.log(JSON.stringify(result,null,2));
if(result.errors.length)process.exitCode=1;
