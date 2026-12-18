import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../lib/registry.js';

test('agent_teams 登记为高成本高风险且要求审批', () => {
  const registry = createRegistry();
  const meta = registry.metadataFor('agent_teams');
  assert.equal(meta.registered, true);
  assert.equal(meta.cost, 'high');
  assert.equal(meta.risk, 'high');
  assert.equal(meta.requiresApproval, true);
  assert.deepEqual(meta.requiresIntent, ['multi_agent', 'parallel']);
  assert.equal(meta.group, 'multi-agent');
  assert.ok(meta.estimatedTokens > 0);
  assert.ok(meta.plugin);
});

test('按插件与分组查询', () => {
  const registry = createRegistry();
  assert.ok(registry.toolsByGroup('multi-agent').includes('agent_teams'));
  assert.ok(registry.toolsByGroup('heavy').includes('agent_teams'));
  const plugin = registry.metadataFor('agent_teams').plugin;
  assert.ok(registry.toolsByPlugin(plugin).includes('agent_teams'));
  assert.ok(registry.toolsByGroup('read').includes('read'));
});

test('未知工具默认未登记且元数据完整', () => {
  const registry = createRegistry();
  const meta = registry.metadataFor('totally_unknown_tool');
  assert.equal(meta.registered, false);
  assert.equal(meta.name, 'totally_unknown_tool');
  assert.ok(Array.isArray(meta.requiresIntent));
  assert.ok(meta.cost);
  assert.ok(meta.risk);
});

test('plugin_manager 显式登记且仅在 dsh 意图下放行', () => {
  const registry = createRegistry();
  const meta = registry.metadataFor('plugin_manager');
  assert.equal(meta.registered, true);
  assert.equal(meta.cost, 'low');
  assert.equal(meta.risk, 'low');
  assert.deepEqual(meta.requiresIntent, ['dsh']);
});

test('通配模式匹配与覆盖表', () => {
  const registry = createRegistry({ read: { cost: 'high', requiresApproval: true } });
  const read = registry.metadataFor('read');
  assert.equal(read.cost, 'high');
  assert.equal(read.requiresApproval, true);
  assert.equal(read.risk, 'low');
  const mcp = registry.metadataFor('mcp_fetch');
  assert.equal(mcp.registered, true);
  assert.equal(mcp.group, 'heavy');
  assert.equal(registry.metadataFor('mcp_fetch').requiresIntent.includes('mcp'), true);
});
