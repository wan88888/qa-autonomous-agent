import assert from 'node:assert/strict';
import test from 'node:test';
import { caseUrl, webDefinition, webSchema } from '../server/web-flow.js';
import { webError, webStep, webPath, type WebStep } from '../src/shared/web-flow.js';
const project = {
  id: 'abc',
  name: 'QA',
  url: 'https://site.example/app?q=1#tab',
  owner: '',
  environment: '测试',
  archived: false,
  revision: 1,
};
const open: WebStep = { op: 'goto', value: '/app?q=1#tab' };
const check: WebStep = { op: 'equals', by: 'id', target: 'result', value: '完成' };
test('web cases preserve path, parameters, order and assertions', () => {
  const steps = [open, { op: 'fill', by: 'placeholder', target: '输入', value: '  数据  ' }, check];
  const def = webDefinition(project, webSchema.parse(steps));
  assert.equal(def.path, webPath(project.url));
  assert.deepEqual(def.webSteps, steps);
  assert.match(def.steps, /  数据  /);
  assert.match(def.expected, /完成/);
  assert.equal(webError([open, { op: 'fill', by: 'name', target: 'q', value: '' }, check]), '');
});
test('web plans reject executable, malformed or unbounded actions', () => {
  for (const step of [
    { op: 'evaluate', value: '1' },
    { ...check, js: 'a' },
    { op: 'visible', target: 'x' },
    { ...check, by: 'xpath' },
    { ...check, target: 'a'.repeat(701) },
    { op: 'goto', target: 'x', value: '/' },
    { op: 'fill', by: 'id', target: 'name' },
  ])
    assert.ok(!webSchema.safeParse([open, step, check]).success);
  assert.ok(!webSchema.safeParse([open, ...Array(60).fill(check)]).success);
});
test('web cases enforce same-origin, final assertion and credential scope', () => {
  for (const value of [
    'https://elsewhere.example',
    '//elsewhere.example',
    '/\\elsewhere.example',
    '/checkout',
    '/x?access_token=private',
  ]) {
    assert.throws(() => webDefinition(project, [{ op: 'goto', value }, check]));
  }
  assert.throws(() => caseUrl(project, '/\\another.test/'));
  assert.ok(webError([open, webStep('click')]));
  assert.ok(webError([open, { ...check, by: 'css', target: 'div >> text=test' }]));
  assert.ok(webError([open, { op: 'fill', by: 'label', target: '密码', value: 'dummy' }, check]));
  assert.ok(webError([check]));
});
