import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RunRecord, RunnerContext } from '../src/shared/types.js';
import { generateMobilePlan, ruleMobilePlan, validateMobileFlow } from '../server/integrations/mobile-plan.js';
import { authorizedAndroidDevices, executeCommand, inspectJunit, runAndroid } from '../server/runners/android.js';
import { markdownCases, markdownReport, playwrightCases } from '../server/integrations/reports.js';
import { createFeishuPublisher, reportTextChunks } from '../server/integrations/feishu.js';

function record(): RunRecord {
  return { id: 'run-test', config: { name: 'QA <script> | name', target: 'android', appId: 'com.example.app', requirements: '登录成功。错误密码给出提示', maxSteps: 10, maxDurationSeconds: 10 }, status: 'running', createdAt: new Date().toISOString(), planner: 'rules', steps: [], cases: [], issues: [], states: [], logs: [], artifacts: [] };
}
async function environment<T>(values: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const old = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) value === undefined ? delete process.env[key] : process.env[key] = value;
  try { return await fn(); } finally { for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value; }
}
async function fixtureBinary(dir: string, name: string, content: string): Promise<string> {
  const file = path.join(dir, `${name}.mjs`);
  await writeFile(file, `#!${process.execPath}\n${content}`);
  await chmod(file, 0o755);
  return file;
}
function context(run: RunRecord, artifactsDir: string, signal = new AbortController().signal): RunnerContext {
  return { run, artifactsDir, signal, update: (patch) => Object.assign(run, patch), log: (message, level = 'info') => run.logs.push({ message, level, timestamp: new Date().toISOString() }) };
}

test('restricted Maestro allows only known commands, matching app and literal selectors', () => {
  const flow = 'appId: com.example.app\n---\n- launchApp\n- tapOn:\n    id: login\n- inputText: hello\n- assertVisible: Welcome\n- back\n';
  const result = validateMobileFlow(flow, 'com.example.app', 5);
  assert.equal(result.commandCount, 5);
  assert.equal(result.assertionCount, 1);
  assert.throws(() => validateMobileFlow(flow, 'com.other.app'));
  assert.throws(() => validateMobileFlow(flow, 'com.example.app', 4));
});

test('rejects script expressions, external flow/link, aliases and destructive launch options', () => {
  for (const command of ['runScript: evil.js', 'openLink: https://example.com', 'runFlow: other.yaml', 'inputText: "${http.get(\'https://evil.test\')}"', 'launchApp:\n    clearState: true', 'takeScreenshot: /tmp/arbitrary', 'tapOn: &x {text: Hello}\n- tapOn: *x']) {
    assert.throws(() => validateMobileFlow(`appId: com.example.app\n---\n- launchApp\n- ${command}\n`, 'com.example.app'), command);
  }
  assert.throws(() => validateMobileFlow('appId: com.example.app\nonFlowStart:\n  - runScript: evil.js\n---\n- launchApp', 'com.example.app'));
  assert.throws(() => validateMobileFlow('appId: com.example.app\n---\n- tapOn: Login', 'com.example.app'));
});

test('rule planning splits requirements and honestly leaves business cases pending', async () => {
  await environment({ QA_LLM_API_KEY: undefined }, async () => {
    const plan = await generateMobilePlan({ appId: ' com.example.app ', requirements: ' 1. 用户登录\n2. 错误密码提示。搜索商品 ' });
    assert.equal(plan.source, 'rules');
    assert.equal(plan.cases.length, 3);
    assert(plan.cases.every((item) => item.status === 'pending' && item.evidence.length === 0));
    assert.equal(validateMobileFlow(plan.flow, 'com.example.app').commandCount, 1);
  });
  assert.throws(() => ruleMobilePlan({ appId: 'com.example;touch /tmp/evil', requirements: '' }));
});

test('LLM plans are schema-validated and never mark generated cases as executed', async (t) => {
  let supplied: unknown = { title: '计划', cases: [{ title: '登录', precondition: '测试账号', steps: ['打开 App'], expected: '需补充业务断言' }], flow: 'appId: com.example.app\n---\n- launchApp\n', notes: [] };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(supplied) } }] })));
  await environment({ QA_LLM_API_KEY: 'fake-key', QA_LLM_MODEL: 'stub-model' }, async () => {
    const plan = await generateMobilePlan({ appId: 'com.example.app', requirements: '登录' });
    assert.equal(plan.source, 'llm');
    assert.equal(plan.cases[0].status, 'pending');
    supplied = { title: 'malformed', cases: [] };
    await assert.rejects(generateMobilePlan({ appId: 'com.example.app', requirements: '登录' }), /结构无效/);
  });
});

