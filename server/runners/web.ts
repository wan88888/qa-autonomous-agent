import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Issue, RunnerContext, Step, TestCase } from '../../src/shared/types.js';
import { loadAuthState } from '../auth.js';
import { validateRequestUrl } from '../policy.js';
import { rankWebCandidates } from '../integrations/web-plan.js';
import { canReplay, describeAction, observationKey, safeCandidate, stateFingerprint, type Candidate, type Observation, type ReplayAction } from './web-helpers.js';
import { installNetworkPolicy, prepareNetworkPolicy } from './web-network.js';

interface PathResult { observations: Observation[]; evidence: string[]; candidates: Candidate[]; fingerprint?: string; url: string; title: string; complete: boolean }
interface Finding { issue: Issue; observation: Observation; path: ReplayAction[] }
class BudgetEnd extends Error {}

export async function runWeb(ctx: RunnerContext): Promise<void> {
  const { run } = ctx;
  const target = run.config.url;
  if (!target) throw new Error('Web 测试需要目标 URL');
  const maxSteps = Math.max(1, Math.min(100, Math.floor(run.config.maxSteps)));
  const durationMs = Math.max(1, Math.min(1_800, run.config.maxDurationSeconds)) * 1_000;
  const deadline = Date.now() + durationMs;
  const stop = new AbortController();
  let browser: Browser | undefined;
  let timedOut = false;
  let pathIndex = 0;
  const activeContexts = new Set<BrowserContext>();
  const knownStates = new Set<string>();
  const findings = new Map<string, Finding>();
  const replayCases = run.parentRunId ? run.cases.filter(item => item.replayPath?.length).map(item => ({ title: item.title, path: item.replayPath! })) : [];
  const artifact = (filename: string) => `/artifacts/${run.id}/${filename}`;
  const saveArtifact = (filename: string) => {
    const url = artifact(filename);
    if (!run.artifacts.includes(url)) ctx.update({ artifacts: [...run.artifacts, url] });
    return url;
  };
  const abort = () => {
    stop.abort();
    for (const context of activeContexts) void context.close().catch(() => undefined);
    void browser?.close().catch(() => undefined);
  };
  ctx.signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => { timedOut = true; abort(); }, durationMs);
  const checkBudget = () => {
    if (ctx.signal.aborted) throw new BudgetEnd(run.status === 'cancelled' ? '用户取消测试' : String(ctx.signal.reason?.message || '运行已中止'));
    if (timedOut || Date.now() >= deadline) throw new BudgetEnd('已达到时间预算');
    if (run.steps.length >= maxSteps) throw new BudgetEnd('已达到步骤预算');
  };
  const timeout = () => Math.max(1, Math.min(7_000, deadline - Date.now()));
  ctx.update({ status: 'running', planner: 'rules', startedAt: run.startedAt ?? new Date().toISOString(), cases: [] });
  ctx.log(`规则规划器启动：同源安全探索；总预算 ${maxSteps} 个浏览器动作 / ${durationMs / 1_000} 秒（含隔离重放）。`);
  ctx.log('安全边界：仅 GET/HEAD；禁用表单、下载、写操作、外域资源、WebSocket、Service Worker 与 HTTP 重定向。页面依赖被阻止时将标为环境限制。');
  ctx.log('需求文本作为报告上下文；当前规则引擎仅检查运行时异常、HTTP 错误与白屏，不自动推断业务断言。');
  if (process.env.QA_LLM_API_KEY) ctx.log('已配置可选模型：仅用于按需求排列已过滤的安全候选，调用失败自动回退规则。');
  try {
    await mkdir(ctx.artifactsDir, { recursive: true });
    checkBudget();
    const authState = run.config.authProfileId ? loadAuthState(run.config.authProfileId, target) : undefined;
    if (authState) ctx.log('已加载此站点的登录态；每次探索及复核均从同一快照开始。');
    const policy = await prepareNetworkPolicy(target);
    checkBudget();
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, timeout: timeout(), args: ['--disable-background-networking', '--disable-component-update', '--disable-quic'] });

    const runPath = async (path: ReplayAction[], verification: boolean): Promise<PathResult> => {
      checkBudget();
      const index = ++pathIndex;
      const prefix = verification ? `verify-${index}` : `explore-${index}`;
      const context = await browser!.newContext({ storageState: authState, viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', acceptDownloads: false, ignoreHTTPSErrors: false });
      activeContexts.add(context);
      context.setDefaultTimeout(timeout());
      context.setDefaultNavigationTimeout(timeout());
      const observations: Observation[] = [];
      const evidence: string[] = [];
      const addObservation = (observation: Observation) => {
        if (observations.length < 150 && !observations.some(item => observationKey(item) === observationKey(observation))) observations.push(observation);
      };
      let page: Page | undefined;
      let result: PathResult = { observations, evidence, candidates: [], url: target, title: '', complete: false };
      try {
        await installNetworkPolicy(context, policy, stop.signal, addObservation);
        await context.addInitScript(() => {
          document.addEventListener('submit', event => event.preventDefault(), true);
          // Also cover programmatic form submission, which emits no submit event.
          HTMLFormElement.prototype.submit = function () {};
          HTMLFormElement.prototype.requestSubmit = function () {};
          window.open = () => null;
        });
        await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
        page = await context.newPage();
        context.on('page', popup => { if (popup !== page) void popup.close().catch(() => undefined); });
        page.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
        page.on('download', download => {
          addObservation({ type: 'environment', url: page!.url(), message: '安全策略取消下载', detail: download.suggestedFilename(), blocked: true });
          void download.cancel().catch(() => undefined);
        });
        page.on('pageerror', error => addObservation({ type: 'javascript', url: page!.url(), message: `${error.name}: ${error.message}`, detail: (error.stack ?? '').split('\n').slice(0, 3).join('\n') }));
        page.on('response', response => {
          const restricted = [401, 403, 407, 429].includes(response.status());
          if (response.status() >= 400) addObservation({
            type: restricted ? 'environment' : response.request().isNavigationRequest() ? 'http' : 'network', url: response.url(),
            message: `HTTP ${response.status()}${restricted ? '：鉴权 / 访问限制 / 限流需要人工确认' : ''}`,
            detail: `${response.request().resourceType()} ${response.request().method()} ${response.status()}`, blocked: restricted,
          });
        });

        for (const action of path) {
          checkBudget();
          const start = Date.now();
          const step: Step = { id: `step-${run.steps.length + 1}`, action: action.action, description: `${verification ? '复核 · ' : ''}${describeAction(action)}`, url: action.url ?? page.url(), selector: action.selector, status: 'passed', durationMs: 0, timestamp: new Date().toISOString() };
          const observationStart = observations.length;
          // Count the attempted browser operation before awaiting it, including
          // failures/cancellation, so logged steps can never exceed the budget.
          ctx.update({ steps: [...run.steps, step] });
          ctx.log(`[${run.steps.length}/${maxSteps}] ${step.description}`);
          try {
            if (action.action === 'navigate') {
              if (!action.url) throw new Error('重放路径缺少 URL');
              await validateRequestUrl(action.url, target);
              await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: timeout() });
            } else {
              if (!action.selector) throw new Error('重放路径缺少选择器');
              // Re-check the live element before every click; stale saved paths
              // must not turn into a submit/destructive action after an app edit.
              const live = await inspectCandidate(page, action.selector);
              if (!live || !safeCandidate(live, policy.target.origin)) {
                addObservation({ type: 'environment', url: page.url(), message: '安全策略阻止重放中已变更或不安全的元素', detail: action.selector, blocked: true });
                throw new Error('目标元素不符合安全点击条件');
              }
              await page.locator(action.selector).click({ timeout: timeout(), noWaitAfter: false });
              await page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeout(), 2_000) }).catch(() => undefined);
            }
            await page.waitForTimeout(Math.min(300, Math.max(1, deadline - Date.now())));
            const currentUrl = page.url();
            if (!currentUrl.startsWith('about:')) await validateRequestUrl(currentUrl, target);
            const state = await inspectPage(page);
            const imageName = `${prefix}-${step.id}.png`;
            await page.screenshot({ path: join(ctx.artifactsDir, imageName), fullPage: false, timeout: timeout() });
            step.screenshot = saveArtifact(imageName);
            evidence.push(step.screenshot);
            const fingerprint = stateFingerprint(page.url(), state.title, state.text, state.candidates.map(item => `${item.selector}:${item.text}:${item.href ?? ''}`));
            if (!verification && !knownStates.has(fingerprint)) {
              knownStates.add(fingerprint);
              ctx.update({ states: [...run.states, { id: fingerprint, url: page.url(), title: state.title, elementCount: state.elementCount, screenshot: step.screenshot }] });
            }
            if (!state.text.trim() && state.visualCount === 0 && !observations.some(item => item.blocked)) addObservation({ type: 'blank-page', url: page.url(), message: '页面无可见文本或图形内容', detail: 'visible-text=0; visible-media=0' });
            result = { observations, evidence, candidates: state.candidates.filter(item => safeCandidate(item, policy.target.origin)), fingerprint, url: page.url(), title: state.title, complete: true };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const blocked = ctx.signal.aborted || timedOut || observations.slice(observationStart).some(item => item.blocked);
            step.status = blocked ? 'blocked' : 'failed';
            if (!blocked) addObservation({ type: 'interaction', url: action.url ?? page.url(), message: message.split('\nCall log:')[0], detail: action.selector ?? action.url ?? '' });
            result.complete = false;
            if (!page.isClosed()) {
              const imageName = `${prefix}-${step.id}-failed.png`;
              if (await page.screenshot({ path: join(ctx.artifactsDir, imageName), timeout: Math.min(1_500, timeout()) }).then(() => true).catch(() => false)) {
                step.screenshot = saveArtifact(imageName);
                evidence.push(step.screenshot);
              }
            }
            ctx.log(`${step.description}：${message.split('\n')[0]}`, 'warn');
            break;
          } finally {
            const additions = observations.slice(observationStart);
            if (step.status === 'passed' && additions.length) step.status = additions.some(item => !item.blocked) ? 'failed' : 'blocked';
            step.durationMs = Date.now() - start;
            ctx.update({ steps: [...run.steps] });
          }
        }
      } finally {
        const traceName = `${prefix}-trace.zip`;
        if (await context.tracing.stop({ path: join(ctx.artifactsDir, traceName) }).then(() => true).catch(() => false)) evidence.push(saveArtifact(traceName));
        activeContexts.delete(context);
        await context.close().catch(() => undefined);
      }
      return result;
    };

    const queue: Array<{ title: string; path: ReplayAction[] }> = replayCases.length ? replayCases : [{ title: '入口页面健康检查', path: [{ action: 'navigate', url: target }] }];
    const scheduled = new Set(queue.map(item => JSON.stringify(item.path)));
    const expandedStates = new Set<string>();
    while (queue.length) {
      checkBudget();
      const job = queue.shift()!;
      if (!canReplay(job.path, maxSteps - run.steps.length)) {
        ctx.log(`剩余步骤不足以完整执行路径（需要 ${job.path.length} 步），停止扩展。`, 'warn');
        break;
      }
      const result = await runPath(job.path, false);
      const testCase: TestCase = {
        id: `case-${run.cases.length + 1}`, title: job.title, precondition: `新建隔离 Chromium 会话；入口 ${target}`,
        steps: job.path.map(describeAction), replayPath: job.path,
        expected: '路径可完成；无未捕获 JavaScript 异常、HTTP 4xx/5xx 或白屏。',
        actual: result.observations.length ? result.observations.map(item => `${item.message} · ${item.url}`).join('\n') : result.complete ? '路径执行完成，已检查的技术信号未发现异常。' : '路径执行未完成。',
        status: result.observations.some(item => !item.blocked) ? 'failed' : result.observations.some(item => item.blocked) || !result.complete ? 'blocked' : 'passed', evidence: [...result.evidence],
      };
      ctx.update({ cases: [...run.cases, testCase] });
      for (const observation of result.observations) {
        const key = observationKey(observation);
        const existing = findings.get(key);
        if (existing) {
          existing.issue.occurrences++;
          existing.issue.evidence = [...new Set([...existing.issue.evidence, ...result.evidence])];
          ctx.update({ issues: [...run.issues] });
          continue;
        }
        const issue: Issue = {
          id: `issue-${run.issues.length + 1}`, title: observation.message.slice(0, 180), type: observation.type,
          severity: observation.blocked ? 'low' : ['javascript', 'blank-page', 'http'].includes(observation.type) ? 'high' : 'medium',
          status: observation.blocked ? 'blocked' : 'suspected', expected: testCase.expected,
          actual: `${observation.message}\n${observation.detail}`, url: observation.url, steps: job.path.map(describeAction),
          evidence: [...result.evidence], occurrences: 1,
          verification: observation.blocked ? '执行环境 / 安全策略限制，不作为已确认产品缺陷。' : '首次观察，等待独立上下文完整路径重放。',
        };
        findings.set(key, { issue, observation, path: job.path });
        ctx.update({ issues: [...run.issues, issue] });
        if (!observation.blocked && canReplay(job.path, maxSteps - run.steps.length) && Date.now() < deadline - 500 && !ctx.signal.aborted) {
          ctx.log(`隔离复核 ${issue.id}：从入口完整重放 ${job.path.length} 步。`);
          try {
            const verified = await runPath(job.path, true);
            const match = verified.observations.find(item => observationKey(item) === key);
            issue.evidence = [...new Set([...issue.evidence, ...verified.evidence])];
            if (match && verified.complete) {
              issue.status = 'confirmed';
              issue.occurrences++;
              issue.verification = '在全新浏览器上下文完整重放后，同一类型、URL 和错误证据再次出现。';
            } else issue.verification = verified.observations.some(item => item.blocked) || !verified.complete ? '隔离复核未完成或受环境限制，保留疑似状态。' : '隔离完整重放未得到相同错误证据，保留疑似状态。';
          } catch (error) {
            issue.verification = `隔离复核中断：${error instanceof Error ? error.message : String(error)}；未确认。`;
          }
        } else if (!observation.blocked) issue.verification = '剩余步骤 / 时间预算不足以完整隔离重放，保留疑似状态。';
        const evidenceName = `${issue.id}-evidence.json`;
        await writeFile(join(ctx.artifactsDir, evidenceName), JSON.stringify({ observation, replayPath: job.path, issue }, null, 2));
        issue.evidence.push(saveArtifact(evidenceName));
        ctx.update({ issues: [...run.issues] });
      }
      if (!replayCases.length && result.complete && result.fingerprint && !expandedStates.has(result.fingerprint) && job.path.length < 6) {
        expandedStates.add(result.fingerprint);
        const ranking = await rankWebCandidates({ title: result.title, url: result.url, requirements: run.config.requirements, candidates: result.candidates.slice(0, 32), deadline, signal: stop.signal, log: ctx.log });
        if (ranking.usedLlm) ctx.update({ planner: 'llm' });
        for (const candidate of ranking.candidates.slice(0, 16)) {
          const path: ReplayAction[] = [...job.path, { action: 'click', selector: candidate.selector }];
          const key = `${result.fingerprint}:${candidate.selector}`;
          if (!scheduled.has(key) && queue.length < 80) {
            scheduled.add(key);
            queue.push({ title: `安全探索 · ${candidate.text || candidate.href || candidate.selector}`.slice(0, 160), path });
          }
        }
      }
    }
    if (replayCases.length && run.cases.length < replayCases.length) ctx.log(`仅完成 ${run.cases.length}/${replayCases.length} 条保存路径，其余受预算限制。`, 'warn');
    ctx.update({ status: run.status === 'cancelled' ? 'cancelled' : ctx.signal.aborted || timedOut || !run.cases.length || run.cases.every(item => item.status === 'blocked') ? 'blocked' : 'completed' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (run.status === 'cancelled') ctx.update({ status: 'cancelled', error: '用户取消测试' });
    else if (ctx.signal.aborted) ctx.update({ status: 'blocked', error: String(ctx.signal.reason?.message || '运行已中止') });
    else if (error instanceof BudgetEnd || timedOut) {
      ctx.log(`${timedOut ? '已达到时间预算' : message}；已执行 ${run.steps.length} 个动作，未完成的复核保持疑似。`, 'warn');
      ctx.update({ status: !timedOut && run.cases.some(item => item.status !== 'blocked') ? 'completed' : 'blocked', error: timedOut ? '时间预算已耗尽，覆盖范围有限。' : undefined });
    } else {
      const missingBrowser = /Executable doesn't exist|browserType\.launch.*executable|playwright install/i.test(message);
      const environment = !browser || /DNS|ENOTFOUND|EAI_AGAIN|安全|私网|不允许|白名单|目标/.test(message);
      ctx.update({ status: environment ? 'blocked' : 'failed', error: missingBrowser ? '未安装 Playwright Chromium。请运行 npm run browser:install 后重试。' : message });
      ctx.log(run.error!, 'error');
    }
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener('abort', abort);
    stop.abort();
    await browser?.close().catch(() => undefined);
    ctx.update({ finishedAt: new Date().toISOString() });
    ctx.log(`测试结束：${run.status}；${run.steps.length} 个动作，${run.states.length} 个去重状态，${run.issues.filter(item => item.status === 'confirmed').length} 个已确认问题。`);
  }
}

