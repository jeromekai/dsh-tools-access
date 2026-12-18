import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BUDGET,
  createQuota,
  resetQuota,
  remaining,
  snapshot,
  checkpoint,
  consume,
  recordUsage,
  isHardExceeded,
} from '../lib/quota.js';

test('默认预算配置', () => {
  assert.deepEqual(DEFAULT_BUDGET, { maxCalls: 60, maxTokens: 60000, warnRatio: 0.8 });
  const quota = createQuota();
  assert.equal(quota.maxCalls, 60);
  assert.equal(remaining(quota).calls, 60);
});

test('调用次数或 token 估算任一超限即拒绝', () => {
  const quota = createQuota({ maxCalls: 2, maxTokens: 1000, warnRatio: 0.8 });
  assert.equal(consume(quota, {}, 100).kind, 'allow');
  assert.equal(consume(quota, {}, 100).kind, 'injectWarn');
  const overCalls = consume(quota, {}, 100);
  assert.equal(overCalls.kind, 'deny');
  assert.equal(quota.usedCalls, 2);

  const quota2 = createQuota({ maxCalls: 10, maxTokens: 500, warnRatio: 0.6 });
  assert.equal(consume(quota2, {}, 300).kind, 'injectWarn');
  const overTokens = consume(quota2, {}, 300);
  assert.equal(overTokens.kind, 'deny');
  assert.equal(quota2.usedTokens, 300);
});

test('告警线只触发一次', () => {
  const quota = createQuota({ maxCalls: 10, maxTokens: 1000, warnRatio: 0.5 });
  assert.equal(consume(quota, {}, 500).kind, 'injectWarn');
  assert.equal(consume(quota, {}, 10).kind, 'allow');
  const checkpointDecision = checkpoint(quota);
  assert.equal(checkpointDecision.kind, 'allow');
});

test('checkpoint 在已超硬限时拒绝，reset 恢复', () => {
  const quota = createQuota({ maxCalls: 1, maxTokens: 100, warnRatio: 0.8 });
  assert.equal(consume(quota, {}, 50).kind, 'injectWarn');
  const denied = consume(quota, {}, 50);
  assert.equal(denied.kind, 'deny');
  const over = recordUsage(quota, {}, 80);
  assert.equal(over.kind, 'deny');
  assert.equal(checkpoint(quota).kind, 'deny');
  assert.equal(isHardExceeded(quota), true);
  resetQuota(quota);
  assert.equal(checkpoint(quota).kind, 'allow');
  assert.equal(isHardExceeded(quota), false);
});

test('recordUsage 计入 token，不占调用次数', () => {
  const quota = createQuota({ maxCalls: 2, maxTokens: 100, warnRatio: 0.8 });
  const decision = recordUsage(quota, {}, 85);
  assert.equal(decision.kind, 'injectWarn');
  assert.equal(quota.usedCalls, 0);
  assert.equal(quota.usedTokens, 85);
  const snap = snapshot(quota);
  assert.equal(snap.budget_remaining.tokens, 15);
  assert.equal(snap.budget_remaining.calls, 2);
});
