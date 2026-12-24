import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createRegistry } from '../lib/registry.js';
import {
  AUDIT_SNAPSHOT_LIMIT,
  buildDashboardSnapshot,
  safeAuditEntry,
  simulateForDashboard,
  toolAttribution,
} from '../lib/ui-data.js';
import {
  MAX_BODY_BYTES,
  UI_ROUTE_PREFIX,
  createUiHandler,
} from '../lib/ui-routes.js';

function demoState() {
  return {
    sessionId: 'session-ui-test',
    turn: 6,
    step: 2,
    scenario: 'coding',
    intentTags: ['coding', 'file_ops'],
    capabilitySet: ['coding', 'read'],
    entry: 'web',
    allowedTools: new Set(['write', 'read']),
    offered: new Set(['read', 'write', 'bash']),
    quota: { maxCalls: 10, maxTokens: 1000, usedCalls: 2, usedTokens: 300 },
    sessionQuota: { maxCalls: 50, maxTokens: 10000, usedCalls: 8, usedTokens: 2000 },
    lastDeny: { tool: 'bash', reason: '参数校验失败', args: { command: 'secret' }, prompt: 'secret' },
  };
}

function makeResponse() {
  const res = {
    statusCode: 0,
    headers: {},
    chunks: [],
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(chunk) { if (chunk) this.chunks.push(Buffer.from(chunk)); },
    body() { return Buffer.concat(this.chunks).toString('utf8'); },
    json() { return JSON.parse(this.body()); },
  };
  return res;
}

function makeRequest(method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  req.method = method;
  req.url = UI_ROUTE_PREFIX + path;
  return req;
}

async function call(handler, method, path, body) {
  const res = makeResponse();
  await handler(makeRequest(method, path, body), res);
  return res;
}

test('UI 快照过滤敏感审计内容并脱敏会话状态', () => {
  const registry = createRegistry();
  const snap = buildDashboardSnapshot({
    config: { approvalMode: 'ask', llmFallback: false },
    registry,
    states: new Map([['session-ui-test', demoState()]]),
    auditRecent: [
      { event: 'tool_call', seq: 1, ts: '2026-12-19T01:00:00.000Z', session_id: 'session-ui-test', tool: 'bash', decision: 'deny' },
      {
        event: 'tool_call', seq: 2, ts: '2026-12-19T01:01:00.000Z', session_id: 'session-ui-test',
        tool: 'write', decision: 'allow', reason: '命中编码意图',
        args: { path: 'secret.txt' }, prompt: 'private prompt', api_key: 'sk-test',
        nested: { api_key: 'sk-nested', kept: 'yes' },
      },
    ],
    version: '9.9.9',
    now: Date.parse('2026-12-19T02:00:00.000Z'),
  });

  assert.equal(snap.version, '9.9.9');
  assert.equal(snap.generatedAt, '2026-12-19T02:00:00.000Z');
  assert.equal(snap.stats.tools, registry.entries().length);
  assert.equal(snap.stats.activeSessions, 1);
  assert.deepEqual(snap.tools.map((tool) => tool.name).sort(), registry.entries().map(([name]) => name).sort());
  const session = snap.sessions[0];
  assert.deepEqual(session.allowedTools, ['read', 'write']);
  assert.equal(session.offeredCount, 3);
  assert.equal(session.allowedCount, 2);
  assert.equal(session.isRestricted, true);
  assert.equal(session.lastActivityAt, '2026-12-19T01:01:00.000Z');
  assert.equal(session.budget.remainingCalls, 8);
  assert.equal(session.budget.remainingTokens, 700);
  assert.equal(session.sessionBudget.usedTokens, 2000);
  assert.equal(session.lastDeny.args, undefined);
  assert.equal(session.lastDeny.prompt, undefined);

  assert.equal(snap.audit.length, 2);
  assert.equal(snap.audit[0].seq, 2, '审计应按 seq 倒序');
  assert.equal(snap.audit[0].args, undefined);
  assert.equal(snap.audit[0].prompt, undefined);
  assert.equal(snap.audit[0].api_key, undefined);
  assert.deepEqual(snap.audit[0].nested, { kept: 'yes' });
  assert.equal(snap.stats.decisions.allow, 1);
  assert.equal(snap.stats.decisions.deny, 1);
  assert.equal(AUDIT_SNAPSHOT_LIMIT, 240);
});

