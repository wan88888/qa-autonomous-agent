import assert from 'node:assert/strict';
import test from 'node:test';
import { canReplay, observationKey, safeCandidate, stateFingerprint, type Candidate } from '../server/runners/web-helpers.js';

const origin = 'https://qa.example';
const link: Candidate = { tag: 'a', type: '', text: '商品目录', href: `${origin}/catalog`, selector: '#catalog', download: false, inForm: false };
test('safe exploration permits same-origin read links and explicit low-risk buttons', () => {
  assert.equal(safeCandidate(link, origin), true);
  assert.equal(safeCandidate({ ...link, tag: 'button', type: 'button', text: '查看详情', href: undefined }, origin), true);
  assert.equal(safeCandidate({ ...link, tag: 'button', type: 'button', text: 'Next page', href: undefined }, origin), true);
});
test('safe exploration denies submit, forms, downloads, destructive labels and cross-origin links', () => {
  for (const candidate of [
    { ...link, tag: 'button', type: 'submit' },
    { ...link, tag: 'button', type: '', text: '查看详情' },
    { ...link, tag: 'button', type: 'button', text: '执行未知操作' },
    { ...link, inForm: true },
    { ...link, download: true },
    { ...link, text: '删除项目' },
    { ...link, text: 'View and delete' },
    { ...link, href: `${origin}/admin?action=delete` },
    { ...link, href: `${origin}/%64elete` },
    { ...link, href: 'https://other.example/page' },
    { ...link, href: 'javascript:alert(1)' },
    { ...link, href: 'https://name:secret@qa.example/page' },
    { ...link, target: '_blank' },
  ]) assert.equal(safeCandidate(candidate, origin), false, JSON.stringify(candidate));
});
test('state fingerprints collapse whitespace but keep distinct DOM and URLs', () => {
  assert.equal(stateFingerprint(`${origin}/a`, 'A', 'Hello  world', ['#go:Next']), stateFingerprint(`${origin}/a`, 'A', ' Hello\nworld ', ['#go:Next']));
  assert.notEqual(stateFingerprint(`${origin}/a`, 'A', 'Hello', []), stateFingerprint(`${origin}/b`, 'A', 'Hello', []));
  assert.notEqual(stateFingerprint(origin, 'A', 'Hello', ['#go']), stateFingerprint(origin, 'A', 'Hello', ['#stop']));
});
test('reproduction requires the same error category, URL, and evidence', () => {
  const evidence = { type: 'http' as const, url: `${origin}/catalog`, message: 'HTTP 503', detail: 'document GET 503' };
  assert.equal(observationKey(evidence), observationKey({ ...evidence }));
  assert.notEqual(observationKey(evidence), observationKey({ ...evidence, message: 'HTTP 404' }));
  assert.notEqual(observationKey(evidence), observationKey({ ...evidence, type: 'network' }));
  assert.notEqual(observationKey(evidence), observationKey({ ...evidence, url: `${origin}/other` }));
  assert.notEqual(observationKey(evidence), observationKey({ ...evidence, detail: 'image GET 503' }));
});
test('a replay needs its whole path within the remaining action budget', () => {
  const path = [{ action: 'navigate' as const, url: origin }, { action: 'click' as const, selector: '#view' }];
  assert.equal(canReplay(path, 2), true);
  assert.equal(canReplay(path, 1), false);
  assert.equal(canReplay([{ action: 'click', selector: '#view' }], 2), false);
  assert.equal(canReplay([{ action: 'navigate' }], 2), false);
});
