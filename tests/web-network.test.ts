import assert from 'node:assert/strict';
import test from 'node:test';
import type { BrowserContext, Route } from 'playwright';
import { demoOrigin } from '../server/policy.js';
import { installNetworkPolicy, type NetworkPolicy } from '../server/runners/web-network.js';
import type { Observation } from '../server/runners/web-helpers.js';

test('request firewall blocks writes, cross-origin requests and admin paths before any network fetch', async () => {
  let handler: ((route: Route) => Promise<void>) | undefined;
  const context = {
    routeWebSocket: async () => undefined,
    route: async (_pattern: string, callback: typeof handler) => { handler = callback; },
  } as unknown as BrowserContext;
  const observations: Observation[] = [];
  const policy: NetworkPolicy = { target: new URL(`${demoOrigin()}/demo`), address: '127.0.0.1', family: 4 };
  await installNetworkPolicy(context, policy, new AbortController().signal, item => observations.push(item));
  for (const [url, method] of [
    ['http://169.254.169.254/latest/meta-data', 'GET'],
    ['https://external.example/collect', 'GET'],
    [`${demoOrigin()}/api/runs`, 'GET'],
    [`${demoOrigin()}/demo`, 'POST'],
    [`${demoOrigin()}/demo/delete?id=1`, 'GET'],
  ]) {
    let aborted = false;
    const route = {
      request: () => ({ url: () => url, method: () => method, resourceType: () => 'document', allHeaders: () => { throw new Error('must not reach outbound fetch'); } }),
      abort: async (reason: string) => { assert.equal(reason, 'blockedbyclient'); aborted = true; },
    } as unknown as Route;
    await handler!(route);
    assert.equal(aborted, true, `${method} ${url}`);
  }
  assert.equal(observations.length, 5);
  assert.ok(observations.every(item => item.type === 'environment' && item.blocked));
  assert.ok(observations.every(item => !item.message.includes('must not reach outbound fetch')));
});