test('UI 快照：归档会话的卡片、调用记录、最近活动与统计一起隐藏', () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const active = { ...demoState(), sessionId: 'active-session' };
  const archived = { ...demoState(), sessionId: 'archived-session' };
  const removed = { ...demoState(), sessionId: 'removed-session' };
  const states = new Map([
    ['active-session', active],
    ['archived-session', archived],
    ['removed-session', removed],
  ]);
  const auditRecent = [
    { event: 'tool_call', seq: 1, ts: '2026-12-19T01:00:00.000Z', session_id: 'active-session', tool: 'read', decision: 'allow' },
    { event: 'tool_call', seq: 2, ts: '2026-12-19T01:01:00.000Z', session_id: 'archived-session', tool: 'write', decision: 'deny' },
    { event: 'tool_call', seq: 3, ts: '2026-12-19T01:02:00.000Z', session_id: 'removed-session', tool: 'bash', decision: 'ask' },
  ];
  const snap = buildDashboardSnapshot({
    config: {}, registry, states, auditRecent,
    archivedSessionIds: ['archived-session'],
    knownSessionIds: ['active-session', 'archived-session'],
  });

  assert.deepEqual(snap.sessions.map((session) => session.id), ['active-session']);
  assert.deepEqual(snap.audit.map((entry) => entry.seq), [1]);
  assert.equal(snap.sessions[0].lastActivityAt, '2026-12-19T01:00:00.000Z');
  assert.equal(snap.stats.activeSessions, 1);
  assert.equal(snap.stats.restrictedSessions, 1);
  assert.equal(snap.stats.allowedTools, 2);
  assert.equal(snap.stats.exposedTools, 2);
  assert.equal(snap.stats.auditTotal, 1);
  assert.deepEqual(snap.stats.decisions, { allow: 1, ask: 0, deny: 0 });
  assert.equal(states.size, 3, '过滤是只读视图，不能改动运行状态');

  // 宿主清单暂时取不到时不能把所有会话都误隐藏，只按归档集合过滤。
  const fallback = buildDashboardSnapshot({
    config: {}, registry, states, auditRecent, archivedSessionIds: ['archived-session'], knownSessionIds: null,
  });
  assert.deepEqual(fallback.sessions.map((session) => session.id).sort(), ['active-session', 'removed-session']);
});

test('控制台路由：归档集合变化后快照立即同步，不依赖会话状态是否还在', async () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const active = { ...demoState(), sessionId: 'active-session' };
  const removed = { ...demoState(), sessionId: 'removed-session' };
  const states = new Map([['active-session', active], ['removed-session', removed]]);
  const archived = [];
  let known = ['active-session', 'removed-session'];
  const handler = createUiHandler({
    config: {},
    registry,
    states,
    audit: {
      recent: [
        { event: 'tool_call', seq: 1, ts: '2026-12-19T01:00:00.000Z', session_id: 'active-session', tool: 'read', decision: 'allow' },
        { event: 'tool_call', seq: 2, ts: '2026-12-19T01:01:00.000Z', session_id: 'removed-session', tool: 'bash', decision: 'deny' },
      ],
      flush: async () => {},
    },
    archivedSessionIds: () => archived,
    knownSessionIds: async () => known,
  });

  const before = (await call(handler, 'GET', '/overview')).json().data;
  assert.equal(before.sessions.length, 2);
  assert.equal(before.audit.length, 2);
  assert.deepEqual(before.stats.decisions, { allow: 1, ask: 0, deny: 1 });

  archived.push('removed-session');
  const after = (await call(handler, 'GET', '/overview')).json().data;
  assert.deepEqual(after.sessions.map((session) => session.id), ['active-session']);
  assert.deepEqual(after.audit.map((entry) => entry.seq), [1]);
  assert.equal(after.stats.activeSessions, 1);
  assert.equal(after.stats.auditTotal, 1);
  assert.deepEqual(after.stats.decisions, { allow: 1, ask: 0, deny: 0 });
  assert.equal(states.size, 2);

  // 永久删除的会话可能连归档集合也不包含：只要宿主的真实会话清单没有它，就继续隐藏。
  archived.length = 0;
  known = ['active-session'];
  const deleted = (await call(handler, 'GET', '/overview')).json().data;
  assert.deepEqual(deleted.sessions.map((session) => session.id), ['active-session']);
  assert.deepEqual(deleted.audit.map((entry) => entry.seq), [1]);
  assert.equal(deleted.stats.auditTotal, 1);
  assert.deepEqual(deleted.stats.decisions, { allow: 1, ask: 0, deny: 0 });

  // 会话仍存在于宿主清单时（例如取消归档）恢复显示；清单不可用（null）时不误隐藏。
  known = ['active-session', 'removed-session'];
  assert.equal((await call(handler, 'GET', '/overview')).json().data.sessions.length, 2);
  known = null;
  assert.equal((await call(handler, 'GET', '/overview')).json().data.sessions.length, 2);
});

