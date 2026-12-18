import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRecords } from '../scripts/probes/live-check.mjs';

/** 构造一条最小可用的审计记录。 */
function rec(over = {}) {
  return { seq: 1, event: 'x', session_id: 's1', ...over };
}

const RESTRICT = rec({ seq: 1, event: 'restrict', reason: 'initial', deny_tools: ['write'] });
const INTENT = rec({ seq: 2, event: 'intent', decision: 'route', intent_tags: ['coding'], intent_engine: 'rule', capability_set: ['coding'], allowed_tools: ['read', 'write'] });
const TOOL_CALL = rec({ seq: 3, event: 'tool_call', decision: 'allow', tool: 'read' });

test('live-check 判定①：有 restrict 才认为插件已加载', () => {
  const ok = evaluateRecords([RESTRICT, INTENT, TOOL_CALL]);
  assert.equal(ok.checks[0].pass, true);
  assert.match(ok.checks[0].evidence, /1 条 restrict/);

  const missing = evaluateRecords([INTENT, TOOL_CALL]);
  assert.equal(missing.checks[0].pass, false);
  assert.match(missing.checks[0].evidence, /没有 restrict 记录/);
});

test('live-check 判定②：intent/route 且 intent_tags 是数组', () => {
  const ok = evaluateRecords([RESTRICT, INTENT, TOOL_CALL]);
  assert.equal(ok.checks[1].pass, true);

  // 缺 intent/route
  assert.equal(evaluateRecords([RESTRICT, TOOL_CALL]).checks[1].pass, false);

  // 有 intent 但 decision 不是 route
  const wrongDecision = evaluateRecords([RESTRICT, rec({ event: 'intent', decision: 'fail-closed', intent_tags: [] }), TOOL_CALL]);
  assert.equal(wrongDecision.checks[1].pass, false);

  // intent_tags 不是数组（结构异常）
  const badTags = evaluateRecords([RESTRICT, rec({ event: 'intent', decision: 'route', intent_tags: null }), TOOL_CALL]);
  assert.equal(badTags.checks[1].pass, false);
});

test('live-check 判定③：有 tool_call 才认为 pre-execute 被调用', () => {
  const ok = evaluateRecords([RESTRICT, INTENT, TOOL_CALL]);
  assert.equal(ok.checks[2].pass, true);

  assert.equal(evaluateRecords([RESTRICT, INTENT]).checks[2].pass, false);

  // deny 也算（说明钩子被调用过）
  const denied = evaluateRecords([RESTRICT, INTENT, rec({ event: 'tool_call', decision: 'deny' })]);
  assert.equal(denied.checks[2].pass, true);
  assert.match(denied.checks[2].evidence, /deny/);
});

test('live-check：三条全过才算 allPass', () => {
  assert.equal(evaluateRecords([RESTRICT, INTENT, TOOL_CALL]).allPass, true);
  assert.equal(evaluateRecords([RESTRICT, INTENT]).allPass, false);
  assert.equal(evaluateRecords([RESTRICT, TOOL_CALL]).allPass, false);
  assert.equal(evaluateRecords([INTENT, TOOL_CALL]).allPass, false);
  assert.equal(evaluateRecords([RESTRICT]).allPass, false);
  assert.equal(evaluateRecords([]).allPass, false);
});

test('live-check：审计泄漏参数类键名时 allPass 必须为 false', () => {
  const leaked = evaluateRecords([RESTRICT, INTENT, TOOL_CALL, rec({ event: 'tool_call', args: { secret: 1 } })]);
  assert.equal(leaked.allPass, false, '即使三条判定全过，泄漏也必须判失败');
  assert.deepEqual(leaked.leakedKeys, ['args']);
  assert.equal(leaked.checks.every((c) => c.pass), true, '前置条件：三条判定本身是通过的');
});

test('live-check：seq 不单调时 allPass 必须为 false（R1 回归防护）', () => {
  const outOfOrder = evaluateRecords([
    rec({ seq: 5, event: 'restrict' }),
    rec({ seq: 2, event: 'intent', decision: 'route', intent_tags: ['coding'] }),
    rec({ seq: 9, event: 'tool_call' }),
  ]);
  assert.equal(outOfOrder.seqMonotonic, false);
  assert.equal(outOfOrder.allPass, false);

  const inOrder = evaluateRecords([
    rec({ seq: 2, event: 'restrict' }),
    rec({ seq: 5, event: 'intent', decision: 'route', intent_tags: ['coding'] }),
    rec({ seq: 9, event: 'tool_call' }),
  ]);
  assert.equal(inOrder.seqMonotonic, true);
  assert.equal(inOrder.allPass, true);
});

test('live-check：route 取最后一条 intent/route（最新一轮）', () => {
  const first = rec({ seq: 2, event: 'intent', decision: 'route', intent_tags: ['coding'] });
  const second = rec({ seq: 6, event: 'intent', decision: 'route', intent_tags: ['multi_agent'] });
  const result = evaluateRecords([RESTRICT, first, TOOL_CALL, second]);
  assert.deepEqual(result.route.intent_tags, ['multi_agent']);
});

test('live-check：空输入与非法输入不抛异常', () => {
  for (const input of [[], null, undefined, 'not-array', [null, undefined, 1, 'x']]) {
    const result = evaluateRecords(input);
    assert.equal(result.allPass, false);
    assert.equal(result.checks.length, 3);
    assert.equal(result.route, null);
  }
});
