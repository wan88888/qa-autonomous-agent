import assert from 'node:assert/strict';
import test from 'node:test';
import { rankWebCandidates } from '../server/integrations/web-plan.js';
import type { Candidate } from '../server/runners/web-helpers.js';

const candidates: Candidate[] = ['文档', '商品目录', '查看详情'].map((text, index) => ({ tag: 'button', type: 'button', selector: `#button-${index}`, text, download: false, inForm: false }));
const configured = { QA_LLM_API_KEY: 'stub-test-key', QA_LLM_BASE_URL: 'https://llm.example/v1', QA_LLM_MODEL: 'user-chosen-model' };
function input() {
  const logs: string[] = [];
  return { title: '测试商城', url: 'https://qa.example/catalog', requirements: '优先测试商品目录', candidates, deadline: Date.now() + 20_000, signal: new AbortController().signal, log: (message: string) => { logs.push(message); }, logs };
}
function response(order: unknown) { return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(order) } }] }); }

test('LLM planning makes no request without configuration or sufficient time', async () => {
  const fetchImpl = (async () => { throw new Error('must not call network'); }) as typeof fetch;
  for (const [env, deadline] of [[{}, Date.now() + 20_000], [configured, Date.now() - 1]] as const) {
    const result = await rankWebCandidates({ ...input(), deadline }, { env, fetchImpl });
    assert.equal(result.usedLlm, false);
    assert.equal(result.candidates, candidates);
  }
});
test('LLM can reorder only existing candidates and receives minimal context', async () => {
  const run = input();
  const fetchImpl = (async (url, options) => {
    assert.equal(String(url), 'https://llm.example/v1/chat/completions');
    assert.equal(options?.redirect, 'error');
    const payload = JSON.parse(String(options?.body));
    assert.equal(payload.model, 'user-chosen-model');
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    const context = JSON.parse(payload.messages[1].content);
    assert.deepEqual(Object.keys(context).sort(), ['candidates', 'requirements', 'title', 'url']);
    assert.deepEqual(context.candidates, candidates.map(({ text }, id) => ({ id, text })));
    return response({ order: [1, 2, 0] });
  }) as typeof fetch;
  const result = await rankWebCandidates(run, { env: configured, fetchImpl });
  assert.equal(result.usedLlm, true);
  assert.deepEqual(result.candidates, [candidates[1], candidates[2], candidates[0]]);
  assert.equal(result.candidates[0], candidates[1]);
  assert.match(run.logs[0], /模型已按需求排序/);
});
test('malformed, duplicate, missing, out-of-range or injected model actions fall back', async () => {
  for (const invalid of [
    { order: [1, 1, 0] }, { order: [1, 0] }, { order: [3, 0, 1] }, { order: [-1, 1, 0] },
    { order: [0.5, 1, 2] }, { order: ['2', 1, 0] }, { order: [0, 1, 2], action: 'delete' },
    { order: [0, 1, 2], url: 'http://169.254.169.254' },
  ]) {
    const run = input();
    const result = await rankWebCandidates(run, { env: configured, fetchImpl: (async () => response(invalid)) as typeof fetch });
    assert.equal(result.usedLlm, false, JSON.stringify(invalid));
    assert.equal(result.candidates, candidates);
    assert.match(run.logs.at(-1)!, /回退规则/);
  }
});
test('provider errors and truncated output fall back without treating model output as an action', async () => {
  for (const result of [new Response('unavailable', { status: 503 }), new Response('not-json'), Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"order":[0,1,2]}' } }] })]) {
    const run = input();
    const ranking = await rankWebCandidates(run, { env: configured, fetchImpl: (async () => result) as typeof fetch });
    assert.equal(ranking.usedLlm, false);
    assert.equal(ranking.candidates, candidates);
  }
});
test('run cancellation aborts an in-flight model request and falls back', async () => {
  const controller = new AbortController();
  const run = { ...input(), signal: controller.signal };
  const fetchImpl = (async (_url, options) => new Promise<Response>((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    controller.abort();
  })) as typeof fetch;
  const result = await rankWebCandidates(run, { env: configured, fetchImpl });
  assert.equal(result.usedLlm, false);
  assert.equal(result.candidates, candidates);
});