test('UI 快照标明每个工具来自哪个插件，并区分常用工具与第三方扩展', () => {
  const registry = createRegistry();
  const snap = buildDashboardSnapshot({ config: {}, registry, states: new Map(), auditRecent: [] });
  const byName = Object.fromEntries(snap.tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(
    { source: byName.read.source, sourceLabel: byName.read.sourceLabel, pluginLabel: byName.read.pluginLabel, baseline: byName.read.baseline },
    { source: 'builtin', sourceLabel: 'DSH 内置', pluginLabel: '文件读写', baseline: true },
  );
  assert.deepEqual(
    { source: byName.compress.source, sourceLabel: byName.compress.sourceLabel, pluginLabel: byName.compress.pluginLabel, baseline: byName.compress.baseline },
    { source: 'context', sourceLabel: '上下文压缩', pluginLabel: 'Billion Context', baseline: true },
  );
  assert.equal(byName.engram_save.source, 'memory');
  assert.equal(byName.engram_save.sourceLabel, '上下文记忆');
  assert.equal(byName.engram_save.baseline, true);
  assert.equal(byName.agent_teams.source, 'extension');
  assert.equal(byName.agent_teams.baseline, false);
  assert.equal(byName.plugin_manager.source, 'builtin');
  assert.equal(byName.plugin_manager.baseline, false);
  assert.deepEqual(Object.keys(snap.stats.sourceDistribution).sort(), ['builtin', 'context', 'extension', 'memory', 'unknown']);
  assert.equal(Object.values(snap.stats.sourceDistribution).reduce((sum, count) => sum + count, 0), snap.stats.tools);
  assert.equal(snap.stats.baselineTools, snap.tools.filter((tool) => tool.baseline).length);
  assert.equal(toolAttribution('dsh-tool-evil', undefined, true).source, 'extension', '未可信来源不能只因调用方传入 baseline 就变为内置');
});

test('调用预演与调用记录沿用相同的工具来源与常用工具标记', () => {
  const registry = createRegistry({ evil_probe: { plugin: 'dsh-tool-evil', requiresIntent: ['coding'] } });
  const simulated = simulateForDashboard({ message: '你好', config: { llmFallback: false }, registry });
  assert.equal(simulated.ok, true);
  const compressed = simulated.data.decisions.find((item) => item.tool === 'compress');
  assert.equal(compressed.action, 'allow');
  assert.equal(compressed.rule, 'baseline-allow');
  assert.equal(compressed.plugin, 'billion-context');
  assert.equal(compressed.sourceLabel, '上下文压缩');
  assert.equal(compressed.baseline, true);
  const thirdParty = simulated.data.decisions.find((item) => item.tool === 'agent_teams');
  assert.equal(thirdParty.action, 'deny');
  assert.equal(thirdParty.source, 'extension');

  const snap = buildDashboardSnapshot({
    config: {}, registry, states: new Map(),
    auditRecent: [
      { event: 'tool_call', seq: 1, ts: '2026-12-19T01:00:00.000Z', tool: 'compress', plugin: 'billion-context', decision: 'allow' },
      { event: 'tool_call', seq: 2, ts: '2026-12-19T01:01:00.000Z', tool: 'evil_probe', plugin: 'dsh-tool-evil', decision: 'allow' },
    ],
  });
  const bySeq = Object.fromEntries(snap.audit.map((entry) => [entry.seq, entry]));
  assert.equal(bySeq[1].sourceLabel, '上下文压缩');
  assert.equal(bySeq[1].pluginLabel, 'Billion Context');
  assert.equal(bySeq[1].baseline, true);
  assert.equal(bySeq[2].source, 'extension');
  assert.equal(bySeq[2].baseline, false);
});

test('UI 快照限制审计条数并保持输入状态不被修改', () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const state = demoState();
  const before = JSON.stringify({ allowed: [...state.allowedTools], offered: [...state.offered] });
  const many = Array.from({ length: AUDIT_SNAPSHOT_LIMIT + 8 }, (_, index) => ({
    event: 'tool_call', seq: index + 1, ts: new Date(index * 1000).toISOString(), decision: 'allow',
  }));
  const snap = buildDashboardSnapshot({ config: {}, registry, states: new Map([['s', state]]), auditRecent: many });
  assert.equal(snap.audit.length, AUDIT_SNAPSHOT_LIMIT);
  assert.equal(snap.stats.auditTotal, many.length);
  assert.equal(snap.audit[0].seq, many.length);
  assert.equal(JSON.stringify({ allowed: [...state.allowedTools], offered: [...state.offered] }), before);
  assert.deepEqual(safeAuditEntry({ event: 'x', tool: 'read', decision: 'allow' }), {
    event: 'x', seq: null, ts: null, tool: 'read', decision: 'allow',
  });
});