async function inspectCandidate(page: Page, selector: string): Promise<Candidate | undefined> {
  return page.locator(selector).evaluate(element => {
    const anchor = element as HTMLAnchorElement;
    const button = element as HTMLButtonElement;
    if (!(element instanceof HTMLElement) || !element.getClientRects().length || button.disabled) return undefined;
    return { tag: element.tagName.toLowerCase(), type: element.getAttribute('type') ?? '', text: element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 120) || '', href: anchor.href, selector: '', download: element.hasAttribute('download'), inForm: Boolean(element.closest('form')), target: anchor.target };
  }).then(value => value ? { ...value, selector } : undefined);
}

async function inspectPage(page: Page): Promise<{ title: string; text: string; candidates: Candidate[]; elementCount: number; visualCount: number }> {
  // A literal script avoids esbuild/tsx injecting Node-only __name helpers
  // into nested callbacks that Playwright serializes into the browser.
  return page.evaluate(`(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0 && box.width > 0 && box.height > 0;
    };
    const selectorFor = (element) => {
      if (element.id && document.querySelectorAll('#' + CSS.escape(element.id)).length === 1) return '#' + CSS.escape(element.id);
      const parts = [];
      for (let current = element; current && current !== document.documentElement; current = current.parentElement) {
        const tag = current.tagName.toLowerCase();
        const siblings = Array.from(current.parentElement?.children ?? []).filter(sibling => sibling.tagName === current.tagName);
        parts.unshift(tag + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')');
      }
      return parts.join(' > ');
    };
    const candidates = Array.from(document.querySelectorAll('a[href],button[type="button"]')).filter(element => visible(element) && !element.disabled).slice(0, 100).map(element => ({
      tag: element.tagName.toLowerCase(), type: element.getAttribute('type') ?? '', text: element.getAttribute('aria-label') || element.textContent?.trim().slice(0, 120) || '',
      href: element.href, selector: selectorFor(element), download: element.hasAttribute('download'), inForm: Boolean(element.closest('form')), target: element.target,
    }));
    return { title: document.title, text: document.body?.innerText?.slice(0, 20_000) ?? '', elementCount: document.querySelectorAll('a,button,input,select,textarea,[role="button"]').length, visualCount: Array.from(document.querySelectorAll('img,svg,canvas,video,iframe')).filter(visible).length, candidates };
  })()`);
}
