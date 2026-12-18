/**
 * Phase 12A 度量脚本：统计多轮场景下 restrict 调用次数与重复裁剪情况。
 * 用法：node scripts/measure-restrict.mjs
 */

import { apply } from '../index.js';

const TOOLS = ['read', 'glob', 'grep', 'bash', 'pwsh', 'write', 'subagent', 'agent_teams', 'run_code', 'web_search', 'present'];

function makeAgent(id) {
  const filters = [];
  let activeDeny = new Set();
  const agent = {
    id,
    status: 'idle',
    session: { id, header: { origin: 'primary' } },
    ctx: {
      tools: {
        getAll() { return TOOLS.filter((n) => !activeDeny.has(n)); },
        names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
        restrict(filter) {
          filters.push([...filter.deny]);
          activeDeny = new Set(filter.deny);
          return () => { activeDeny = new Set(); };
        },
      },
      effect(fn) {
        const d = fn();
        return () => d?.();
      },
    },
    inject() {},
  };
  agent.filters = filters;
  return agent;
}

function makeHarness() {
  const handlers = new Map();
  const guards = [];
  const effects = [];
  const ctx = {
    logger: { warn() {}, info() {}, debug() {} },
    get() { return undefined; },
    tools: {
      guard(fn) { guards.push(fn); return () => {}; },
      getAll() { return TOOLS; },
      names() { return { known: new Set(TOOLS), restrictable: new Set(TOOLS) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    effect(fn) { effects.push(fn()); },
  };
  const emit = (event, payload) => { for (const h of [...(handlers.get(event) ?? [])]) h(payload); };
  const waterfall = async (event, payload, final) => {
    const list = handlers.get(event) ?? [];
    let i = 0;
    const next = async () => (i < list.length ? list[i++](payload, next) : final?.());
    return next();
  };
  return { ctx, emit, waterfall };
}

const userMsg = (text) => ({ id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
const ENTER = () => ({ kind: 'enter', messages: [] });

const { ctx, emit, waterfall } = makeHarness();
apply(ctx, { llmFallback: false, audit: false });
const agent = makeAgent('measure');
emit('agent/created', { agent });
const initial = agent.filters.length;

const turns = [
  '你好',
  '继续',
  '写代码修复这个 bug',
  '继续',
  '帮我并行开多个 agent 团队分析这个项目',
  '继续',
  '你好',
  '继续',
];

for (let i = 0; i < turns.length; i += 1) {
  const msg = userMsg(turns[i]);
  emit('agent/inbox/inserted', { agent, message: msg });
  const payload = { agent, messages: [msg], turn: i + 1, step: 1 };
  await waterfall('agent/pre-step', payload, ENTER);
}

const total = agent.filters.length;
console.log(JSON.stringify({
  turns: turns.length,
  initialRestrictCalls: initial,
  totalRestrictCalls: total,
  additionalRestrictCalls: total - initial,
  avgPerTurn: Number(((total - initial) / turns.length).toFixed(3)),
}, null, 2));
