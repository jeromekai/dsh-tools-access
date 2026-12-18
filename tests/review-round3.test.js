import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, validateConfig } from '../lib/config.js';
import { discoverUnknownTools } from '../lib/discovery.js';
import { createRegistry } from '../lib/registry.js';

// ---------------------------------------------------------------- 第七轮审查：2 个修复点

test('审查7-1：llmMinLength 负数/非法值回退默认（负数会让 LLM 兜底恒触发）', () => {
  const base = normalizeConfig({}).llmMinLength;
  for (const bad of [-5, -1, NaN, Infinity, 'abc', null]) {
    assert.equal(normalizeConfig({ llmMinLength: bad }).llmMinLength, base, `${JSON.stringify(bad)} 应回退默认`);
  }
  assert.equal(normalizeConfig({ llmMinLength: 0 }).llmMinLength, 0, '0 是合法的（不设门槛）');
  assert.equal(normalizeConfig({ llmMinLength: 100 }).llmMinLength, 100);
});

test('审查7-1：llmMaxTokens / llmTimeoutMs 非正数回退默认', () => {
  const base = normalizeConfig({});
  for (const bad of [0, -1, NaN, 'x']) {
    assert.equal(normalizeConfig({ llmMaxTokens: bad }).llmMaxTokens, base.llmMaxTokens);
    assert.equal(normalizeConfig({ llmTimeoutMs: bad }).llmTimeoutMs, base.llmTimeoutMs);
  }
});

test('审查7-1：validateConfig 对负数 llmMinLength 报错', () => {
  const bad = validateConfig({ llmMinLength: -5 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('llmMinLength')), JSON.stringify(bad.errors));

  assert.equal(validateConfig({ llmMinLength: 0 }).ok, true);
  assert.equal(validateConfig({ llmMinLength: 40 }).ok, true);
  assert.equal(validateConfig({ llmMaxTokens: 0 }).ok, false);
  assert.equal(validateConfig({ llmTimeoutMs: -1 }).ok, false);
});

test('审查7-2：discoverUnknownTools 在 registry 缺失时退回内置注册表', () => {
  assert.doesNotThrow(() => discoverUnknownTools(['read', 'unknown_x'], undefined, { unknownTools: 'deny' }));
  const result = discoverUnknownTools(['read', 'unknown_x'], undefined, { unknownTools: 'deny' });
  assert.ok(Array.isArray(result));
  assert.ok(result.every((item) => item.name === 'unknown_x'), '已登记的 read 不应出现在结果里');

  // 传了 registry 时行为不变
  const withReg = discoverUnknownTools(['read', 'unknown_y'], createRegistry(), { unknownTools: 'deny' });
  assert.ok(withReg.every((item) => item.name === 'unknown_y'));
});

test('审查7-2：discoverUnknownTools 对非数组输入不抛异常', () => {
  for (const input of [undefined, null, 'x', 5, {}]) {
    assert.doesNotThrow(() => discoverUnknownTools(input, createRegistry(), {}));
  }
});