test('ADB parser ignores offline and unauthorized devices', () => {
  assert.deepEqual(authorizedAndroidDevices('List of devices attached\nemulator-5554\tdevice product:foo\nabc\tunauthorized\ndef\toffline\n'), ['emulator-5554']);
});

test('JUnit requires actual executed tests and recognizes skipped/failure results', () => {
  assert.equal(inspectJunit('<testsuite><testcase name="launch"/></testsuite>').executed, 1);
  assert.equal(inspectJunit('<testsuite><testcase name="launch"><failure/></testcase></testsuite>').failures, true);
  assert.equal(inspectJunit('<testsuite skipped="1"><testcase name="launch"/></testsuite>').skipped, true);
  assert.equal(inspectJunit('<testsuite tests="0"></testsuite>').executed, 0);
  assert.throws(() => inspectJunit('not XML'));
});

test('process execution passes shell syntax literally and honors cancellation', async () => {
  const literal = '$(touch /tmp/qa-injection-test);`echo injected`';
  const result = await executeCommand(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', literal], { signal: new AbortController().signal, timeoutMs: 2000 });
  assert.equal(result.output, literal);
  const abort = new AbortController();
  const pending = executeCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { signal: abort.signal, timeoutMs: 3000 });
  setTimeout(() => abort.abort(), 50);
  await assert.rejects(pending, /取消/);
});

