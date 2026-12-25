import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, stat, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { loadSettings, saveSettings, publicSettings, testIntegration } from '../server/settings.js';
import { scopeStorageState, importAuthProfile, listAuthProfiles, loadAuthState } from '../server/auth.js';
import { parseIosDevices } from '../server/devices.js';
import { runSchema } from '../server/validation.js';
import { runIOS } from '../server/runners/android.js';
import { runWeb } from '../server/runners/web.js';
import type { RunRecord, RunnerContext } from '../src/shared/types.js';
const cookie=(domain:string)=>({name:'session',value:'fixture-secret',domain,path:'/',expires:-1,httpOnly:true,secure:false,sameSite:'Lax' as const});
async function isolated(fn:(dir:string)=>Promise<void>){const old={...process.env};const dir=await mkdtemp(join(tmpdir(),'qa-config-'));process.env.QA_DATA_DIR=dir;delete process.env.QA_LLM_API_KEY;delete process.env.QA_LLM_MODEL;delete process.env.QA_LLM_BASE_URL;try{loadSettings();await fn(dir);}finally{for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];Object.assign(process.env,old);await rm(dir,{recursive:true,force:true});}}
const record=(target:'web'|'ios'):RunRecord=>({id:'fixture',config:{target,name:'fixture',requirements:'Verify page',appId:'com.example.ios-app',maxSteps:12,maxDurationSeconds:30},status:'running',createdAt:new Date().toISOString(),planner:'rules',cases:[],issues:[],steps:[],states:[],logs:[],artifacts:[]});
const context=(run:RunRecord,artifactsDir:string):RunnerContext=>({run,artifactsDir,signal:new AbortController().signal,update:patch=>Object.assign(run,patch),log:(message,level='info')=>run.logs.push({message,level,timestamp:new Date().toISOString()})});

test('settings mask secrets, persist private files, reject unknown keys and require a new key when changing providers',async()=>isolated(async dir=>{
  saveSettings({QA_LLM_API_KEY:'fixture-secret',QA_LLM_MODEL:'test',QA_LLM_BASE_URL:'https://first.example/v1'});
  assert(!JSON.stringify(publicSettings()).includes('fixture-secret'));assert.equal(publicSettings().secrets.QA_LLM_API_KEY,true);
  assert.equal((await stat(join(dir,'settings.json'))).mode&0o777,0o600);
  assert.throws(()=>saveSettings({PATH:'/bad'}));
  assert.throws(()=>saveSettings({QA_LLM_BASE_URL:'https://next.example/v1'}),/重新填写/);
  assert.throws(()=>saveSettings({QA_LLM_BASE_URL:''}),/重新填写/);
  delete process.env.QA_LLM_API_KEY;loadSettings();assert.equal(process.env.QA_LLM_API_KEY,'fixture-secret');
  saveSettings({QA_LLM_BASE_URL:'https://next.example/v1',QA_LLM_API_KEY:''});assert.equal(publicSettings().secrets.QA_LLM_API_KEY,false);
}));

test('connection test checks JSON response and does not expose provider response bodies',async t=>isolated(async()=>{
  saveSettings({QA_LLM_API_KEY:'fixture-secret',QA_LLM_MODEL:'test',QA_LLM_BASE_URL:'https://model.example/v1'});
  let status=200;let content='{"ok":true}';
  t.mock.method(globalThis,'fetch',async(input:unknown,init:RequestInit)=>{assert.equal(String(input),'https://model.example/v1/chat/completions');assert.equal(init.redirect,'error');return new Response(JSON.stringify({choices:[{message:{content}}]}),{status});});
  assert.equal((await testIntegration('llm')).ok,true);content='no';await assert.rejects(testIntegration('llm'),/JSON/);
  status=401;await assert.rejects(testIntegration('llm'),/HTTP 401/);
}));

