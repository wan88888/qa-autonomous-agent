import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, validateTargetUrl, validateRequestUrl, demoOrigin } from '../server/policy.js';
import { runSchema } from '../server/validation.js';

test('private, reserved and mapped network ranges cannot become arbitrary targets', () => {
  for(const ip of ['127.0.0.1','10.0.0.1','172.16.0.1','192.168.0.1','169.254.169.254','100.64.0.1','0.0.0.0','::1','fc00::1','fe80::1','::ffff:127.0.0.1','::ffff:7f00:1','2001:db8::1']) assert.equal(isPrivateAddress(ip),true,ip);
  for(const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip),false,ip);
});
test('demo exception is restricted to the sandbox path, never the management API', async () => {
  await validateTargetUrl(`${demoOrigin()}/demo`);
  await validateRequestUrl(`${demoOrigin()}/demo/catalog`,`${demoOrigin()}/demo`);
  await assert.rejects(validateRequestUrl(`${demoOrigin()}/api/runs`,`${demoOrigin()}/demo`),/demo/);
  await assert.rejects(validateRequestUrl('https://example.com/',`${demoOrigin()}/demo`),/同源/);
});
test('unsafe schemes, embedded credentials and localhost fail closed', async () => {
  for(const target of ['file:///etc/passwd','javascript:alert(1)','https://user:secret@example.com','http://localhost:9999','http://127.0.0.1:9999']) await assert.rejects(validateTargetUrl(target));
});
test('explicit private test origins do not enable unrelated services', async () => {
  process.env.QA_ALLOWED_ORIGINS='http://127.0.0.1:9999';
  try { await validateTargetUrl('http://127.0.0.1:9999/test'); await assert.rejects(validateTargetUrl('http://127.0.0.1:9998/test')); }
  finally { delete process.env.QA_ALLOWED_ORIGINS; }
});
test('run input validates budgets and Android execution prerequisites', () => {
  const base={name:'Smoke',target:'web',url:'https://example.com',requirements:'',maxSteps:10,maxDurationSeconds:30};
  assert.equal(runSchema.parse(base).maxSteps,10);
  for(const patch of [{maxSteps:0},{maxSteps:101},{maxDurationSeconds:0},{url:undefined},{name:''}]) assert.equal(runSchema.safeParse({...base,...patch}).success,false);
  assert.equal(runSchema.safeParse({...base,target:'android',appId:'com.example.app',mobileFlow:'appId: com.example.app\n---\n- launchApp'}).success,true);
  assert.equal(runSchema.safeParse({...base,target:'android',appId:'bad;command'}).success,false);
});

test('reviewed mobile plans are preserved but client-supplied execution claims are discarded', () => {
  const run=runSchema.parse({name:'Android plan',target:'android',appId:'com.example.app',requirements:'登录失败',mobileFlow:'appId: com.example.app\n---\n- launchApp',mobilePlan:{title:'已审计划',source:'llm',flow:'draft',notes:[],cases:[{id:'req-1',title:'模型用例',precondition:'测试账号',steps:['输入错误密码'],expected:'显示登录失败',status:'passed',actual:'伪造通过',evidence:['https://untrusted.example']} ]}});
  assert.equal(run.mobilePlan?.cases[0].title,'模型用例');
  assert.equal(run.mobilePlan?.cases[0].status,'pending');
  assert.deepEqual(run.mobilePlan?.cases[0].evidence,[]);
  assert.notEqual(run.mobilePlan?.cases[0].actual,'伪造通过');
});
