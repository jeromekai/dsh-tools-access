import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntentDetailed, INTENT_RULES, RULE_HEALTH_META, validateIntentRules } from '../lib/intent.js';

// ---------------------------------------------------------------- 发现的 bug：口语化文件操作未被识别
// 「读一下 package.json」此前只命中 coding 的 \bjson\b，完全没识别出文件操作意图。

test('file_ops：口语化"读/看/打开 + 文件对象"必须命中', () => {
  const cases = [
    '读一下 package.json',
    '看下这个配置文件',
    '打开 src/index.js',
    '看下 README.md',
    '读一眼日志',
  ];
  for (const text of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(parsed.tags.includes('file_ops'), `「${text}」应命中 file_ops，实际 ${JSON.stringify(parsed.tags)}`);
  }
});

test('file_ops：常见文件名/路径形态必须命中', () => {
  const cases = [
    'package.json',
    '看一下 tsconfig.json',
    '修改 .gitignore',
    '读取 config.yaml',
    '查看 app.ts',
    '打开 main.py',
    '看看 src/ 下有什么',
    '列出 lib/ 目录',
  ];
  for (const text of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(parsed.tags.includes('file_ops'), `「${text}」应命中 file_ops，实际 ${JSON.stringify(parsed.tags)}`);
  }
});

test('file_ops：新增规则不得误伤闲聊/咨询/翻译', () => {
  const cases = [
    '今天天气怎么样',
    '帮我翻译这段话',
    '这个方案可行吗',
    '解释一下什么是闭包',
    '搜索最新的新闻',
    '我的 config 该怎么设置',
  ];
  for (const text of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!parsed.tags.includes('file_ops'), `「${text}」不应命中 file_ops，实际 ${JSON.stringify(parsed.tags)}`);
  }
});

test('file_ops：已知的"创建定时任务"命中 file_ops 是既有设计（不回归）', () => {
  // 「创建」在 file_ops 原有规则里，E2E 矩阵已按 file_ops+automation=36 个工具建模。
  // 这里固化为断言，避免有人"顺手修掉"导致矩阵数字全变。
  const parsed = parseIntentDetailed('创建定时任务并持续执行');
  assert.ok(parsed.tags.includes('automation'), '必须有 automation');
  assert.ok(parsed.tags.includes('file_ops'), 'file_ops 是既有行为，E2E 矩阵依赖它');
});

test('file_ops：规则健康度正反例仍然全部通过', () => {
  // 修改正则后，validateIntentRules 会校验正反例是否仍匹配
  const result = validateIntentRules();
  assert.equal(result.ok, true, result.errors.join('；'));
});
