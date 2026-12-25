import express, {type Request} from 'express';
import {createHash,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {identityStore, LoginError} from './feishu-identities.js';

export const accountPath='/api/account';
const flowTTL=300_000, sessionTTL=8*60*60_000;
const hash=(s:string)=>createHash('sha256').update(s).digest('base64url');
const random=()=>randomBytes(32).toString('base64url');
const cookieOptions={httpOnly:true,sameSite:'lax' as const,path:'/'};
const cookie=(req:Request,name:string)=>(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||'';
const profileSchema=z.object({code:z.literal(0),data:z.object({open_id:z.string().trim().min(1).max(128),tenant_key:z.string().trim().min(1).max(128),name:z.string().optional(),avatar_thumb:z.unknown().optional(),avatar_url:z.unknown().optional(),avatar_middle:z.unknown().optional(),avatar_big:z.unknown().optional()})});
const callbackSchema=z.object({state:z.string().min(1).max(128),code:z.string().max(4096).optional(),error:z.string().max(256).optional()});
const tokenErrors:Record<number,string>={
  20002:'应用凭据无效。',20003:'授权码无效或已使用。',20004:'授权码已过期。',20008:'飞书用户不存在。',
  20009:'企业尚未安装该飞书应用。',20010:'账号不在应用可用范围内。',20024:'授权码与应用不匹配。',
  20027:'缺少权限，请检查已发布的应用版本。',20048:'应用不存在。',20049:'PKCE 校验失败，请重新授权。',
  20050:'飞书授权服务异常。',20065:'授权码已使用。',20066:'账号状态异常。',20068:'授权范围不匹配。',
  20069:'应用尚未启用。',20070:'令牌请求重复验证身份。',20071:'回调地址不匹配。',20072:'授权服务暂不可用。'
};
function prune(map:Map<string,{expires:number}>,now:number){for(const [key,item] of map)if(item.expires<=now)map.delete(key);}
export function createFeishuLogin(port:number,fetcher:typeof fetch=fetch,now=Date.now,identities=identityStore()){
  const router=express.Router();
  const flows=new Map<string,{state:string;verifier:string;config:string;redirect:string;expires:number}>();
  const sessions=new Map<string,{id:string;config:string;expires:number}>();
  const origins=new Set([port,5173].flatMap(p=>['localhost','127.0.0.1'].map(h=>'http://'+h+':'+p)));
  const flowCookie='qa_feishu_flow_'+port,sessionCookie='qa_session_'+port;
  function config(){
    const e=process.env;
    const app=e.QA_LOGIN_FEISHU_APP_ID||'',secret=e.QA_LOGIN_FEISHU_APP_SECRET||'';
    const tenants=(e.FEISHU_ALLOWED_TENANT_KEYS||'').split(',').map(x=>x.trim()).filter(Boolean);
    const redirect=e.FEISHU_REDIRECT_URI||('http://127.0.0.1:'+port+'/auth/feishu/callback');
    const enabled=!['false','0','off'].includes((e.FEISHU_LOGIN_ENABLED||'true').toLowerCase());
    const configured=!!(enabled&&app&&secret&&tenants.length&&[...origins].some(o=>redirect===o+'/auth/feishu/callback'));
    const create=!['false','0','off'].includes((e.FEISHU_AUTO_CREATE_USER||'true').toLowerCase());
    return {app,secret,redirect,tenants,configured,create,key:hash(JSON.stringify([app,secret,tenants,redirect,enabled,create]))};
  }
  function user(req:Request){const key=cookie(req,sessionCookie), s=sessions.get(key),cfg=config();
    if(s&&s.expires>now()&&cfg.configured&&s.config===cfg.key)return identities.find(s.id);
    sessions.delete(key);return null;
  }
  router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
  router.get('/session',(req,res)=>{const cfg=config();res.json({configured:cfg.configured,required:process.env.QA_REQUIRE_FEISHU_LOGIN==='1',user:user(req)});});
  router.post('/feishu/start',(req,res)=>{
    const cfg=config();if(!cfg.configured)return res.status(503).json({error:'飞书登录尚未配置：请检查登录应用凭据、企业白名单和回调地址。'});
    if((req.headers.origin||('http://'+req.get('host')))!==new URL(cfg.redirect).origin)return res.status(400).json({error:'请从 '+new URL(cfg.redirect).origin+' 打开登录页，当前地址与登记的回调地址不一致。'});
    prune(flows,now());flows.delete(hash(cookie(req,flowCookie)));
    if(flows.size>=100)return res.status(429).json({error:'登录请求过多，请稍后再试。'});
    const key=random(),state=random(),verifier=random();flows.set(hash(key),{state:hash(state),verifier,config:cfg.key,redirect:cfg.redirect,expires:now()+flowTTL});
    const url=new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    url.search=new URLSearchParams({client_id:cfg.app,response_type:'code',redirect_uri:cfg.redirect,state,prompt:'consent',code_challenge:hash(verifier),code_challenge_method:'S256'}).toString();
    res.cookie(flowCookie,key,{...cookieOptions,maxAge:flowTTL}).json({url:url.href});
  });
  router.post('/feishu/callback',async(req,res)=>{
    const cfg=config(),key=hash(cookie(req,flowCookie)),flow=flows.get(key),body=callbackSchema.safeParse(req.body);
    if(!cfg.configured||!body.success||!flow||flow.expires<=now()||cfg.key!==flow.config||hash(body.data.state)!==flow.state)
      return res.status(400).json({error:'登录请求已过期、已使用或与当前浏览器不匹配。'});
    flows.delete(key);res.clearCookie(flowCookie,cookieOptions);
    if(body.data.error||!body.data.code)return res.status(400).json({error:body.data.error?'飞书授权未完成，请返回登录页重试。':'缺少飞书授权码，请重新登录。'});
    try{
      // Use PKCE and never retry a code on a second endpoint.
      const exchanged=await fetcher('https://open.feishu.cn/open-apis/authen/v2/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json'},body:JSON.stringify({grant_type:'authorization_code',code:body.data.code,client_id:cfg.app,client_secret:cfg.secret,redirect_uri:flow.redirect,code_verifier:flow.verifier})});
      const token=await exchanged.json();
      if(!exchanged.ok||token?.code!==0||typeof token?.access_token!=='string'||!token.access_token){
        const n=token?.code;const numeric=Number.isInteger(n)&&n>0&&n<1e9;
        throw new LoginError((numeric&&tokenErrors[n]||'飞书令牌交换失败。')+(numeric?'（飞书错误码：'+n+'）':''),400);
      }
      const profile=await fetcher('https://open.feishu.cn/open-apis/authen/v1/user_info',{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token.access_token}});
      const result=profileSchema.safeParse(await profile.json());
      if(!profile.ok||!result.success)throw new LoginError('无法验证飞书用户或企业身份。');
      if(cfg.key!==config().key)throw new LoginError('登录配置已更改，请重新授权。');
      if(!cfg.tenants.includes(result.data.data.tenant_key))throw new LoginError('当前飞书账号不属于允许登录的企业。');
      prune(sessions,now());sessions.delete(cookie(req,sessionCookie));if(sessions.size>=100)throw new LoginError('登录会话已满，请稍后重试。',429);
      const identity=identities.resolveIdentity(cfg.app,result.data.data,cfg.create);
      const sid=random();sessions.set(sid,{id:identity.id,config:cfg.key,expires:now()+sessionTTL});
      res.cookie(sessionCookie,sid,{...cookieOptions,maxAge:sessionTTL}).json({ok:true});
    }catch(e){res.status(e instanceof LoginError?e.status:502).json({error:e instanceof LoginError?e.message:'暂时无法完成飞书登录，请稍后重试。'});}
  });
  router.get('/feishu/callback',(_req,res)=>res.redirect(303,'/login')); // obsolete callback, never forward codes
  router.post('/logout',(req,res)=>{sessions.delete(cookie(req,sessionCookie));flows.delete(hash(cookie(req,flowCookie)));res.clearCookie(sessionCookie,cookieOptions).clearCookie(flowCookie,cookieOptions).json({ok:true});});
  const protect:express.RequestHandler=(req,res,next)=>{if(process.env.QA_REQUIRE_FEISHU_LOGIN==='1'){res.setHeader('Cache-Control','no-store');if(!user(req)){res.status(401).json({error:'请先使用飞书登录工作台'});return;}}next();};
  return {router,protect};
}
