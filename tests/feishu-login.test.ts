import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import express from 'express';
import {createFeishuLogin} from '../server/feishu-login.js';
import {identityStore} from '../server/feishu-identities.js';

test('Feishu login: one exchange, browser binding, tenant restriction, stable identity, sanitized errors and logout',async()=>{
 const env={QA_LOGIN_FEISHU_APP_ID:'fixture-login',QA_LOGIN_FEISHU_APP_SECRET:'fixture-secret',FEISHU_ALLOWED_TENANT_KEYS:'one,two',FEISHU_REDIRECT_URI:'http://localhost:5173/auth/feishu/callback',FEISHU_LOGIN_ENABLED:'true',QA_REQUIRE_FEISHU_LOGIN:'1',FEISHU_AUTO_CREATE_USER:'true',FEISHU_APP_ID:'separate-report-app',FEISHU_APP_SECRET:'separate-report-secret'};
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const dir=mkdtempSync(join(tmpdir(),'qa-id-')),file=join(dir,'users.sqlite'),identities=identityStore(file);
 let calls=0,challenge='',time=0,providerCode=0;
 let profile={open_id:'ou_test',tenant_key:'one',name:'姓名',avatar_thumb:'https://images.example/1'};
 const mock:typeof fetch=async(url,init)=>{
   calls++;assert.equal(init?.redirect,'error');
   if(String(url)==='https://open.feishu.cn/open-apis/authen/v2/oauth/token'){
     const data=JSON.parse(String(init!.body));assert.equal(data.client_id,'fixture-login');assert.equal(data.client_secret,'fixture-secret');assert.equal(data.code,'fixture-code');assert.equal(data.redirect_uri,env.FEISHU_REDIRECT_URI);assert.equal(createHash('sha256').update(data.code_verifier).digest('base64url'),challenge);
     return Response.json(providerCode?{code:providerCode,msg:'private-provider-string'}:{code:0,access_token:'private-token'},{status:providerCode?400:200});
   }
   assert.equal(String(url),'https://open.feishu.cn/open-apis/authen/v1/user_info');assert.equal(new Headers(init?.headers).get('authorization'),'Bearer private-token');
   return Response.json({code:0,data:profile});
 };
 const app=express(),auth=createFeishuLogin(4310,mock,()=>time,identities);app.use(express.json());app.use('/api/account',auth.router);app.use(['/api','/artifacts'],auth.protect);app.get(['/api/runs','/artifacts/sample'],(_req,res)=>res.send('private'));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();assert(addr&&typeof addr!=='string');const root='http://127.0.0.1:'+addr.port;
 const call=(path:string,method='GET',cookie='',body?:object,origin='http://localhost:5173')=>fetch(root+path,{method,redirect:'manual',headers:{origin,cookie,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
 const start=async()=>{const r=await call('/api/account/feishu/start','POST');assert.equal(r.status,200);const cookie=r.headers.getSetCookie()[0].split(';')[0];const url=new URL((await r.json()).url);assert.equal(url.origin,'https://accounts.feishu.cn');assert.equal(url.searchParams.get('prompt'),'consent');assert.equal(url.searchParams.get('scope'),null);assert.equal(url.searchParams.get('redirect_uri'),env.FEISHU_REDIRECT_URI);assert(!url.href.includes('fixture-secret'));challenge=url.searchParams.get('code_challenge')!;return {cookie,state:url.searchParams.get('state')!};};
 const cb=(flow:{cookie:string;state:string},extra:object={})=>call('/api/account/feishu/callback','POST',flow.cookie,{state:flow.state,code:'fixture-code',...extra});
 const login=async()=>{const r=await cb(await start());assert.equal(r.status,200);const c=r.headers.getSetCookie().find(x=>x.startsWith('qa_session_'))!;assert.match(c,/HttpOnly/);assert.match(c,/SameSite=Lax/);return c.split(';')[0];};
 const me=async(c:string)=>(await(await call('/api/account/session','GET',c)).json()).user;
 try{
   assert.equal((await call('/artifacts/sample')).status,401);assert.equal((await call('/api/account/feishu/start','POST','',undefined,'http://127.0.0.1:4310')).status,400);
   const flow=await start();assert.equal((await cb({...flow,cookie:''})).status,400);assert.equal((await cb(flow,{state:'wrong'})).status,400);assert.equal(calls,0);
   assert.equal((await cb(flow,{error:'access_denied'})).status,400);assert.equal((await cb(flow)).status,400);assert.equal(calls,0);
   const expired=await start();time+=300001;assert.equal((await cb(expired)).status,400);assert.equal(calls,0);
   providerCode=20049;const bad=await cb(await start());assert.equal(bad.status,400);const reason=await bad.text();assert.match(reason,/PKCE/);assert(!reason.includes('private-provider-string'));providerCode=0;
   profile.tenant_key='outsider';assert.equal((await cb(await start())).status,403);profile.tenant_key='one';process.env.FEISHU_AUTO_CREATE_USER='false';assert.equal((await cb(await start())).status,403);process.env.FEISHU_AUTO_CREATE_USER='true';
   let c=await login();const first=await me(c);assert.equal(first.avatar,'https://images.example/1');assert.equal(first.name,'姓名');assert(first.id);assert(!JSON.stringify(first).includes('ou_test'));assert.equal((await call('/artifacts/sample','GET',c)).status,200);
   await call('/api/account/logout','POST',c);assert.equal(await me(c),null);
   profile.name='新姓名';profile.avatar_thumb='javascript:alert(1)';process.env.FEISHU_AUTO_CREATE_USER='false';c=await login();assert.deepEqual(await me(c),{id:first.id,name:'新姓名',avatar:''});
   profile.tenant_key='two';assert.equal((await cb(await start())).status,403);profile.tenant_key='one';
   const db=new DatabaseSync(file);db.prepare('UPDATE feishu_identities SET active=0 WHERE id=?').run(first.id);db.close();assert.equal(await me(c),null);assert.equal((await cb(await start())).status,403);
   const changed=await start();process.env.FEISHU_ALLOWED_TENANT_KEYS='different';assert.equal((await cb(changed)).status,400);process.env.FEISHU_ALLOWED_TENANT_KEYS='';assert.equal((await call('/api/account/feishu/start','POST')).status,503);
   process.env.FEISHU_ALLOWED_TENANT_KEYS='one';delete process.env.QA_LOGIN_FEISHU_APP_SECRET;assert.equal((await call('/api/account/feishu/start','POST')).status,503); // must not fall back to report secret
   delete process.env.QA_REQUIRE_FEISHU_LOGIN;assert.equal((await call('/api/runs')).status,200);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));identities.close();rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
