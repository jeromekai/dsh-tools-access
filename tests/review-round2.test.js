import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, effectiveForIntent, resolveScenario } from '../lib/config.js';
import { dryRun, statusSnapshot } from '../lib/ops.js';

// ---------------------------------------------------------------- 第二轮审查：3 个修复点

test('审查2-1：strictest 交集结果去重（与 denyTools 的 Set 处理一致）', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      a: { capabilities: ['coding', 'coding', 'file_ops'] },
      b: { capabilities: ['coding', 'file_ops', 'coding'] },
    },
  });
  const eff = effectiveForIntent(cfg, ['a', 'b']);
  assert.deepEqual(eff.capabilities, ['coding', 'file_ops'], '交集不应含重复项');
  assert.equal(new Set(eff.capabilities).size, eff.capabilities.length, '结果必须无重复');
});

test('审查2-1：单场景的 allowTools 也去重', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: { a: { policy: { allowTools: ['read', 'read', 'write'] } } },
  });
  const eff = effectiveForIntent(cfg, ['a']);
  assert.deepEqual(eff.policy.allowTools, ['read', 'write']);
});

test('审查2-2：effectiveForIntent 暴露 sources（strictest 合并来源）', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { budget: { maxCalls: 50 } },
      multi_agent: { budget: { maxCalls: 5 } },
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.equal(eff.scenario, 'multi_agent', 'scenario 取最高优先级');
  assert.deepEqual(eff.sources, ['multi_agent', 'coding'], 'sources 应按优先级列出合并来源');
});

test('审查2-2：priority 模式下 sources 就是单个场景', () => {
  const cfg = normalizeConfig({ scenarios: { coding: { budget: { maxCalls: 10 } } } });
  const eff = effectiveForIntent(cfg, ['coding']);
  assert.deepEqual(eff.sources, ['coding']);
});

test('审查2-2：无场景命中时 sources 为空数组', () => {
  const cfg = normalizeConfig({});
  const eff = effectiveForIntent(cfg, ['coding']);
  assert.equal(eff.scenario, null);
  assert.deepEqual(eff.sources, []);
});

test('审查2-3：simulateCalls 非法值返回 null（不伪装成"模拟了空序列"）', () => {
  const base = { available: ['read', 'write'], capabilitySet: ['coding'] };
  for (const bad of [-1, 2.5, 'abc', {}, true, []]) {
    const run = dryRun({ llmFallback: false }, '修复 bug', { ...base, simulateCalls: bad });
    assert.equal(run.simulation, null, `非法值 ${JSON.stringify(bad)} 应返回 null`);
  }
});

test('审查2-3：simulateCalls 合法值仍正常工作', () => {
  const base = { available: ['read', 'write'], capabilitySet: ['coding'] };
  const num = dryRun({ llmFallback: false, budget: { maxCalls: 10, maxTokens: 100000 } }, '修复 bug', { ...base, simulateCalls: 3 });
  assert.equal(num.simulation.enabled, true);
  assert.equal(num.simulation.calls.length, 3);

  const arr = dryRun({ llmFallback: false, budget: { maxCalls: 10, maxTokens: 100000 } }, '修复 bug', { ...base, simulateCalls: ['read', 'write'] });
  assert.deepEqual(arr.simulation.calls.map((c) => c.tool), ['read', 'write']);
});

test('审查2-3：simulateCalls 数组里全是非字符串时返回 null', () => {
  const run = dryRun({ llmFallback: false }, '修复 bug', {
    available: ['read'], capabilitySet: ['coding'], simulateCalls: [1, null, {}],
  });
  assert.equal(run.simulation, null, '过滤后为空应视为未启用，而不是空序列');
});

// ---------------------------------------------------------------- 第三轮审查：2 个修复点

test('审查3-1：statusSnapshot 对 null/非对象输入不抛异常', () => {
  for (const input of [undefined, null, 'x', 0, false]) {
    assert.doesNotThrow(() => statusSnapshot(input), `statusSnapshot(${JSON.stringify(input)}) 不应抛异常`);
    const snap = statusSnapshot(input);
    assert.equal(snap.scenario, null);
    assert.deepEqual(snap.intentTags, []);
    assert.equal(snap.budget.remainingCalls, 0);
  }
});

test('审查3-2：simulateCalls 有上限保护（防百万条记录撑爆内存）', () => {
  const base = { available: ['read'], capabilitySet: ['coding'] };
  // 超过上限 → 视为未启用
  assert.equal(dryRun({ llmFallback: false }, '修复 bug', { ...base, simulateCalls: 1e6 }).simulation, null);
  assert.equal(dryRun({ llmFallback: false }, '修复 bug', { ...base, simulateCalls: 1001 }).simulation, null);
  // 上限内仍正常
  const ok = dryRun({ llmFallback: false, budget: { maxCalls: 1000, maxTokens: 10000000 } }, '修复 bug', { ...base, simulateCalls: 1000 });
  assert.equal(ok.simulation.calls.length, 1000);
  // 数组超长也拒绝
  const longArr = Array.from({ length: 1001 }, () => 'read');
  assert.equal(dryRun({ llmFallback: false }, '修复 bug', { ...base, simulateCalls: longArr }).simulation, null);
});
