import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApplyPlan, buildRollbackPlan } from '../lib/apply-plan.js';
import { buildRemediation } from '../lib/remediation.js';
import { comparePolicyImpact, IMPACT_SAMPLE_LIMIT } from '../lib/policy-impact.js';
import {
  checkPeriodBudgets, consumePeriodBudgets, createPeriodBudgets,
  rollbackPeriodBudgets, seedPeriodBudgets,
} from '../lib/period-budget.js';
import { buildDashboardSnapshot } from '../lib/ui-data.js';
import { createRegistry } from '../lib/registry.js';

const denied = { seq: 1, event: 'tool_call', decision: 'deny', tool: 'read', intent_tags: ['coding'] };
const config = {
  dailyBudget: { maxCalls: 1, maxTokens: 20000 },
  monthlyBudget: { maxCalls: 50, maxTokens: 50000 },
  scenarios: { coding: { budget: { maxCalls: 60, maxTokens: 60000 } } },
};
const yesterday = new Date(2026, 11, 29, 23, 59);
const today = new Date(2026, 11, 30, 0, 1);

test('日月、会话树硬限和过期租约不生成场景增额方案或虚假验证', () => {
  const periods = createPeriodBudgets(config, today);
  consumePeriodBudgets(periods, config, 1, 20, today);
  for (const [reason, key] of [
    [checkPeriodBudgets(periods, config, 20, today).reason, 'dailyBudget'],
    ['[账本 月预算] 持久化用量已超硬限', 'monthlyBudget'],
    ['[会话预算] 调用次数超预算', 'sessionBudget'],
    ['[账本 会话树预算] 持久化用量已超硬限', 'sessionBudget'],
    ['[任务租约] 本轮任务租约已到期', '继续'],
  ]) {
    const entry = { ...denied, reason };
    const fix = buildRemediation(entry, { config });
    assert.equal(fix.patch, null);
    assert.equal(fix.verification, null);
    assert.ok(fix.explanation.includes(key));
    assert.equal(buildApplyPlan(entry, { config }).available, false);
  }
});

test('结构化硬限优先于原因，旧记录中维度不明时不扩大额度', () => {
  const entry = { ...denied, reason: '调用次数超预算', budget_limit: { scope: 'monthly' } };
  assert.match(buildApplyPlan(entry, { config }).reason, /monthlyBudget/);
  assert.equal(buildApplyPlan({ ...denied, reason: '预算不足' }, { config }).available, false);
});

test('只改超限维度，预演不会把场景中已有的另一个维度视为耗尽', () => {
  for (const [reason, field] of [['token 估算超预算（60001/60000）', 'maxTokens'], ['调用次数超预算（61/60）', 'maxCalls']]) {
    const plan = buildApplyPlan({ ...denied, reason }, { config });
    assert.deepEqual(plan.changes.map((row) => row.path), [`scenarios.coding.budget.${field}`]);
    assert.equal(plan.verification.improved, true);
  }
});

test('回放使用拒绝时的用量；翻倍仍不足时不提示验证通过', () => {
  const entry = { ...denied, reason: '工具成本超出本轮预算允许范围', budget_limit: {
    scope: 'task_lease', limit: { calls: 120, tokens: 60000 },
    current: { calls: 120, tokens: 3000 }, estimated: 100,
  } };
  const plan = buildApplyPlan(entry, { config, entries: [entry] });
  assert.equal(plan.verification.improved, false);
  assert.equal(plan.impact.unchanged, 1);
  assert.ok(plan.warnings.some((text) => text.includes('未确认')));
});

test('隔日审批取消只退同月预留；隔月取消不动新周期', () => {
  for (const date of [today, new Date(2027, 0, 1)]) {
    const periods = createPeriodBudgets(config, yesterday);
    const keys = consumePeriodBudgets(periods, config, 1, 20, yesterday);
    consumePeriodBudgets(periods, config, 1, 30, date);
    rollbackPeriodBudgets(periods, 1, 20, keys);
    for (const { quota } of [periods.day, periods.month]) {
      assert.equal(quota.usedCalls, 1);
      assert.equal(quota.usedTokens, 30);
    }
  }
});