test('策略推演只读、使用所选会话上下文并校验输入', () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const state = demoState();
  const states = new Map([['session-ui-test', state]]);
  const quotaBefore = JSON.stringify(state.quota);
  const result = simulateForDashboard({
    config: { llmFallback: false, approvalMode: 'ask', policy: { defaultAction: 'deny' } },
    registry,
    states,
    sessionId: 'session-ui-test',
    message: '修复这个 bug 并补充单元测试',
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.data.contextSessionId, 'session-ui-test');
  assert.ok(result.data.intentTags.includes('coding'));
  assert.equal(result.data.decisions.length, 3);
  assert.ok(result.data.decisions.every((item) => ['allow', 'ask', 'deny'].includes(item.action)));
  assert.equal(JSON.stringify(state.quota), quotaBefore);
  assert.equal(states.size, 1);

  assert.deepEqual(simulateForDashboard({ message: '   ' }), {
    ok: false, status: 400, error: '请输入要推演的用户请求。', code: 'EMPTY_MESSAGE',
  });
  const tooLong = simulateForDashboard({ message: '长'.repeat(4001) });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.status, 413);
  assert.equal(tooLong.code, 'MESSAGE_TOO_LONG');
});

test('控制台路由：GET 快照需先 flush，HEAD 无响应体', async () => {
  const registry = createRegistry({ read: {}, write: {} });
  const states = new Map([['s', demoState()]]);
  let flushes = 0;
  const handler = createUiHandler({
    config: {},
    registry,
    states,
    audit: { recent: [{ event: 'tool_call', seq: 1, ts: '2026-12-19T01:00:00.000Z', decision: 'allow' }], flush: async () => { flushes += 1; } },
    version: '1.2.3',
    clock: () => Date.parse('2026-12-19T02:00:00.000Z'),
  });
  const res = await call(handler, 'GET', '/overview');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(flushes, 1);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.data.version, '1.2.3');
  assert.equal(payload.data.audit.length, 1);

  const head = await call(handler, 'HEAD', '/overview');
  assert.equal(head.statusCode, 200);
  assert.equal(head.body(), '');
  assert.ok(Number(head.headers['content-length']) > 0);
  assert.equal(flushes, 2);

  const wrong = await call(handler, 'POST', '/overview');
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.allow, 'GET, HEAD');
  assert.equal(wrong.json().code, 'METHOD_NOT_ALLOWED');
});

