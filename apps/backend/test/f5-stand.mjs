import {spawn} from 'node:child_process';
import path from 'node:path';

export async function startStand(directory,{port=0,barrier=null,now=null,restoreSnapshotId=null}={}){
  const child=spawn(process.execPath,[new URL('./f5-mobile-address-server.mjs',import.meta.url).pathname],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,NODE_ENV:'test',HELPY_F5_TEST_ONLY:'true',HELPY_F5_SUPPORT_PHOTOS:'true',HELPY_F5_STORAGE:path.resolve(directory),HELPY_F5_PROCESS_BARRIER:JSON.stringify(barrier),HELPY_F5_TEST_NOW:now===null?'':String(now),HELPY_F5_RESTORED_SNAPSHOT:restoreSnapshotId??'',PORT:String(port)},stdio:['ignore','pipe','pipe']});
  let errors='',output='';const closed=new Promise(resolve=>child.once('close',resolve));child.stderr.on('data',bytes=>{errors+=bytes;if(errors.length>1024*1024)child.kill('SIGKILL');});
  let ready;try{ready=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Controlled stand startup timeout'));},30000);
    child.stdout.on('data',bytes=>{output+=bytes;if(output.length>4096){clearTimeout(timer);child.kill('SIGKILL');reject(new Error('Unexpected stand output'));return;}if(output.includes('\n')){clearTimeout(timer);try{const value=JSON.parse(output.split('\n')[0]);if(!Number.isSafeInteger(value.port)||value.port<1)throw new Error();resolve(value);}catch{reject(new Error('Invalid controlled stand readiness'));}}});
    child.once('error',()=>{clearTimeout(timer);reject(new Error('Controlled stand unavailable'));});child.once('exit',()=>{clearTimeout(timer);reject(new Error('Controlled stand exited during startup'));});
  });}catch(error){child.kill('SIGKILL');await closed;throw new Error(`${error.message}; exit=${child.exitCode}; signal=${child.signalCode}; stderr=${errors.slice(-4096)||'<empty>'}; stdout=${output.slice(-1024)||'<empty>'}`,{cause:error});}
  const origin=`http://127.0.0.1:${ready.port}`;
  return {origin,port:ready.port,child,errors:()=>errors,
    async control(route,input,token){const response=await fetch(`${origin}/api/v1/test/${route}`,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},body:JSON.stringify(input),signal:AbortSignal.timeout(60000)});const result=await response.json();if(response.status!==200||result.ok!==true)throw new Error('Controlled stand action refused');return result.value;},
    async stop(signal='SIGTERM'){if(child.exitCode!==null||child.signalCode!==null)return;child.kill(signal);let timer;await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(()=>{child.kill('SIGKILL');resolve();},5000);})]);clearTimeout(timer);await closed;},
  };
}
if(import.meta.main){
  if(!process.env.HELPY_F5_STORAGE)throw new Error('An isolated HELPY_F5_STORAGE directory is required');
  const stand=await startStand(process.env.HELPY_F5_STORAGE,{port:Number(process.env.PORT??3000)});process.stdout.write(JSON.stringify({port:stand.port})+'\n');
  process.once('SIGINT',()=>{void stand.stop();});process.once('SIGTERM',()=>{void stand.stop();});
}
