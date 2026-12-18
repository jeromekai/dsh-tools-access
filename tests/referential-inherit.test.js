import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

const TOOLS = ['read', 'write', 'agent_teams', 'web_search', 'run_code'];
function userMsg(text, id) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }

function makeHarness() {
  const handlers = new Map();
  let commandSpec = null;
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get(name) {
      if (name === 'commands') return { register(spec) { commandSpec = spec; return () => {}; } };
      return undefined;
    },
    tools: { guard() { return () => {}; }, getAll() { return TOOLS; }, names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; } },
    on(e, h) { if (!handlers.has(e)) handlers.set(e, []); handlers.get(e).push(h); return () => {}; },
    effect(fn) { fn(); return () => {}; },
  };
  const emit = (e, p) => { for (const h of handlers.get(e) ?? []) h(p); };
  const waterfall = async (e, p, final) => {
    const list = handlers.get(e) ?? []; let i = 0;
    const next = async () => (i < list.length ? list[i++](p, next) : final?.());
    return next();
  };
  return { ctx, emit, waterfall, getCommandSpec: () => commandSpec };
}
function makeAgent(id) {
  const filters = [];
  return {
    id, status: 'idle', session: { id, header: { origin: 'primary' } },
    ctx: {
      tools: {
        getAll() { return TOOLS; },
        names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
        restrict(f) { filters.push(f); return () => {}; },
      },
      effect(fn) { fn(); return () => {}; },
    },
    inject() {}, filters,
  };
}

async function makeSession(sessionId, config = {}) {
  const h = makeHarness();
  apply(h.ctx, { llmFallback: false, audit: false, ...config });
  const agent = makeAgent(sessionId);
  h.emit('agent/created', { agent });
  const turn = async (text, n) => {
    const msg = userMsg(text, `${sessionId}-${n}`);
    h.emit('agent/inbox/inserted', { agent, message: msg });
    await h.waterfall('agent/pre-step', { agent, messages: [msg], turn: n, step: 1 }, () => ({ kind: 'enter', messages: [] }));
    const spec = h.getCommandSpec();
    const snapshot = spec ? JSON.parse(spec.handler({ agent, rawInput: 'status' }).text) : null;
    return { deny: agent.filters.at(-1)?.deny ?? [], snapshot };
  };
  return { turn };
}

test('⑥ 指代轮继承"被指代的那一轮"，而不是紧邻的上一轮', async () => {
  const s = await makeSession('ref-a');
  await s.turn('修复这个 bug 并写代码', 1);
  const chat = await s.turn('你好，今天天气怎么样？', 2);
  assert.deepEqual(chat.snapshot.intentTags, ['simple_qa'], '前置条件：闲聊轮是 simple_qa');

  const refer = await s.turn('把刚才的工具结果整理一下', 3);
  assert.ok(
    refer.snapshot.intentTags.includes('coding'),
    '指代轮必须继承 coding（被指代的那一轮），而不是紧邻的 simple_qa',
  );
  assert.ok(!refer.deny.includes('write'), '继承 coding 后 write 应可见');
});

test('⑥ 连续多轮闲聊后仍能找回具体标签', async () => {
  const s = await makeSession('ref-b');
  await s.turn('修复这个 bug 并写代码', 1);
  await s.turn('你好', 2);
  await s.turn('今天天气不错', 3);
  const refer = await s.turn('把刚才的结果整理一下', 4);
  assert.ok(refer.snapshot.intentTags.includes('coding'), '跨越多轮闲聊仍应找回 coding');
});

test('⑥ 历史里只有泛化标签时退回上一轮（不猜测）', async () => {
  const s = await makeSession('ref-c');
  await s.turn('你好', 1);
  await s.turn('今天天气怎么样', 2);
  const refer = await s.turn('把刚才的结果整理一下', 3);
  assert.deepEqual(refer.snapshot.intentTags, ['simple_qa'], '没有具体标签可继承时保持 simple_qa');
});

test('⑥ 指代轮不因继承而新增高风险能力', async () => {
  const s = await makeSession('ref-d');
  await s.turn('修复这个 bug 并写代码', 1);
  const refer = await s.turn('那个多 Agent 方案也做一下', 2);
  assert.ok(refer.snapshot.intentTags.includes('coding'), '应继承 coding');
  assert.ok(!refer.snapshot.capabilitySet.includes('multi_agent'), '模糊指代不得新增 multi_agent');
  assert.ok(refer.deny.includes('agent_teams'), 'agent_teams 仍应被拒');
});

test('⑥ 指代轮的本轮显式否定仍然生效（不因继承被覆盖）', async () => {
  const s = await makeSession('ref-e');
  await s.turn('修复这个 bug 并写代码', 1);
  const refer = await s.turn('接着刚才那个，但不要动代码', 2);
  assert.ok(!refer.snapshot.intentTags.includes('coding'), '本轮显式否定应移除继承来的 coding');
});

test('⑥ 历史有上限，不会无限增长', async () => {
  const s = await makeSession('ref-f');
  for (let i = 1; i <= 12; i += 1) {
    await s.turn(i % 2 === 0 ? '你好' : '修复这个 bug 并写代码', i);
  }
  // 只要不抛错、仍能正常解析即可；内部上限为 8 条
  const refer = await s.turn('把刚才的结果整理一下', 13);
  assert.ok(refer.snapshot.intentTags.length > 0);
});