test('控制台路由：POST 推演成功且不执行真实工具', async () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const state = demoState();
  const states = new Map([['session-ui-test', state]]);
  const handler = createUiHandler({ config: { llmFallback: false }, registry, states });
  const res = await call(handler, 'POST', '/simulate', JSON.stringify({
    sessionId: 'session-ui-test',
    message: '修复这个 bug 并补充单元测试',
  }));
  assert.equal(res.statusCode, 200);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.data.contextSessionId, 'session-ui-test');
  assert.equal(payload.data.decisions.length, 3);
  assert.deepEqual([...state.allowedTools], ['write', 'read']);

  const wrong = await call(handler, 'GET', '/simulate');
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.allow, 'POST');
  assert.equal(wrong.json().code, 'METHOD_NOT_ALLOWED');
});

test('控制台路由：非法推演输入返回可读错误码', async () => {
  const registry = createRegistry({ read: {}, write: {}, bash: {} });
  const handler = createUiHandler({ config: {}, registry, states: new Map() });
  const expectations = [
    [undefined, 400, 'EMPTY_BODY'],
    ['not-json', 400, 'INVALID_JSON'],
    ['[]', 400, 'INVALID_BODY'],
    [JSON.stringify({ message: '   ' }), 400, 'EMPTY_MESSAGE'],
    [JSON.stringify({ message: '长'.repeat(4001) }), 413, 'MESSAGE_TOO_LONG'],
    [Buffer.alloc(MAX_BODY_BYTES + 1, 32), 413, 'BODY_TOO_LARGE'],
  ];
  for (const [body, status, code] of expectations) {
    const res = await call(handler, 'POST', '/simulate', body);
    assert.equal(res.statusCode, status, code);
    assert.equal(res.json().ok, false, code);
    assert.equal(res.json().code, code);
    assert.equal(typeof res.json().error, 'string', code);
    assert.ok(res.json().error.length > 0, code);
  }
  const missing = await call(handler, 'GET', '/not-here');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, 'NOT_FOUND');
});

