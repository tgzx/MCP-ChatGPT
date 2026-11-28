import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec=promisify(execFile);
export async function terminateLiveTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if(process.platform==="win32"){
    try{await exec("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,timeout:10000});}
    catch(e){if(child.exitCode===null&&child.signalCode===null)throw e;}
  }else child.kill();
}
