import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import { dryRun } from '../lib/ops.js';
import { parseIntentDetailed } from '../lib/intent.js';
import { escapeHatch, evaluateTool, allowedTools } from '../lib/policy.js';
import { createRegistry } from '../lib/registry.js';
import { normalizeConfig, validateConfig, effectiveForIntent } from '../lib/config.js';
import { checkToolParameters } from '../lib/paramguard.js';

// ---------------------------------------------------------------- 逃生口按分组匹配

test('逃生口：分组名 heavy 必须匹配隐式 heavy 分组成员（registry 元数据无 extraGroups）', () => {
  const registry = createRegistry();
  assert.deepEqual(escapeHatch('强制启用 heavy').targets, ['heavy']);
  for (const tool of ['agent_teams', 'subagent', 'run_code']) {
    const meta = registry.metadataFor(tool);
    assert.ok(registry.groupsOf(meta).includes('heavy'), `前置条件：${tool} 应属于隐式 heavy 分组`);
    const decision = evaluateTool(tool, ['simple_qa'], '强制启用 heavy', { registry });
    assert.equal(decision.allowed, true, `逃生口按 heavy 分组应放行 ${tool}，实际 ${decision.rule}`);
    assert.equal(decision.rule, 'escape');
  }
  const tools = allowedTools(['simple_qa'], '强制启用 heavy', {
    registry,
    available: ['read', 'subagent', 'agent_teams', 'run_code'],
  });
  for (const tool of ['agent_teams', 'subagent', 'run_code']) {
    assert.ok(tools.includes(tool), `allowedTools 应包含 ${tool}`);
  }
});

test('逃生口：普通分组与插件的既有匹配不回归', () => {
  const registry = createRegistry();
  assert.equal(evaluateTool('pwsh', ['simple_qa'], '强制启用 shell', { registry }).rule, 'escape');
  assert.equal(evaluateTool('write', ['simple_qa'], '强制启用 dsh-tool-fs', { registry }).rule, 'escape');
  // 未提及 heavy 时不得意外放行
  assert.notEqual(evaluateTool('pwsh', ['simple_qa'], '强制启用 read', { registry }).rule, 'escape');
});

// ---------------------------------------------------------------- ② strictest 场景政策的单数字段别名

test('② strictest：场景 policy 的单数别名 denyTool/denyGroup/denyPlugin 必须参与并集', () => {
  const raw = {
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { denyTool: ['write'], denyGroup: ['shell'], denyPlugin: ['dsh-tool-fs'] } },
      multi_agent: { policy: { denyTools: ['agent_teams'], denyGroups: ['heavy'], denyPlugins: ['other-plugin'] } },
    },
  };
  assert.equal(validateConfig(raw).ok, true, '前置条件：配置本身合法');
  const effective = effectiveForIntent(normalizeConfig(raw), ['coding', 'multi_agent']);
  assert.deepEqual([...effective.policy.denyTools].sort(), ['agent_teams', 'write']);
  assert.deepEqual([...effective.policy.denyGroups].sort(), ['heavy', 'shell']);
  assert.deepEqual([...effective.policy.denyPlugins].sort(), ['dsh-tool-fs', 'other-plugin']);
});

test('② strictest：单数别名 allowTool 的列必须参与交集（取更严格档）', () => {
  const raw = {
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { allowTool: ['read'] } },
      multi_agent: { policy: { allowTools: ['web_search'] } },
    },
  };
  assert.equal(validateConfig(raw).ok, true);
  const effective = effectiveForIntent(normalizeConfig(raw), ['coding', 'multi_agent']);
  assert.deepEqual(effective.policy.allowTools, [], '两个场景各只允许不同工具 → 交集为空（fail-closed）');
});

test('② strictest：放宽维度 allowGroups/allowPlugins 也取交集', () => {
  const raw = {
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { allowGroups: ['read', 'code-mode'], allowPlugins: ['dsh-tool-fs'] } },
      multi_agent: { policy: { allowGroup: ['code-mode'], allowPlugin: ['dsh-tool-fs', 'dsh-tool-pwsh'] } },
    },
  };
  assert.equal(validateConfig(raw).ok, true);
  const effective = effectiveForIntent(normalizeConfig(raw), ['coding', 'multi_agent']);
  assert.deepEqual(effective.policy.allowGroups, ['code-mode']);
  assert.deepEqual(effective.policy.allowPlugins, ['dsh-tool-fs']);
});

test('② strictest：defaultAction/unknownTools/escapeHatch 冲突时取更严格档', () => {
  const raw = {
    policy: { defaultAction: 'allow', unknownTools: 'allow', escapeHatch: true },
    scenarioConflict: 'strictest',
    scenarios: {
      coding: { policy: { defaultAction: 'deny', unknownTools: 'deny', escapeHatch: false } },
      multi_agent: { policy: { denyTools: ['agent_teams'] } },
    },
  };
  assert.equal(validateConfig(raw).ok, true);
  const effective = effectiveForIntent(normalizeConfig(raw), ['coding', 'multi_agent']);
  assert.equal(effective.policy.defaultAction, 'deny');
  assert.equal(effective.policy.unknownTools, 'deny');
  assert.equal(effective.policy.escapeHatch, false);
});

// ---------------------------------------------------------------- ⑫ dryRun 跟进轮语义与真实路径一致

