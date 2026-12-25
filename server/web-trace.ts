import type { Page, Request } from 'playwright';
import type { WebSandbox } from './web-sandbox.js';
import { sensitive } from '../src/shared/web-flow.js';

export class WebTrace {
  writes = 0;
  statuses: string[] = [];
  private armed = false;
  private requests: Request[] = [];
  private finished: number[] = [];
  constructor(page: Page, origin: string) {
    page.on('request', (req) => {
      if (new URL(req.url()).origin !== origin) return;
      if (!['GET', 'HEAD'].includes(req.method())) this.writes++;
      if (!this.armed || req.method() !== 'GET' || !['fetch', 'xhr'].includes(req.resourceType())) return;
      const first = this.requests[0];
      if (
        !first ||
        (this.requests.length === 1 &&
          first.url() !== req.url() &&
          new URL(first.url()).pathname === new URL(req.url()).pathname)
      )
        this.requests.push(req);
    });
    page.on('response', (response) => {
      const req = response.request(),
        url = new URL(response.url());
      if (url.origin !== origin || !['fetch', 'xhr'].includes(req.resourceType())) return;
      const key = req.method() + ' ' + url.pathname + ' ' + response.status();
      if (!sensitive.test(key) && /^[A-Z]+ \/[a-zA-Z0-9_./-]+ \d{3}$/.test(key)) this.statuses.push(key);
    });
    page.on('requestfinished', (req) => {
      const i = this.requests.indexOf(req);
      if (i >= 0) this.finished.push(i);
    });
  }
  arm() {
    this.armed = true;
    this.requests = [];
    this.finished = [];
  }
  async delay(req: Request) {
    if (this.requests[0] === req) await new Promise((resolve) => setTimeout(resolve, 1350));
  }
  order() {
    return this.finished.map((i) => i + 1).join(' → ');
  }
}
export async function fillCredential(page: Page, sandbox?: WebSandbox) {
  if (!sandbox?.login || page.url() !== sandbox.login.url) throw Error('未授权的隔离登录页');
  const input = page.locator('input[type=password]:visible');
  if ((await input.count()) !== 1) throw Error('请确认登录页只有一个可见密码框');
  await input.fill(sandbox.login.password).catch(() => {
    throw Error('隔离账号密码填入失败');
  });
}
