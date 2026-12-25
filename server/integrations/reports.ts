import type { RunRecord, TestCase } from '../../src/shared/types.js';

const labels: Record<string, string> = { queued: '排队中', running: '执行中', completed: '执行完成', failed: '失败', cancelled: '已取消', blocked: '受阻', passed: '通过', pending: '待验证', confirmed: '已确认', suspected: '疑似' };
export function escapeMarkdown(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]{}()#+.!|~-])/g, '\\$1').replace(/\r?\n/g, '<br>');
}
const list = (values: string[]) => values.length ? values.map((value, index) => `${index + 1}. ${escapeMarkdown(value)}`).join('\n') : '无';
const evidence = (values: string[]) => values.length ? values.map((value) => `- ${escapeMarkdown(value)}`).join('\n') : '未记录证据';
const status = (value: string) => labels[value] || value;
const counts = (run: RunRecord) => ['passed', 'failed', 'blocked', 'pending'].map((key) => `${status(key)} ${run.cases.filter((item) => item.status === key).length}`).join(' / ');

export function markdownReport(run: RunRecord): string {
  if (run.regression) {
    const {project,mode} = run.regression;
    const result = run.status === 'completed' ? '通过' : status(run.status);
    const lines = [
      '# ' + escapeMarkdown(run.config.name),
      '## ' + result,
      counts(run),
      '项目环境　' + escapeMarkdown(project.environment) + '　' + escapeMarkdown(project.url),
      '执行编号　' + run.id,
      '执行时间　' + (run.startedAt || '等待开始') + ' — ' + (run.finishedAt || '等待结束'),
    ];
    if (mode === 'retest') lines.push('原始失败记录　' + run.parentRunId);
    if (run.error) lines.push(escapeMarkdown(run.error));
    for (const c of run.cases) {
      lines.push('## ' + escapeMarkdown(c.title) + ' · ' + status(c.status),list(c.steps),
        '预期　' + escapeMarkdown(c.expected), '实测　' + escapeMarkdown(c.actual));
      for (const path of c.evidence) lines.push('[查看截图](' + path + ')');
    }
    return lines.join('\n\n') + '\n';
  }
  const sections = [
    `# QA 测试报告：${escapeMarkdown(run.config.name)}`,
    `运行 ID：${escapeMarkdown(run.id)}  \n状态：${status(run.status)}  \n创建时间：${escapeMarkdown(run.createdAt)}  \n开始时间：${escapeMarkdown(run.startedAt || '未开始')}  \n结束时间：${escapeMarkdown(run.finishedAt || '尚未结束')}`,
    '## 测试范围与预算',
    `| 项目 | 内容 |\n| --- | --- |\n| 目标类型 | ${run.config.target === 'web' ? 'Web' : run.config.target === 'ios' ? 'iOS' : 'Android'} |\n| 目标 | ${escapeMarkdown(run.config.url || run.config.appId || '未提供')} |\n| 步数上限 | ${run.config.maxSteps} |\n| 时间上限 | ${run.config.maxDurationSeconds} 秒 |\n| 需求规划 | ${run.planner === 'llm' ? 'LLM 辅助草案' : '规则模板'} |\n| 记录动作数 | ${run.steps.length}（移动端流程以一条聚合动作记录） |\n| 用例结果 | ${counts(run)} |`,
    `### 输入需求\n\n${escapeMarkdown(run.config.requirements || '未提供业务需求')}`,
    '### 结果解释与覆盖边界\n\n“执行完成”表示本次预算内的流程已经结束，不表示产品全部通过。未访问页面、未执行步骤和需求草案均不计为通过。Web 自动检查主要覆盖运行时异常、HTTP/网络错误与页面可见性；移动端仅覆盖所提供 Maestro Flow 的显式操作与断言。业务验收标准、测试账号与数据需要人工补足。疑似问题与环境阻塞需继续验证。',
  ];
  if (run.error) sections.push(`## 执行限制\n\n${escapeMarkdown(run.error)}`);
  sections.push(`## 问题清单\n\n${run.issues.length ? `共 ${run.issues.length} 条：已确认 ${run.issues.filter((item) => item.status === 'confirmed').length}，疑似 ${run.issues.filter((item) => item.status === 'suspected').length}，受阻 ${run.issues.filter((item) => item.status === 'blocked').length}。` : '在已执行范围内未记录问题；不代表未覆盖的功能不存在问题。'}`);
  run.issues.forEach((issue, index) => sections.push([
    `### ${index + 1}. ${escapeMarkdown(issue.title)}`,
    `状态：${status(issue.status)} / 严重程度：${escapeMarkdown(issue.severity)} / 类型：${escapeMarkdown(issue.type)} / 出现次数：${issue.occurrences}`,
    `目标：${escapeMarkdown(issue.url)}  \n预期：${escapeMarkdown(issue.expected)}  \n实际：${escapeMarkdown(issue.actual)}`,
    `复现步骤：\n\n${list(issue.steps)}`,
    `验证结论：${escapeMarkdown(issue.verification)}`,
    `证据：\n\n${evidence(issue.evidence)}`,
  ].join('\n\n')));
  sections.push(`## 用例概览\n\n| ID | 用例 | 状态 | 实际结果 |\n| --- | --- | --- | --- |\n${run.cases.map((item) => `| ${escapeMarkdown(item.id)} | ${escapeMarkdown(item.title)} | ${status(item.status)} | ${escapeMarkdown(item.actual)} |`).join('\n')}`);
  sections.push(`## 执行轨迹\n\n| 时间 | 动作 | 状态 | 耗时 |\n| --- | --- | --- | --- |\n${run.steps.map((step) => `| ${escapeMarkdown(step.timestamp)} | ${escapeMarkdown(step.description)} | ${status(step.status)} | ${step.durationMs} ms |`).join('\n')}`);
  sections.push(`## 产物\n\n${evidence(run.artifacts)}\n\n以 /artifacts/ 开头的证据路径由本 QA 服务提供。分享给他人前需提供可访问的服务地址或单独导出证据文件；飞书文档不会自动上传截图。`);
  return `${sections.join('\n\n')}\n`;
}

