import {useCallback,useEffect,useRef,useState} from 'react';
import App from './App';
export type WorkbenchAccount={user:{id:string;name:string;avatar:string}|null;configured:boolean;required:boolean};
async function api<T>(path:string,method='GET',body?:unknown):Promise<T>{
  const r=await fetch('/api/account/'+path,{method,cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await r.json();if(!r.ok)throw new Error(data.error||'登录服务暂不可用');return data;
}
const message=(e:unknown)=>e instanceof Error?e.message:'暂时无法完成登录';
function Callback(){
  const [error,setError]=useState(''), started=useRef(false);
  useEffect(()=>{
    if(started.current)return;started.current=true;
    const q=new URLSearchParams(location.search);history.replaceState(null,'','/auth/feishu/callback');
    const state=q.getAll('state'),code=q.getAll('code'),err=q.getAll('error');
    if(state.length!==1||!state[0]||code.length>1||err.length>1||(!code[0]&&!err[0])){setError('回调参数不完整或已使用，请重新登录。');return;}
    void api('feishu/callback','POST',{state:state[0],code:code[0],error:err[0]}).then(()=>location.replace('/')).catch(e=>setError(message(e)));
  },[]);
  return <main className="login-screen"><section aria-live="polite"><small>QA LAB</small><h1>飞书授权登录</h1>{error?<><p role="alert">{error}</p><a className="button primary" href="/login">返回登录页</a></>:<p>正在验证飞书身份…</p>}</section></main>;
}
function Account(){
  const [account,setAccount]=useState<WorkbenchAccount|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const revision=useRef(0);
  const refresh=useCallback(async()=>{const seq=++revision.current;try{const data=await api<WorkbenchAccount>('session');if(seq===revision.current){setAccount(data);if(data.user&&location.pathname==='/login')location.replace('/');}}catch{if(seq===revision.current){setAccount(null);setError('无法读取工作台登录状态，请重试。');}}},[]);
  useEffect(()=>{void refresh();window.addEventListener('focus',refresh);window.addEventListener('qa-session-expired',refresh);return()=>{window.removeEventListener('focus',refresh);window.removeEventListener('qa-session-expired',refresh);};},[refresh]);
  const login=async()=>{if(busy)return;setBusy(true);setError('');try{const {url}=await api<{url:string}>('feishu/start','POST');const u=new URL(url);if(u.origin!=='https://accounts.feishu.cn'||u.pathname!=='/open-apis/authen/v1/authorize'||u.username||u.password)throw new Error('授权地址无效。');location.assign(u.href);}catch(e){setError(message(e));setBusy(false);}};
  const logout=async()=>{setBusy(true);try{await api('logout','POST');location.replace('/login');}catch(e){setBusy(false);setError(message(e));}};
  const loginPage=location.pathname==='/login'||!account||(account.required&&!account.user);
  if(loginPage)return <main className="login-screen"><section aria-live="polite"><small>QA LAB · 工作台</small><h1>{account?'欢迎回来':'连接工作台'}</h1><p>{account?'使用企业飞书账号登录 QA 工作台。':'正在读取登录状态…'}</p>
    {account?<><button className="button primary login-continue" disabled={busy||!account.configured} onClick={()=>void login()}>{busy?'正在打开飞书…':'使用飞书账号继续'}</button><p className="login-hint">{account.configured?'仅限已获应用授权且属于指定企业的账号。':'登录配置未就绪，请先设置登录应用、企业白名单及回调地址。'}</p>
    {!account.required&&<a className="text-button" href={account.configured?'/':'/?setup=feishu'}>{account.configured?'返回本地工作台':'前往工作台配置'}</a>}</>:error&&<button className="button" onClick={()=>void refresh()}>重试连接</button>}{error&&<p role="alert">{error}</p>}</section></main>;
  return <><App account={account} busyAccount={busy} login={()=>location.assign('/login')} logout={()=>void logout()} refreshAccount={()=>void refresh()}/>{error&&<div role="alert" className="toast error">{error}<button onClick={()=>setError('')}>关闭</button></div>}</>;
}
export default function WorkbenchLogin(){return location.pathname==='/auth/feishu/callback'?<Callback/>:<Account/>;}
