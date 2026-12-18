import test from 'node:test';
import assert from 'node:assert/strict';
import { checkToolParameters } from '../lib/paramguard.js';

test('⑧ Unicode 同形字：全角/兼容字符路径归一化后仍判穿越', () => {
  const bad = [
    '．．／etc',        // 全角点 + 全角斜杠
    '‥／etc',          // 两点引导符
    '．.／etc',        // 半全角混写
    '．．%2fetc',      // 同形字 + 百分号编码叠加
    '..∕etc',          // U+2215 DIVISION SLASH（NFKC 不处理）
    '..⧸etc',          // U+29F8 BIG SOLIDUS
    '..⁄etc',          // U+2044 FRACTION SLASH
    '..＼windows',     // 全角反斜杠
  ];
  for (const path of bad) {
    const result = checkToolParameters('read', { path }, {});
    assert.equal(result.ok, false, path);
    assert.equal(result.rule, 'path-traversal', path);
  }
});

test('⑧ Unicode 同形字：正常中文/全角文件名不被误杀', () => {
  for (const path of ['文档／说明.txt', '设计稿（终版）.md', 'C:\\项目\\源码\\main.js', 'src/index.js']) {
    assert.equal(checkToolParameters('read', { path }, {}).ok, true, path);
  }
});

test('⑧ Unicode 同形字：全角命令经 NFKC 后命中黑名单', () => {
  const cases = [
    ['ｒｍ -ｒｆ /', 'recursive-delete-root'],
    ['Ｒｅｍｏｖｅ－Ｉｔｅｍ -Recurse -Force C:\\', 'remove-item-recursive-force-root'],
  ];
  for (const [command, rule] of cases) {
    const result = checkToolParameters('pwsh', { command }, {});
    assert.equal(result.ok, false, command);
    assert.equal(result.rule, rule, command);
  }
  // 正常全角命令名不应命中
  assert.equal(checkToolParameters('pwsh', { command: 'ｇｉｔ status' }, {}).ok, true);
});