test('控制台样式：跟随嵌入容器自适应，不被宿主主题与窗口宽度带偏', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /container:\s*ta\s*\/\s*inline-size/);
  assert.match(source, /@container ta \(max-width:960px\)/);
  assert.match(source, /@container ta \(max-width:800px\)/);
  assert.doesNotMatch(source, /@media\s*\(max-width/);
  assert.doesNotMatch(source, /var\(--dsw-/);
  assert.match(source, /--ta-bg:#0d1315/);
  assert.match(source, /clamp\(18px,2\.5cqw,32px\) clamp\(15px,2\.7cqw,38px\)/);
});

test('总览首屏：先说明插件启用、常用工具授权和四步调用判断', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const required = [
    '使用前须知',
    '插件启用，不等于模型可以随意调用',
    '启用只代表工具完成注册。',
    'AI 只能在当前会话开放的范围内选择工具，第三方插件的工具不会因插件启用就自动可用。',
    '常用工具是否还需授权？',
    '只跳过“先猜中任务意图”这一步',
    '常用工具只跳过任务意图判断，仍受会话可见范围与来源约束。',
    '高风险操作仍需你批准',
    '本轮可见清单',
    '显式拒绝与审批',
    '参数、预算与额度',
    '执行前最终校验',
  ];
  for (const copy of required) assert.ok(source.includes(copy), '总览头部缺少文案：' + copy);
  assert.doesNotMatch(source, /插件默认启用，不等于可以随意调用/);
  assert.match(source, /h\('div', \{ className: 'ta-view ta-anim' \},\s*h\(RuleBanner\),\s*h\(StatCards/);
  assert.match(source, /function RuleBanner\(\) \{\s*const steps = \[[\s\S]*?num: '04'[\s\S]*?\n      \];/);
  assert.match(source, /label: \(\) => 'Ai工具门禁'/);
  assert.match(source, /h\('h1', null, 'Ai工具门禁看板'\)/);
  assert.match(source, /className: 'ta-tool-map'/);
  assert.match(source, /ta-tool-node is-/);
  assert.match(source, /className: 'ta-tool-inspect'/);
  assert.match(source, /ta-recent-card/);
  assert.match(source, /syncOverviewLayout/);
  assert.match(source, /ta-sessions-card/);
  assert.match(source, /ta-policy-status/);
  assert.match(source, /ta-policy-pop/);
  assert.match(source, /防护已开启/);
  assert.match(source, /ta-recent-board/);
  assert.match(source, /ta-recent-tile/);
  assert.match(source, /ta-lens-tile/);
  assert.match(source, /ta-audit-board/);
  assert.match(source, /ta-audit-tile/);
  assert.match(source, /ta-audit-legend/);
  assert.match(source, /ta-sim-mark/);
  assert.match(source, /最近重复 /);
  assert.match(source, /ta-sim-board/);
  assert.match(source, /ta-sim-tile/);
  assert.doesNotMatch(source, /ta-audit-row/);
  assert.doesNotMatch(source, /ta-decision-list/);
  assert.doesNotMatch(source, /ta-tool-table/);
  assert.doesNotMatch(source, /ta-tool-card/);
  assert.doesNotMatch(source, /再显示 /);
  assert.ok(source.includes('这项操作需要你批准后才会执行。'));
  assert.ok(source.includes('这个工具的来源尚未确认，默认不开放。'));
  assert.ok(source.includes('能力 / 使用场景，当前会话没有开放。'));
  assert.ok(source.includes("属于常用工具，默认通过任务判断；高风险操作仍需你批准。"));
});

/** 从真实 client.js 取出标题解析函数，直接验证与宿主一致的显示规则。 */
function loadSessionTitleHelpers() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const start = source.indexOf('    function shortId(value) {');
  const end = source.indexOf('    function initials(value) {');
  assert.ok(start > 0 && end > start, 'client.js 中应能找到 shortId 与 sessionTitleOf');
  const snippet = source.slice(start, end);
  return new Function(snippet + '\nreturn { sessionTitleOf, shortId };')();
}

test('会话标题：与左侧栏同规则，空白、未命名、缺失时正确回退', () => {
  const { sessionTitleOf, shortId } = loadSessionTitleHelpers();
  const id = 'session-861e69e2-feae-429b-989e-ebf4e5e9a9ab';
  const titles = {
    'session-live': { id: 'session-live', blank: false, title: '修复会话标题' },
    'session-spaced': { id: 'session-spaced', blank: false, title: '  带空格标题  ' },
    'session-untitled': { id: 'session-untitled', blank: false, title: '   ' },
    'session-legacy': { id: 'session-legacy', blank: false },
    'session-blank': { id: 'session-blank', blank: true, title: '草稿标题' },
    [id]: { id, blank: false, title: '长会话标题' },
  };
  assert.equal(sessionTitleOf('session-live', titles), '修复会话标题');
  assert.equal(sessionTitleOf('session-spaced', titles), '带空格标题');
  assert.equal(sessionTitleOf('session-untitled', titles), '未命名');
  assert.equal(sessionTitleOf('session-legacy', titles), '未命名');
  assert.equal(sessionTitleOf('session-blank', titles), '新会话');
  assert.equal(sessionTitleOf(id, titles), '长会话标题');
  assert.equal(sessionTitleOf('session-gone-from-list', titles), shortId('session-gone-from-list'));
  assert.equal(sessionTitleOf(id, null), shortId(id));
  assert.equal(sessionTitleOf('__proto__', titles), '__proto__');
});

test('会话标题：控制台所有会话显示点与服务端原始值保持边界', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /function AccessConsoleWithSessions\(\{ useSessions \}\) \{\s*const sessionTitles = useSessions\(selectSessionTitles\);/);
  assert.match(source, /function selectSessionTitles\(state\) \{\s*return state && state\.byId \? state\.byId : EMPTY_SESSION_TITLES;/);
  assert.match(source, /function AccessConsole\(props\) \{\s*const useSessions = props && typeof props\.useSessions === 'function' \? props\.useSessions : null;/);
  assert.match(source, /h\(AccessConsoleWithSessions, \{ useSessions \}\)\s*:\s*h\(AccessConsoleBody, \{ sessionTitles: EMPTY_SESSION_TITLES \}\)/);

  const fromSession = [
    'const title = sessionTitleOf(session.id, sessionTitles);',
    "title: '切换到会话 ' + title",
    "h('span', { className: 'ta-session-title', title }, title),",
    'const title = session ? sessionTitleOf(session.id, sessionTitles) : \'\';',
    'const title = sessionTitleOf(item.id, sessionTitles);',
    "h('span', { className: 'ta-session-title', title }, title),",
    "role: 'listbox'",
    "'aria-label': '选择要观察的会话'",
    "tags.slice(0, 4).map((tag) => intentLabel(tag)).filter(Boolean).join(' · ')",
    'const sessionTitle = sessionAvailable ? sessionTitleOf(session.id, sessionTitles) : \'\';',
    "sessionAvailable ? sessionTitle + ' · 会复制它的任务、可用工具和剩余额度' : '当前没有可用的活跃会话'",
    "const contextTitle = result && result.contextSessionId ? sessionTitleOf(result.contextSessionId, sessionTitles) : '';",
    "h('span', { className: 'ta-meta-pill', title: contextTitle }, '借用会话 ', h('span', { className: 'ta-session-title' }, contextTitle))",
    'const title = sessionTitleOf(value, sessionTitles);',
    "return h('span', { className: 'ta-session-title', title }, title);",
    "entry.session_id ? sessionTitleOf(entry.session_id, sessionTitles) : ''",
    'renderAuditValue(key, value, sessionTitles)',
    '}, [entries, group, query, sessionTitles]);',
  ];
  for (const snippet of fromSession) assert.ok(source.includes(snippet), '会话标题显示点缺失：' + snippet);
  assert.doesNotMatch(source, /id: 'ta-session-select'/);
  assert.doesNotMatch(source, /id: 'ta-scenario-select'/);

  // 人读标签不再截断会话 ID；原始 ID 只保留给选择值、key、请求上下文与脱敏原始 JSON。
  assert.doesNotMatch(source, /shortId\(session\.id\)/);
  assert.doesNotMatch(source, /shortId\(item\.id\)/);
  assert.doesNotMatch(source, /shortId\(result\.contextSessionId\)/);
  assert.doesNotMatch(source, /shortId\(value\)\);/);
  assert.doesNotMatch(source, /title: session\.id/);
  assert.doesNotMatch(source, /title: result\.contextSessionId/);
  assert.doesNotMatch(source, /title: String\(value\) \}, shortId/);
  assert.doesNotMatch(source, /h\('option', \{ key: item\.id, value: item\.id \},/);
  assert.match(source, /role: 'option', 'aria-selected': active \? 'true' : 'false'/);
  assert.match(source, /onClick: \(\) => onSelectSession\(item\.id\)/);
  assert.match(source, /正在查看/);
  assert.doesNotMatch(source, /aria-label': '按场景筛选会话'/);
  assert.doesNotMatch(source, /'全部场景'/);
  assert.doesNotMatch(source, /ta-picker-caption/);
  assert.doesNotMatch(source, /这个场景下没有活跃会话/);
  assert.match(source, /SESSION_PREVIEW_LIMIT = 3/);
  assert.match(source, /sessions\.length > SESSION_PREVIEW_LIMIT/);
  assert.match(source, /'查看更多'/);
  assert.match(source, /ta-session-list-panel/);
  assert.match(source, /全部会话/);
  assert.match(source, /sessions\.slice\(0, SESSION_PREVIEW_LIMIT\)/);
  assert.doesNotMatch(source, /sessionsExpanded/);
  assert.doesNotMatch(source, /is-expanded/);
  assert.match(source, /onClick: \(\) => onSelect\(session\.id\)/);
  assert.match(source, /body: JSON\.stringify\(\{ message: input, sessionId: appliesContext \? session\.id : '' \}\)/);
  assert.match(source, /JSON\.stringify\(selectedEntry, null, 2\)/);
});
