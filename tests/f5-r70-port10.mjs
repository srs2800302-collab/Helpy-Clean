// Install only on an isolated, read-only emulator. The release APK is pinned,
// and the instrumentation APK is built from the same candidate's native sources.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
const run=promisify(execFile);
const [avd,apiText,apk,testApk,out]=process.argv.slice(2);assert.ok(out);
const api=Number(apiText),sdk=process.env.ANDROID_HOME;assert.ok(sdk&&[28,35].includes(api));
const serial='emulator-5580',tool=sdk+'/platform-tools/adb',pkg='org.helpy.helpy_mobile.localtest';
const runner=pkg+'.test/org.helpy.helpy_mobile.NotificationQualification';
const adb=(...args)=>run(tool,['-s',serial,...args],{timeout:180000,maxBuffer:32*1024*1024});
await mkdir(out,{recursive:true});
assert.ok(!(await run(tool,['devices'])).stdout.split('\n').some(line=>line.startsWith(serial+'\t')),'Controlled emulator port already occupied');
const digest=createHash('sha256').update(await readFile(apk)).digest('hex');
const report={api,avd,apkSha256:digest,steps:[],status:'RUNNING'};
const record=()=>writeFile(out+'/runs.json',JSON.stringify(report,null,2)+'\n');
await record();
const emulator=spawn(sdk+'/emulator/emulator',['-avd',avd,'-port','5580','-no-window','-no-audio','-no-snapshot','-read-only','-gpu','swiftshader_indirect','-memory','1536'],{stdio:['ignore','pipe','pipe']});
let emulatorLog='';
for(const stream of [emulator.stdout,emulator.stderr])stream.on('data',v=>{emulatorLog=(emulatorLog+v).slice(-16000);});
async function stage(name,action){
 try{const result=await action();report.steps.push({name,status:'PASS',result});console.log(name+': PASS');}
 catch(error){report.steps.push({name,status:'FAIL',error:String(error)});throw error;}
 finally{await record();}
}
async function instrument(scenario,pattern){
 const {stdout,stderr}=await adb('shell','am','instrument','-w','-r','-e','scenario',scenario,runner);
 await writeFile(out+'/'+scenario+'.log',stdout+stderr);
 assert.match(stdout,/INSTRUMENTATION_CODE: -1/);
 assert.match(stdout,pattern);
 return stdout.trim();
}
try{
 await stage('exact-release-installed',async()=>{
  const until=Date.now()+150000;let started=false;
  while(Date.now()<until&&!started){if(emulator.exitCode!==null)throw Error('Emulator terminated');started=await adb('shell','getprop','sys.boot_completed').then(r=>r.stdout.trim()==='1',()=>false);if(!started)await delay(1000);}
  assert.ok(started);assert.equal(Number((await adb('shell','getprop','ro.build.version.sdk')).stdout.trim()),api);
  assert.match((await adb('install','-r',apk)).stdout,/Success/);
  assert.match((await adb('install','-r',testApk)).stdout,/Success/);
  assert.match((await adb('shell','pm','clear',pkg)).stdout,/Success/);
  const remote=(await adb('shell','pm','path',pkg)).stdout.trim().replace(/^package:/,'');assert.ok(remote.endsWith('/base.apk'));
  await adb('pull',remote,out+'/installed.apk');
  const actual=createHash('sha256').update(await readFile(out+'/installed.apk')).digest('hex');assert.equal(actual,digest);
  // Exact package identity proof is retained; do not duplicate APK bytes.
  await (await import('node:fs/promises')).unlink(out+'/installed.apk');
  return {api,digest};
 });
 if(api>=33)await stage('notification-permission-denied',async()=>{
  await adb('shell','pm','revoke',pkg,'android.permission.POST_NOTIFICATIONS');
  return instrument('deny',/native notification permission denied: no OS notification/);
 });
 await stage('notification-allowed-os-delivery',async()=>{
  if(api>=33)await adb('shell','pm','grant',pkg,'android.permission.POST_NOTIFICATIONS');
  return instrument('allow',/three channels, matching chat silent, other\/background, deduplication, stale binding rejected, tap fenced/);
 });
 await stage('network-location-granted',async()=>{
  await adb('shell','pm','grant',pkg,'android.permission.ACCESS_COARSE_LOCATION');
  await adb('shell','appops','set',pkg,'android:mock_location','allow');
  try{return await instrument('location',/controlled network provider, resolved coordinate/);}
  finally{await adb('shell','appops','set',pkg,'android:mock_location','default');}
 });
 report.status='PASS_PORT10_TARGETED_NATIVE_NOT_F5_ACCEPTANCE';
}catch(error){report.status='FAIL';report.failure=String(error);throw error;}
finally{
 await record();await writeFile(out+'/emulator.log',emulatorLog);
 if(emulator.exitCode===null){await adb('emu','kill').catch(()=>{});if(emulator.exitCode===null)await Promise.race([once(emulator,'exit'),delay(5000)]);if(emulator.exitCode===null)emulator.kill('SIGTERM');}
}
