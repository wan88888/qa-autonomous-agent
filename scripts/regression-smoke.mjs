import { chromium } from 'playwright';
import assert from 'node:assert/strict';

import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'qa-regression-'));
let state = '正常';
const site = createServer((_, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<h1 id="status">' + state + '</h1>');
});
site.listen(0, '127.0.0.1');
await once(site, 'listening');
const url = 'http://127.0.0.1:' + site.address().port;
const port = '14367';
const origin = 'http://127.0.0.1:' + port;
const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  env: { ...process.env, PORT: port, QA_DATA_DIR: dir, QA_ALLOWED_ORIGINS: url },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser, page;
try {
  const [ready] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) });
  assert.match(String(ready), /QA Lab API ready/);
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => console.error('UI', e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const link = (name) => page.getByRole('link', { name, exact: true });
  const route = async (name) => {
    await link(name).click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
  };
  async function run(name, status, size) {
    const [res] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === origin + '/api/regression/run' && r.request().method() === 'POST',
      ),
      button(name).click(),
    ]);
    const task = await res.json();
    assert.equal(res.status(), 201, task.error);
    assert.equal(task.cases.length, size);
    const panel = page.locator('.rd-results');
    await panel.getByText(new RegExp(task.id.slice(0, 8))).waitFor();
    await panel.locator(':scope > .rd-line .rd-badge.' + status).waitFor({ timeout: 300000 });
    const end = await (await page.request.get(origin + '/api/runs/' + task.id)).json();
    assert.equal(end.status, status);
    assert.equal(end.cases.length, size);
    for (const c of end.cases) {
      assert.equal(c.status, status === 'failed' ? 'failed' : 'passed', c.title);
      assert.ok(c.evidence[0]);
      const png = await page.request.get(origin + c.evidence[0]);
      assert.ok(png.ok() && png.headers()['content-type'].startsWith('image/png'));
    }
    console.log(end.id, end.config.name, end.status, end.cases.length);
    return end;
  }
  const catalog = async () => (await page.request.get(origin + '/api/regression')).json();
  assert.deepEqual(await catalog(), { projects: [], cases: [], defects: [] });
  for (const path of ['library', 'executions', 'defects', 'projects']) {
    await page.goto(origin + '/' + path + '?project=missing');
    await page.getByRole('heading', { name: '暂无 Web 项目' }).waitFor();
    await button('新建项目').waitFor();
  }
  await button('新建项目').click();
  await page.getByLabel('项目名称', { exact: true }).fill('状态页');
  await page.getByLabel('网站地址', { exact: true }).fill(url);
  await button('保存项目').click();
  await page.getByRole('heading', { name: '状态页', exact: true }).waitFor();
  const { projects } = await catalog();
  assert.equal(projects.length, 1);
  const projectId = projects[0].id;
  const saved = await page.request.post(origin + '/api/regression/cases', {
    data: {
      projectId,
      title: '服务可用',
      group: '冒烟',
      enabled: true,
      webSteps: [
        { op: 'goto', value: '/' },
        { op: 'equals', by: 'id', target: 'status', value: '正常' },
      ],
    },
  });
  assert.ok(saved.ok(), await saved.text());
  await page.goto(origin + '/library?project=missing');
  await page.getByText('服务可用', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('当前项目').inputValue(), projectId);
  await route('执行中心');
  await run('一键回归 (1)', 'completed', 1);
  state = '异常';
  const old = await run('一键回归 (1)', 'failed', 1);
  assert.match(old.cases[0].actual, /异常/);
  await route('缺陷管理');
  await page.getByText('失败证据', { exact: true }).waitFor();
  await button('确认缺陷').click();
  await button('转为待修复').click();
  await button('标记已修复').click();
  state = '正常';
  const fixed = await run('执行修复复测', 'completed', 1);
  assert.equal(fixed.parentRunId, old.id);
  assert.deepEqual(fixed.regression.definitions, old.regression.definitions);
  assert.equal(fixed.cases[0].expected, old.cases[0].expected);
  await route('缺陷管理');
  await page.locator('.rd-results .rd-badge.closed').waitFor();
  await page.getByText('复测通过，已关闭', { exact: false }).first().waitFor();
  assert.equal(await page.locator('.rd-evidence img').count(), 2);
  console.log('缺陷已关闭，保留失败与复测证据');
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(0, 1300));
  throw error;
} finally {
  child.kill('SIGTERM');
  site.close();
  await browser?.close();
  if (child.exitCode === null && !child.signalCode) await once(child, 'exit');
  await rm(dir, { recursive: true, force: true });
}