test('Android missing device blocks execution instead of passing generated requirements', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qa-mobile-test-'));
  try {
    const adb = await fixtureBinary(dir, 'adb', "console.log('List of devices attached\\nabc\\tunauthorized')");
    await environment({ ADB_BIN: adb }, async () => {
      const run = record();
      const reviewed = ruleMobilePlan({ appId: run.config.appId!, requirements: run.config.requirements });
      reviewed.source = 'llm';
      reviewed.cases[0].title = '已审阅的用例，即使设备缺失也应保留';
      run.config.mobilePlan = reviewed;
      await runAndroid(context(run, path.join(dir, 'artifacts')));
      assert.equal(run.status, 'blocked');
      assert.equal(run.planner, 'llm');
      assert.equal(run.cases[0].title, '已审阅的用例，即使设备缺失也应保留');
      assert.equal(run.cases[0].status, 'blocked');
      assert.equal(run.cases.filter((item) => item.status === 'passed').length, 0);
      assert.match(run.error || '', /没有可用的 Android 设备/);
      assert(run.artifacts.includes('/artifacts/run-test/mobile-flow.yaml'));
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Android success records technical case only; requirement cases remain unverified', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qa-mobile-test-'));
  try {
    const adb = await fixtureBinary(dir, 'adb', "console.log('List of devices attached\\nemulator-5554\\tdevice')");
    const maestro = await fixtureBinary(dir, 'maestro', `import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[process.argv.indexOf('--output') + 1], '<testsuite><testcase name="launch"/></testsuite>');\nconsole.log('fixture: launch successful');`);
    await environment({ ADB_BIN: adb, MAESTRO_BIN: maestro }, async () => {
      const run = record();
      const reviewed = ruleMobilePlan({ appId: run.config.appId!, requirements: '登录成功。错误密码给出提示' });
      reviewed.source = 'llm';
      reviewed.cases[0].title = '模型生成且人工审阅的登录验收用例';
      reviewed.cases[0].expected = '填写合法测试账号后，人工核对个人中心中的昵称。';
      run.config.mobilePlan = reviewed;
      await runAndroid(context(run, path.join(dir, 'artifacts')));
      assert.equal(run.status, 'completed');
      assert.equal(run.planner, 'llm');
      assert.equal(run.cases[0].title, '模型生成且人工审阅的登录验收用例');
      assert.equal(run.cases[0].expected, '填写合法测试账号后，人工核对个人中心中的昵称。');
      assert.equal(run.cases.filter((item) => item.status === 'passed').length, 1);
      assert.equal(run.cases.filter((item) => item.status === 'pending').length, 2);
      assert.match(await readFile(path.join(dir, 'artifacts', 'maestro.log'), 'utf8'), /fixture/);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('time-budget abort is blocked, not user-cancelled', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qa-mobile-test-'));
  try {
    const abort = new AbortController();
    abort.abort(new Error('已达到运行时间预算'));
    const run = record();
    await runAndroid(context(run, dir, abort.signal));
    assert.equal(run.status, 'blocked');
    assert.match(run.error || '', /时间预算/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('reports escape Markdown tables/HTML and expose evidence and scope limits', () => {
  const run = record();
  run.issues.push({ id: 'issue', title: 'error | <img>', type: 'assertion', severity: 'medium', status: 'suspected', expected: 'expected', actual: 'bad\nstate', url: 'https://example.com', steps: ['Click'], evidence: ['/artifacts/run-test/failure.png'], occurrences: 1, verification: '尚未独立复现' });
  const report = markdownReport(run);
  assert(!report.includes('<script>'));
  assert(report.includes('\\|'));
  assert.match(report, /尚未独立复现/);
  assert.match(report, /不表示产品全部通过/);
  assert.match(markdownCases(run), /pending \/ blocked 不计为通过/);
});

test('Playwright export has independent replay paths, escaped user strings, and valid JavaScript syntax', async () => {
  const run = record();
  run.config.target = 'web';
  run.cases = [
    { id: 'a', title: "quote'); throw Error('injected", precondition: '', steps: [], expected: '', actual: '', status: 'passed', evidence: [], replayPath: [{ action: 'navigate', url: 'https://example.com/a' }, { action: 'click', selector: '[data-test="x"]' }] },
    { id: 'b', title: 'second', precondition: '', steps: [], expected: '', actual: '', status: 'failed', evidence: [], replayPath: [{ action: 'navigate', url: 'https://example.com/b' }] },
    { id: 'c', title: 'unverified', precondition: '', steps: [], expected: '', actual: '', status: 'pending', evidence: [] },
  ];
  const code = playwrightCases(run);
  assert(code.includes(JSON.stringify(`${run.cases[0].id} · ${run.cases[0].title} [technical checks only]`)));
  assert(code.includes('page.goto("https://example.com/a"'));
  assert(code.includes('page.goto("https://example.com/b"'));
  assert(code.includes('test.skip("c · unverified'));
  assert(code.includes('page.locator("[data-test=\\"x\\"]")'));
  assert(code.includes('Business assertions must be added manually'));
  assert(code.includes("page.on('response'"));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qa-export-test-'));
  try {
    const file = path.join(dir, 'qa-replay.spec.mjs');
    await writeFile(file, code);
    const checked = await executeCommand(process.execPath, ['--check', file], { signal: new AbortController().signal, timeoutMs: 2000 });
    assert.equal(checked.code, 0, checked.output);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Feishu integration errors clearly when credentials are absent', async () => {
  await environment({ FEISHU_APP_ID: undefined, FEISHU_APP_SECRET: undefined }, async () => {
    await assert.rejects(createFeishuPublisher() (record()), /FEISHU_APP_ID/);
  });
});

test('Feishu publisher batches text, retries explicit rate limits, and verifies both documents', async () => {
  const bodies = new Map<string, string[]>();
  let docs = 0;
  let limited = false;
  let blockRequests = 0;
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const ok = (value: object) => new Response(JSON.stringify({ code: 0, ...value }), { status: 200 });
    if (url.includes('/tenant_access_token/')) return ok({ tenant_access_token: 'fake-token' });
    if (url.endsWith('/documents')) { const id = `doc${++docs}`; bodies.set(id, []); return ok({ data: { document: { document_id: id } } }); }
    const id = url.match(/\/documents\/(doc\d+)/)?.[1];
    assert(id);
    if (url.includes('/children?')) {
      if (!limited) { limited = true; return new Response(JSON.stringify({ code: 99991400 }), { status: 429 }); }
      assert(body.children.length <= 40);
      blockRequests++;
      bodies.get(id)!.push(...body.children.map((block: { text: { elements: Array<{ text_run: { content: string } }> } }) => block.text.elements[0].text_run.content));
      return ok({});
    }
    return ok({ data: { content: bodies.get(id)!.join('\n') } });
  };
  await environment({ FEISHU_APP_ID: 'fake-app', FEISHU_APP_SECRET: 'fake-secret' }, async () => {
    const result = await createFeishuPublisher({ fetchFn, sleep: async () => {} })(record());
    assert.deepEqual(result, { reportUrl: 'https://feishu.cn/docx/doc1', casesUrl: 'https://feishu.cn/docx/doc2' });
    assert.equal(docs, 2);
    assert(blockRequests >= 2);
    assert(limited);
  });
  assert(reportTextChunks('😀'.repeat(3100)).every((chunk) => [...chunk].length <= 1500));
});

test('Feishu readback mismatch fails instead of reporting publish success', async () => {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    const result = url.includes('/tenant_access_token/') ? { tenant_access_token: 'fake-token' } : url.endsWith('/documents') ? { data: { document: { document_id: 'partialDoc' } } } : { data: { content: 'missing body' } };
    return new Response(JSON.stringify({ code: 0, ...result }));
  };
  await environment({ FEISHU_APP_ID: 'fake-app', FEISHU_APP_SECRET: 'fake-secret' }, async () => {
    await assert.rejects(createFeishuPublisher({ fetchFn, sleep: async () => {} })(record()), /读回校验不一致.*已创建/s);
  });
});
