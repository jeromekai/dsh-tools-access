import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSubagentAgent,
  isIntentMessage,
  intentMessagesText,
  safeParseIntent,
  pickReferentTags,
  pushTurnTags,
} from '../lib/intent-helpers.js';
import { INTENT_VERSION } from '../lib/intent.js';

// ---------------------------------------------------------------- isSubagentAgent

test('isSubagentAgent：只认 origin=subagent', () => {
  assert.equal(isSubagentAgent({ session: { header: { origin: 'subagent' } } }), true);
  assert.equal(isSubagentAgent({ session: { header: { origin: 'primary' } } }), false);
  assert.equal(isSubagentAgent({ session: {} }), false);
  assert.equal(isSubagentAgent({}), false);
  assert.equal(isSubagentAgent(null), false);
});

// ---------------------------------------------------------------- isIntentMessage

test('isIntentMessage：子 Agent 的 agent-message 计入，主 Agent 的不计入', () => {
  const subMsg = { role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '修复 bug' }] };
  const primary = { session: { header: { origin: 'primary' } } };
  const sub = { session: { header: { origin: 'subagent' } } };
  assert.equal(isIntentMessage(primary, subMsg), false, '主 Agent 收到 agent-message 不计入');
  assert.equal(isIntentMessage(sub, subMsg), true, '子 Agent 收到 agent-message 计入');
});

test('isIntentMessage：schedule 与 user 计入，plugin/tools-access 不计入', () => {
  const agent = { session: { header: { origin: 'primary' } } };
  const mk = (kind, form) => ({ role: 'user', source: { kind, ...(form ? { form } : {}) }, content: [{ type: 'text', text: 'x' }] });
  assert.equal(isIntentMessage(agent, mk('user')), true);
  assert.equal(isIntentMessage(agent, mk('schedule')), true);
  assert.equal(isIntentMessage(agent, mk('plugin')), false);
  assert.equal(isIntentMessage(agent, mk('tools-access', 'notice')), false);
  assert.equal(isIntentMessage(agent, mk('other')), false);
});

test('isIntentMessage：无 source 时按 isUserMessage 判断', () => {
  const agent = { session: { header: { origin: 'primary' } } };
  assert.equal(isIntentMessage(agent, { role: 'user', content: [{ type: 'text', text: '你好' }] }), true);
  assert.equal(isIntentMessage(agent, { role: 'assistant', content: 'x' }), false);
});

// ---------------------------------------------------------------- intentMessagesText

test('intentMessagesText：过滤非意图消息并拼接', () => {
  const agent = { session: { header: { origin: 'primary' } } };
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '修复 bug' }] },
    { role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: '插件通知' }] },
    { role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: '定时任务' }] },
  ];
  const text = intentMessagesText(agent, messages);
  assert.ok(text.includes('修复 bug'));
  assert.ok(text.includes('定时任务'));
  assert.ok(!text.includes('插件通知'));
});

test('intentMessagesText：字符串/单条对象/非数组的边界', () => {
  const agent = { session: { header: { origin: 'primary' } } };
  assert.equal(intentMessagesText(agent, '直接文本'), '直接文本');
  assert.equal(intentMessagesText(agent, { role: 'user', content: [{ type: 'text', text: '单条' }] }), '单条');
  assert.equal(intentMessagesText(agent, null), '');
  assert.equal(intentMessagesText(agent, 123), '');
});

// ---------------------------------------------------------------- safeParseIntent

test('safeParseIntent：正常文本返回 tags 且 failed=false', () => {
  const r = safeParseIntent('修复这个 bug', INTENT_VERSION);
  assert.equal(r.failed, false);
  assert.ok(r.tags.includes('coding'));
  assert.equal(r.version, INTENT_VERSION);
});

test('safeParseIntent：未知版本 fail-closed（tags=null）', () => {
  const r = safeParseIntent('修复这个 bug', 'intent-v99');
  assert.equal(r.failed, true);
  assert.equal(r.tags, null, '失败时 tags 必须是 null，调用方据此保留当前状态');
});

test('safeParseIntent：低置信度标签被过滤（与 dryRun 同源）', () => {
  const long = '请帮我整理一下这段材料里的要点。'.repeat(20);
  const r = safeParseIntent(long, INTENT_VERSION);
  assert.equal(r.failed, false);
  assert.deepEqual(r.tags, ['simple_qa'], '低置信度 general_task 不得进入生效标签');
});

test('safeParseIntent：异常输入不抛，返回 fail-closed 结构', () => {
  for (const input of [null, undefined, 123, {}, []]) {
    assert.doesNotThrow(() => safeParseIntent(input, INTENT_VERSION));
    const r = safeParseIntent(input, INTENT_VERSION);
    assert.equal(r.failed, false, '空/畸形输入应走兜底而非 failed');
  }
});

test('safeParseIntent：intentVersion 缺省时用当前词表', () => {
  const r = safeParseIntent('修复 bug', undefined);
  assert.equal(r.version, INTENT_VERSION);
});

// ---------------------------------------------------------------- pickReferentTags

test('pickReferentTags：挑最近一轮含具体标签的', () => {
  const history = [['coding'], ['simple_qa'], ['simple_qa']];
  assert.deepEqual(pickReferentTags(['simple_qa'], history), ['coding'], '应跳过闲聊轮找到 coding');
});

test('pickReferentTags：历史全泛化时退回当前标签', () => {
  assert.deepEqual(pickReferentTags(['simple_qa'], [['simple_qa'], ['general_task']]), ['simple_qa']);
  assert.deepEqual(pickReferentTags(['coding'], []), ['coding']);
  assert.deepEqual(pickReferentTags(['coding'], null), ['coding']);
});

test('pickReferentTags：从末尾往前找，取最近的非泛化轮', () => {
  const history = [['coding'], ['multi_agent'], ['simple_qa']];
  assert.deepEqual(pickReferentTags([], history), ['multi_agent'], '应取最近一轮 multi_agent');
});

// ---------------------------------------------------------------- pushTurnTags

test('pushTurnTags：追加并去重相邻重复', () => {
  let h = pushTurnTags([], ['coding']);
  assert.deepEqual(h, [['coding']]);
  h = pushTurnTags(h, ['coding']);
  assert.deepEqual(h, [['coding']], '相邻相同不重复追加');
  h = pushTurnTags(h, ['simple_qa']);
  assert.deepEqual(h, [['coding'], ['simple_qa']]);
});

test('pushTurnTags：上限 8 条，先进先出', () => {
  let h = [];
  for (let i = 0; i < 12; i += 1) h = pushTurnTags(h, [i % 2 === 0 ? 'coding' : 'shell']);
  assert.equal(h.length, 8, '历史最多保留 8 条');
});

test('pushTurnTags：不修改入参（纯函数）', () => {
  const original = [['coding']];
  const next = pushTurnTags(original, ['shell']);
  assert.deepEqual(original, [['coding']], '入参不得被修改');
  assert.deepEqual(next, [['coding'], ['shell']]);
});

test('pushTurnTags：非法输入不抛异常', () => {
  assert.doesNotThrow(() => pushTurnTags(null, ['coding']));
  assert.doesNotThrow(() => pushTurnTags([], null));
  assert.doesNotThrow(() => pushTurnTags([], 'not-array'));
  assert.deepEqual(pushTurnTags(null, ['coding']), [['coding']]);
  assert.deepEqual(pushTurnTags([], null), [[]], 'null 归一化为空标签数组');
});
