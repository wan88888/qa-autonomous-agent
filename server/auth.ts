import { chromium, type Browser, type BrowserContext } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthProfile } from '../src/shared/types.js';
import { validateTargetUrl } from './policy.js';

type State = Awaited<ReturnType<BrowserContext['storageState']>>;
const cookie=z.object({name:z.string().max(4096),value:z.string().max(65536),domain:z.string().min(1).max(255),path:z.string().max(2048),expires:z.number(),httpOnly:z.boolean(),secure:z.boolean(),sameSite:z.enum(['Strict','Lax','None'])});
const stateSchema=z.object({cookies:z.array(cookie).max(1000),origins:z.array(z.object({origin:z.string().url(),localStorage:z.array(z.object({name:z.string().max(4096),value:z.string().max(500000)})).max(1000)})).max(100)});
const dir=()=>resolve(process.env.QA_DATA_DIR||'.data','auth');
const file=(id:string)=>join(dir(),`${z.string().uuid().parse(id)}.json`);
export function scopeStorageState(raw:unknown, origin:string): State {
  const state=stateSchema.parse(raw);
  const target=new URL(origin);
  return {cookies:state.cookies.filter(c=>{const domain=c.domain.replace(/^\./,'').toLowerCase();return target.hostname===domain || (c.domain.startsWith('.') && target.hostname.endsWith(`.${domain}`));}),origins:state.origins.filter(o=>new URL(o.origin).origin===target.origin)};
}
export function listAuthProfiles(): AuthProfile[] {
  if(!existsSync(dir())) return [];
  return readdirSync(dir()).filter(f=>/^[\da-f-]{36}\.json$/.test(f)).flatMap(f=>{
    try{const {profile}=JSON.parse(readFileSync(join(dir(),f),'utf8'));return [profile as AuthProfile];}catch{return [];}
  });
}
export async function importAuthProfile(input:{name:string;url:string;state:unknown}) {
  const url=await validateTargetUrl(input.url);
  const name=z.string().trim().min(1).max(100).parse(input.name);
  const state=scopeStorageState(input.state,url.origin);
  if(!state.cookies.length && !state.origins.some(o=>o.localStorage.length)) throw new Error('未找到此站点的 Cookie 或 localStorage；请完成登录后再保存');
  const profile:AuthProfile={id:randomUUID(),name,origin:url.origin,createdAt:new Date().toISOString()};
  mkdirSync(dir(),{recursive:true,mode:0o700});
  writeFileSync(file(profile.id),JSON.stringify({profile,state}),{mode:0o600});
  return profile;
}
export function loadAuthState(id:string,url:string):State {
  let entry:{profile:AuthProfile;state:State};
  try{entry=JSON.parse(readFileSync(file(id),'utf8'));}catch{throw new Error('登录态不存在，请重新选择或导入');}
  if(entry.profile.origin!==new URL(url).origin) throw new Error('登录态所属站点与测试地址不一致');
  return scopeStorageState(entry.state,entry.profile.origin);
}
export function deleteAuthProfile(id:string){unlinkSync(file(id));}
interface LoginSession {browser:Browser;context:BrowserContext;url:string;name:string;timer:ReturnType<typeof setTimeout>}
const sessions=new Map<string,LoginSession>();
let opening=false;
export async function beginLogin(input:{name:string;url:string}) {
  if(sessions.size || opening) throw new Error('已有登录窗口，请先保存或关闭它');
  opening=true;
  let browser:Browser|undefined;
  try {
    const name=z.string().trim().min(1).max(100).parse(input.name);
    const url=await validateTargetUrl(input.url);
    const chrome=process.platform==='darwin' && existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    browser=await chromium.launch({headless:false,...(chrome?{channel:'chrome'}:{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined})});
    const context=await browser.newContext({acceptDownloads:false});
    const page=await context.newPage();
    await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:20000});
    const id=randomUUID();
    const timer=setTimeout(()=>void discardLogin(id),10*60*1000);timer.unref();
    sessions.set(id,{browser,context,url:url.href,name,timer});
    browser.on('disconnected',()=>{const item=sessions.get(id);if(item)clearTimeout(item.timer);sessions.delete(id);});
    return {id,message:'请在新打开的专用浏览器中完成登录，再返回工作台保存。窗口将在 10 分钟后自动关闭。'};
  }catch(error){await browser?.close().catch(()=>{});throw error;}
  finally{opening=false;}
}
export async function finishLogin(id:string){
  const item=sessions.get(id);if(!item)throw new Error('登录窗口已关闭或过期，请重新打开');
  const profile=await importAuthProfile({name:item.name,url:item.url,state:await item.context.storageState()});
  await discardLogin(id);return profile;
}
export async function discardLogin(id:string){const item=sessions.get(id);if(item){clearTimeout(item.timer);sessions.delete(id);await item.browser.close();}}
export async function closeLogins(){await Promise.allSettled([...sessions.keys()].map(discardLogin));}
