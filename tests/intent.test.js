import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIntent,
  parseIntentDetailed,
  isFollowUp,
  isUserMessage,
  messageText,
  normalizeTags,
  parseLlmTags,
  classifyIntentWithLlm,
  INTENT_RULES,
  RULE_HEALTH_META,
  validateIntentRules,
} from '../lib/intent.js';
import { escapeHatch } from '../lib/policy.js';

test('简单问答与通用任务兜底', () => {
  assert.deepEqual(parseIntent('你好，今天天气怎么样？'), ['simple_qa']);
  assert.deepEqual(parseIntent(''), ['simple_qa']);
  const long = '请帮我整理一下这段材料里的要点。'.repeat(20);
  assert.deepEqual(parseIntent(long), ['general_task']);
});

test('明确的多 Agent 与并行请求命中对应标签', () => {
  const tags = parseIntent('帮我并行开多个 agent 团队分析这个项目');
  assert.ok(tags.includes('multi_agent'));
  assert.ok(tags.includes('parallel'));
  assert.ok(!tags.includes('simple_qa'));
  assert.ok(parseIntent('fork several agents to work in parallel').includes('multi_agent'));
});

test('具体标签会移除泛化标签', () => {
  const tags = parseIntent('修复这个项目的 bug 并运行测试');
  assert.ok(tags.includes('coding'));
  assert.ok(!tags.includes('simple_qa'));
  assert.ok(!tags.includes('general_task'));
  assert.deepEqual(normalizeTags(['simple_qa', 'coding']), ['coding']);
  assert.deepEqual(normalizeTags(['coding', 'coding']), ['coding']);
});

test('文件操作意图覆盖落盘/存档等表达', () => {
  for (const text of ['将计划落盘', '把结果保存到 docs/roadmap.md', '把计划存档']) {
    assert.ok(parseIntent(text).includes('file_ops'), text);
  }
});

test('roadmap/路线图等执行计划表述命中 coding', () => {
  for (const text of ['继续按roadmap 计划执行', '按路线图执行计划', '执行计划']) {
    assert.ok(parseIntent(text).includes('coding'), text);
  }
});

test('follow-up 识别', () => {
  assert.equal(isFollowUp('继续'), true);
  assert.equal(isFollowUp('按开发文档执行'), true);
  assert.equal(isFollowUp('continue'), true);
  const reminder = '<system-reminder>foo</system-reminder>继续';
  assert.equal(isFollowUp(reminder), true);
  assert.equal(isFollowUp('这是一个全新的长任务：修复登录接口并补充单元测试'), false);
});

test('批2：LLM 流异常时仍保留 token 估算计费', async () => {
  const llm = {
    async *stream() {
      throw new Error('llm down');
    },
  };
  const result = await classifyIntentWithLlm('请仔细分析这个很长的需求并给出建议，确保不遗漏任何细节。', {
    llm,
    provider: 'p',
    model: 'm',
    maxTokens: 100,
  });
  assert.ok(result.error);
  assert.ok(result.usageTokens > 0, 'LLM 异常路径也必须估算已发生 token');
  assert.deepEqual(result.tags, []);
});

test('消息过滤与 system-reminder 剥离', () => {
  const reminder = '<system-reminder>技能列表</system-reminder>你好';
  const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: reminder }] };
  assert.equal(isUserMessage(user), true);
  assert.equal(messageText(user), '你好');
  assert.equal(isUserMessage({ role: 'user', source: { kind: 'plugin' }, content: 'x' }), false);
  assert.equal(isUserMessage({ role: 'user', source: { kind: 'tools-access', form: 'notice' }, content: 'x' }), false);
  assert.equal(isUserMessage({ role: 'assistant', content: 'x' }), false);
  assert.equal(isUserMessage({ role: 'user', source: { kind: 'user' }, content: '<system-reminder>only</system-reminder>' }), false);
});

test('解析 LLM 返回的标签（容忍代码块与对象包裹）', () => {
  assert.deepEqual(parseLlmTags('["coding","web_search"]'), ['coding', 'web_search']);
  assert.deepEqual(parseLlmTags('```json\n{"tags":["multi_agent","parallel"]}\n```'), ['multi_agent', 'parallel']);
  assert.deepEqual(parseLlmTags('not json'), []);
  assert.deepEqual(parseLlmTags('["unknown_tag","coding"]'), ['coding']);
});

