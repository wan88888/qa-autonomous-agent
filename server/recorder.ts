import { WebTrace, fillCredential } from './web-trace.js';
import { sandboxFor, type WebSandbox } from './web-sandbox.js';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import type { Project } from '../src/shared/regression.js';
import { sensitive, type Recording } from '../src/shared/web-flow.js';
import { prepareNetworkPolicy, installNetworkPolicy } from './runners/web-network.js';
import { RISKY } from './runners/web-helpers.js';
import { caseUrl, webStepSchema, webViewport } from './web-flow.js';
import { loadAuthState } from './auth.js';

const source = readFileSync(new URL('./recorder-page.js', import.meta.url), 'utf8')
  .trim()
  .replace(/;$/, '');
export async function attachRecorder(
  page: Page,
  origin: string,
  state: Recording,
  onDone: () => void,
  sandbox?: WebSandbox,
  trace?: WebTrace,
) {
  const binding = 'qaRecord_' + randomUUID().replaceAll('-', '');
  let preserveInputs = false;
  await page.exposeBinding(binding, async ({ frame }, event) => {
    const reply = () => ({ paused: state.paused, count: state.steps.length, notice: state.notice });
    if (state.done || frame !== page.mainFrame() || !frame.url().startsWith(origin + '/')) return {};
    if (event?.statuses) return { statuses: [...new Set(trace?.statuses || [])] };
    if (event?.ready === true) return reply();
    if (event?.done === true) {
      state.done = true;
      onDone();
      return reply();
    }
    if (typeof event?.paused === 'boolean') {
      state.paused = event.paused;
      return reply();
    }
    if (state.paused) return reply();
    const parsed = webStepSchema.safeParse(event?.step);
    if (
      !parsed.success ||
      (parsed.data.op === 'goto' &&
        (!parsed.data.value?.startsWith('/') || parsed.data.value.startsWith('//')))
    ) {
      state.notice = '未记录此步，请检查内容长度与元素类型';
      return reply();
    }
    const step = parsed.data;
    if (
      (step.target && sensitive.test(step.target)) ||
      (step.value && sensitive.test(step.value)) ||
      (step.op === 'url' && (!step.value?.startsWith('/') || step.value.startsWith('//')))
    ) {
      state.notice = '已跳过可能包含敏感数据的步骤';
      return reply();
    }
    if (step.op === 'credential') {
      try {
        await fillCredential(page, sandbox);
      } catch {
        return { ...reply(), notice: '未能在已授权的登录页填入密码' };
      }
    }
    if (step.op === 'slowNext') {
      trace?.arm();
      preserveInputs = true;
    }
    if (step.op === 'order') preserveInputs = false;
    const last = state.steps.at(-1);
    if (
      step.op === 'fill' &&
      last?.op === 'fill' &&
      !preserveInputs &&
      step.by === last.by &&
      step.target === last.target
    )
      state.steps[state.steps.length - 1] = step;
    else if (state.steps.length < 60) state.steps.push(step);
    else {
      state.notice = '已达 60 步，请结束录制后拆分用例';
      return reply();
    }
    state.notice = '';
    return reply();
  });
  await page.addInitScript({
    content:
      '(' +
      source +
      ')(' +
      JSON.stringify({
        origin,
        binding,
        sandbox: !!sandbox,
        credential: !!sandbox?.login,
        sensitive: sensitive.source,
        risky: RISKY.source,
      }) +
      ')',
  });
}
interface Session {
  state: Recording;
  browser: Browser;
  abort: AbortController;
  timer: NodeJS.Timeout;
}
const sessions = new Map<string, Session>();
let opening = false;
export async function stopRecording(id: string, discard = false) {
  const session = sessions.get(id);
  if (!session) return;
  if (discard) {
    sessions.delete(id);
    clearTimeout(session.timer);
  }
  session.state.done = true;
  session.abort.abort();
  await session.browser.close().catch(() => {});
  return session.state;
}
export function getRecording(id: string) {
  const session = sessions.get(id);
  if (!session) throw Error('录制窗口已过期，请重新录制');
  return session.state;
}
export async function closeRecorders() {
  await Promise.all([...sessions.keys()].map((id) => stopRecording(id, true)));
}
export async function startRecording(project: Project, path: string, identity?: string) {
  if (opening || [...sessions.values()].some((s) => !s.state.done)) throw Error('已有录制窗口，请先结束录制');
  if (sensitive.test(path)) throw Error('起始地址可能包含凭据，请使用普通页面路径');
  opening = true;
  let browser: Browser | undefined;
  const id = randomUUID();
  const abort = new AbortController();
  try {
    const url = caseUrl(project, path);
    const policy = await prepareNetworkPolicy(project.url);
    const sandbox = sandboxFor(project, identity);
    const storageState = sandbox
      ? sandbox.state
      : project.authProfileId
        ? loadAuthState(project.authProfileId, project.url)
        : undefined;
    browser = await chromium.launch({
      headless: false,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    });
    const context = await browser.newContext({
      storageState,
      acceptDownloads: false,
      serviceWorkers: 'block',
      viewport: webViewport,
    });
    const state: Recording = {
      id,
      steps: [{ op: 'goto', value: path }],
      notice: '',
      done: false,
      paused: false,
    };
    let trace: WebTrace | undefined;
    await installNetworkPolicy(
      context,
      policy,
      abort.signal,
      (obs) => {
        state.notice = '录制窗口已拦截部分请求 · ' + obs.message.split(' → ')[0].slice(0, 100);
      },
      sandbox,
      () => trace,
    );
    const page = await context.newPage();
    trace = new WebTrace(page, policy.target.origin);
    context.on('page', (popup) => {
      if (popup !== page) {
        state.notice = '请在同一标签页内录制';
        void popup.close().catch(() => {});
      }
    });
    const timer = setTimeout(() => void stopRecording(id, true), 15 * 60_000);
    timer.unref();
    const session = { state, browser, abort, timer };
    sessions.set(id, session);
    browser.on('disconnected', () => {
      state.done = true;
      abort.abort();
    });
    page.on('close', () => {
      if (!state.done) void stopRecording(id);
    });
    await attachRecorder(
      page,
      policy.target.origin,
      state,
      () => {
        setTimeout(() => void stopRecording(id), 80);
      },
      sandbox,
      trace,
    );
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (!response?.ok()) throw Error('录制页面返回 HTTP ' + response?.status());
    await page.locator('[data-qa-recorder]').waitFor({ state: 'attached', timeout: 3000 });
    return state;
  } catch (error) {
    abort.abort();
    await stopRecording(id, true);
    await browser?.close().catch(() => {});
    throw Error(
      '无法启动录制，请检查站点、登录态与同源限制。' + (error as Error).message.split('\n')[0].slice(0, 160),
    );
  } finally {
    opening = false;
  }
}
