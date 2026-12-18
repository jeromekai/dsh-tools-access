import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntentDetailed, effectiveIntentTags, isContextFollowUp, isReferentialFollowUp } from '../lib/intent.js';

test('① 否定：别人/别的 不是否定词，不得误伤 coding', () => {
  for (const text of ['别人写的代码有 bug，帮我看看', '别的项目也有 bug', '别处的日志也报错']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!parsed.negated.includes('coding'), `${text} 不应把 coding 判成被否定`);
    assert.ok(parsed.tags.includes('coding'), `${text} 应保留 coding`);
  }
  // 真正的否定仍要生效
  for (const text of ['别动代码，只解释', '不要修改代码', '请勿改动这个文件']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!effectiveIntentTags(parsed).includes('coding'), `${text} 应拒绝 coding`);
  }
});

test('① 否定：叙述性「没有…」不是否定指令，不得把正常编码请求压回 simple_qa', () => {
  // 「没有 + 感知/存在动词」是叙述现状，不是"不要做"；靠前瞻枚举感知动词永远列不全，
  // 因此否定词表只保留「没有必要/没有需要」这类固定搭配。
  for (const text of ['没有问题就修复这个 bug', '没有报错，帮我改代码', '没有任何异常，继续改代码', '没有看到报错，帮我改代码', '没有遇到异常，继续改代码']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!parsed.negated.includes('coding'), `${text} 不应把 coding 判成被否定`);
    assert.ok(parsed.tags.includes('coding'), `${text} 应保留 coding`);
  }
  // 「没有必要/没有需要」仍是真否定
  for (const text of ['没有必要运行 shell 命令', '没有需要执行的命令']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!effectiveIntentTags(parsed).includes('shell'), `${text} 应拒绝 shell`);
  }
});

test('① 否定：已记录的局限——后置否定（「代码不要改」）不被识别', () => {
  // 否定词只在关键词**之前**生效；后置否定（宾语在前、否定在后）需要识别动词，
  // 正则做不到，且放宽会把「修复 bug 不要遗漏细节」误判成否定（常见表达，误判后编码能力直接丢失）。
  // 这里把局限固化成断言，避免后续误以为已支持；真正修复需要词性/句法分析。
  const parsed = parseIntentDetailed('这段代码不要改，只解释');
  assert.equal(parsed.negated.includes('coding'), false, '当前不识别后置否定（已知局限）');
  assert.ok(parsed.tags.includes('coding'));
});

test('① 条件：假设从句跨分句生效，且假设内的「已…」不算条件已满足', () => {
  const cases = [
    '如果测试失败再运行 shell 命令',
    '如果文档已经完成，运行 shell 命令',
    '如果测试已经通过就运行 shell 命令',
    '如果测试还没通过，运行 shell 命令',
    '如果服务已经重启，运行 shell 命令',
  ];
  for (const text of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(
      parsed.conditions.some((c) => c.tag === 'shell' && c.satisfied !== true),
      `${text} 的条件应判为未满足`,
    );
    assert.ok(!effectiveIntentTags(parsed).includes('shell'), `${text} 不得授予 shell`);
  }
});

test('① 条件：礼貌性假设不构成执行条件', () => {
  for (const text of ['如果方便的话，帮我修复这个 bug', '如果可以，帮我改代码']) {
    const parsed = parseIntentDetailed(text);
    assert.deepEqual(parsed.conditions, [], `${text} 不应产生条件`);
    assert.ok(parsed.tags.includes('coding'), `${text} 应保留 coding`);
  }
});

test('⑥ 指代识别只认指代词，别人/别的 不算指代', () => {
  assert.equal(isReferentialFollowUp('别人写的代码'), false);
  assert.equal(isReferentialFollowUp('别的项目'), false);
  assert.equal(isReferentialFollowUp('那个多 Agent 方案也做一下'), true);
  assert.equal(isReferentialFollowUp('把刚才的工具结果整理一下'), true);
  assert.equal(isContextFollowUp('别人写的代码有 bug'), false);
});

test('④ 低置信度：effectiveIntentTags 不授予 general_task，回退 simple_qa', () => {
  const long = '请帮我整理一下这段材料里的要点。'.repeat(20);
  const parsed = parseIntentDetailed(long);
  assert.equal(parsed.confidence, 'low');
  assert.ok(parsed.tags.includes('general_task'), '解析结果本身保留 general_task 供审计');
  assert.deepEqual(effectiveIntentTags(parsed), ['simple_qa'], '生效标签必须 fail-closed 回退');
});

test('④ 低置信度：高置信度标签不受影响', () => {
  const parsed = parseIntentDetailed('修复这个项目的 bug 并运行测试');
  assert.equal(parsed.confidence, 'high');
  assert.deepEqual(effectiveIntentTags(parsed), parsed.tags);
});
