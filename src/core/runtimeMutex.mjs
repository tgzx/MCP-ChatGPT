import net from 'node:net';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';

// Windows named pipe is an OS-owned exclusive listener. No protocol or data
// exchange; clients are immediately disconnected. Closing/crashing releases it.
// A collision or access denial fails closed. This is cooperative, same host only.
function pipeName(key){
 return '\\\\.\\pipe\\mcp-chatgpt-file-v16-'+createHash('sha256').update(key).digest('hex');
}
function listen(name){
 return new Promise((resolve,reject)=>{
  const server=net.createServer(socket=>socket.destroy());
  const fail=e=>{server.removeListener('listening',ready);reject(e);};
  const ready=()=>{server.removeListener('error',fail);server.on('error',()=>{});resolve(server);};
  server.once('error',fail);server.once('listening',ready);
  server.listen(name);
 });
}
export async function withRuntimeMutex(key,fn,{timeoutMs=15000}={}){
 // MCP is a Windows application; other OS retain the original in-process lock.
 if(process.platform!=='win32')return fn();
 const name=pipeName(key),deadline=performance.now()+timeoutMs;
 let server;
 for(;;){
  try{server=await listen(name);break;}
  catch(e){
   if(e.code!=='EADDRINUSE')throw Object.assign(new Error('Falha ao adquirir mutex local: '+e.code),{reason:'mutex_unavailable',cause:e});
   if(performance.now()>=deadline)throw Object.assign(new Error('Arquivo ocupado por outra instancia MCP; releia antes de tentar novamente.'),{reason:'file_busy'});
   await sleep(Math.min(40,Math.max(1,deadline-performance.now())));
  }
 }
 try{return await fn();}
 finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
