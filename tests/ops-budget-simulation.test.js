import test from 'node:test';
import assert from 'node:assert/strict';
import { dryRun } from '../lib/ops.js';

const CFG = { llmFallback: false, budget: { maxCalls: 10, maxTokens: 100000 } };
const BASE = { available: ['read', 'write'], capabilitySet: ['coding'] };

test('⑫ 额度序列模拟：第 N 次超限被拒，且不污染入参', () => {
  const quota = { maxCalls: 3, maxTokens: 100000, usedCalls: 0, usedTokens: 0 };
  const run = dryRun(CFG, '修复 bug', { ...BASE, quota, simulateCalls: 4 });
  const actions = run.simulation.calls.map((c) => c.action);
  assert.deepEqual(actions, ['allow', 'allow', 'allow', 'deny'], '第 4 次应被拒');
  assert.equal(run.simulation.calls[3].reason, '调用次数或 token 估算超预算');
  assert.deepEqual(quota, { maxCalls: 3, maxTokens: 100000, usedCalls: 0, usedTokens: 0 }, '干跑不得修改入参');
});

test('⑫ 额度序列模拟：从已有用量继续扣减', () => {
  const quota = { maxCalls: 3, maxTokens: 100000, usedCalls: 2, usedTokens: 0 };
  const run = dryRun(CFG, '修复 bug', { ...BASE, quota, simulateCalls: 3 });
  assert.deepEqual(run.simulation.calls.map((c) => c.action), ['allow', 'deny', 'deny']);
  assert.equal(run.simulation.calls[0].remainingCalls, 0, '第 1 次后本轮额度用尽');
});

test('⑫ 额度序列模拟：按工具名序列调用，尊重每个工具的成本', () => {
  const run = dryRun(CFG, '修复 bug', {
    ...BASE,
    quota: { maxCalls: 10, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
    simulateCalls: ['read', 'read', 'write'],
  });
  assert.deepEqual(run.simulation.calls.map((c) => c.tool), ['read', 'read', 'write']);
  assert.ok(run.simulation.calls.every((c) => c.action === 'allow'));
  // write 的 estimatedTokens 更高，消耗应体现出来
  assert.ok(run.simulation.calls[2].usedTokens > run.simulation.calls[1].usedTokens);
});

test('⑫ 额度序列模拟：会话预算先于本轮预算触发', () => {
  const run = dryRun(CFG, '修复 bug', {
    ...BASE,
    quota: { maxCalls: 100, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
    sessionQuota: { maxCalls: 2, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
    simulateCalls: 3,
  });
  assert.deepEqual(run.simulation.calls.map((c) => c.action), ['allow', 'allow', 'deny']);
  assert.match(String(run.simulation.calls[2].reason), /会话预算/);
});

test('⑫ 额度序列模拟：未传 simulateCalls 时返回 null（不增加输出噪声）', () => {
  assert.equal(dryRun(CFG, '修复 bug', BASE).simulation, null);
  assert.equal(dryRun(CFG, '修复 bug', { ...BASE, simulateCalls: 0 }).simulation, null);
});

test('⑫ 额度序列模拟：策略已 deny 的工具不会被模拟成 allow', () => {
  const run = dryRun({ ...CFG, policy: { denyTools: ['write'] } }, '修复 bug', {
    ...BASE,
    quota: { maxCalls: 10, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
    simulateCalls: ['write', 'read'],
  });
  const write = run.simulation.calls.find((c) => c.tool === 'write');
  assert.equal(write.action, 'deny', '策略拒绝优先于额度判定');
  assert.ok(!write.usedCalls, '被拒的调用不累计额度');
});
