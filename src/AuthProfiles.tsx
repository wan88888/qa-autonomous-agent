import { useEffect, useRef, useState } from 'react';
import type { AuthProfile } from './shared/types';
async function request<T>(path:string,method='GET',body?:unknown):Promise<T>{const res=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await res.json();if(!res.ok)throw new Error(data.error||'操作失败');return data;}
export default function AuthProfiles({url,value,onChange}:{url:string;value?:string;onChange:(id:string|undefined)=>void}){
  const [profiles,setProfiles]=useState<AuthProfile[]>([]);const [session,setSession]=useState('');const sessionRef=useRef('');const mounted=useRef(true);const originRef=useRef('');const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
  let origin='';try{origin=new URL(url).origin;}catch{/* URL still being typed */}
  originRef.current=origin;
  const reload=()=>request<AuthProfile[]>('/api/auth/profiles').then(setProfiles);
  useEffect(()=>{mounted.current=true;void reload().catch(e=>setMessage(e.message));return()=>{mounted.current=false;if(sessionRef.current)void request(`/api/auth/login/${sessionRef.current}`,'DELETE').catch(()=>{});};},[]);
  const boundOrigin = useRef(origin);
  useEffect(()=>{if(boundOrigin.current!==origin){boundOrigin.current=origin;onChange(undefined);}if(sessionRef.current){void request(`/api/auth/login/${sessionRef.current}`,'DELETE').catch(()=>{});sessionRef.current='';setSession('');}},[origin]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setMessage('');try{await fn();}catch(e){setMessage(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}};
  const name=origin?new URL(origin).hostname:'网站登录态';
  return <div className="auth-profiles"><label className="field">网站登录状态<select value={value||''} onChange={e=>onChange(e.target.value||undefined)}><option value="">未登录 / 全新会话</option>{profiles.filter(p=>p.origin===origin).map(p=><option value={p.id} key={p.id}>{p.name} · {new Date(p.createdAt).toLocaleDateString()}</option>)}</select></label>
    <details><summary>添加或复用登录状态</summary><p className="small-text muted">打开专用 Chrome，手动登录后保存；后续测试复用该网站的 Cookie 与 localStorage。也可导入 Playwright storageState。不会读取日常 Chrome 的默认用户目录，不含 sessionStorage / IndexedDB。</p>
    <div className="auth-actions"><button type="button" className="button small" disabled={busy||!origin||!!session} onClick={()=>void run(async()=>{const result=await request<{id:string;message:string}>('/api/auth/login','POST',{url,name});if(!mounted.current||originRef.current!==origin){await request(`/api/auth/login/${result.id}`,'DELETE');return;}sessionRef.current=result.id;setSession(result.id);setMessage(result.message);})}>打开专用 Chrome 登录</button>
    {session&&<><button type="button" className="button small primary" disabled={busy} onClick={()=>void run(async()=>{const profile=await request<AuthProfile>(`/api/auth/login/${session}/save`,'POST');sessionRef.current='';setSession('');await reload();onChange(profile.id);setMessage('登录状态已保存，请确认测试账户具有目标权限。');})}>已登录，保存状态</button><button type="button" className="button small" disabled={busy} onClick={()=>void run(async()=>{await request(`/api/auth/login/${session}`,'DELETE');sessionRef.current='';setSession('');})}>取消登录</button></>}
    <label className="button small file-import">导入登录态 JSON<input aria-label="导入登录态 JSON" type="file" accept=".json,application/json" disabled={busy||!origin} onChange={e=>{const file=e.target.files?.[0];if(file)void run(async()=>{if(file.size>2*1024*1024)throw new Error('文件不能超过 2 MB');const profile=await request<AuthProfile>('/api/auth/profiles','POST',{name,url,state:JSON.parse(await file.text())});await reload();onChange(profile.id);setMessage('登录状态已导入，仅保存当前网站的数据。');});e.target.value='';}}/></label></div></details>{message&&<p role="status" className="small-text">{message}</p>}
  </div>;
}
