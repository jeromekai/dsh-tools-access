import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEnhancedBackend, consultEnhancedBackend } from '../lib/backends.js';

test('增强后端配置规范化：默认关闭', () => {
  assert.deepEqual(normalizeEnhancedBackend(undefined), { enabled: false, service: 'toolsAccessBackend' });
  assert.deepEqual(normalizeEnhancedBackend({ enabled: true, service: 'govBackend' }), { enabled: true, service: 'govBackend' });
  assert.deepEqual(normalizeEnhancedBackend({ enabled: 'yes', service: '' }), { enabled: false, service: 'toolsAccessBackend' });
});

test('增强后端仅允许 deny/ask 收紧，异常或 allow 回退本地', async () => {
  assert.equal(await consultEnhancedBackend(undefined, {}), null);
  assert.equal(await consultEnhancedBackend({}, {}), null);
  assert.equal(await consultEnhancedBackend({ evaluate: async () => ({ action: 'allow' }) }, {}), null);
  assert.equal(await consultEnhancedBackend({ evaluate: async () => ({ action: 'maybe' }) }, {}), null);
  assert.equal(await consultEnhancedBackend({ evaluate: async () => { throw new Error('boom'); } }, {}), null);
  assert.deepEqual(
    await consultEnhancedBackend({ evaluate: async () => ({ action: 'deny', reason: 'no' }) }, {}),
    { action: 'deny', reason: 'no' },
  );
  assert.deepEqual(
    await consultEnhancedBackend({ evaluate: async () => ({ decision: 'ask' }) }, {}),
    { action: 'ask', reason: '增强后端要求收紧该工具调用' },
  );
});
