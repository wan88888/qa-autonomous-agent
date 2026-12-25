import { WebTrace, fillCredential } from './web-trace.js';
import type { WebSandbox } from './web-sandbox.js';
import { z } from 'zod';
import type { Page, Locator } from 'playwright';
import {
  webOps,
  strategies,
  webError,
  hasValue,
  hasTarget,
  isCheck,
  webLabel,
  webPath,
  sensitive,
  type WebStep,
  type WebOp,
  type Strategy,
} from '../src/shared/web-flow.js';
import type { Project } from '../src/shared/regression.js';
import type { TestCase } from '../src/shared/types.js';
import { isRiskyAction } from './runners/web-helpers.js';

export const webViewport = { width: 1280, height: 800 };
export function caseUrl(project: Project, path: string) {
  if (!path.startsWith('/') || path.startsWith('//')) throw Error('需要以 / 开头的站内路径');
  const url = new URL(path, project.url);
  if (url.origin !== new URL(project.url).origin || url.username || url.password)
    throw Error('用例只允许访问项目同源地址');
  return url.href;
}
export const webStepSchema = z
  .strictObject({
    op: z.enum(Object.keys(webOps) as [WebOp, ...WebOp[]]),
    by: z.enum(Object.keys(strategies) as [Strategy, ...Strategy[]]).optional(),
    target: z.string().min(1).max(700).optional(),
    value: z.string().max(1024).optional(),
  })
  .refine(
    (s) =>
      hasTarget(s.op) === (s.target !== undefined) &&
      hasTarget(s.op) === (s.by !== undefined) &&
      hasValue(s.op) === (s.value !== undefined),
    '操作与参数不匹配',
  );
