import { WebTrace } from '../web-trace.js';
import { sandboxFor } from '../web-sandbox.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { caseUrl, replayWeb, webViewport } from '../web-flow.js';
import { loadAuthState } from '../auth.js';
import { installNetworkPolicy, prepareNetworkPolicy } from './web-network.js';
import type { RunnerContext, TestCase } from '../../src/shared/types.js';
function record(ctx: RunnerContext, c: TestCase) {
  const { run } = ctx;
  run.steps.push({
    id: c.id,
    action: 'assert',
    description: c.title,
    status: c.status === 'pending' ? 'blocked' : c.status,
    durationMs: c.durationMs || 0,
    screenshot: c.evidence[0],
    timestamp: new Date().toISOString(),
  });
  if (c.status === 'failed')
    run.issues.push({
      id: randomUUID(),
      title: c.title,
      type: 'assertion',
      status: 'suspected',
      severity: 'high',
      url: run.regression!.project.url,
      expected: c.expected,
      actual: c.actual,
      steps: c.steps,
      evidence: c.evidence,
      occurrences: 1,
      verification: '业务断言未通过，请在缺陷管理中复核',
    });
  ctx.update({ cases: run.cases });
}
async function webChecks(ctx: RunnerContext) {
  const { run, signal } = ctx,
    meta = run.regression!,
    project = meta.project;
  const policy = await prepareNetworkPolicy(project.url);
  const storageState = project.authProfileId ? loadAuthState(project.authProfileId, project.url) : undefined;
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  const abort = () => void browser.close().catch(() => {});
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (const item of meta.definitions) {
      signal.throwIfAborted();
      const c = run.cases.find((test) => test.id === item.id)!;
      const sandbox = sandboxFor(project, item.sandbox);
      const context = await browser.newContext({
        storageState: sandbox ? sandbox.state : storageState,
        viewport: webViewport,
        acceptDownloads: false,
        serviceWorkers: 'block',
      });
      const start = Date.now();
      try {
        let trace: WebTrace | undefined;
        const restrictions: string[] = [];
        await installNetworkPolicy(
          context,
          policy,
          signal,
          (obs) =>
            restrictions.push(
              (obs.detail === 'document'
                ? '导航 · '
                : ['xhr', 'fetch'].includes(obs.detail)
                  ? '接口 · '
                  : '') + obs.message.split(' → ')[0],
            ),
          sandbox,
          () => trace,
        );

        const page = await context.newPage();
        trace = new WebTrace(page, policy.target.origin);
        context.on('page', (other) => {
          if (other !== page) {
            restrictions.push('导航 · 不支持多标签页');
            void other.close().catch(() => {});
          }
        });
        page.setDefaultTimeout(10000);
        try {
          if (item.webSteps)
            await replayWeb(page, project, item.webSteps, c, restrictions, signal, sandbox, trace);
          else {
            const response = await page.goto(caseUrl(project, item.path!), { waitUntil: 'domcontentloaded' });
            if (!response?.ok()) throw Error('页面返回 HTTP ' + response?.status());
            const seen = await page
              .getByText(item.expected, { exact: false })
              .first()
              .waitFor({ state: 'visible', timeout: 5000 })
              .then(
                () => true,
                () => false,
              );
            c.status = seen ? 'passed' : restrictions.length ? 'blocked' : 'failed';
            c.actual = seen
              ? '页面可见预期文本'
              : restrictions[0] || '未找到可见文本「' + item.expected + '」';
          }
        } catch (e) {
          c.status = 'blocked';
          c.actual = String(e);
        }
        await page.screenshot({
          path: join(ctx.artifactsDir, item.id + '.png'),
          mask: [
            page.locator(
              'input[type=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],input[type=file]',
            ),
          ],
        });
        c.evidence = ['/artifacts/' + run.id + '/' + item.id + '.png'];
      } catch (e) {
        c.status = 'blocked';
        c.actual = String(e);
      } finally {
        await context.close().catch(() => {});
      }
      signal.throwIfAborted();
      c.durationMs = Date.now() - start;
      record(ctx, c);
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await browser.close();
  }
}
export async function runRegression(ctx: RunnerContext) {
  const { run } = ctx;
  try {
    await webChecks(ctx);
    ctx.signal.throwIfAborted();
    // Final status and defect updates are persisted in one transaction by the queue.
    if (run.cases.some((c) => c.status === 'blocked' || c.status === 'pending')) {
      run.status = 'blocked';
      run.error = '部分用例未能完成，查看单条结果了解原因';
    } else if (run.cases.some((c) => c.status === 'failed')) {
      run.status = 'failed';
      run.error = '业务断言未通过';
    }
  } catch (e) {
    if (run.status !== 'cancelled') {
      const message = e instanceof Error ? e.message : String(e);
      for (const c of run.cases)
        if (!c.evidence.length) {
          c.status = 'blocked';
          c.actual = message;
        }
      run.status = 'blocked';
      run.error = message;
    }
  }
}
