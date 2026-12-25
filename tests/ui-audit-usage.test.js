import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRegistry } from '../lib/registry.js';
import { buildDashboardSnapshot, buildUsageSnapshot } from '../lib/ui-data.js';
import { createUiHandler, UI_ROUTE_PREFIX } from '../lib/ui-routes.js';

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

function makeRequest(method, path) {
  const req = Readable.from([]);
  req.method = method;
  req.url = UI_ROUTE_PREFIX + path;
  return req;
}

async function call(handler, method, path) {
  const res = makeResponse();
  await handler(makeRequest(method, path), res);
  return res;
}

function demoEntries() {
  return [
    { seq: 1, ts: '2026-12-23T01:00:00.000Z', session_id: 's1', event: 'tool_call', decision: 'allow', tool: 'read', estimated_tokens: 100 },
    { seq: 2, ts: '2026-12-23T01:01:00.000Z', session_id: 's1', event: 'tool_call', decision: 'deny', tool: 'super_tool', estimated_tokens: 0, reason: '未登记工具：super_tool', intent_tags: ['simple_qa'] },
    { seq: 3, ts: '2026-12-24T01:01:00.000Z', session_id: 's2', event: 'tool_call', decision: 'allow', tool: 'write', estimated_tokens: 200 },
    { seq: 4, ts: '2026-12-24T01:02:00.000Z', session_id: 's2', event: 'tool_result', decision: 'success', tool: 'write', estimated_tokens: 200 },
    { seq: 5, ts: '2026-12-24T01:03:00.000Z', session_id: 'hidden', event: 'tool_call', decision: 'allow', tool: 'read', estimated_tokens: 999 },
  ];
}

test('用量聚合只统计 tool_call，并可按归档会话过滤', () => {
  const usage = buildUsageSnapshot(demoEntries());
  assert.equal(usage.total.calls, 4);
  assert.equal(usage.total.allow, 3);
  assert.equal(usage.total.deny, 1);
  assert.equal(usage.total.estimatedTokens, 1299);
  assert.equal(usage.byTool[0].tool, 'read');
  assert.equal(usage.byDay[0].day, '2026-12-24');
  assert.equal(usage.bySession.length, 3);

  const snapshot = buildDashboardSnapshot({
    config: {},
    registry: createRegistry(),
    states: new Map(),
    auditRecent: demoEntries().slice(0, 3),
    auditAll: demoEntries(),
    archivedSessionIds: ['hidden'],
    periodBudget: { day: { key: '2026-12-24', usedCalls: 1, maxCalls: 10 }, month: null },
  });
  assert.equal(snapshot.usage.total.calls, 3);
  assert.equal(snapshot.usage.total.estimatedTokens, 300);
  assert.ok(!snapshot.usage.bySession.some((item) => item.sessionId === 'hidden'));
  assert.equal(snapshot.periodBudget.day.key, '2026-12-24');
  assert.ok(Array.isArray(snapshot.remediation));
  const fix = snapshot.remediation.find((item) => item.tool === 'super_tool');
  assert.ok(fix, '拒绝调用应生成纠偏建议');
  assert.equal(fix.seq, 2);
  assert.ok(fix.patchYaml && fix.patchYaml.includes('super_tool'));
  assert.equal(fix.verification?.method, 'dryRun');
});

test('看板路由：overview 返回全量用量、周期预算与纠偏建议', async () => {
  const entries = demoEntries();
  const audit = { recent: entries, listEntries: () => entries, flush: async () => {} };
  const handler = createUiHandler({
    config: {},
    registry: createRegistry(),
    states: new Map(),
    audit,
    periodBudget: () => ({ day: { key: '2026-12-24', usedCalls: 0, maxCalls: 5 }, month: null }),
  });
  const res = await call(handler, 'GET', '/overview');
  assert.equal(res.statusCode, 200);
  const data = res.json().data;
  assert.equal(data.usage.total.calls, 4);
  assert.equal(data.periodBudget.day.maxCalls, 5);
  assert.ok(data.remediation.some((item) => item.tool === 'super_tool'));
});

test('审计路由：分页、过滤并附带该页拒绝调用的纠偏建议', async () => {
  const entries = demoEntries();
  const audit = { recent: entries, listEntries: () => entries, flush: async () => {} };
  const handler = createUiHandler({ config: {}, registry: createRegistry(), states: new Map(), audit });

  let res = await call(handler, 'GET', '/audit?page=1&pageSize=2');
  assert.equal(res.statusCode, 200);
  let data = res.json().data;
  assert.equal(data.total, 5);
  assert.equal(data.pageCount, 3);
  assert.equal(data.entries.length, 2);
  assert.equal(data.entries[0].seq, 5, '默认最新的在前');

  res = await call(handler, 'GET', '/audit?decision=deny');
  data = res.json().data;
  assert.equal(data.total, 1);
  assert.equal(data.entries[0].tool, 'super_tool');
  assert.equal(data.remediation.length, 1);
  assert.ok(data.remediation[0].patchYaml.includes('super_tool'));

  res = await call(handler, 'GET', '/audit?order=asc&pageSize=2&page=2');
  data = res.json().data;
  assert.equal(data.entries[0].seq, 3);

  res = await call(handler, 'POST', '/audit');
  assert.equal(res.statusCode, 405);
});

test('审计导出：按过滤条件输出 JSONL 附件', async () => {
  const entries = demoEntries();
  const audit = { recent: entries, listEntries: () => entries, flush: async () => {} };
  const handler = createUiHandler({ config: {}, registry: createRegistry(), states: new Map(), audit });
  const res = await call(handler, 'GET', '/audit/export?decision=allow');
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /ndjson/);
  assert.match(res.headers['content-disposition'], /attachment/);
  const lines = res.body().trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.ok(lines.every((entry) => entry.decision === 'allow'));

  const head = await call(handler, 'HEAD', '/audit/export');
  assert.equal(head.statusCode, 200);
  assert.equal(head.body(), '');
});