export const webSchema = z.array(webStepSchema).min(2).max(60);
export function webDefinition(project: Project, steps: WebStep[]) {
  const message = webError(steps);
  if (message) throw Error(message);
  for (const s of steps)
    if (s.op === 'goto' || s.op === 'url') {
      const u = new URL(caseUrl(project, s.value!));
      if (isRiskyAction(decodeURIComponent(u.pathname + u.search))) throw Error('安全策略阻止高风险地址');
    }
  return {
    webSteps: steps,
    path: steps[0].value,
    steps: steps
      .filter((s) => !isCheck(s.op))
      .map(webLabel)
      .join(' → '),
    expected: steps
      .filter((s) => isCheck(s.op))
      .map(webLabel)
      .join('，'),
  };
}
const attr = (value: string) => JSON.stringify(value);
function locate(page: Page, s: WebStep): Locator {
  const t = s.target!;
  switch (s.by) {
    case 'id':
      return page.locator('css=[id=' + attr(t) + ']');
    case 'testId':
      return page.getByTestId(t);
    case 'name':
      return page.locator('css=[name=' + attr(t) + ']');
    case 'label':
      return page.getByLabel(t, { exact: true });
    case 'text':
      return page.getByText(t, { exact: true });
    case 'option':
      return page.getByRole('option', { name: t, exact: true });
    case 'placeholder':
      return page.getByPlaceholder(t, { exact: true });
    case 'css':
      return page.locator('css=' + t);
    default:
      throw Error('缺少元素定位');
  }
}
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
async function inspect(loc: Locator) {
  const info = await loc.evaluate((el) => {
    const control = el.closest('a,button,[role=button],[role=option],input,select,textarea') || el;
    const hint =
      ['type', 'name', 'id', 'autocomplete', 'placeholder', 'aria-label']
        .map((k) => control.getAttribute(k))
        .join(' ') +
      ' ' +
      ((control as HTMLInputElement).labels?.[0]?.innerText || '');
    return {
      hint,
      action: control.matches('button,a,[role=button],[role=option],input[type=submit]')
        ? [
            (control as HTMLElement).innerText,
            control.getAttribute('aria-label'),
            control.getAttribute('href'),
            control.getAttribute('value'),
          ].join(' ')
        : '',
      file: control.matches('input[type=file],a[download]'),
    };
  });
  if (info.file || sensitive.test(info.hint)) throw Error('不能操作敏感字段或文件');
  return info;
}
async function observe(page: Page, s: WebStep, trace: WebTrace, el?: Locator): Promise<[boolean, string]> {
  const v = s.value || '';
  const text = (str: string): [boolean, string] => [
    normalize(str).includes(normalize(v)),
    normalize(str).slice(0, 300),
  ];
  if (s.op === 'http') return [trace.statuses.includes(v), trace.statuses.includes(v) ? v : '未收到 ' + v];
  if (s.op === 'noWrites') return [trace.writes === 0, '写请求 ' + trace.writes + ' 次'];
  if (s.op === 'order') {
    const order = trace.order();
    if (order === '2 → 1') await page.waitForTimeout(180);
    return [order === '2 → 1', '查询响应顺序 ' + order];
  }
  if (s.op === 'column') {
    const cells = (await el!.allInnerTexts()).map(normalize);
    const actual = cells.join(' ｜ ');
    return [cells.length > 0 && actual === v, actual || '无数据行'];
  }
  if (s.op === 'title') return text(await page.title());
  if (s.op === 'pageText') {
    const seen = (await page.getByText(v).filter({ visible: true }).count()) > 0;
    return [seen, seen ? '已显示' : '未找到预期文字'];
  }
  if (s.op === 'url') {
    const path = webPath(page.url()),
      wanted = webPath(new URL(v, page.url()).href);
    return [
      path === wanted,
      path.split(/[?#]/)[0] +
        (path !== wanted && path.split(/[?#]/)[0] === wanted.split(/[?#]/)[0]
          ? '（查询参数或片段不同）'
          : ''),
    ];
  }
  const n = await el!.count();
  if (n > 1) throw Error('匹配到多个元素，请重新选取');
  const visible = n === 1 && (await el!.isVisible());
  if (s.op === 'hidden' || s.op === 'visible')
    return [visible === (s.op === 'visible'), visible ? '可见' : '不可见'];
  if (!visible) return [false, '元素不可见'];
  if (s.op === 'value') {
    await inspect(el!);
    const value = await el!.inputValue({ timeout: 700 });
    return [value === v, value === v ? '输入值匹配' : '输入值不匹配'];
  }
  if (s.op === 'checked' || s.op === 'unchecked') {
    const checked = await el!.isChecked({ timeout: 700 });
    return [checked === (s.op === 'checked'), checked ? '已勾选' : '未勾选'];
  }
  const actual = normalize(await el!.innerText({ timeout: 700 }));
  return s.op === 'equals' ? [actual === normalize(v), actual.slice(0, 300)] : text(actual);
}
export async function replayWeb(
  page: Page,
  project: Project,
  steps: WebStep[],
  result: TestCase,
  blocked: string[],
  signal: AbortSignal,
  sandbox?: WebSandbox,
  trace = new WebTrace(page, new URL(project.url).origin),
) {
  webDefinition(project, webSchema.parse(steps));
  const lines: string[] = [];
  result.steps = steps.map((s, i) => i + 1 + '. ' + webLabel(s));
  for (const [i, s] of steps.entries()) {
    signal.throwIfAborted();
    const label = '第 ' + (i + 1) + ' 步 · ' + webOps[s.op];
    try {
      const el = hasTarget(s.op) ? locate(page, s) : undefined;
      if (s.op === 'goto') {
        trace.writes = 0;
        const response = await page.goto(caseUrl(project, s.value!), { waitUntil: 'domcontentloaded' });
        if (!response?.ok()) throw Error('页面返回 HTTP ' + response?.status());
      } else if (s.op === 'credential') {
        await fillCredential(page, sandbox);
      } else if (s.op === 'slowNext') {
        trace.arm();
      } else if (isCheck(s.op)) {
        if (s.op === 'noWrites') await page.waitForTimeout(450);
        const until = Date.now() + 4000;
        let match = false,
          actual = '';
        do {
          signal.throwIfAborted();
          [match, actual] = await observe(page, s, trace, el);
          if (match || Date.now() >= until) break;
          await new Promise((resolve) => setTimeout(resolve, 160));
        } while (true);
        lines.push(label + ' · ' + (match ? '通过' : '失败') + ' · ' + actual);
        if (!match) {
          result.status = blocked.some((msg) => /写操作|高风险|导航|接口/.test(msg)) ? 'blocked' : 'failed';
          break;
        }
      } else {
        await el!.waitFor({ state: 'visible' });
        const info = await inspect(el!);
        if (!sandbox && isRiskyAction(info.action)) throw Error('安全策略阻止高风险操作');
        switch (s.op) {
          case 'hover':
            await el!.hover();
            break;
          case 'click':
            await el!.click();
            break;
          case 'fill':
            await el!.fill(s.value!);
            break;
          case 'enter':
            await el!.press('Enter');
            break;
          case 'select':
            await el!.selectOption({ value: s.value! });
            break;
          case 'check':
          case 'uncheck':
            await el!.setChecked(s.op === 'check');
            break;
          default:
            throw Error('无法执行此操作');
        }
      }
      if (new URL(page.url()).origin !== new URL(project.url).origin) throw Error('超出项目范围');
    } catch (e) {
      result.status = 'blocked';
      const error = (e as Error).message.split('\n')[0];
      lines.push(
        label + ' · 受阻 · ' + (/timeout/i.test(error) ? '等待元素或页面超时' : error.slice(0, 160)),
      );
      break;
    }
  }
  if (blocked.length) lines.push('网络限制 · ' + blocked[0]);
  if (blocked.some((msg) => /写操作|高风险|导航|接口/.test(msg))) result.status = 'blocked';
  if (result.status === 'pending') result.status = 'passed';
  result.actual = lines.join('\n');
}
