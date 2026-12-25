import express from 'express';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { z } from 'zod';
import type { RunRecord, RunConfig, RunnerContext, SystemCapabilities } from '../src/shared/types.js';
import { artifactsRoot, saveRun, getRun, listRuns, recoverRuns } from './store.js';
import { runSchema } from './validation.js';
import { validateTargetUrl, demoOrigin } from './policy.js';
import { mountDemo } from './demo.js';
import { runWeb } from './runners/web.js';
import { getCapabilities } from './capabilities.js';
import { loadSettings, publicSettings, saveSettings, testIntegration } from './settings.js';
import { beginLogin, finishLogin, discardLogin, closeLogins, listAuthProfiles, importAuthProfile, loadAuthState, deleteAuthProfile } from './auth.js';
import { runAndroid, runIOS } from './runners/android.js';
import { generateMobilePlan } from './integrations/mobile-plan.js';
import { markdownReport, markdownCases, playwrightCases } from './integrations/reports.js';
import { publishFeishu } from './integrations/feishu.js';

import { accountPath, createFeishuLogin } from './feishu-login.js';

import {closeRecorders} from './recorder.js';
import {regressionApi,finishRegression,activeProject} from './regression.js';
import {runRegression} from './runners/regression.js';
import type { Regression } from '../src/shared/regression.js';
const app = express();
const port = Number(process.env.PORT || 4310);
loadSettings();
const pending: string[] = [];
const active = new Map<string, { run: RunRecord; abort: AbortController }>();
let processing = false;
let stopping = false;
app.disable('x-powered-by');
app.use((req, res, next) => {
  // Bind local and reject browser requests from unrelated sites / DNS rebinding hosts.
  const host = req.hostname;
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) return res.status(403).json({ error: '此 MVP 仅接受本机访问' });
  const origin = req.headers.origin;
  if (origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173', 'http://localhost:5173'].includes(origin)) return res.status(403).json({error:'拒绝跨站请求'});
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use('/api/auth', express.json({limit:'2mb'}));
app.use(express.json({ limit: '256kb' }));
const account=createFeishuLogin(port);
app.use(accountPath,account.router);
app.use(['/api','/artifacts'],account.protect);
const read = (id: string) => active.get(id)?.run || getRun(id);

let capabilityCache: { time: number; value: SystemCapabilities } | undefined;
app.get('/api/health', async (req, res) => {
  if (req.query.refresh === '1' || !capabilityCache || Date.now() - capabilityCache.time > 30_000) capabilityCache = {time: Date.now(), value: await getCapabilities()};
  res.json(capabilityCache.value);
});
app.get('/api/settings', (_req,res)=>res.json(publicSettings()));
app.put('/api/settings',(req,res)=>{
  if(active.size || pending.length) return res.status(409).json({error:'请等待或取消执行中的任务后再更改配置'});
  const result=saveSettings(req.body); capabilityCache=undefined; res.json(result);
});
app.post('/api/settings/test/:kind',async(req,res)=>{
  const kind=z.enum(['llm','feishu']).parse(req.params.kind);
  res.json(await testIntegration(kind));
});
const loginInput=z.object({name:z.string().trim().min(1).max(100),url:z.string().url().max(2048)});
app.get('/api/auth/profiles',(_req,res)=>res.json(listAuthProfiles()));
app.post('/api/auth/profiles',async(req,res)=>{
  const input=loginInput.extend({state:z.unknown()}).parse(req.body);
  res.status(201).json(await importAuthProfile({...input,state:input.state}));
});
app.delete('/api/auth/profiles/:id',(req,res)=>{
  if(active.size || pending.length) return res.status(409).json({error:'请先结束任务再移除登录态'});
  deleteAuthProfile(req.params.id);res.json({ok:true});
});
app.post('/api/auth/login',async(req,res)=>res.status(201).json(await beginLogin(loginInput.parse(req.body))));
app.post('/api/auth/login/:id/save',async(req,res)=>res.json(await finishLogin(req.params.id)));
app.delete('/api/auth/login/:id',async(req,res)=>{await discardLogin(req.params.id);res.json({ok:true});});
app.get('/api/runs', (_req, res) => res.json(listRuns()));
app.get('/api/runs/:id', (req, res) => {
  const run = read(req.params.id);
  if (!run) return res.status(404).json({error:'任务不存在'});
  res.json(run);
});
function enqueue(config: RunConfig, parent?: RunRecord,regression?:Regression): RunRecord {
  if (pending.length + active.size >= 10) throw Object.assign(new Error('最多允许 10 个排队或执行中的任务，请稍后重试'), {status:429});
  const run: RunRecord = {id: randomUUID(), config, status:'queued', createdAt:new Date().toISOString(), planner:'rules', steps:[], cases: parent?.config.target === 'web' ? parent.cases.filter(c=>c.replayPath?.length).map(c=>({...c,status:'pending',actual:'等待重放',evidence:[]})) : [], issues:[], states:[], logs:[], artifacts:[], ...(parent ? {parentRunId:parent.id} : {})};
  if(regression){
    const ids=regression.definitions.map(c=>c.id).join();
    const duplicate=[...pending,...active.keys()].map(read).some(item=>{
      const other=item?.regression;
      return other && other.project.id===regression.project.id && other.mode===regression.mode
        && other.defectId===regression.defectId && other.definitions.map(c=>c.id).join()===ids;
    });
    if(duplicate)throw Object.assign(Error('相同回归已在队列中'),{status:409});
    run.regression=regression;
    run.cases=regression.definitions.map(c=>({id:c.id,title:c.title,steps:[c.steps],expected:c.expected,actual:'等待执行',evidence:[],precondition:regression.project.environment,status:'pending'}));
  }
  saveRun(run); pending.push(run.id); setImmediate(() => void processQueue()); return run;
}
app.use('/api/regression',regressionApi(enqueue));
app.post('/api/runs', async (req, res) => {
  const config = runSchema.parse(req.body);
  if (config.target === 'web') { await validateTargetUrl(config.url!); if(config.authProfileId) loadAuthState(config.authProfileId,config.url!); }
  res.status(201).json(enqueue(config));
});
app.post('/api/runs/:id/replay', async (req, res) => {
  const original = read(req.params.id);
  if (!original) return res.status(404).json({error:'任务不存在'});
  if (['queued','running'].includes(original.status)) return res.status(409).json({error:'请等待任务结束后再重放'});
  if(original.regression){
    const meta=original.regression;
    if(meta.mode==='retest')return res.status(409).json({error:'请从缺陷管理发起复测'});
    const {project,mode,definitions}=meta;
    const current = activeProject(project.id);
    if(current.url!==project.url||current.authProfileId!==project.authProfileId)
      return res.status(409).json({error:'项目环境已更改，请从用例库重新执行'});
    if(project.authProfileId)loadAuthState(project.authProfileId,project.url);
    return res.status(201).json(enqueue(original.config,original,{project,mode,definitions}));
  }
  if (original.config.target === 'web') { await validateTargetUrl(original.config.url!); if(original.config.authProfileId) loadAuthState(original.config.authProfileId,original.config.url!); }
  res.status(201).json(enqueue({...original.config, name: original.config.name.replace(/ · 重放$/, '') + ' · 重放'}, original));
});
app.post('/api/runs/:id/cancel', (req, res) => {
  const run = read(req.params.id);
  if (!run) return res.status(404).json({error:'任务不存在'});
  if (!['queued','running'].includes(run.status)) return res.status(409).json({error:'任务已结束'});
  run.status = 'cancelled'; run.finishedAt = new Date().toISOString();
  run.logs.push({timestamp:run.finishedAt,level:'warn',message:'用户取消了任务'});
  const queuedIndex = pending.indexOf(run.id);
  if (queuedIndex >= 0) pending.splice(queuedIndex, 1);
  saveRun(run); active.get(run.id)?.abort.abort(new Error('用户取消')); res.json(run);
});
app.get('/api/runs/:id/report', (req, res) => {
  const run = read(req.params.id);
  if (!run) return res.status(404).json({error:'任务不存在'});
  if (req.query.format === 'json') return res.attachment(`qa-report-${run.id.slice(0,8)}.json`).json(run);
  res.attachment(`qa-report-${run.id.slice(0,8)}.md`).type('text/markdown').send(markdownReport(run));
});
app.get('/api/runs/:id/cases', (req, res) => {
  const run = read(req.params.id);
  if (!run) return res.status(404).json({error:'任务不存在'});
  if (req.query.format === 'playwright') {
    if(run.regression) return res.status(400).json({error:'回归用例请使用工作台复跑或导出 Markdown'});
    if(run.config.target !== 'web') return res.status(400).json({error:'Playwright 用例导出仅适用于 Web 任务'});
    return res.attachment(`qa-cases-${run.id.slice(0,8)}.spec.js`).type('text/javascript').send(playwrightCases(run));
  }
  res.attachment(`qa-cases-${run.id.slice(0,8)}.md`).type('text/markdown').send(markdownCases(run));
});
const publishing = new Set<string>();
app.post('/api/runs/:id/publish', async (req, res) => {
  const run = read(req.params.id);
  if (!run) return res.status(404).json({error:'任务不存在'});
  if (['queued','running'].includes(run.status)) return res.status(409).json({error:'请在运行结束后发布报告'});
  if (run.reportUrl && run.casesUrl) return res.json({reportUrl:run.reportUrl,casesUrl:run.casesUrl});
  if (publishing.has(run.id)) return res.status(409).json({error:'报告正在发布，请稍后查看'});
  publishing.add(run.id);
  try { const result = await publishFeishu(run); Object.assign(run, result); saveRun(run); res.json(result); }
  finally { publishing.delete(run.id); }
});
const planSchema = z.object({target:z.enum(['android','ios']).default('android'),appId:z.string().regex(/^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)+$/),requirements:z.string().trim().min(1).max(12000)});
let planning = false;
app.post('/api/mobile/plan', async (req, res) => {
  const input = planSchema.parse(req.body);
  if(planning) return res.status(429).json({error:'正在生成另一份测试计划，请稍后重试'});
  planning = true;
  try { res.json(await generateMobilePlan(input)); } finally { planning = false; }
});
app.use('/artifacts', express.static(artifactsRoot, { dotfiles:'deny', setHeaders(res, file) {
  if (!file.endsWith('.png') && !file.endsWith('.jpg')) res.setHeader('Content-Disposition', 'attachment');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
}}));
mountDemo(app);
app.use('/api', (_req, res) => res.status(404).json({error:'接口不存在'}));
if (existsSync(resolve('dist/index.html'))) {
  app.use(express.static(resolve('dist')));
  app.get(['/','/projects','/library','/executions','/defects','/login','/auth/feishu/callback'], (_req, res) => res.sendFile(resolve('dist/index.html')));
}
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof z.ZodError) return res.status(400).json({error:err.issues.map(i=>i.message).join('；')});
  const message = err instanceof Error ? err.message : '发生未知错误';
  const status = (err as {status?:number})?.status;
  res.status(status && status >= 400 && status < 600 ? status : 400).json({error:message});
});

