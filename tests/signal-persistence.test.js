import test from 'node:test';
import assert from 'node:assert/strict';
import { applyUpgradeSignals } from '../lib/intent.js';
import { apply } from '../index.js';

const TOOLS = ['read', 'write', 'agent_teams', 'run_code'];
function userMsg(text, id) { return { id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }; }

function makeHarness() {
  const handlers = new Map();
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get() { return undefined; },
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
  return { ctx, emit, waterfall };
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

/** 模拟一次「插件进程」：全新实例 + 全新 state（等价于重启）。 */
async function runProcess(sessionId, rounds, config = {}) {
  const h = makeHarness();
  apply(h.ctx, { llmFallback: false, audit: false, upgradeSignals: { threshold: 2, tags: ['multi_agent'] }, ...config });
  const agent = makeAgent(sessionId);
  h.emit('agent/created', { agent });
  let lastDeny = null;
  for (const [i, text] of rounds.entries()) {
    const msg = userMsg(text, `${sessionId}-m${i}`);
    h.emit('agent/inbox/inserted', { agent, message: msg });
    await h.waterfall('agent/pre-step', { agent, messages: [msg], turn: i + 1, step: 1 }, () => ({ kind: 'enter', messages: [] }));
    lastDeny = agent.filters.at(-1)?.deny ?? [];
  }
  return { deny: lastDeny, upgraded: !lastDeny.includes('agent_teams') };
}

test('⑨ 跨进程重启清零是 fail-closed：清零只会让升级更难，不会更容易', async () => {
  // 同一进程连续两轮 → 达标升级
  const sameProcess = await runProcess('sess-a', ['考虑一下多 Agent 方案', '再看看多 Agent 方案']);
  assert.equal(sameProcess.upgraded, true, '前置条件：同进程两轮应升级');

  // 重启后（streak 清零）即使消息完全相同也不升级
  const afterRestart = await runProcess('sess-a', ['再看看多 Agent 方案']);
  assert.equal(afterRestart.upgraded, false, '重启清零后单轮不得升级');
});

test('⑨ 纯函数层：清零比继承更严格（这是设计意图，不是缺陷）', () => {
  const opts = { threshold: 3, tags: ['multi_agent'], count: true };
  // 攒了 2 轮后继续
  const inherited = applyUpgradeSignals(['multi_agent'], '再看看多 Agent 方案', { ...opts, streak: { multi_agent: 2 } });
  assert.ok(inherited.tags.includes('multi_agent'), '继承 streak 时会升级');
  // 重启清零后继续
  const cleared = applyUpgradeSignals(['multi_agent'], '再看看多 Agent 方案', { ...opts, streak: {} });
  assert.ok(!cleared.tags.includes('multi_agent'), '清零后不升级 → 更严格');
});

test('⑨ 持久化 streak 会引入 fail-open 攻击面（故刻意不持久化）', () => {
  // 若能预置 streak，攻击者可用 1 轮凑够阈值；这正是"不持久化"要避免的
  const poisoned = applyUpgradeSignals(['multi_agent'], '多 Agent', {
    threshold: 2,
    tags: ['multi_agent'],
    streak: { multi_agent: 1 },
    count: true,
  });
  assert.ok(poisoned.tags.includes('multi_agent'), '预置 streak 可绕过阈值 —— 所以 streak 只存内存');
});

test('⑨ 显式请求不受清零影响：重启后仍可一轮升级', async () => {
  const explicit = await runProcess('sess-b', ['用多个 Agent 并行处理这个任务']);
  assert.equal(explicit.upgraded, true, '显式请求是用户权利，不受信号计数影响');
});
