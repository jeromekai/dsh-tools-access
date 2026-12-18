import test from 'node:test';
import assert from 'node:assert/strict';
import { dryRun } from '../lib/ops.js';

const GENERIC = '请仔细想清楚然后告诉我应该怎么处理这件事情，我需要一个周全而且靠谱的建议，不要遗漏重要细节，拜托了。';
const CFG = { llmFallback: true, llmMinLength: 20, budget: { maxCalls: 10, maxTokens: 100000 } };

test('⑫ 干跑 LLM 快照：规则只有泛化标签时按真实路径合并 llmTags', () => {
  const base = dryRun(CFG, GENERIC, { available: ['read', 'web_search'] });
  assert.deepEqual(base.intentTags, ['simple_qa'], '不传 llmTags 时保持纯规则结果');
  assert.equal(base.intentEngine, 'rule');
  assert.equal(base.llmModeled, false);

  const modeled = dryRun(CFG, GENERIC, { available: ['read', 'web_search'], llmTags: ['web_search', 'research'] });
  assert.ok(modeled.intentTags.includes('web_search'));
  assert.ok(modeled.intentTags.includes('research'));
  assert.equal(modeled.intentEngine, 'llm');
  assert.equal(modeled.llmModeled, true);
  assert.deepEqual(modeled.intent.llmTags, ['web_search', 'research']);
  const map = Object.fromEntries(modeled.decisions.map((d) => [d.tool, d.action]));
  assert.equal(map.web_search, 'allow', 'LLM 标签应让 web_search 进入可见集');
});

test('⑫ 干跑 LLM 快照：高风险标签被过滤（LLM 置信度 medium 不授予 high 风险能力）', () => {
  const modeled = dryRun(CFG, GENERIC, {
    available: ['read', 'web_search', 'agent_teams'],
    llmTags: ['multi_agent', 'shell', 'web_search'],
  });
  assert.deepEqual(modeled.intent.llmTags, ['web_search'], '只保留非高风险标签');
  assert.ok(!modeled.intentTags.includes('multi_agent'));
  assert.ok(!modeled.intentTags.includes('shell'));
  const map = Object.fromEntries(modeled.decisions.map((d) => [d.tool, d.action]));
  assert.equal(map.agent_teams, 'deny', '高风险工具不得因 LLM 标签放行');
});

test('⑫ 干跑 LLM 快照：规则已有具体标签时不合并', () => {
  const specific = dryRun(CFG, '修复这个 bug 并运行测试', { available: ['read', 'web_search'], llmTags: ['web_search'] });
  assert.deepEqual(specific.intentTags, ['coding'], '规则已给出具体标签，真实路径不会调 LLM');
  assert.equal(specific.llmModeled, false);
  assert.equal(specific.intentEngine, 'rule');
});

test('⑫ 干跑 LLM 快照：explicit/follow_up 路径不合并', () => {
  const explicit = dryRun(CFG, GENERIC, { available: ['read'], intentTags: ['coding'], llmTags: ['web_search'] });
  assert.deepEqual(explicit.intentTags, ['coding']);
  assert.equal(explicit.intentEngine, 'explicit');

  const follow = dryRun(CFG, '继续', { available: ['read'], previousIntentTags: ['coding'], llmTags: ['web_search'] });
  assert.equal(follow.intentEngine, 'follow_up');
  assert.deepEqual(follow.intentTags, ['coding']);
});
