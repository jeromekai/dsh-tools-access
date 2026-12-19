import test from 'node:test';
import assert from 'node:assert/strict';
import { dryRun, statusSnapshot } from '../lib/ops.js';
import { createRegistry } from '../lib/registry.js';

test('dryRun 预测意图、场景预算与审批模式', () => {
  const config = {
    llmFallback: false,
    scenarios: {
      coding: { budget: { maxCalls: 5, maxTokens: 12345 }, approvalMode: 'deny' },
      default: { budget: { maxCalls: 2 } },
    },
  };
  const registry = createRegistry();
  const run = dryRun(config, '修复这个 bug 并补充单元测试', { registry });
  assert.ok(run.intentTags.includes('coding'));
  assert.equal(run.scenario, 'coding');
  assert.equal(run.budget.maxCalls, 5);
  assert.equal(run.budget.maxTokens, 12345);
  assert.equal(run.approvalMode, 'deny');
  const map = Object.fromEntries(run.decisions.map((d) => [d.tool, d]));
  assert.equal(map.read.action, 'allow');
  assert.equal(map.agent_teams.action, 'deny');

  const run2 = dryRun(config, '你好', { registry, available: ['read', 'write', 'schedule_create', 'agent_teams'] });
  assert.equal(run2.scenario, 'default');
  assert.equal(run2.budget.maxCalls, 2);
  const run2Map = Object.fromEntries(run2.decisions.map((d) => [d.tool, d]));
  assert.equal(run2Map.write.action, 'allow');
  assert.equal(run2Map.write.rule, 'baseline-allow');
  assert.equal(run2Map.agent_teams.action, 'deny');
});

test('dryRun 对 requiresApproval 工具在 ask/deny 模式返回正确动作', () => {
  const askRun = dryRun({
    llmFallback: false,
    approvalMode: 'ask',
    scenarios: { automation: { approvalMode: 'ask' } },
  }, '用自动化定时任务测试', { available: ['schedule_edit'] });
  assert.equal(askRun.decisions[0].action, 'ask');
  const denyRun = dryRun({
    llmFallback: false,
    approvalMode: 'ask',
    scenarios: { automation: { approvalMode: 'deny' } },
  }, '用自动化定时任务测试', { available: ['schedule_edit'] });
  assert.equal(denyRun.decisions[0].action, 'deny');
});

test('statusSnapshot 汇总只读状态', () => {
  const status = statusSnapshot({
    scenario: 'coding',
    intentTags: ['coding'],
    allowedTools: ['read', 'write'],
    exposedTools: ['read'],
    quota: { maxCalls: 10, maxTokens: 1000, usedCalls: 2, usedTokens: 300 },
    lastDeny: { tool: 'agent_teams', reason: 'need multi_agent' },
  });
  assert.equal(status.scenario, 'coding');
  assert.deepEqual(status.intentTags, ['coding']);
  assert.deepEqual(status.allowedTools, ['read', 'write']);
  assert.deepEqual(status.exposedTools, ['read']);
  assert.equal(status.budget.remainingCalls, 8);
  assert.equal(status.budget.remainingTokens, 700);
  assert.equal(status.lastDeny.tool, 'agent_teams');
});

