import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { z } from 'zod';
export const settingKeys = ['QA_LLM_BASE_URL','QA_LLM_MODEL','QA_LLM_API_KEY','FEISHU_APP_ID','FEISHU_APP_SECRET','FEISHU_FOLDER_TOKEN','QA_LOGIN_FEISHU_APP_ID','QA_LOGIN_FEISHU_APP_SECRET','FEISHU_ALLOWED_TENANT_KEYS','FEISHU_REDIRECT_URI','QA_JAVA_HOME','MAESTRO_BIN','ADB_BIN','QA_ALLOWED_ORIGINS'] as const;
export type SettingKey = typeof settingKeys[number];
const secretKeys = new Set<SettingKey>(['QA_LLM_API_KEY','FEISHU_APP_SECRET','QA_LOGIN_FEISHU_APP_SECRET']);
const schema = z.partialRecord(z.enum(settingKeys), z.string().max(4096));
const settingsDir = () => resolve(process.env.QA_DATA_DIR || '.data');
const settingsFile = () => join(settingsDir(), 'settings.json');
let saved: Partial<Record<SettingKey, string>> = {};
export function loadSettings() {
  saved = {};
  if (existsSync(settingsFile())) {
    saved = schema.parse(JSON.parse(readFileSync(settingsFile(),'utf8')));
    for (const [key,value] of Object.entries(saved)) process.env[key]=value;
  }
}
export function publicSettings() {
  const values: Record<string,string> = {};
  const secrets: Record<string,boolean> = {};
  for (const key of settingKeys) {
    if (secretKeys.has(key)) secrets[key]=!!process.env[key];
    else values[key]=process.env[key] || '';
  }
  return {values,secrets};
}
export function saveSettings(input: unknown) {
  const patch = schema.parse(input);
  if (patch.QA_LLM_BASE_URL !== undefined) {
    const url=new URL(patch.QA_LLM_BASE_URL || 'https://api.openai.com/v1');
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('模型地址必须为不含账号、查询参数的 HTTP(S) API 基址');
    const old=(process.env.QA_LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/,'');
    if((patch.QA_LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/,'')!==old && process.env.QA_LLM_API_KEY && patch.QA_LLM_API_KEY === undefined) throw new Error('更换模型服务地址时，请重新填写对应服务的 API Key');
  }
  const next={...saved,...patch};
  mkdirSync(settingsDir(),{recursive:true,mode:0o700});
  const temp=`${settingsFile()}.tmp`;
  writeFileSync(temp,JSON.stringify(next,null,2),{mode:0o600});chmodSync(temp,0o600);renameSync(temp,settingsFile());
  saved=next;
  for(const [key,value] of Object.entries(patch)) process.env[key]=value;
  return publicSettings();
}
export const mobileEnvironment = () => ({...process.env,...(process.env.QA_JAVA_HOME ? {JAVA_HOME:process.env.QA_JAVA_HOME} : {})});
export async function testIntegration(kind: 'llm'|'feishu') {
  if(kind==='llm') {
    if(!process.env.QA_LLM_API_KEY || !process.env.QA_LLM_MODEL) throw new Error('请先保存模型名、API Key 和服务地址');
    const response=await fetch(`${(process.env.QA_LLM_BASE_URL||'https://api.openai.com/v1').replace(/\/$/,'')}/chat/completions`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${process.env.QA_LLM_API_KEY}`},
      body:JSON.stringify({model:process.env.QA_LLM_MODEL,response_format:{type:'json_object'},messages:[{role:'user',content:'Return only this JSON object: {"ok":true}'}]})
    });
    if(!response.ok) throw new Error(`模型连接失败（HTTP ${response.status}）；请核对地址、模型、Key、额度及 JSON 输出支持`);
    const result=await response.json() as {choices?:Array<{message?:{content?:string}}>};
    try{if(JSON.parse(result.choices?.[0]?.message?.content||'').ok!==true)throw new Error();}catch{throw new Error('模型已响应，但 JSON 输出校验未通过');}
    return {ok:true,message:'模型请求与 JSON 输出验证通过。测试仅发送固定的连通性提示。'};
  }
  if(!process.env.FEISHU_APP_ID || !process.env.FEISHU_APP_SECRET) throw new Error('请先保存飞书 App ID 与 App Secret');
  const response=await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json'},body:JSON.stringify({app_id:process.env.FEISHU_APP_ID,app_secret:process.env.FEISHU_APP_SECRET})});
  const data=await response.json() as {code?:number;tenant_access_token?:string};
  if(!response.ok || data.code!==0 || !data.tenant_access_token) throw new Error(`飞书鉴权失败（HTTP ${response.status}, code ${data.code ?? '未知'}）`);
  return {ok:true,message:'飞书应用鉴权通过。文档创建权限和文件夹权限将在首次发布时校验；本次未创建文档。'};
}