async function processQueue() {
  if (processing || stopping) return;
  processing = true;
  try {
    while (pending.length && !stopping) {
      const run = getRun(pending.shift()!);
      if (!run || run.status !== 'queued') continue;
      const abort = new AbortController();
      run.status = 'running'; run.startedAt = new Date().toISOString(); saveRun(run);
      active.set(run.id, {run,abort});
      const artifactsDir = join(artifactsRoot, run.id); mkdirSync(artifactsDir,{recursive:true});
      const ctx: RunnerContext = {
        run, artifactsDir, signal:abort.signal,
        update(patch) { const terminal = run.status === 'cancelled'; Object.assign(run,patch); if(terminal) run.status = 'cancelled'; saveRun(run); },
        log(message,level='info') { run.logs.push({timestamp:new Date().toISOString(),level,message}); if(run.logs.length>1000) run.logs.shift(); saveRun(run); }
      };
      const timer = setTimeout(() => abort.abort(new Error('已达到运行时间预算')), run.config.maxDurationSeconds * 1000);
      try {
        ctx.log(run.regression ? run.config.name : run.parentRunId ? '开始重放已保存的测试路径' : '任务已启动');
        await (run.regression ? runRegression(ctx) : run.config.target === 'web' ? runWeb(ctx) : run.config.target === 'ios' ? runIOS(ctx) : runAndroid(ctx));
        if (run.status === 'running') run.status = abort.signal.aborted ? 'blocked' : 'completed';
        if (abort.signal.aborted && (run as RunRecord).status !== 'cancelled') run.error = String(abort.signal.reason?.message || '运行已中止');
      } catch (error) {
        if ((run as RunRecord).status !== 'cancelled') {
          run.status = abort.signal.aborted ? 'blocked' : 'failed';
          run.error = error instanceof Error ? error.message : String(error); ctx.log(run.error,'error');
        }
      } finally {
        clearTimeout(timer); run.finishedAt ||= new Date().toISOString();
        if(run.regression)finishRegression(run);else saveRun(run);
        active.delete(run.id);
      }
    }
  } finally { processing = false; }
}
const server = app.listen(port,'127.0.0.1');
server.once('listening',()=>{
  recoverRuns();
  console.log(`QA Lab API ready at http://127.0.0.1:${port}`);
});
server.on('error', error => {
  console.error(`QA Lab 启动失败：${error.message}`);
  process.exitCode = 1;
});
for(const signal of ['SIGINT','SIGTERM'] as const) process.on(signal,()=>{
  stopping=true;
  void closeLogins();
  void closeRecorders();
  for(const item of active.values()) item.abort.abort(new Error('服务关闭'));
  server.close(()=>process.exit(0));
  setTimeout(()=>process.exit(0),3000).unref();
});
