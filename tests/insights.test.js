import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIntentPlan } from '../lib/apply-plan.js';
import { normalizeConfig, validateConfig } from '../lib/config.js';
import { dryRun } from '../lib/ops.js';
import { forecastCalls, linkOutcomes, taskHealth } from '../lib/insights.js';
import { buildDashboardSnapshot } from '../lib/ui-data.js';

const phrase = '星桥脉络';
const rule = { phrase, tag: 'research' };
const personalRules = [rule];

test('个人规则只补充泛化任务，不能越过内置命中、条件、否定或冲突', () => {
  assert.deepEqual(dryRun({ personalRules }, phrase).intentTags, ['research']);
  for (const text of ['不要星桥脉络', '如果出现故障，星桥脉络', '星桥脉络，帮我写代码']) {
    assert.deepEqual(dryRun({ personalRules }, text).intentTags, dryRun({}, text).intentTags);
  }
  const both = [...personalRules, { phrase: '蓝鲸简报', tag: 'document' }];
  assert.deepEqual(dryRun({ personalRules: both }, '星桥脉络和蓝鲸简报').intentTags, ['simple_qa']);
  assert.deepEqual(dryRun({ personalRules: [{ ...rule, phrase: 'alpha' }] }, 'alphabet').intentTags, ['simple_qa']);
});

test('个人规则拒绝高风险标签、表达式、重复项和超限列表，整组无效时不应用', () => {
  assert.deepEqual(normalizeConfig({}).personalRules, []);
  assert.equal(validateConfig({ personalRules }).ok, true);
  for (const rules of [[rule, rule], [{ ...rule, phrase: '.*' }], [{ ...rule, phrase: '不要执行' }],
    ...['shell', 'multi_agent', 'automation'].map((tag) => [{ phrase, tag }]),
    Array.from({ length: 33 }, (_, i) => ({ ...rule, phrase: phrase + i }))]) {
    assert.equal(validateConfig({ personalRules: rules }).ok, false);
    assert.deepEqual(normalizeConfig({ personalRules: rules }).personalRules, []);
  }
});

test('反馈预演拒绝旧序号、冲突标签、不匹配的摘要和已有短语', () => {
  const feedback = [1, 2].map((seq) => ({ seq, ts: new Date(seq).toISOString(), tag: 'research' }));
  const entries = feedback.map((row) => ({ ...row, turn: row.seq, session_id: 'a', event: 'tool_call',
    user_input_summary: phrase, intent_tags: ['general_task'] }));
  const preview = (votes, config = {}) => buildIntentPlan({ phrase, feedback: votes }, config, entries);
  assert.equal(preview(feedback).available, true);
  assert.equal(preview(feedback, { personalRules }).available, false);
  assert.equal(preview([feedback[0], { ...feedback[1], ts: '旧时间' }]).available, false);
  assert.match(preview([feedback[0], { ...feedback[1], tag: 'coding' }]).reason, /分歧/);
  entries[0].user_input_summary = '不要星桥脉络';
  assert.equal(preview(feedback).available, false);
  entries[0].user_input_summary = '蓝鲸简报';
  assert.equal(preview(feedback).available, false);
});

test('跨会话同名调用独立配对，审批取消、守卫拦截和缺失结果不能算执行失败', () => {
  const rows = [];
  for (const session_id of ['a', 'b', 'c', 'd']) {
    rows.push({ session_id, event: 'tool_call', tool: 'read', decision: 'ask', call_id: '1' });
  }
  rows.push({ session_id: 'a', event: 'reservation', decision: 'released', call_id: '1' },
    { session_id: 'b', event: 'guard', decision: 'deny', call_id: '1' },
    { session_id: 'c', event: 'reservation', decision: 'settled', call_id: '1' });
  for (const session_id of ['a', 'b', 'c']) rows.push({ session_id, event: 'tool_result', decision: 'error', call_id: '1' });
  linkOutcomes([...rows].reverse());
  assert.deepEqual(rows.slice(0, 4).map((row) => row.outcome), ['cancelled', 'blocked', 'failed', undefined]);
  assert.equal(rows[2].reservation_status, 'settled');
  const health = taskHealth(rows.slice(0, 4), { ratio: 0.85 });
  assert.deepEqual([health.samples, health.failures, health.denied, health.retries], [2, 1, 1, 1]);
  assert.equal(health.score, 100 - 23 - 15 - 5 - 10);
  assert.equal(taskHealth([rows[0], rows[3]]), null);
});

test('预测采用均值和高成本区间，冷启动不预测，硬限为零不能透支', () => {
  const budget = { remainingCalls: 50, remainingTokens: 3000 };
  const session = { budget, sessionBudget: { ...budget, remainingCalls: 13 } };
  const costs = [100, 100, 100, 100, 600];
  assert.equal(forecastCalls(costs.slice(1), session).available, false);
  const result = forecastCalls(costs, session);
  assert.deepEqual([result.mean, result.p90, result.typical, result.conservative, result.limiting], [200, 400, 13, 7, '会话树次数']);
  const limited = forecastCalls(costs, session, { month: { ...budget, remainingTokens: 0 } });
  assert.deepEqual([limited.typical, limited.conservative, limited.limiting], [0, 0, '本月 Token']);
});

test('看板按当前轮评分，只取本会话最近 30 个已计费样本，不修改原始审计', () => {
  const state = { turn: 2, quota: { maxCalls: 10, maxTokens: 5000 } };
  const rows = Array.from({ length: 32 }, (_, i) => ({ seq: i, turn: 1, event: 'tool_call', decision: 'allow',
    estimated_tokens: i < 2 ? 9000 : 100, session_id: 'a', call_id: String(i) }));
  rows.push({ ...rows[0], seq: 32, session_id: 'b' }, { ...rows[0], seq: 33, turn: 2, decision: 'ask' },
    { ...rows[0], seq: 34, turn: 2, event: 'reservation', decision: 'released' },
    { ...rows[0], seq: 35, turn: 2, decision: 'deny' });
  const { sessions } = buildDashboardSnapshot({ states: new Map([['a', state]]), auditRecent: rows });
  assert.deepEqual([sessions[0].forecast.samples, sessions[0].forecast.mean], [30, 100]);
  assert.equal(sessions[0].health.samples, 1);
  assert.equal(sessions[0].health.denied, 1);
  assert.ok(rows.every((row) => !row.outcome));
});
