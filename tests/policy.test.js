import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../lib/registry.js';
import {
  DEFAULT_POLICY,
  normalizePolicyConfig,
  escapeHatch,
  evaluateTool,
  allowedTools,
  resolveVisibleTools,
} from '../lib/policy.js';

const registry = createRegistry();

test('简单问答不开放高成本工具', () => {
  const allowed = allowedTools(['simple_qa'], '你好', { registry });
  assert.ok(allowed.includes('read'));
  assert.ok(!allowed.includes('agent_teams'));
  assert.ok(!allowed.includes('bash'));
  const decision = evaluateTool('agent_teams', ['simple_qa'], '你好', { registry });
  assert.equal(decision.allowed, false);
});

test('plugin_manager 仅在 dsh 意图下放行', () => {
  assert.equal(evaluateTool('plugin_manager', ['simple_qa'], '你好', { registry }).allowed, false);
  assert.equal(evaluateTool('plugin_manager', ['coding'], '写代码', { registry }).allowed, false);
  assert.equal(evaluateTool('plugin_manager', ['dsh'], '管理 dsh 插件', { registry }).allowed, true);
});

test('明确多 Agent 意图开放 agent_teams', () => {
  const messages = '帮我并行开多个 agent 团队分析这个项目';
  const allowed = allowedTools(['multi_agent', 'parallel'], messages, { registry });
  assert.ok(allowed.includes('agent_teams'));
  assert.ok(!allowed.includes('simple_qa'));
});

test('默认策略与未登记工具策略', () => {
  const denied = evaluateTool('custom_tool', ['simple_qa'], '你好', { registry });
  assert.equal(denied.allowed, false);
  assert.equal(denied.rule, 'unknown-deny');
  const allowed = evaluateTool('custom_tool', ['simple_qa'], '你好', {
    registry,
    config: { unknownTools: 'allow' },
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.rule, 'unknown-allow');
  assert.equal(DEFAULT_POLICY.defaultAction, 'deny');
});

test('工具级 > 分组级 > 插件级 > 默认', () => {
  const plugin = registry.metadataFor('agent_teams').plugin;
  const deniedByGroup = evaluateTool('agent_teams', ['multi_agent', 'parallel'], '', {
    registry,
    config: { denyGroups: ['heavy'] },
  });
  assert.equal(deniedByGroup.allowed, false);
  assert.equal(deniedByGroup.rule, 'group-deny');

  const allowedByTool = evaluateTool('agent_teams', ['multi_agent', 'parallel'], '', {
    registry,
    config: { denyGroups: ['heavy'], allowTools: ['agent_teams'] },
  });
  assert.equal(allowedByTool.allowed, true);
  assert.equal(allowedByTool.rule, 'tool-allow');

  const allowedByPlugin = evaluateTool('agent_teams', ['multi_agent', 'parallel'], '', {
    registry,
    config: { denyPlugins: [], allowPlugins: [plugin] },
  });
  assert.equal(allowedByPlugin.allowed, true);
  assert.equal(allowedByPlugin.rule, 'plugin-allow');

  const deniedByPlugin = evaluateTool('agent_teams', ['multi_agent', 'parallel'], '', {
    registry,
    config: { denyPlugins: [plugin] },
  });
  assert.equal(deniedByPlugin.allowed, false);
  assert.equal(deniedByPlugin.rule, 'plugin-deny');
});

test('denyGroup/denyPlugin 批量裁剪', () => {
  const heavy = allowedTools(['multi_agent', 'parallel', 'coding'], '', {
    registry,
    config: { denyGroups: ['heavy'] },
  });
  for (const name of ['agent_teams', 'run_code']) assert.ok(!heavy.includes(name));

  const plugin = registry.metadataFor('agent_teams').plugin;
  const blocked = allowedTools(['multi_agent', 'parallel', 'coding'], '', {
    registry,
    config: { denyPlugins: [plugin] },
  });
  assert.ok(!blocked.includes('agent_teams'));
});

test('逃生口覆盖自动路由', () => {
  const escape = escapeHatch('强制启用 agent_teams');
  assert.equal(escape.active, true);
  assert.deepEqual(escape.targets, ['agent_teams']);
  const allowed = allowedTools(['simple_qa'], '强制启用 agent_teams', { registry });
  assert.ok(allowed.includes('agent_teams'));
  const all = escapeHatch('force enable all tools');
  assert.equal(all.active, true);
  assert.equal(all.all, true);
  assert.ok(allowedTools(['simple_qa'], '全部工具', { registry }).includes('agent_teams'));
  const disabled = escapeHatch('强制启用 agent_teams', {});
  assert.equal(disabled.active, true);
  const off = evaluateTool('agent_teams', ['simple_qa'], '强制启用 agent_teams', {
    registry,
    config: { escapeHatch: false },
  });
  assert.equal(off.allowed, false);
});

test('normalizePolicyConfig 统一单数/复数配置键', () => {
  const config = normalizePolicyConfig({ allowTool: 'read', denyGroup: 'heavy', unknownTools: 'allow' });
  assert.deepEqual(config.allowTools, ['read']);
  assert.deepEqual(config.denyGroups, ['heavy']);
  assert.equal(config.unknownTools, 'allow');
});

test('批1：defaultAction 对非基础低风险工具生效，内置基础工具保留兜底放行', () => {
  const customRegistry = createRegistry({ custom_probe: { plugin: 'custom', group: 'read' } });
  const denied = evaluateTool('custom_probe', ['coding'], '', {
    registry: customRegistry,
    config: { defaultAction: 'deny' },
  });
  assert.equal(denied.allowed, false, '非基础工具应遵循 defaultAction=deny');
  const allowed = evaluateTool('custom_probe', ['coding'], '', {
    registry: customRegistry,
    config: { defaultAction: 'allow' },
  });
  assert.equal(allowed.allowed, true, 'defaultAction=allow 应放行非基础工具');
  const read = evaluateTool('read', ['coding'], '', { registry, config: { defaultAction: 'deny' } });
  assert.equal(read.allowed, true, '内置基础工具保留既有兜底放行，避免破坏简单问答可用性');
});

test('批2：可见工具预算感知包含已用配额与会话预算', () => {
  const usedCalls = resolveVisibleTools({
    capabilitySet: ['coding'],
    registry,
    available: ['write'],
    quota: { maxCalls: 1, maxTokens: 100000, usedCalls: 1, usedTokens: 0 },
  });
  assert.ok(!usedCalls.includes('write'), '轮次调用额度已用尽时工具不可见');
  const usedTokens = resolveVisibleTools({
    capabilitySet: ['coding'],
    registry,
    available: ['write'],
    quota: { maxCalls: 10, maxTokens: 1000, usedCalls: 0, usedTokens: 300 },
  });
  assert.ok(!usedTokens.includes('write'), '剩余 token 不足以覆盖工具估算成本时不可见');
  const session = resolveVisibleTools({
    capabilitySet: ['coding'],
    registry,
    available: ['write'],
    quota: { maxCalls: 10, maxTokens: 100000, usedCalls: 0, usedTokens: 0 },
    sessionQuota: { maxCalls: 1, maxTokens: 100000, usedCalls: 1, usedTokens: 0 },
  });
  assert.ok(!session.includes('write'), '会话预算用尽时工具不可见');
});
