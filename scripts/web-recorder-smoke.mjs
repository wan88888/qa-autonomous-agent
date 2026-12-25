// Isolated workbench, two unrelated local origins. Drive the actual recorder window.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const dir = await mkdtemp(join(tmpdir(), 'qa-web-editor-'));
async function fixture(body) {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      '<!doctype html><html><head><title>QA Fixture</title></head><body>' + body(req) + '</body></html>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}
const one = await fixture((req) =>
  req.headers.cookie?.includes('signed=ok')
    ? `<form onsubmit="event.preventDefault()">
<input type="password"><input placeholder="查找商品"><select name="category"><option value="0">全部</option><option value="a">Books</option></select>
<label><input type="checkbox" id="stock">现货</label><button type="button" data-testid="find" onclick="document.querySelector('output').textContent=document.querySelector('[placeholder]').value+' / '+this.form.category.selectedOptions[0].textContent">搜索</button><output id="results">请搜索</output></form>`
    : '需要登录',
);
const two = await fixture((req) =>
  req.url === '/details'
    ? '<article><h1>订单详情</h1><button onclick="this.innerText=\'被点击\'">查看进度</button></article>'
    : `<main><span>上海</span>
      <input role="combobox" readonly placeholder="城市" onclick="document.querySelector('ul').hidden=false">
      <ul hidden role="listbox" onclick="this.hidden=true; document.querySelector('a').hidden=false">
        <li role="option">北京</li><li role="option"><span>上海</span></li>
      </ul><a hidden href="/details"><span>最新订单</span></a></main>`,
);
const port = 14366,
  base = 'http://127.0.0.1:' + port;
const env = {
  ...process.env,
  QA_ALLOWED_ORIGINS: one.url + ',' + two.url,
  QA_DATA_DIR: dir,
  PORT: String(port),
};
const child = spawn(
  process.execPath,
  [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
 import {chromium} from 'playwright';
 import {createInterface} from 'node:readline';
 const launch=chromium.launch.bind(chromium);
 let target;
 chromium.launch=async options=>{
   const browser=await launch({...options,headless:process.env.QA_TEST_HEADED!=='1'||options.headless!==false});
   if(options.headless===false)browser.on('disconnected',()=>{target=undefined});
   if(options.headless===false){
     const create=browser.newContext.bind(browser);
     browser.newContext=async opts=>{
        const context=await create(opts);
        context.on('page',page=>{target=page;page.setDefaultTimeout(4000);page.on('pageerror',err=>console.error(err))});
        return context;
     };
   }
   return browser;
 };
 await import('./server/index.ts');
 const scripts=JSON.parse(process.env.QA_FIXTURE_ACTIONS);
 for await(const line of createInterface({input:process.stdin})){
   try{
     for(const [selector,method,...args] of scripts[Number(line)]){
       if(method==='waitForURL')await target.waitForURL(selector);
       else if(method==='screenshot')await target.screenshot({path:selector});
       else await target.locator(selector)[method](...args);
     }
     console.log('ACTIONS_OK');
   }catch(e){console.error(e);console.log('ACTIONS_ERROR')}
 }
`,
  ],
  {
    env: {
      ...env,
      QA_FIXTURE_ACTIONS: JSON.stringify([
        [
          ['input[type=password]', 'fill', 'dummy-sensitive'],
          ['#pause', 'click'],
          ['[placeholder=查找商品]', 'fill', 'paused-text'],
          ['#pause', 'click'],
          ['[placeholder=查找商品]', 'fill', ''],
          ['[placeholder=查找商品]', 'pressSequentially', '测试书'],
          ['[name=category]', 'press', 'b'],
          ['#stock', 'check'],
          ['[data-testid=find]', 'click'],
          ['[aria-label=断言类型]', 'selectOption', 'equals'],
          ['#pick', 'click'],
          ['output', 'click'],
          ['[aria-label=断言类型]', 'selectOption', 'checked'],
          ['#pick', 'click'],
          ['#stock', 'click'],
          ['.end', 'click'],
        ],
        [
          ['[role=combobox]', 'click'],
          ['[role=option] span', 'click'],
          ['a', 'click'],
          ['**/details', 'waitForURL'],
          ['[aria-label=断言类型]', 'selectOption', 'equals'],
          ['#pick', 'click'],
          ['article button', 'click'],
          ['#pick', 'click'],
          ['h1', 'click'],
          ['[aria-label=断言类型]', 'selectOption', 'url'],
          ['#pick', 'click'],
          ['.end', 'click'],
        ],
      ]),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  },
);
let browser;
try {
  await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => {
      throw Error('启动失败');
    }),
  ]);
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.setDefaultTimeout(9000);
  const post = async (path, data) => {
    const response = await page.request.post(base + '/api/' + path, { data });
    const out = await response.json();
    assert.ok(response.ok(), out.error);
    return out;
  };
  const profile = await post('auth/profiles', {
    url: one.url,
    name: '只读',
    state: {
      cookies: [
        {
          name: 'signed',
          value: 'ok',
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    },
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const waitRun = async (task, status) => {
    for (let n = 0; n < 100; n++) {
      const run = await (await page.request.get(base + '/api/runs/' + task.id)).json();
      if (!['queued', 'running'].includes(run.status)) {
        console.log(run.status, run.cases[0].actual);
        assert.equal(run.status, status, run.cases[0].actual);
        assert.ok(run.cases[0].evidence[0]);
        return run;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw Error('等待超时');
  };
  for (const [i, site] of [one, two].entries()) {
    let project;
    if (i === 0) {
      project = await post('regression/projects', {
        name: '站点' + i,
        environment: '本地',
        url: site.url,
        authProfileId: profile.id,
      });
      await page.goto(base + '/library');
      await page.getByLabel('当前项目').selectOption(project.id);
      await button('新建用例').click();
    } else {
      await page.goto(base + '/projects');
      await button('新建项目').click();
      await page.getByLabel('项目名称', { exact: true }).fill('站点二');
      await page.getByLabel('网站地址', { exact: true }).fill(site.url);
      const [created] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/regression/projects')),
        button('保存并进入录制').click(),
      ]);
      project = await created.json();
    }
    await page
      .locator('dialog')
      .getByLabel('用例名称')
      .fill('录制测试' + i);
    const [start] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/recordings')),
      button('开始录制').click(),
    ]);
    const recording = await start.json();
    assert.ok(start.ok(), recording.error);
    const answer = once(child.stdout, 'data');
    child.stdin.write(i + '\n');
    assert.match(String((await answer)[0]), /ACTIONS_OK/);
    await button('采用步骤').click();
    if (process.env.QA_EDITOR_SHOT) await page.screenshot({ path: process.env.QA_EDITOR_SHOT + i + '.png' });
    const [saved, exec] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/regression/cases')),
      page.waitForResponse((r) => r.url().endsWith('/regression/run')),
      button('保存并执行').click(),
    ]);
    const c = await saved.json();
    console.log(c.webSteps);
    assert.deepEqual(
      c.webSteps.map((s) => s.op),
      i === 0
        ? ['goto', 'fill', 'select', 'check', 'click', 'equals', 'checked']
        : ['goto', 'click', 'click', 'click', 'equals', 'equals', 'url'],
    );
    assert.doesNotMatch(JSON.stringify(c), /dummy-sensitive|paused-text/);
    assert.equal((await page.request.get(base + '/api/regression/recordings/' + recording.id)).ok(), false);
    await waitRun(await exec.json(), 'completed');
    if (i === 1) {
      assert.deepEqual(c.webSteps[2], { op: 'click', by: 'option', target: '上海' });
      assert.deepEqual(c.webSteps[3], { op: 'click', by: 'text', target: '最新订单' });
      c.webSteps[4].value = '错误预期';
      await post('regression/cases', c);
      const failed = await waitRun(
        await post('regression/run', { projectId: project.id, caseIds: [c.id] }),
        'failed',
      );
      assert.match(failed.cases[0].actual, /第 5 步/);
      const catalog = await (await page.request.get(base + '/api/regression')).json();
      assert.equal(catalog.defects[0].caseId, c.id);
    }
  }
  console.log('PASS 两个 Web 项目录制与回放、登录态、敏感输入、暂停、跨页选取、错误断言与缺陷登记');
} finally {
  await browser?.close();
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await once(child, 'close');
  one.server.close();
  two.server.close();
  await rm(dir, { recursive: true, force: true });
}
