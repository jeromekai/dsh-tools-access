import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../lib/registry.js';
import { inferToolPrefix, suggestRegistration, discoverUnknownTools } from '../lib/discovery.js';
import { evaluateTool } from '../lib/policy.js';

test('动态工具前缀推断与 MCP/第三方登记建议', () => {
  assert.equal(inferToolPrefix('mcp_fetch_page'), 'mcp');
  assert.equal(inferToolPrefix('custom_plugin_tool'), 'custom');
  assert.equal(inferToolPrefix('standalone'), 'dynamic');
  const mcp = suggestRegistration('mcp_custom_fetch');
  assert.equal(mcp.inferredPlugin, 'mcp');
  assert.equal(mcp.suggestedOverride.group, 'heavy');
  assert.equal(mcp.suggestedOverride.cost, 'high');
  const third = suggestRegistration('foo_bar_tool');
  assert.equal(third.suggestedOverride.plugin, 'foo');
  assert.equal(third.suggestedOverride.group, 'dynamic');
  assert.ok(third.guidance.includes('registryOverrides'));
  assert.ok(third.guidance.includes('foo_bar_tool'));
});

test('discoverUnknownTools 忽略已登记与通配登记工具并去重', () => {
  const registry = createRegistry();
  const unknown = discoverUnknownTools(
    ['read', 'custom_tool_x', 'mcp_fetch_page', 'custom_tool_x', 'glob'],
    registry,
  );
  assert.deepEqual(unknown.map((item) => item.name), ['custom_tool_x']);
});

test('未登记工具仍默认拒绝且返回明确登记提示', () => {
  const registry = createRegistry();
  const decision = evaluateTool('custom_tool_x', ['simple_qa'], '你好', { registry });
  assert.equal(decision.allowed, false);
  assert.equal(decision.rule, 'unknown-deny');
  assert.ok(decision.reason.includes('custom_tool_x'));
  assert.ok(decision.reason.includes('registryOverrides'));
  assert.ok(decision.reason.includes('policy.allowTools'));
});