test('LLM 兜底流式读取并拆分 usage', async () => {
  const llm = {
    async *stream(options) {
      assert.equal(options.provider, 'p');
      assert.equal(options.model, 'm');
      yield { type: 'text-delta', index: 0, text: '["web_search"' };
      yield { type: 'text-delta', index: 0, text: ',"research"]' };
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } };
      yield { type: 'finish', reason: 'stop' };
    },
  };
  const result = await classifyIntentWithLlm('帮我联网查一下最新版本的资料并做研究对比分析', { llm, provider: 'p', model: 'm' });
  assert.deepEqual(result.tags, ['web_search', 'research']);
  assert.equal(result.usageTokens, 15);
  assert.equal(result.error, null);
});

test('LLM 兜底失败时静默返回空标签', async () => {
  const llm = {
    async *stream() {
      throw new Error('network down');
    },
  };
  const result = await classifyIntentWithLlm('一个比较长的通用请求，需要模型帮助分类，但是网络不可用。'.repeat(2), { llm, provider: 'p', model: 'm' });
  assert.deepEqual(result.tags, []);
  assert.match(String(result.error), /network down|LLM|分类|超时/);
});

test('规则健康度护栏表驱动：18 条规则正反例全部覆盖', () => {
  assert.equal(INTENT_RULES.length, 18);
  assert.equal(Object.keys(RULE_HEALTH_META).length, 18);
  const guarded = new Map();
  for (const rule of INTENT_RULES) {
    const meta = RULE_HEALTH_META[rule.tag];
    assert.ok(meta, `规则 ${rule.tag} 缺少 RULE_HEALTH_META（新增规则必须带正反例）`);
    assert.equal(rule.priority, meta.priority, `规则 ${rule.tag} priority 应与元数据一致`);
    assert.deepEqual(rule.examples, { positive: [...meta.positive], negative: [...meta.negative] });
    for (const positive of meta.positive) {
      assert.ok(parseIntent(positive).includes(rule.tag), `正例未命中规则 ${rule.tag}: ${positive}`);
    }
    for (const negative of meta.negative) {
      assert.ok(!parseIntent(negative).includes(rule.tag), `反例被误命中规则 ${rule.tag}: ${negative}`);
    }
    guarded.set(rule.tag, meta);
  }
  assert.equal(guarded.size, Object.keys(RULE_HEALTH_META).length, '护栏覆盖规则数 === RULE_HEALTH_META 规则总数');
  assert.equal(validateIntentRules().ok, true, validateIntentRules().errors.join('；'));
});

test('新增规则缺少正反例或样例不匹配时校验失败', () => {
  const incomplete = {
    tag: 'coding',
    re: /代码/,
    priority: 70,
    owner: 'tools-access',
    examples: { positive: ['代码'], negative: [] },
  };
  const missingNegative = validateIntentRules([incomplete]);
  assert.equal(missingNegative.ok, false);
  assert.ok(missingNegative.errors.some((e) => e.includes('negative') || e.includes('反例')));

  const missingPositive = validateIntentRules([{ ...incomplete, examples: { negative: ['天气'] } }]);
  assert.equal(missingPositive.ok, false);
  assert.ok(missingPositive.errors.some((e) => e.includes('positive') || e.includes('正例')));

  const badExamples = {
    ...incomplete,
    examples: { positive: ['今天天气怎么样'], negative: ['代码片段'] },
  };
  const bad = validateIntentRules([badExamples]);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('正例未命中')));
  assert.ok(bad.errors.some((e) => e.includes('反例被误命中')));
});

test('多标签合并与显式 override 正反例', () => {
  const multi = parseIntent('修复 bug 并运行测试，同时联网搜索最新版本');
  assert.ok(multi.includes('coding'));
  assert.ok(multi.includes('web_search'));
  assert.ok(!multi.includes('simple_qa'));
  assert.ok(!parseIntent('今天天气怎么样').includes('coding'));

  const overridePositive = escapeHatch('强制启用 agent_teams');
  assert.equal(overridePositive.active, true);
  const overrideNegative = escapeHatch('读取本地配置文件');
  assert.equal(overrideNegative.active, false);
});
