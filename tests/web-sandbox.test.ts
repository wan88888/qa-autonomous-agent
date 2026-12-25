import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Route } from 'playwright';
import { sandboxFor, sandboxNames } from '../server/web-sandbox.js';
import { installNetworkPolicy, prepareNetworkPolicy } from '../server/runners/web-network.js';
import { webSchema } from '../server/web-flow.js';
import { webError } from '../src/shared/web-flow.js';

test('sandbox requires a matching loopback project, confirmed isolation and explicit JSON methods and paths', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-identity-'));
  const saved = { ...process.env };
  const sent: string[] = [];
  let enabled = false;
  const server = createServer((req, res) => {
    if (enabled) res.setHeader('x-qa-isolation', String(req.headers['x-qa-isolation']));
    if (req.method !== 'HEAD') sent.push(req.method + ' ' + req.url);
    res.end('OK');
  });
  t.after(() => {
    server.close();
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const p = {
    id: randomUUID(),
    url: origin,
    name: 'site',
    owner: '',
    environment: 'local',
    revision: 1,
    archived: false,
  };
  process.env.QA_DATA_DIR = dir;
  process.env.QA_ALLOWED_ORIGINS = origin;
  mkdirSync(join(dir, 'web-sandboxes'));
  const file = join(dir, 'web-sandboxes', p.id + '.json');
  writeFileSync(
    file,
    JSON.stringify({
      origin,
      probe: '/probe',
      writes: ['POST /notes'],
      identities: { author: { loginPath: '/login', password: 'dummy-value' } },
    }),
    { mode: 0o600 },
  );
  assert.deepEqual(sandboxNames(p), ['author']);
  assert.equal(sandboxFor(p), undefined);
  assert.throws(() => sandboxFor({ ...p, url: 'https://example.org/' }, 'author'));
  assert.throws(() => sandboxFor({ ...p, id: randomUUID() }, 'author'));
  assert.throws(() => sandboxFor(p, 'guest'));
  const identity = sandboxFor(p, 'author')!;
  assert.notEqual(identity.key, sandboxFor(p, 'author')!.key);
  let handler: ((r: Route) => Promise<void>) | undefined;
  const context = {
    routeWebSocket: async () => {},
    route: async (_: string, cb: typeof handler) => {
      handler = cb;
    },
  } as unknown as BrowserContext;
  const policy = await prepareNetworkPolicy(origin);
  const install = () =>
    installNetworkPolicy(context, policy, new AbortController().signal, () => {}, identity);
  await assert.rejects(install(), /未确认隔离/);
  enabled = true;
  await install();
  for (const [method, path, mime, ok] of [
    ['POST', '/notes', 'application/json', true],
    ['DELETE', '/notes', 'application/json', false],
    ['POST', '/notes?extra=1', 'application/json', false],
    ['POST', '/notes', 'text/plain', false],
    ['POST', '/other', 'application/json', false],
  ] as const) {
    let result: boolean | undefined;
    const route = {
      request: () => ({
        url: () => origin + path,
        method: () => method,
        resourceType: () => 'xhr',
        postDataBuffer: () => Buffer.from('{}'),
        allHeaders: async () => ({ 'content-type': mime }),
        isNavigationRequest: () => false,
      }),
      abort: async () => {
        result = false;
      },
      fulfill: async () => {
        result = true;
      },
    } as unknown as Route;
    await handler!(route);
    assert.equal(result, ok);
  }
  assert.deepEqual(sent, ['POST /notes']);
});
test('password steps have no literal value and HTTP checks use paths without query strings', () => {
  const first = { op: 'goto', value: '/login' },
    last = { op: 'http', value: 'POST /login 200' };
  assert.equal(webSchema.safeParse([first, { op: 'credential', value: 'literal' }, last]).success, false);
  assert.equal(webError(webSchema.parse([first, { op: 'credential' }, last])), '');
  assert.match(webError(webSchema.parse([first, { ...last, value: 'GET /foo?user=abc 200' }])), /状态码/);
});