test('⑫ dryRun 跟进轮：本轮显式否定必须生效，场景选择不得仍沿用被否定的标签', () => {
  const config = {
    llmFallback: false,
    scenarios: {
      coding: { budget: { maxCalls: 50, maxTokens: 50000 }, approvalMode: 'ask' },
      multi_agent: { budget: { maxCalls: 5, maxTokens: 5000 }, approvalMode: 'deny' },
    },
  };
  const previousIntentTags = ['coding', 'multi_agent'];
  const previousCapabilitySet = ['coding', 'multi_agent'];
  const result = dryRun(config, '继续，但不要用多个 Agent 了', { previousIntentTags, capabilitySet: previousCapabilitySet });
  assert.equal(result.intentEngine, 'follow_up');
  assert.ok(!result.intentTags.includes('multi_agent'), `跟进否定应移除 multi_agent，实际 ${JSON.stringify(result.intentTags)}`);
  assert.ok(result.intentTags.includes('coding'), '未被否定的上一轮标签应保留');
  assert.equal(result.scenario, 'coding', '场景选择必须基于否定后的标签');
  assert.equal(result.budget.maxCalls, 50, '不得使用被否定标签 multi_agent 的场景预算');
  assert.equal(result.approvalMode, 'ask', '不得使用被否定标签的场景审批模式');
});

test('⑫ dryRun 跟进轮：本轮新增的明确标签必须并入', () => {
  const result = dryRun({ llmFallback: false }, '继续，顺便联网搜索最新消息', {
    previousIntentTags: ['coding'],
    capabilitySet: ['coding'],
  });
  assert.equal(result.intentEngine, 'follow_up');
  assert.ok(result.intentTags.includes('coding'), '上一轮 coding 应保留');
  assert.ok(result.intentTags.includes('web_search'), `本轮新增 web_search 应并入，实际 ${JSON.stringify(result.intentTags)}`);
  assert.equal(result.decisions.find((d) => d.tool === 'web_search')?.action, 'allow');
});

// ---------------------------------------------------------------- ⑨ 意图解析接线：真实路径不因别名信号被误判为“条件已满足”

function makeWiringHarness() {
  const handlers = new Map();
  const tools = ['read', 'write', 'pwsh', 'web_search', 'subagent', 'agent_teams', 'run_code', 'schedule_edit', 'ask_user_question', 'glob', 'grep'];
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get() { return undefined; },
    tools: {
      guard() { return () => {}; },
      getAll() { return tools; },
      names() { return { known: new Set(tools), restrictable: new Set(tools) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    effect(fn) { return fn(); },
  };
  const agent = {
    id: 'round4-agent',
    status: 'idle',
    session: { id: 'round4-agent', header: { origin: 'primary' } },
    ctx: {
      tools: {
        getAll() { return tools; },
        names() { return { known: new Set(tools), restrictable: new Set(tools) }; },
        restrict() { return () => {}; },
      },
      effect(fn) { return fn(); },
    },
    inject() {},
  };
  const emit = (event, payload) => {
    for (const h of [...(handlers.get(event) ?? [])]) h(payload);
  };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  const msg = (text, id) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
  return { ctx, agent, emit, waterfall, msg };
}

test('① 接线：其他分句里的礼貌假设「如果方便」不得取消真实条件（两轮也不能累积升级）', async () => {
  const { ctx, agent, emit, waterfall, msg } = makeWiringHarness();
  apply(ctx, { llmFallback: false, audit: false });
  emit('agent/created', { agent });
  const text = '如果方便的话请看一下这个；如果已经确认，查看子 agent 的状态报告';
  for (const turn of [1, 2]) {
    const m = msg(text, `h${turn}`);
    emit('agent/inbox/inserted', { agent, message: m });
    await waterfall('agent/pre-step', { agent, messages: [m], turn, step: 1 }, () => ({ kind: 'enter', messages: [] }));
  }
  const parsed = parseIntentDetailed(text);
  assert.ok(!parsed.tags.includes('multi_agent'), '条件未满足不得产生 multi_agent 标签');
  assert.ok(parsed.conditions.some((c) => c.tag === 'multi_agent' && c.satisfied !== true));
});

test('① 礼貌假设：没有逗号分隔时也不得误伤正常请求', () => {
  for (const text of ['如果方便的话帮我修复这个 bug', '如果可以帮我改代码', '如果你愿意帮我修复这个 bug']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(parsed.tags.includes('coding'), `「${text}」应保留 coding，实际 ${JSON.stringify(parsed.tags)}`);
    assert.deepEqual(parsed.conditions, [], `「${text}」不应产生未满足条件`);
  }
});

test('① 真实的「如果你已经确认…」仍是未满足条件，不得被 HEDGE 当成礼貌假设', () => {
  for (const text of [
    '如果你已经确认，查看子 agent 的状态报告',
    '如果测试已经失败，检查工作流日志',
  ]) {
    const parsed = parseIntentDetailed(text);
    const risky = ['multi_agent', 'automation'].filter((tag) => parsed.matched.includes(tag));
    assert.ok(risky.length > 0, '前置条件：应命中高风险规则');
    for (const tag of risky) {
      assert.ok(!parsed.tags.includes(tag), `「${text}」不得授予 ${tag}`);
      assert.ok(parsed.conditions.some((c) => c.tag === tag), `「${text}」应记录 ${tag} 条件未满足`);
    }
  }
});

// ---------------------------------------------------------------- ⑧ 参数级校验：双重编码的反斜杠

test('⑧ 路径穿越：双重/多层百分号编码的反斜杠不得绕过', () => {
  for (const path of ['..%255cetc', '..%255cwindows%255csystem32', '%252e%252e%255cetc', '..%25255cetc', '%25252e%25252e%25252fetc']) {
    const result = checkToolParameters('read', { path }, {});
    assert.equal(result.ok, false, `应拒绝 ${path}`);
    assert.equal(result.rule, 'path-traversal', path);
  }
  assert.equal(checkToolParameters('read', { path: 'src/index.js' }, {}).ok, true, '正常路径不得误杀');
});