test('重建按预约时间归属，跨会话同名调用、取消、待审批和分类费用不混算', () => {
  const ask = { ...denied, decision: 'ask', session_id: 'a', call_id: '1', ts: yesterday.toISOString(), estimated_tokens: 30 };
  const result = { event: 'reservation', decision: 'settled', session_id: 'a', call_id: '1', ts: today.toISOString() };
  const entries = [
    ask,
    { ...ask, session_id: 'b', ts: today.toISOString() },
    { ...ask, call_id: '2', ts: today.toISOString() },
    { ...result, session_id: 'b', decision: 'released' },
    result, result,
    { ...ask, decision: 'allow', call_id: '3', ts: today.toISOString(), estimated_tokens: 50 },
    { event: 'llm', decision: 'classified', ts: today.toISOString(), usage_tokens: 10 },
    { event: 'budget', event_detail: 'llm_fallback_usage', ts: today.toISOString(), usage_tokens: 5 },
  ];
  const periods = createPeriodBudgets(config, yesterday);
  for (let i = 0; i < 2; i++) {
    seedPeriodBudgets(periods, entries, config, today);
    assert.equal(periods.day.quota.usedCalls, 1);
    assert.equal(periods.day.quota.usedTokens, 65);
    assert.equal(periods.month.quota.usedCalls, 2);
    assert.equal(periods.month.quota.usedTokens, 95);
  }
});

test('回放比较当前策略与目标策略，跳过不可重现的拒绝，不携带用户输入', () => {
  const entries = [
    { ...denied, user_input_summary: '不输出此字段' },
    { ...denied, seq: 2, param_guard: { rule: 'guard' } },
    { ...denied, seq: 3, reason: '[日预算] 超预算' },
    { ...denied, seq: 4, intent_tags: [] },
    { ...denied, seq: 5, backend: 'external' },
    { event: 'tool_result' },
  ];
  const plan = buildRollbackPlan({ currentConfig: {}, targetConfig: { policy: { denyTools: ['read'] } }, entries });
  assert.deepEqual(plan.impact, {
    sampled: 5, skipped: 4, unchanged: 0, allow: 0, ask: 0, deny: 1,
    examples: [{ seq: 1, tool: 'read', from: 'allow', to: 'deny' }],
  });
});

test('回放只采样最近的调用，候选策略修改登记表时重新计算审批要求', () => {
  const entries = Array.from({ length: 150 }, (_, i) => ({ ...denied, seq: i + 1 }));
  const impact = comparePolicyImpact(entries, {}, { registryOverrides: { read: { requiresApproval: true } } });
  assert.equal(impact.sampled, IMPACT_SAMPLE_LIMIT);
  assert.equal(impact.ask, IMPACT_SAMPLE_LIMIT);
  assert.equal(impact.examples.length, 5);
  assert.equal(impact.examples[0].seq, 150);
});

test('可见工具估算只计放行和已结算审批，模型实报单独汇总且过滤隐藏会话', () => {
  const entries = [
    { ...denied, decision: 'allow', estimated_tokens: 30 },
    { ...denied, decision: 'ask', tool: 'write', call_id: 'a', estimated_tokens: 60 },
    { event: 'reservation', decision: 'settled', call_id: 'a' },
    { ...denied, estimated_tokens: 2000 },
    { ...denied, decision: 'ask', call_id: 'b', estimated_tokens: 1000 },
  ];
  const { usage } = buildDashboardSnapshot({
    registry: createRegistry(), auditAll: entries, archivedSessionIds: ['old'], knownSessionIds: ['live'],
    usageSamples: [
      { sessionId: 'live', actualTokens: 1240, model: 'model-a' },
      { sessionId: 'old', actualTokens: 5000, model: 'hidden' },
      { sessionId: 'deleted', actualTokens: 9000, model: 'hidden' },
    ],
  });
  assert.equal(usage.total.calls, 4);
  assert.equal(usage.total.chargedCalls, 2);
  assert.equal(usage.total.chargedTokens, 90);
  assert.equal(usage.byCost[0].tool, 'write');
  assert.deepEqual(usage.provider, { turns: 1, tokens: 1240, byModel: [{ model: 'model-a', actualTokens: 1240 }] });
});
