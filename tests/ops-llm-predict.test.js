import test from 'node:test';
import assert from 'node:assert/strict';
import { predictLlmFallback, dryRun } from '../lib/ops.js';

const GENERIC = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
const CFG = { llmFallback: true, llmMinLength: 20 };

test('⑫ predictLlmFallback：泛化长文本会被判定为"会调 LLM"', () => {
  const pred = predictLlmFallback(CFG, GENERIC);
  assert.equal(pred.wouldCall, true);
  assert.deepEqual(pred.genericTags, ['simple_qa']);
  assert.equal(pred.minLength, 20);
  assert.ok(pred.textLength >= 20);
});

test('⑫ predictLlmFallback：规则已有具体标签时不调 LLM', () => {
  const pred = predictLlmFallback(CFG, '修复这个 bug 并运行测试');
  assert.equal(pred.wouldCall, false);
  assert.match(pred.reason, /具体标签/);
  assert.deepEqual(pred.genericTags, []);
});

test('⑫ predictLlmFallback：文本太短不调 LLM', () => {
  const pred = predictLlmFallback(CFG, '你好');
  assert.equal(pred.wouldCall, false);
  assert.match(pred.reason, /llmMinLength/);
});

test('⑫ predictLlmFallback：llmFallback 关闭时不调 LLM', () => {
  const pred = predictLlmFallback({ llmFallback: false, llmMinLength: 20 }, GENERIC);
  assert.equal(pred.wouldCall, false);
  assert.match(pred.reason, /llmFallback/);
});

test('⑫ predictLlmFallback：逃生口接管时不调 LLM', () => {
  const pred = predictLlmFallback(CFG, GENERIC + '\n强制启用 agent_teams');
  assert.equal(pred.wouldCall, false);
  assert.match(pred.reason, /逃生口/);
});

test('⑫ predictLlmFallback 与 dryRun 联动：wouldCall 时传 llmTags 即可复现真实结果', () => {
  const pred = predictLlmFallback(CFG, GENERIC);
  assert.equal(pred.wouldCall, true, '前置条件：真实路径会调 LLM');

  const without = dryRun(CFG, GENERIC, { available: ['read', 'web_search'] });
  assert.equal(without.llmModeled, false);
  assert.deepEqual(without.intentTags, ['simple_qa']);

  const withSnapshot = dryRun(CFG, GENERIC, { available: ['read', 'web_search'], llmTags: ['web_search'] });
  assert.equal(withSnapshot.llmModeled, true);
  assert.ok(withSnapshot.intentTags.includes('web_search'));
});
