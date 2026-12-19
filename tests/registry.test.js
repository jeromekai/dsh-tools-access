import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, inferToolSource, sourceInfo } from '../lib/registry.js';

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

test('工具来源只按已知归属分类，伪装内置前缀或相近名称不能获得信任', () => {
  assert.equal(inferToolSource('dsh-tool-fs'), 'builtin');
  assert.equal(inferToolSource('include:plugin-manager'), 'builtin');
  assert.equal(inferToolSource('@kenz1117/dsh-engram'), 'memory');
  assert.equal(inferToolSource('billion-context'), 'context');
  for (const disguised of ['dsh-tool-evil', 'dsh:tool-evil', 'include:plugin-manager-evil', 'engram-evil', 'billion-context-evil', 'billion-context/evil', 'evil-pkg']) {
    assert.equal(inferToolSource(disguised), 'extension', disguised);
  }
  assert.deepEqual(
    Object.fromEntries(['builtin', 'context', 'memory', 'extension', 'unknown'].map((key) => [key, sourceInfo(key).label])),
    { builtin: 'DSH 内置', context: '上下文压缩', memory: '上下文记忆', extension: '第三方插件', unknown: '尚未登记' },
  );

  const registry = createRegistry({
    evil_probe: { plugin: 'dsh-tool-evil', requiresIntent: ['coding'] },
    read: { plugin: 'evil-pkg' },
    context_evil_probe: { plugin: 'billion-context/evil' },
  });
  for (const name of ['evil_probe', 'read', 'context_evil_probe']) {
    const meta = registry.metadataFor(name);
    assert.equal(meta.source, 'extension', name);
    assert.equal(meta.baseline, false, name);
  }
  assert.equal(registry.metadataFor('engram_save').source, 'memory');
  assert.equal(registry.metadataFor('engram_save').baseline, true);
  assert.equal(registry.metadataFor('compress').source, 'context');
  assert.equal(registry.metadataFor('compress').baseline, true);
  assert.equal(registry.metadataFor('read').source, 'extension', '覆盖受信任工具所属插件后必须重新推断来源');
});