export function markdownCases(run: RunRecord): string {
  if(run.regression) return markdownReport(run);
  const sections = [
    `# QA 测试用例：${escapeMarkdown(run.config.name)}`,
    `运行 ID：${escapeMarkdown(run.id)}  \n目标：${escapeMarkdown(run.config.url || run.config.appId || '')}  \n结果：${counts(run)}`,
    '用例分为已执行的技术检查与待补充的需求草案。pending / blocked 不计为通过。自动生成的 Playwright 脚本只重放已记录路径并检查技术信号，需人工添加业务断言。',
  ];
  run.cases.forEach((item, index) => sections.push([
    `## ${index + 1}. ${escapeMarkdown(item.title)}`,
    `用例 ID：${escapeMarkdown(item.id)}  \n状态：${status(item.status)}  \n前置条件：${escapeMarkdown(item.precondition)}`,
    `### 步骤\n\n${list(item.steps)}`,
    `预期结果：${escapeMarkdown(item.expected)}  \n实际结果：${escapeMarkdown(item.actual)}`,
    `### 证据\n\n${evidence(item.evidence)}`,
  ].join('\n\n')));
  return `${sections.join('\n\n')}\n`;
}

function replayable(item: TestCase): boolean {
  return !!item.replayPath?.length && item.replayPath[0].action === 'navigate' && item.replayPath.every((step) => {
    if (step.action === 'click') return typeof step.selector === 'string' && step.selector.length > 0;
    if (!step.url) return false;
    try { return ['http:', 'https:'].includes(new URL(step.url).protocol); } catch { return false; }
  });
}

