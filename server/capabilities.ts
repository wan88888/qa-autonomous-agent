import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import type { SystemCapabilities, CapabilityDiagnostic } from '../src/shared/types.js';
import { mobileEnvironment } from './settings.js';
import { parseIosDevices } from './devices.js';
import { demoOrigin } from './policy.js';
const exec=promisify(execFile);
async function probe(binary:string,args:string[],timeout=10000){
  try{const out=await exec(binary,args,{timeout,env:mobileEnvironment(),maxBuffer:1024*1024});return {ok:true,output:out.stdout};}
  catch(error){const e=error as {stderr?:string;message?:string};return {ok:false,output:(e.stderr||e.message||'执行失败').slice(0,600)};}
}
export async function getCapabilities():Promise<SystemCapabilities>{
  const [maestro,adb,xcode]=await Promise.all([
    probe(process.env.MAESTRO_BIN||'maestro',['--version'],15000),probe(process.env.ADB_BIN||'adb',['devices']),probe('xcrun',['simctl','list','devices','available','--json'])
  ]);
  const androidDevices=adb.ok ? adb.output.split(/\r?\n/).flatMap(line=>{const match=line.trim().match(/^([A-Za-z0-9_.:-]+)\s+device(?:\s|$)/);return match?[{id:match[1],name:match[1],platform:'android' as const,state:'device'}]:[];}) : [];
  let iosDevices:ReturnType<typeof parseIosDevices>=[];
  if(xcode.ok){try{iosDevices=parseIosDevices(xcode.output);}catch{xcode.ok=false;xcode.output='模拟器列表格式无效';}}
  const browser=existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||chromium.executablePath());
  const android=maestro.ok&&adb.ok&&androidDevices.length>0;
  const ios=maestro.ok&&xcode.ok&&iosDevices.some(d=>d.state==='Booted');
  const llm=!!(process.env.QA_LLM_API_KEY&&process.env.QA_LLM_MODEL);
  const feishu=!!(process.env.FEISHU_APP_ID&&process.env.FEISHU_APP_SECRET);
  const diagnostics:CapabilityDiagnostic[]=[
    {id:'browser',label:'Web 浏览器',status:browser?'ready':'missing',message:browser?'Chromium 已安装，可使用空白会话或选择已保存登录态。':'请执行 npm run browser:install。'},
    {id:'android',label:'Android 应用测试',status:android?'ready':'blocked',message:!maestro.ok?`Maestro 不可用：${maestro.output}`:!adb.ok?`ADB 不可用：${adb.output}`:androidDevices.length?`Maestro ${maestro.output.trim()}；${androidDevices.length} 台授权设备已连接。`:`Maestro ${maestro.output.trim()} 和 ADB 已就绪，尚未连接授权设备或启动模拟器。`},
    {id:'ios',label:'iOS 应用测试',status:ios?'ready':'blocked',message:!maestro.ok?`Maestro 不可用：${maestro.output}`:!xcode.ok?`Xcode 模拟器不可用：${xcode.output}`:ios?`${iosDevices.filter(d=>d.state==='Booted').length} 台 iOS 模拟器已启动。`:`检测到 ${iosDevices.length} 台可用模拟器，尚未启动。请在 Xcode / Simulator 启动目标设备。仅支持模拟器。`},
    {id:'llm',label:'AI 辅助规划',status:llm?'configured':'missing',message:llm?'已保存模型与密钥；请点击测试连接验证服务。':'请填写兼容 API 地址、模型名与对应服务的 API Key。'},
    {id:'feishu',label:'飞书报告发布',status:feishu?'configured':'missing',message:feishu?'已保存应用凭据；请测试鉴权。文档权限在发布时验证。':'请填写飞书企业自建应用 App ID / App Secret，授权云文档创建、读写。'},
  ];
  return {browser,android,ios,llm,feishu,diagnostics,devices:[...androidDevices,...iosDevices],demoUrl:`${demoOrigin()}/demo`,model:process.env.QA_LLM_MODEL};
}
