import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const directory=await mkdtemp(join(tmpdir(),'qa-lifecycle-'));
const port=Number(process.env.QA_LIFECYCLE_PORT || 14310);
const base=`http://127.0.0.1:${port}`;
const env={...process.env,PORT:String(port),QA_DATA_DIR:directory,QA_LLM_API_KEY:'',QA_LLM_MODEL:''};
const start=()=>spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:process.cwd(),env,stdio:['ignore','pipe','pipe']});
const server=start(); let serverOutput=''; server.stdout.on('data',b=>serverOutput+=b);server.stderr.on('data',b=>serverOutput+=b);
const wait=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
async function call(route,body){const response=await fetch(base+route,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const value=await response.json();return {response,value};}
try {
  let ready=false;
  for(let i=0;i<40;i++){try{if((await call('/api/health')).response.ok){ready=true;break;}}catch{}await wait(250);}
  assert.ok(ready,serverOutput);
  const config={name:'isolated lifecycle verification',target:'web',url:`${base}/demo`,maxSteps:100,maxDurationSeconds:120,requirements:''};
  const running=(await call('/api/runs',config)).value;
  const queued=[];
  for(let i=0;i<9;i++){
    const result=await call('/api/runs',config);assert.equal(result.response.status,201);queued.push(result.value.id);
  }
  assert.equal((await call('/api/runs',config)).response.status,429);
  const second=start();let secondOutput='';second.stderr.on('data',b=>secondOutput+=b);
  const exit=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{second.kill('SIGTERM');reject(new Error('Second instance did not exit'));},8000);second.on('close',code=>{clearTimeout(timer);resolve(code);});});
  assert.equal(exit,1,secondOutput);
  assert.match(secondOutput,/EADDRINUSE/);
  assert.equal((await call(`/api/runs/${queued[0]}`)).value.status,'queued','Duplicate startup must not modify the existing queue');
  for(const id of queued) assert.equal((await call(`/api/runs/${id}/cancel`,{})).value.status,'cancelled');
  const replacement=await call('/api/runs',config);assert.equal(replacement.response.status,201,'Cancelled queue entries must free capacity');
  await call(`/api/runs/${replacement.value.id}/cancel`,{});
  await call(`/api/runs/${running.id}/cancel`,{});
  console.log('PASS: bounded queue, cancelled capacity release, duplicate-start data protection, graceful shutdown. Isolated data directory.');
} finally {
  server.kill('SIGTERM');
  await new Promise(resolve=>{if(server.exitCode!==null)return resolve();const timer=setTimeout(()=>{server.kill('SIGKILL');resolve();},5000);server.on('close',()=>{clearTimeout(timer);resolve();});});
  await rm(directory,{recursive:true,force:true});
}
