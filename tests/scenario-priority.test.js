import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIntent,
  sortTagsByPriority,
  highestPriority,
  TAG_PRIORITY,
  INTENT_RULES,
} from '../lib/intent.js';
import { normalizeConfig, resolveScenario, effectiveForIntent, validateConfig } from '../lib/config.js';

test('③ TAG_PRIORITY 与规则表一致，排序按 priority 降序而非词表顺序', () => {
  for (const rule of INTENT_RULES) {
    assert.equal(TAG_PRIORITY[rule.tag], rule.priority, rule.tag);
  }
  // plan(30) 在词表里排在 session(35) 之前，但 priority 更低
  assert.deepEqual(sortTagsByPriority(['plan', 'session']), ['session', 'plan']);
  assert.deepEqual(sortTagsByPriority(['coding', 'multi_agent']), ['multi_agent', 'coding']);
  assert.equal(highestPriority(['coding', 'multi_agent']), 75);
  assert.equal(highestPriority([]), -1);
  assert.equal(highestPriority(['unknown_tag']), -1);
});

test('③ 场景选择按 priority：multi_agent(75) 压过 coding(70)', () => {
  const tags = parseIntent('修复 bug 并开多个 agent 团队');
  assert.ok(tags.includes('coding') && tags.includes('multi_agent'), '前置条件：两个标签都命中');

  const cfg = normalizeConfig({
    scenarios: {
      coding: { budget: { maxCalls: 50 } },
      multi_agent: { budget: { maxCalls: 5 }, approvalMode: 'deny' },
    },
  });
  const resolved = resolveScenario(cfg.scenarios, tags);
  assert.equal(resolved.name, 'multi_agent', '必须选优先级更高的 multi_agent，而不是词表顺序靠前的 coding');

  const effective = effectiveForIntent(cfg, tags);
  assert.equal(effective.scenario, 'multi_agent');
  assert.equal(effective.budget.maxCalls, 5, '必须用更严格的 multi_agent 预算');
  assert.equal(effective.approvalMode, 'deny');
});

test('③ 同优先级标签保持词表顺序，输出稳定', () => {
  const cfg = normalizeConfig({ scenarios: { a: {}, b: {} } });
  // 用真实存在的同优先级场景名不便构造，这里直接验证 resolveScenario 的稳定性
  const tags = ['coding', 'multi_agent'];
  const first = resolveScenario({ coding: { budget: { maxCalls: 1 } }, multi_agent: { budget: { maxCalls: 2 } } }, tags);
  const second = resolveScenario({ coding: { budget: { maxCalls: 1 } }, multi_agent: { budget: { maxCalls: 2 } } }, [...tags].reverse());
  assert.equal(first.name, second.name, '输入顺序不应影响结果');
});

test('② strictest 模式：预算取更小值、审批取更严格档、策略取并集', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      multi_agent: { budget: { maxCalls: 5, maxTokens: 9000 }, approvalMode: 'ask', policy: { denyTools: ['web_search'] } },
      coding: { budget: { maxCalls: 50, maxTokens: 4000 }, approvalMode: 'deny', policy: { denyTools: ['glob'], denyGroups: ['heavy'] } },
    },
  });
  const effective = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.equal(effective.budget.maxCalls, 5, '取更小的 maxCalls');
  assert.equal(effective.budget.maxTokens, 4000, '取更小的 maxTokens');
  assert.equal(effective.approvalMode, 'deny', 'deny 比 ask 严格');
  assert.deepEqual([...effective.policy.denyTools].sort(), ['glob', 'web_search'], 'denyTools 取并集');
  assert.deepEqual(effective.policy.denyGroups, ['heavy']);
});

test('② 默认 priority 模式仍是"取第一个"，不合并（保持向后兼容）', () => {
  const cfg = normalizeConfig({
    scenarios: {
      multi_agent: { budget: { maxCalls: 5 }, policy: { denyTools: ['web_search'] } },
      coding: { budget: { maxCalls: 50 }, policy: { denyTools: ['glob'] } },
    },
  });
  assert.equal(cfg.scenarioConflict, 'priority');
  const effective = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.equal(effective.budget.maxCalls, 5);
  assert.deepEqual(effective.policy.denyTools, ['web_search'], 'priority 模式不合并场景策略');
});

test('② scenarioConflict 配置校验', () => {
  assert.equal(normalizeConfig({}).scenarioConflict, 'priority');
  assert.equal(normalizeConfig({ scenarioConflict: 'strictest' }).scenarioConflict, 'strictest');
  assert.equal(normalizeConfig({ scenarioConflict: 'bogus' }).scenarioConflict, 'priority', '非法值回退默认');
  assert.equal(validateConfig({ scenarioConflict: 'strictest' }).ok, true);
  assert.equal(validateConfig({ scenarioConflict: 'bogus' }).ok, false);
  assert.ok(validateConfig({ scenarioConflict: 'bogus' }).errors.some((e) => e.includes('scenarioConflict')));
});

test('② strictest 只合并有场景配置的标签，未配置标签不影响结果', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: { multi_agent: { budget: { maxCalls: 5 } } },
  });
  const effective = effectiveForIntent(cfg, ['multi_agent', 'shell', 'coding']);
  assert.equal(effective.scenario, 'multi_agent');
  assert.equal(effective.budget.maxCalls, 5);
});