test('login profiles scope cookies and localStorage, return metadata only and reject cross-origin use',async()=>isolated(async dir=>{
  const state={cookies:[cookie('127.0.0.1'),cookie('unrelated.example')],origins:[{origin:'http://127.0.0.1:4310',localStorage:[{name:'token',value:'fixture-secret'}]},{origin:'https://unrelated.example',localStorage:[{name:'other',value:'private'}]}]};
  const filtered=scopeStorageState(state,'http://127.0.0.1:4310');assert.equal(filtered.cookies.length,1);assert.equal(filtered.origins.length,1);
  const profile=await importAuthProfile({name:'Fixture',url:'http://127.0.0.1:4310/demo',state});
  assert(!JSON.stringify(listAuthProfiles()).includes('fixture-secret'));assert.equal(loadAuthState(profile.id,'http://127.0.0.1:4310/demo').cookies.length,1);
  assert.throws(()=>loadAuthState(profile.id,'https://unrelated.example'),/不一致/);assert.throws(()=>loadAuthState('../settings','http://127.0.0.1:4310'),/不存在/);
  assert.equal((await stat(join(dir,'auth',`${profile.id}.json`))).mode&0o777,0o600);
}));

test('iOS parser excludes unavailable devices; validation accepts iOS bundle IDs',()=>{
  const devices=parseIosDevices(JSON.stringify({devices:{runtime:[{udid:'12345678-1234-4234-8234-123456789abc',name:'iPhone',state:'Booted'},{udid:'22345678-1234-4234-8234-123456789abc',name:'Old',state:'Shutdown',isAvailable:false}]}}));
  assert.equal(devices.length,1);assert.equal(devices[0].platform,'ios');
  assert.equal(runSchema.parse({...record('ios').config,mobileFlow:'appId: com.example.ios-app\n---\n- launchApp'}).target,'ios');
});

test('iOS executes only the selected booted simulator and requires a real JUnit result',async()=>isolated(async dir=>{
  const id='12345678-1234-4234-8234-123456789abc';
  const xcrun=join(dir,'xcrun');await writeFile(xcrun,`#!${process.execPath}\nconsole.log(${JSON.stringify(JSON.stringify({devices:{runtime:[{udid:id,name:'iPhone',state:'Booted'}]}}))});`);await chmod(xcrun,0o755);
  const maestro=join(dir,'maestro');await writeFile(maestro,`#!${process.execPath}\nimport {writeFileSync} from 'node:fs';if(process.argv[process.argv.indexOf('--device')+1]!==${JSON.stringify(id)})process.exit(2);writeFileSync(process.argv[process.argv.indexOf('--output')+1],'<testsuite><testcase name="launch"/></testsuite>');`);await chmod(maestro,0o755);
  process.env.PATH=`${dir}:${process.env.PATH}`;process.env.MAESTRO_BIN=maestro;
  const run=record('ios');run.config.deviceId=id;await runIOS(context(run,join(dir,'artifacts')));assert.equal(run.status,'completed');assert.equal(run.cases.filter(c=>c.status==='passed').length,1);assert.match(run.cases.at(-1)!.precondition,/Xcode/);
  const missing=record('ios');missing.config.deviceId='not-booted';await runIOS(context(missing,join(dir,'blocked')));assert.equal(missing.status,'blocked');assert.equal(missing.cases.filter(c=>c.status==='passed').length,0);
}));

test('Web runner carries saved authentication into independent verification contexts',async()=>isolated(async dir=>{
  const seen:string[]=[];
  const server=createServer((req,res)=>{seen.push(req.headers.cookie||'');res.setHeader('Content-Type','text/html');if(req.headers.cookie?.includes('session=fixture-secret'))res.end('<title>Authenticated fixture</title><h1>Private page</h1><script>throw new Error("authenticated fixture failure")</script>');else{res.statusCode=401;res.end('<h1>Unauthorized</h1>');}});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const address=server.address() as {port:number};const url=`http://127.0.0.1:${address.port}`;process.env.QA_ALLOWED_ORIGINS=url;
    const profile=await importAuthProfile({name:'Fixture',url,state:{cookies:[cookie('127.0.0.1')],origins:[]}});
    const run=record('web');run.config.url=url;run.config.authProfileId=profile.id;await runWeb(context(run,join(dir,'artifacts')));
    assert.equal(run.status,'completed');assert(seen.length>=2);assert(seen.every(c=>c.includes('session=fixture-secret')));assert(run.issues.some(i=>i.status==='confirmed'&&i.title.includes('authenticated fixture failure')));
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}));
