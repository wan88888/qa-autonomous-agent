import assert from 'node:assert/strict';
const base = process.env.QA_TEST_BASE || 'http://127.0.0.1:4310';
async function api(path, body) {
  const response=await fetch(base+path,{...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
  const value=await response.json();
  if(!response.ok) throw new Error(`${path}: ${response.status} ${value.error}`);
  return value;
}
async function finished(id) {
  for(let i=0;i<180;i++) {
    const run=await api(`/api/runs/${id}`);
    if(!['queued','running'].includes(run.status)) return run;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw new Error('Task did not finish within 90s');
}
const caps=await api('/api/health');
assert.equal(caps.browser,true,'Installed Chromium required for the smoke test');
let original=process.argv[2] ? await api(`/api/runs/${process.argv[2]}`) : await finished((await api('/api/runs',{name:'自动验收 · 沙盒',target:'web',url:caps.demoUrl,requirements:'验证沙盒固定缺陷',maxSteps:30,maxDurationSeconds:90})).id);
assert.equal(original.status,'completed');
assert.equal(original.issues.filter(i=>i.status==='confirmed').length,2);
assert.ok(original.issues.some(i=>i.type==='javascript'&&i.status==='confirmed'));
assert.ok(original.issues.some(i=>i.type==='http'&&i.status==='confirmed'));
assert.ok(original.cases.some(c=>c.status==='passed'));
assert.ok(original.steps.length<=original.config.maxSteps);
for(const artifact of original.artifacts) assert.equal((await fetch(base+artifact)).status,200,artifact);
const replay=await api(`/api/runs/${original.id}/replay`,{});
const cancel=await api('/api/runs',{name:'自动验收 · 取消任务',target:'web',url:caps.demoUrl,requirements:'',maxSteps:10,maxDurationSeconds:30});
assert.equal((await api(`/api/runs/${cancel.id}/cancel`,{})).status,'cancelled');
const replayed=await finished(replay.id);
assert.equal(replayed.parentRunId,original.id);
assert.equal(replayed.status,'completed');
assert.equal(replayed.issues.filter(i=>i.status==='confirmed').length,2);
assert.equal((await api(`/api/runs/${cancel.id}`)).status,'cancelled');
const plan=await api('/api/mobile/plan',{appId:'com.example.qa',requirements:'登录失败应提示错误。首页能展示列表。'});
assert.equal(plan.cases.length,2);
assert.ok(plan.cases.every(c=>c.status==='pending'));
const badFlow=await api('/api/runs',{name:'自动验收 · 非法 Flow',target:'android',appId:'com.example.qa',requirements:'禁止执行脚本',mobileFlow:'appId: com.example.qa\n---\n- launchApp\n- runScript: /tmp/no.js\n',maxSteps:10,maxDurationSeconds:30});
assert.equal((await finished(badFlow.id)).status,'blocked');
assert.equal((await fetch(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'bad',target:'web',url:'file:///etc/passwd',maxSteps:10,maxDurationSeconds:30})})).status,400);
assert.equal((await fetch(base+'/api/runs',{headers:{Origin:'https://untrusted.example'}})).status,403);
assert.equal((await fetch(base+'/api/runs/missing')).status,404);
assert.equal((await fetch(base+`/api/runs/${original.id}/report?format=markdown`)).status,200);
assert.equal((await fetch(base+`/api/runs/${original.id}/cases?format=playwright`)).status,200);
console.log(JSON.stringify({result:'passed',original:original.id,replay:replayed.id,confirmed:2,artifacts:original.artifacts.length,checks:['real Chromium exploration','fresh-context reproduction','saved-path replay','all artifact URLs','queue cancellation','Android pending plan','unsafe Flow rejection','invalid URL rejection','cross-site rejection','report export']},null,2));
