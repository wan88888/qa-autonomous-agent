import { useEffect, useState } from 'react';
import type { SystemCapabilities } from './shared/types';
type Settings = { values: Record<string,string>; secrets: Record<string,boolean> };
const providers = [
  ['自定义 / Agnes', ''], ['DeepSeek','https://api.deepseek.com'],
  ['Gemini','https://generativelanguage.googleapis.com/v1beta/openai'],
  ['千问（中国内地）','https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['豆包（火山方舟）','https://ark.cn-beijing.volces.com/api/v3'],
];
async function request<T>(path:string, method='GET', body?:unknown):Promise<T> {
  const res=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await res.json();if(!res.ok)throw new Error(data.error||'请求失败');return data;
}
export default function SystemSettings({capabilities,onCapabilities,focusFeishu}:{focusFeishu:boolean;capabilities:SystemCapabilities|null;onCapabilities:(value:SystemCapabilities)=>void}) {
  const [settings,setSettings]=useState<Settings|null>(null);
  const [values,setValues]=useState<Record<string,string>>({});
  const [secretPatch,setSecretPatch]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState('');const [message,setMessage]=useState('');const [error,setError]=useState('');
  useEffect(()=>{request<Settings>('/api/settings').then(data=>{setSettings(data);setValues(data.values);}).catch(e=>setError(e.message));},[]);
  const loaded=!!settings;
  useEffect(()=>{if(loaded&&focusFeishu)document.getElementById('feishu-config')?.scrollIntoView({block:'start'});},[loaded,focusFeishu]);
  const field=(key:string,label:string,hint?:string)=> <label className="field" key={key}>{label}<input value={values[key]||''} onChange={e=>setValues({...values,[key]:e.target.value})} autoComplete="off"/>{hint&&<small>{hint}</small>}</label>;
  const secret=(key:string,label:string)=> <label className="field">{label}<input type="password" autoComplete="new-password" value={secretPatch[key]||''} placeholder={settings?.secrets[key]?'已保存；留空保留原值':'尚未配置'} onChange={e=>setSecretPatch(previous=>{const next={...previous};if(e.target.value)next[key]=e.target.value;else delete next[key];return next;})}/><span className="secret-controls"><small>{secretPatch[key]===''&&settings?.secrets[key]?'保存后清除密钥':settings?.secrets[key]?'密钥已保存，接口不回传原值':'请填写对应服务的密钥'}</small><button className="text-button" type="button" onClick={()=>setSecretPatch({...secretPatch,[key]:''})}>清除密钥</button></span></label>;
  const action=async(kind:string)=>{setBusy(kind);setMessage('');setError('');try{
    if(kind==='refresh'){onCapabilities(await request<SystemCapabilities>('/api/health?refresh=1'));setMessage('环境检测已更新');}
    else {
      const saved=await request<Settings>('/api/settings','PUT',{...values,...secretPatch});setSettings(saved);setSecretPatch({});
      if(kind==='save')setMessage('配置已保存，仅在本机生效');
      else {try{const result=await request<{message:string}>(`/api/settings/test/${kind}`,'POST');setMessage(result.message);}finally{onCapabilities(await request<SystemCapabilities>('/api/health?refresh=1'));}}
      if(kind==='save')onCapabilities(await request<SystemCapabilities>('/api/health?refresh=1'));
    }
  }catch(e){setError(e instanceof Error?e.message:'操作失败');}finally{setBusy('');}};
  return <div className="form-body settings-body">
    <div className="settings-heading"><p>配置执行环境、模型服务与飞书应用。</p><button className="button small" disabled={!!busy} onClick={()=>void action('refresh')}>{busy==='refresh'?'检测中…':'重新检测环境'}</button></div>
    <div className="diagnostics">{!capabilities&&<p className="small-text muted">正在检测本机执行环境…</p>}{capabilities?.diagnostics?.map(item=><div className="diagnostic" key={item.id}><strong>{item.label}<span className={`capability-tag ${item.status==='ready'?'available':''}`}>{{ready:'已就绪',configured:'已配置 · 待验证',blocked:'待连接环境',missing:'未配置'}[item.status]}</span></strong><p>{item.message}</p></div>)}</div>
    {!settings?<p>正在读取配置…</p>:<>
    <fieldset><legend>AI 辅助规划</legend><label className="field">模型服务<select value={providers.find(([,url])=>url&&url===values.QA_LLM_BASE_URL)?.[0]||providers[0][0]} onChange={e=>{const provider=providers.find(([name])=>name===e.target.value)!;setValues({...values,QA_LLM_BASE_URL:provider[1],QA_LLM_MODEL:''});setSecretPatch({...secretPatch,QA_LLM_API_KEY:''});}}>{providers.map(([name])=><option key={name}>{name}</option>)}</select><small>选择服务预设或填写自定义地址（如 Agnes）；需支持 Chat Completions 与 JSON 输出。</small></label>
      {field('QA_LLM_BASE_URL','API Base URL','千问需匹配 Key 的区域或工作空间；地址均可自行修改。')}
      {field('QA_LLM_MODEL','模型 ID','填写控制台中可调用的模型名；豆包可填写推理接入点 ID。')}
      {secret('QA_LLM_API_KEY','API Key')}
      <button className="button small" disabled={!!busy} onClick={()=>void action('llm')}>{busy==='llm'?'验证中…':'保存并测试模型连接'}</button>
    </fieldset>
    <fieldset id="feishu-config"><legend>飞书账号登录</legend><p className="small-text muted">请在飞书应用「安全设置 → 重定向 URL」添加本工作台回调地址，保留其他项目已登记的地址。</p>
      {field('QA_LOGIN_FEISHU_APP_ID','登录 App ID')}{secret('QA_LOGIN_FEISHU_APP_SECRET','登录 App Secret')}{field('FEISHU_ALLOWED_TENANT_KEYS','允许登录的企业 Tenant Key','多个企业用逗号分隔。仅允许名单中的企业账号登录。')}
      {field('FEISHU_REDIRECT_URI','登录回调地址','留空时使用本机生产服务地址，路径为 /auth/feishu/callback。')}
      <button className="button small" disabled={!!busy} onClick={()=>void action('save')}>保存登录配置</button> <a className="button small" href="/login">前往登录页</a></fieldset>
    <fieldset><legend>飞书报告发布</legend><p className="small-text muted">报告发布独立使用以下应用凭据。登录不会授权发布文档。</p>{field('FEISHU_APP_ID','App ID')}{secret('FEISHU_APP_SECRET','App Secret')}{field('FEISHU_FOLDER_TOKEN','目标文件夹 Token（可选）')}
      <button className="button small" disabled={!!busy} onClick={()=>void action('save')}>保存配置</button> <button className="button small" disabled={!!busy} onClick={()=>void action('feishu')}>{busy==='feishu'?'验证中…':'保存并测试飞书鉴权'}</button>
    </fieldset>
    <fieldset><legend>Android / iOS 执行环境</legend><p className="small-text muted">Android 需连接已授权的设备或模拟器。iOS 需启动 Xcode 模拟器并安装待测 .app；当前不支持 iPhone 真机。</p>{field('QA_JAVA_HOME','Java 安装目录')}{field('MAESTRO_BIN','Maestro 可执行文件（留空使用 PATH）')}{field('ADB_BIN','ADB 可执行文件（留空使用 PATH）')}
      <details><summary>检测到的设备 / 模拟器（{capabilities?.devices?.length||0}）</summary><ul className="device-list">{capabilities?.devices?.map(d=><li key={d.id}>{d.platform} · {d.name} · {d.state}</li>)}</ul></details>
    </fieldset><fieldset><legend>本地网络目标</legend>{field('QA_ALLOWED_ORIGINS','允许测试的内网 Origin','多个地址用逗号分隔，例如 http://localhost:3000。')}</fieldset>
    <p className="small-text muted">配置保存在本机 .data/settings.json，密钥不回显；文件仅当前用户可读写，未加密。登录态单独保存在本机。</p>
    <button className="button primary" disabled={!!busy} onClick={()=>void action('save')}>{busy==='save'?'保存中…':'保存全部配置'}</button></>}
    {message&&<div className="banner" role="status">{message}</div>}{error&&<div className="banner error-banner" role="alert">{error}</div>}
  </div>;
}
