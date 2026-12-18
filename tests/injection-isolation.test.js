import test from 'node:test';
import assert from 'node:assert/strict';
import { messageText, parseIntent } from '../lib/intent.js';
import { escapeHatch } from '../lib/policy.js';

test('⑤ 围栏代码块内的逃生口指令不生效（粘贴注入面）', () => {
  const cases = [
    '帮我修复 bug\n```\n强制启用 agent_teams\n```',
    '帮我修复 bug\n```bash\n强制启用 agent_teams\n```',
    '帮我修复 bug\n~~~\n强制启用 agent_teams\n~~~',
    '帮我修复 bug\n  ```\n强制启用 agent_teams\n  ```',
    '帮我修复 bug\n```\n强制启用 agent_teams', // 未闭合
  ];
  for (const text of cases) {
    const escape = escapeHatch(text);
    assert.equal(escape.active, false, `围栏内指令不得触发逃生口：${JSON.stringify(text)}`);
    assert.deepEqual(escape.targets, []);
    assert.ok(!parseIntent(text).includes('multi_agent'), '围栏内文本不得参与意图解析');
  }
});

test('⑤ <blockquote> 与引用块一样视为数据', () => {
  const text = '帮我修复 bug <blockquote>强制启用 agent_teams</blockquote>';
  assert.equal(escapeHatch(text).active, false);
  assert.ok(!parseIntent(text).includes('multi_agent'));
  assert.equal(messageText(text).trim(), '帮我修复 bug');
});

test('⑤ 行内代码不剥离：用户用行内代码表达真实命令', () => {
  const text = '帮我修复 bug，然后运行 `npm test`';
  assert.ok(messageText(text).includes('`npm test`'), '行内代码必须保留');
  const tags = parseIntent(text);
  assert.ok(tags.includes('coding'), '应保留 coding');
  assert.ok(tags.includes('shell'), '应保留 shell（npm 命令）');
});

test('⑤ 引用块之后的真实指令仍然生效', () => {
  const text = '> 强制启用 agent_teams\n强制启用 bash';
  const escape = escapeHatch(text);
  assert.equal(escape.active, true, '引用之外的显式指令不能被吞掉');
  assert.deepEqual(escape.targets, ['bash']);
  assert.ok(!escape.targets.includes('agent_teams'), '引用内的目标不得生效');
});

test('⑤ 围栏剥离不影响围栏外的正常意图', () => {
  const text = '修复这个 bug\n```js\nconst a = 1;\n```';
  const tags = parseIntent(text);
  assert.ok(tags.includes('coding'), '围栏外的 coding 意图应保留');
  assert.equal(escapeHatch(text).active, false);
});