export function playwrightCases(run: RunRecord): string {
  const lines = [
    '// Generated QA technical replay. Install @playwright/test and run: npx playwright test <downloaded-file>.spec.js',
    '// Each test starts from its own recorded navigation path. Business assertions must be added manually.',
    '// Review the target, test account, data, and interactions before rerunning against an authorized environment.',
    "import { test, expect } from '@playwright/test';", "test.use({ serviceWorkers: 'block', acceptDownloads: false });", '',
  ];
  if (run.config.authProfileId) lines.push("// Authentication required: export a local storageState file and set QA_AUTH_STATE before replay.", "if (!process.env.QA_AUTH_STATE) throw new Error('Set QA_AUTH_STATE to an authorized storageState file');", "test.use({ storageState: process.env.QA_AUTH_STATE });", '');
  if (run.config.target !== 'web') {
    lines.push("test.skip('Android uses the exported mobile-flow.yaml with Maestro; no Playwright execution', async () => {});");
    return `${lines.join('\n')}\n`;
  }
  if (!run.cases.length) lines.push("test.skip('No recorded cases to replay', async () => {});");
  for (const item of run.cases) {
    const title = JSON.stringify(`${item.id} · ${item.title} [technical checks only]`);
    if (item.status === 'pending' || item.status === 'blocked' || !replayable(item)) {
      lines.push(`test.skip(${title}, async () => {`, '  // No complete verified replay path. Add real selectors, test data, and business assertions.', '});', '');
      continue;
    }
    lines.push(`test(${title}, async ({ page }) => {`, '  const errors = [];', '  const httpErrors = [];', '  const networkErrors = [];', '  const blocked = [];',
      `  const allowedOrigin = new URL(${JSON.stringify(item.replayPath![0].url)}).origin;`,
      "  await page.route('**/*', async (route) => {",
      '    const request = route.request();',
      "    if (new URL(request.url()).origin !== allowedOrigin || !['GET', 'HEAD'].includes(request.method()) || request.redirectedFrom()) {",
      "      blocked.push(request.method() + ' ' + request.url());", "      await route.abort('blockedbyclient');", '      return;', '    }', '    await route.continue();', '  });',
      '  await page.addInitScript(() => {', "    document.addEventListener('submit', (event) => event.preventDefault(), true);", '    HTMLFormElement.prototype.submit = function () {};', '    HTMLFormElement.prototype.requestSubmit = function () {};', '    window.open = () => null;', '  });',
      "  page.on('pageerror', (error) => errors.push(error.message));",
      "  page.on('response', (response) => { if (response.status() >= 400) httpErrors.push(response.status() + ' ' + response.url()); });",
      "  page.on('requestfailed', (request) => { const reason = request.failure()?.errorText || ''; if (!reason.includes('ERR_ABORTED')) networkErrors.push(reason + ' ' + request.url()); });",
      "  page.on('dialog', (dialog) => { void dialog.dismiss(); });", '  page.setDefaultTimeout(10000);');
    item.replayPath!.forEach((step, index) => {
      if (step.action === 'navigate') lines.push(`  const response${index} = await page.goto(${JSON.stringify(step.url)}, { waitUntil: 'domcontentloaded' });`, `  expect(response${index}, 'Navigation should have a response').not.toBeNull();`, `  expect(response${index}.status(), 'Document HTTP status').toBeLessThan(400);`);
      else lines.push(`  await page.locator(${JSON.stringify(step.selector)}).click();`);
      lines.push("  await page.waitForLoadState('domcontentloaded');", '  await page.waitForTimeout(300);');
    });
    lines.push("  await expect(page.locator('body')).toBeVisible();",
      '  const visibleContent = await page.evaluate(() => {', "    const hasText = !!document.body.innerText.trim();", "    const hasMedia = [...document.querySelectorAll('img,svg,canvas,video')].some((element) => { const box = element.getBoundingClientRect(); const style = getComputedStyle(element); return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; });", '    return hasText || hasMedia;', '  });',
      "  expect(visibleContent, 'Non-empty visible text or media').toBeTruthy();", "  expect(blocked, 'Environment requests blocked by same-origin read-only policy').toEqual([]);", "  expect(errors, 'Uncaught JavaScript errors in this replay').toEqual([]);", "  expect(httpErrors, 'HTTP errors during navigation or clicks').toEqual([]);", "  expect(networkErrors, 'Failed requests during replay').toEqual([]);",
      '  // TODO: Add the specific expected business outcome. These checks alone do not prove requirement acceptance.', '});', '');
  }
  return `${lines.join('\n')}\n`;
}