test('批2：dryRun 预算感知接受 quota 快照且保持纯函数', () => {
  const config = {
    llmFallback: false,
    policy: { defaultAction: 'allow' },
    budget: { maxCalls: 10, maxTokens: 100000 },
  };
  const exhausted = dryRun(config, '修复这个 bug', {
    available: ['read'],
    quota: { maxCalls: 1, maxTokens: 100000, usedCalls: 1, usedTokens: 0 },
  });
  assert.equal(exhausted.decisions.find((d) => d.tool === 'read').action, 'deny');
  const fresh = dryRun(config, '修复这个 bug', {
    available: ['read'],
    quota: { maxCalls: 1, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
  });
  assert.equal(fresh.decisions.find((d) => d.tool === 'read').action, 'allow');
  assert.equal(exhausted.decisions.find((d) => d.tool === 'read').rule, 'budget-not-allowed');
});

test('R10：跟进轮「继续」必须沿用上一轮意图，否则场景覆盖不生效', () => {
  // 真实路径 index.js:616 有 `if (isFollowUp(text) && previousTags.length > 0) tags = previousTags`。
  // dryRun 原先缺这一步，后果分两层，**不要混为一谈**：
  //
  //   ① 不传任何状态 → 能力集塌回 simple_qa，78 个工具里 30 个判错。
  //      但这一层靠传 `capabilitySet` 就能修好，不需要本修复（实测：只传 capabilitySet 时
  //      allow=30/ask=4/deny=44，与传 previousIntentTags 完全一致，决策差异 0 条）。
  //   ② **本修复真正解决的是这一层**：`effectiveForIntent(config, tags)` 按 `tags` 选场景，
  //      而 `tags` 来自 parseIntent('继续') = simple_qa。于是即使调用方补了 capabilitySet，
  //      配置里为 `multi_agent` 设的 budget / approvalMode 依然不生效，预测用默认 60/60000
  //      和 ask，与生产的真实预算口径不符。
  const registry = createRegistry();
  const names = [...registry.names()];
  const prevTags = ['multi_agent', 'parallel'];
  const config = {
    llmFallback: false,
    scenarios: {
      multi_agent: { budget: { maxCalls: 5, maxTokens: 5000 }, approvalMode: 'deny' },
    },
  };

  // 未提供上一轮意图：只能自解析成 simple_qa，multi_agent 的场景覆盖不生效
  const naive = dryRun(config, '继续', { available: names, capabilitySet: prevTags });
  assert.deepEqual(naive.intentTags, ['simple_qa'], '未提供上一轮意图时只能自解析');
  assert.equal(naive.scenario, null, 'simple_qa 不命中 scenarios.multi_agent，场景覆盖不生效');
  assert.equal(naive.budget.maxCalls, 60, '应退回默认预算而非 multi_agent 场景预算');
  assert.equal(naive.intentEngine, 'rule', '未走跟进轮路径');

  // 提供上一轮意图：沿用标签，场景覆盖生效
  const followUp = dryRun(config, '继续', {
    available: names,
    capabilitySet: prevTags,
    previousIntentTags: prevTags,
  });
  assert.ok(followUp.intentTags.includes('multi_agent'), '跟进轮必须沿用上一轮意图标签');
  assert.ok(followUp.capabilitySet.includes('multi_agent'), '能力集不得因跟进而塌回 simple_qa');
  assert.equal(followUp.intentEngine, 'follow_up', '应标明走了跟进轮路径');
  assert.equal(followUp.scenario, 'multi_agent', '沿用意图后 scenarios 覆盖必须生效');
  assert.equal(followUp.budget.maxCalls, 5, '必须用 multi_agent 场景预算');
  assert.equal(followUp.approvalMode, 'deny', '必须用 multi_agent 场景审批模式');
  const allowCount = followUp.decisions.filter((d) => d.action === 'allow').length;
  assert.ok(allowCount > 4, '跟进轮放行面应远大于 simple_qa 的 4 个工具，实际 ' + allowCount);

  // 非跟进消息即使给了上一轮意图，也不得沿用（否则会错误扩权）
  const newTopic = dryRun(config, '修复 bug 并运行测试', {
    available: names,
    capabilitySet: prevTags,
    previousIntentTags: prevTags,
  });
  assert.ok(newTopic.intentTags.includes('coding'), '非跟进消息必须重新解析意图');
  assert.ok(!newTopic.intentTags.includes('multi_agent'), '非跟进消息不得沿用上一轮 multi_agent');
  assert.notEqual(newTopic.intentEngine, 'follow_up', '非跟进消息不得标为 follow_up');
});
