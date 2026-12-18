import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIntentDetailed,
  parseLlmTags,
  normalizeTags,
  normalizeIntentVersion,
  INTENT_VERSION,
} from '../lib/intent.js';
import { dryRun } from '../lib/ops.js';
import { normalizeConfig, validateConfig } from '../lib/config.js';

test('⑪ intent-v1 别名迁移：team/terminal/files/qa/general 映射到 v2 词表', () => {
  const migrated = normalizeTags(['team', 'terminal', 'files', 'qa', 'general'], 'intent-v1');
  assert.ok(migrated.includes('multi_agent'));
  assert.ok(migrated.includes('shell'));
  assert.ok(migrated.includes('file_ops'));
  // qa/general 与具体标签互斥：normalizeTags 会删掉泛化标签
  assert.ok(!migrated.includes('general_task'), '存在具体标签时应删除 general_task');
  // 迁移后按 INTENT_TAGS 顺序稳定排序
  const order = ['file_ops', 'shell', 'multi_agent'];
  assert.deepEqual(migrated, order);
});

test('⑪ intent-v1 别名迁移：qa 单独出现时保留 simple_qa', () => {
  assert.deepEqual(normalizeTags(['qa'], 'intent-v1'), ['simple_qa']);
  assert.deepEqual(normalizeTags(['general'], 'intent-v1'), ['general_task']);
  // 未知别名在迁移中被丢弃
  assert.deepEqual(normalizeTags(['team', 'not_a_tag'], 'intent-v1'), ['multi_agent']);
});

test('⑪ 未知版本在 normalizeTags 中 fail-closed 返回空数组', () => {
  for (const version of ['intent-v99', 'intent-v0', '', 'INTENT-V2']) {
    assert.deepEqual(normalizeTags(['coding'], version), [], version);
  }
  assert.equal(normalizeIntentVersion('intent-v99'), null);
  assert.equal(normalizeIntentVersion(undefined), null);
});

test('⑪ 未知版本在 parseIntentDetailed 中 fail-closed', () => {
  const parsed = parseIntentDetailed('修复 bug', { version: 'intent-v99' });
  assert.equal(parsed.failed, true);
  assert.deepEqual(parsed.tags, []);
  assert.equal(parsed.version, 'intent-v99', '审计需保留原始非法版本号');
  assert.equal(parsed.confidence, 'low');
  assert.equal(parsed.engine, 'fail-closed');
});

test('⑪ parseIntentDetailed 走 v1 时按迁移映射输出并标版本', () => {
  const parsed = parseIntentDetailed('在终端里跑一下 team 相关的东西', { version: 'intent-v1' });
  assert.equal(parsed.failed, false);
  assert.equal(parsed.version, 'intent-v2', '解析结果的 version 应规范化为当前词表版本');
  assert.ok(parsed.details.every((d) => d.version === 'intent-v2'));
});

test('⑪ 未知版本在 parseLlmTags 中 fail-closed', () => {
  assert.deepEqual(parseLlmTags('["coding"]', { version: 'intent-v99' }), []);
  assert.deepEqual(parseLlmTags('{"version":"intent-v99","tags":["coding"]}'), []);
  assert.deepEqual(parseLlmTags('{"version":"intent-v1","tags":["terminal"]}'), ['shell']);
  assert.deepEqual(parseLlmTags('{"version":"intent-v2","tags":["coding"]}'), ['coding']);
});

test('⑪ 未知版本在 normalizeConfig 中回退到当前版本，validateConfig 报错', () => {
  assert.equal(normalizeConfig({ intentVersion: 'intent-v99' }).intentVersion, INTENT_VERSION);
  assert.equal(normalizeConfig({ intentVersion: 'intent-v1' }).intentVersion, INTENT_VERSION);
  assert.equal(normalizeConfig({}).intentVersion, INTENT_VERSION);
  const bad = validateConfig({ intentVersion: 'intent-v99' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('intentVersion')));
  assert.equal(validateConfig({ intentVersion: 'intent-v1' }).ok, true);
});

test('⑪ dryRun 输出结构化版本字段，未知版本 fail-closed', () => {
  const ok = dryRun({ llmFallback: false, intentVersion: 'intent-v1' }, '修复 bug', { available: ['read', 'write'] });
  assert.equal(ok.intent.version, INTENT_VERSION);
  assert.equal(ok.intentVersion, INTENT_VERSION);
  assert.equal(ok.intent.failed, false);

  // 未知版本经 normalizeConfig 已回退，干跑不会崩且标记版本为当前词表
  const fallback = dryRun({ llmFallback: false, intentVersion: 'intent-v99' }, '修复 bug', { available: ['read'] });
  assert.equal(fallback.intent.version, INTENT_VERSION);
  assert.equal(fallback.intent.failed, false, '配置层回退后不应把整轮判成解析失败');
});
