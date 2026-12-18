import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntentDetailed, effectiveIntentTags } from '../lib/intent.js';
import { normalizeConfig, resolveScenario, effectiveForIntent } from '../lib/config.js';

// ---------------------------------------------------------------- ① 分号不截断假设条件
// 审查发现：sentenceBounds 曾把 `；`/`;` 当句界，导致「如果测试失败；运行 shell 命令」
// 的条件词落在上一句，shell 被无条件授予（fail-open）。以下用例锁死该行为。

test('① 分号不截断假设条件：条件仍跨分句生效', () => {
  const cases = [
    '如果测试失败；运行 shell 命令',
    '如果测试失败;运行 shell 命令',
    '如果文档已经完成；运行 shell 命令',
    '如果测试已经通过；运行 shell 命令',
  ];
  for (const text of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(
      parsed.conditions.some((c) => c.tag === 'shell' && c.satisfied !== true),
      `${text} 的条件应判为未满足`,
    );
    assert.ok(!effectiveIntentTags(parsed).includes('shell'), `${text} 不得授予 shell（fail-closed）`);
  }
});

test('① 分号场景下的正常无条件请求仍应放行', () => {
  const parsed = parseIntentDetailed('修复这个 bug；然后运行测试');
  assert.ok(parsed.tags.includes('coding'), '无条件句不应被误判');
  assert.deepEqual(parsed.conditions, [], '没有条件词时不应产生条件');
});

test('① 句末强标点仍应切句（分号放宽后不能把整段当一句）', () => {
  // `。` 之后是新句子，前一句的「如果」不应约束后一句
  const parsed = parseIntentDetailed('如果测试失败。运行 shell 命令');
  // 句号切句后，shell 所在句子没有条件词 → 无条件，应被授予
  assert.ok(parsed.tags.includes('shell'), '句号切句后 shell 应放行');
  assert.deepEqual(parsed.conditions, [], '跨句号的条件不应生效');
});

// ---------------------------------------------------------------- ② strictest 的放宽维度取交集
// 审查发现：capabilities 与 allowTools 曾取并集，反而授予更多能力，与"更严格"矛盾。

test('② strictest：capabilities 取交集而非并集', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { budget: { maxCalls: 50 }, capabilities: ['coding', 'file_ops'] },
      multi_agent: { budget: { maxCalls: 5 }, capabilities: ['multi_agent', 'coding'] },
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual(eff.capabilities, ['coding'], '共同能力只有 coding，不能把 multi_agent/file_ops 并进来');
  assert.equal(eff.budget.maxCalls, 5, '预算仍取更小值');
});

test('② strictest：capabilities 交集为空时 fail-closed 为空集（不回退放宽）', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { capabilities: ['coding'] },
      multi_agent: { capabilities: ['multi_agent'] },
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual(eff.capabilities, [], '没有共同能力时必须是空集，不能回退成某个场景的能力集');
});

test('② strictest：allowTools 取交集而非并集', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { allowTools: ['read', 'write', 'glob'] } },
      multi_agent: { policy: { allowTools: ['read', 'agent_teams'] } },
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual(eff.policy.allowTools, ['read'], 'allowTools 是放宽维度，必须取交集');
});

test('② strictest：denyTools 仍取并集（收紧维度）', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { denyTools: ['glob'] } },
      multi_agent: { policy: { denyTools: ['web_search'] } },
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual([...eff.policy.denyTools].sort(), ['glob', 'web_search'], 'deny 取并集才更严格');
});

test('② strictest：只有一个场景声明 capabilities 时保持原样（未声明=不约束）', () => {
  const cfg = normalizeConfig({
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { capabilities: ['coding'] },
      multi_agent: { budget: { maxCalls: 5 } }, // 没声明 capabilities
    },
  });
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual(eff.capabilities, ['coding'], '未声明 capabilities 的场景不参与交集');
});

test('② priority 模式不受影响（向后兼容）', () => {
  const cfg = normalizeConfig({
    scenarios: {
      coding: { capabilities: ['coding'] },
      multi_agent: { capabilities: ['multi_agent'] },
    },
  });
  assert.equal(cfg.scenarioConflict, 'priority');
  const eff = effectiveForIntent(cfg, ['coding', 'multi_agent']);
  assert.deepEqual(eff.capabilities, ['multi_agent'], 'priority 模式只取最高优先级场景，不合并');
});
