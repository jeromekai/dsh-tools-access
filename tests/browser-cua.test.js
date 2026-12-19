import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import { parseIntentDetailed, effectiveIntentTags, isReferentialFollowUp } from '../lib/intent.js';
import { createRegistry } from '../lib/registry.js';
import { allowedTools } from '../lib/policy.js';

const REPORT_MESSAGE = '请继续用 Chrome 操作 npm 设置，为 @kaijerome/dsh-tools-access 插件创建发布令牌并执行 npm publish';
const HANDOFF_MESSAGE = '你来操作这2步，我只给需要的';
const TOOLS = ['read', 'glob', 'grep', 'pwsh', 'write', 'edit', 'apply_patch', 'web_search', 'agent_teams', 'run_code', 'cua', 'cua_run_code', 'ask_user_question'];

function userMsg(text, id = 'u1') {
  return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] };
}

function makeHarness(id = 'browser-cua-agent', toolList = TOOLS) {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  let commandSpec = null;
  const tools = [...toolList];
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get(name) {
      if (name === 'commands') {
        return { register(spec) { commandSpec = spec; return () => { commandSpec = null; }; } };
      }
      return undefined;
    },
    tools: {
      guard(fn) { guards.push(fn); return () => { const i = guards.indexOf(fn); if (i >= 0) guards.splice(i, 1); }; },
      getAll() { return tools; },
      names() { return { known: new Set(tools), restrictable: new Set(tools) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    effect(fn) { const cleanup = fn(); effects.push(cleanup); return () => {}; },
  };
  const agent = {
    id,
    status: 'idle',
    session: { id, header: { origin: 'primary' } },
    ctx: {
      tools: {
        getAll() { return tools; },
        names() { return { known: new Set(tools), restrictable: new Set(tools) }; },
        restrict() { return () => {}; },
      },
      effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') return cleanup; return () => {}; },
    },
    inject() {},
  };
  const emit = (event, payload) => { for (const h of [...(handlers.get(event) ?? [])]) h(payload); };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  const unload = () => { for (const cleanup of [...effects].reverse()) { if (typeof cleanup === 'function') cleanup(); } };
  return { ctx, agent, emit, waterfall, unload, get commandSpec() { return commandSpec; } };
}

const ENTER = () => ({ kind: 'enter', messages: [] });

async function runTurn(harness, text, turn) {
  const message = userMsg(text, `u${turn}`);
  harness.emit('agent/inbox/inserted', { agent: harness.agent, message });
  return harness.waterfall('agent/pre-step', { agent: harness.agent, messages: [message], turn, step: 1 }, ENTER);
}

async function preExecute(harness, name, callId) {
  return harness.waterfall('tools/pre-execute', { name, agent: harness.agent, callId, args: {} }, () => ({ kind: 'allow' }));
}

function snapshotOf(harness) {
  const res = harness.commandSpec.handler({ agent: harness.agent, rawInput: 'status' });
  assert.equal(res.kind, 'success');
  return JSON.parse(res.text);
}

test('意图：Chrome/浏览器操作消息必须命中 browser 且不是泛化 simple_qa', () => {
  for (const text of [
    REPORT_MESSAGE,
    '用浏览器打开 npm 设置页面并创建令牌',
    '操作 Chrome 浏览器发布 npm 包',
    '用 Chrome 操作 npm 设置',
    'open the browser and fill the npm form with Chrome',
  ]) {
    const parsed = parseIntentDetailed(text);
    assert.ok(parsed.tags.includes('browser'), `「${text}」应命中 browser，实际 ${JSON.stringify(parsed.tags)}`);
    assert.ok(effectiveIntentTags(parsed).includes('browser'), `「${text}」的 browser 必须生效`);
    assert.ok(!parsed.tags.includes('simple_qa'));
  }
  for (const text of ['今天天气怎么样', '聊聊 Chrome 缓存原理', '浏览器缓存原理是什么']) {
    const parsed = parseIntentDetailed(text);
    assert.ok(!parsed.tags.includes('browser'), `「${text}」只是询问，不应放开桌面浏览器控制`);
  }
});

test('①/⑥ 指代跟进：你来操作这2步 必须识别为承接上文', () => {
  assert.equal(isReferentialFollowUp(HANDOFF_MESSAGE), true);
  assert.equal(isReferentialFollowUp('接下来你来执行'), true);
  assert.equal(isReferentialFollowUp('这是一个全新的长任务：修复登录接口并补充单元测试'), false);
});

test('⑧ 注册表：CUA 工具不在 unknownTools 默认拒绝面里，但 simple_qa 仍不放行', () => {
  const registry = createRegistry();
  assert.equal(registry.names().length, 110, '标准工具面包含内置工具、上下文压缩、记忆及已登记扩展');
  for (const name of ['cua', 'cua_run_code']) {
    const meta = registry.metadataFor(name);
    assert.equal(meta.registered, true, `${name} 应被 cua* 通配登记`);
    assert.equal(meta.group, 'desktop');
    assert.equal(meta.plugin, '@deepseek-ai/dsh-cua');
    assert.ok(meta.requiresIntent.includes('browser'));
    assert.ok(meta.requiresIntent.includes('coding'));
    assert.ok(meta.requiresIntent.includes('dsh'));
  }
  const available = ['read', 'cua', 'cua_run_code'];
  const browser = allowedTools(['browser'], '', { registry, available });
  assert.ok(browser.includes('cua') && browser.includes('cua_run_code'), 'browser 意图应放行 CUA');
  const simple = allowedTools(['simple_qa'], '', { registry, available });
  assert.ok(!simple.includes('cua') && !simple.includes('cua_run_code'), 'simple_qa 不得放行 CUA');
});

test('集成：发布 npm 的 Chrome 操作消息放行 cua_run_code，且下一句「你来操作这2步」继续放行', async () => {
  const harness = makeHarness('cua-publish-agent');
  apply(harness.ctx, { llmFallback: false, audit: false });
  harness.emit('agent/created', { agent: harness.agent });

  await runTurn(harness, REPORT_MESSAGE, 1);
  let snap = snapshotOf(harness);
  for (const tag of ['browser', 'coding', 'dsh']) {
    assert.ok(snap.intentTags.includes(tag), `首轮应命中 ${tag}，实际 ${JSON.stringify(snap.intentTags)}`);
    assert.ok(snap.capabilitySet.includes(tag), `首轮应授予 ${tag}`);
  }
  assert.ok(snap.allowedTools.includes('cua_run_code'));
  let decision = await preExecute(harness, 'cua_run_code', 'cua-1');
  assert.notEqual(decision.kind, 'deny', '浏览器任务不得以 TOOL_NOT_ALLOWED 拒掉 cua_run_code');

  await runTurn(harness, HANDOFF_MESSAGE, 2);
  snap = snapshotOf(harness);
  assert.ok(snap.intentTags.includes('browser'), `承接消息应继承 browser，实际 ${JSON.stringify(snap.intentTags)}`);
  assert.ok(snap.intentTags.includes('coding'));
  decision = await preExecute(harness, 'cua_run_code', 'cua-2');
  assert.notEqual(decision.kind, 'deny', '「你来操作这2步」不得因被判 simple_qa 又挡住 CUA');
  assert.equal((await preExecute(harness, 'cua', 'cua-raw-1')).kind, 'allow', 'raw 模式 cua 同样放行');
  harness.unload();
});

test('重载：插件卸载重应用后，同会话的正在进行轮不得被 DSH 提醒重置成 simple_qa', async () => {
  const first = makeHarness('cua-reload-agent');
  apply(first.ctx, { llmFallback: false, audit: false });
  first.emit('agent/created', { agent: first.agent });
  await runTurn(first, REPORT_MESSAGE, 1);
  const before = snapshotOf(first);
  assert.ok(before.allowedTools.includes('cua_run_code'));

  // 模拟宿主重载：旧插件清理 → 新插件 apply → agent/created → 只有 DSH 注入的非用户提醒到达 pre-step
  first.unload();
  const second = makeHarness('cua-reload-agent');
  apply(second.ctx, { llmFallback: false, audit: false });
  second.emit('agent/created', { agent: first.agent });
  const reminder = { id: 'rem-1', role: 'user', source: { kind: 'plugin', form: 'notice' }, content: [{ type: 'text', text: '<system-reminder>插件已重载，请继续</system-reminder>' }] };
  await second.waterfall('agent/pre-step', { agent: first.agent, messages: [reminder], turn: 1, step: 1 }, ENTER);

  const after = snapshotOf(second);
  assert.ok(after.capabilitySet.includes('browser'), `重载后应保留 browser，实际 ${JSON.stringify(after.capabilitySet)}`);
  assert.ok(after.capabilitySet.includes('coding'));
  assert.ok(after.allowedTools.includes('cua_run_code'), '重载后 cua_run_code 仍应在允许列表');
  assert.ok(after.allowedTools.includes('pwsh'), '重载后 pwsh 不应退回 simple_qa 的 4 个基础工具');
  const decision = await preExecute(second, 'cua_run_code', 'cua-after-reload');
  assert.notEqual(decision.kind, 'deny', '重载后紧接的 CUA 调用不得被拦截');
  second.unload();
});

test('重载边界：全新会话仍按入口默认 simple_qa，不放行 CUA', async () => {
  const harness = makeHarness('fresh-simple-qa-agent');
  apply(harness.ctx, { llmFallback: false, audit: false });
  harness.emit('agent/created', { agent: harness.agent });
  await runTurn(harness, '你好', 1);
  const snap = snapshotOf(harness);
  assert.deepEqual(snap.capabilitySet, ['simple_qa']);
  assert.equal((await preExecute(harness, 'cua_run_code', 'cua-fresh')).kind, 'deny');
  harness.unload();
});

test('CUA program：宿主只提供 cua_run_code 时，内层 cua 也必须进入门禁白名单', async () => {
  const programOnly = TOOLS.filter((name) => name !== 'cua');
  const harness = makeHarness('cua-program-agent', programOnly);
  apply(harness.ctx, { llmFallback: false, audit: false });
  harness.emit('agent/created', { agent: harness.agent });
  await runTurn(harness, REPORT_MESSAGE, 1);
  const snap = snapshotOf(harness);
  assert.ok(snap.allowedTools.includes('cua_run_code'));
  assert.ok(snap.allowedTools.includes('cua'), '内层 raw cua 必须随 cua_run_code 一起进入白名单');
  const decision = await preExecute(harness, 'cua', 'cua-inner-1');
  assert.notEqual(decision.kind, 'deny', 'cua_run_code 程序内调用 tools.cua 不得被 TOOL_NOT_ALLOWED 拦截');
  harness.unload();
});
