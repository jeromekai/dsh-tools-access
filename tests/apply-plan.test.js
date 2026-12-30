import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createRegistry } from '../lib/registry.js';
import { createUiHandler, UI_ROUTE_PREFIX } from '../lib/ui-routes.js';
import { buildApplyPlan, buildUnifiedDiff, renderOverrideBlock } from '../lib/apply-plan.js';
import { buildRemediation, mergePatch, renderPatchYaml } from '../lib/remediation.js';
import { normalizeConfig, validateConfig } from '../lib/config.js';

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
  const req = Readable.from(body === undefined ? [] : [Buffer.from(String(body), 'utf8')]);
  req.method = method;
  req.url = UI_ROUTE_PREFIX + path;
  return req;
}

async function call(handler, method, path, body) {
  const res = makeResponse();
  await handler(makeRequest(method, path, body), res);
  return res;
}

const unknownToolEntry = {
  seq: 7,
  event: 'tool_call',
  decision: 'deny',
  tool: 'super_tool',
  reason: '未登记工具：super_tool',
  intent_tags: ['simple_qa'],
};

test('未登记工具：生成完整覆盖块，保留原有配置字段并附带结构化变更', () => {
  const raw = {
    unknownTools: 'deny',
    auditDomainName: 'custom_domain',
    budget: { maxCalls: 10, maxTokens: 1000 },
    scenarios: { coding: { approvalMode: 'deny' } },
  };
  const snapshot = JSON.stringify(raw);
  const plan = buildApplyPlan(unknownToolEntry, { config: raw, registry: createRegistry() });

  assert.equal(plan.available, true);
  assert.equal(plan.code, 'register-tool');
  assert.equal(plan.pluginId, 'tools-access');
  assert.equal(plan.noop, false);
  assert.equal(JSON.stringify(raw), snapshot, '不得修改入参配置');

  // 覆盖块的 config 是整体替换，因此必须带上原配置的全部字段
  assert.match(plan.applyYaml, /^- id: tools-access$/m);
  assert.match(plan.applyYaml, /^  config:$/m);
  assert.match(plan.applyYaml, /^    unknownTools: deny$/m, '保留原有 unknownTools');
  assert.match(plan.applyYaml, /^    auditDomainName: custom_domain$/m, '保留原有其他字段');
  assert.match(plan.applyYaml, /^    budget:$/m);
  assert.match(plan.applyYaml, /^      maxCalls: 10$/m);
  assert.match(plan.applyYaml, /^    scenarios:$/m);
  assert.match(plan.applyYaml, /^      coding:$/m, '保留原有场景配置');
  assert.match(plan.applyYaml, /^      simple_qa:$/m);
  assert.match(plan.applyYaml, /super_tool/);
  assert.doesNotMatch(plan.applyYaml, /^-?\s*name:/m, '不写 name，保留现有插件行名称');

  const changesByPath = new Map(plan.changes.map((item) => [item.path, item]));
  assert.equal(changesByPath.get('scenarios.simple_qa.policy.allowTools')?.after?.[0], 'super_tool');
  assert.equal(changesByPath.get('registryOverrides.super_tool.risk')?.after, 'medium');
  assert.equal(changesByPath.get('auditDomainName'), undefined, '未变化的字段不出现在变更清单里');

  assert.match(plan.diff, /^--- /m);
  assert.match(plan.diff, /^\+\+\+ /m);
  assert.match(plan.diff, /@@ -\d+,\d+ \+\d+,\d+ @@/);
  assert.match(plan.diff, /^\+registryOverrides:$/m);
  assert.match(plan.diff, /^\+  simple_qa:$/m, '已有 scenarios 时不重复加顶层键，而是插入新场景');
  assert.match(plan.diff, /^   coding:$/m, '原有场景作为上下文保留');
  assert.match(plan.diff, /^ scenarios:$/m, '未变化的行作为上下文出现');

  // 覆盖块对应「当前配置 + 建议补丁」；把同样的合并语义还原成对象后应能通过插件配置校验
  const remediation = buildRemediation(unknownToolEntry, { config: raw, registry: createRegistry() });
  const merged = mergePatch(raw, remediation.patch);
  assert.equal(validateConfig(merged).ok, true);
});

test('审批类建议：diff 明确标出改前改后，场景其余字段仍保留在完整覆盖块中', () => {
  const raw = {
    approvalMode: 'deny',
    scenarios: {
      multi_agent: { approvalMode: 'deny', budget: { maxCalls: 5 } },
      coding: { approvalMode: 'deny' },
    },
  };
  const entry = {
    seq: 8,
    event: 'tool_call',
    decision: 'deny',
    tool: 'agent_teams',
    reason: '高风险工具需要审批（当前审批模式为 deny）',
    intent_tags: ['multi_agent'],
    requires_approval: true,
  };
  const plan = buildApplyPlan(entry, { config: raw, registry: createRegistry() });
  assert.equal(plan.available, true);
  assert.equal(plan.code, 'enable-approval');
  const change = plan.changes.find((item) => item.path === 'scenarios.multi_agent.approvalMode');
  assert.ok(change, '应列出 approvalMode 的变化');
  assert.equal(change.before, 'deny');
  assert.equal(change.after, 'ask');
  assert.match(plan.diff, /^-    approvalMode: deny$/m);
  assert.match(plan.diff, /^\+    approvalMode: ask$/m);
  // 完整覆盖块不能丢掉 coding 场景与 multi_agent 的预算
  assert.match(plan.applyYaml, /^      coding:$/m);
  assert.match(plan.applyYaml, /^          maxCalls: 5$/m);
});

test('预算类建议：在现有额度上翻倍并只输出完整配置覆盖块', () => {
  const raw = {
    budget: { maxCalls: 60, maxTokens: 60000 },
    scenarios: { coding: { budget: { maxCalls: 80, maxTokens: 80000 } } },
  };
  const entry = {
    seq: 9,
    event: 'tool_call',
    decision: 'deny',
    tool: 'read',
    reason: '调用次数超预算（81/80）',
    intent_tags: ['coding'],
  };
  const plan = buildApplyPlan(entry, { config: raw, registry: createRegistry() });
  assert.equal(plan.available, true);
  assert.equal(plan.code, 'raise-budget');
  const change = plan.changes.find((item) => item.path === 'scenarios.coding.budget.maxCalls');
  assert.equal(change.before, 80);
  assert.equal(change.after, 160);
  assert.match(plan.applyYaml, /^          maxCalls: 160$/m);
  assert.match(plan.applyYaml, /^          maxTokens: 80000$/m, '未调整的维度保持原值');
  assert.match(plan.applyYaml, /^    budget:$/m, '全局预算仍保留在完整块中');
  assert.match(plan.diff, /^-      maxCalls: 80$/m);
  assert.match(plan.diff, /^\+      maxCalls: 160$/m);
});

test('能力类建议：在场景已有 capabilities 基础上补齐且保留顺序去重', () => {
  const raw = { scenarios: { simple_qa: { capabilities: ['simple_qa'], approvalMode: 'deny' } } };
  const entry = {
    seq: 10,
    event: 'tool_call',
    decision: 'deny',
    tool: 'web_search',
    reason: '工具 web_search 需要能力 web_search/research，当前能力集未包含',
    intent_tags: ['simple_qa'],
  };
  const plan = buildApplyPlan(entry, { config: raw, registry: createRegistry() });
  assert.equal(plan.available, true);
  assert.equal(plan.code, 'grant-capability');
  const change = plan.changes.find((item) => item.path === 'scenarios.simple_qa.capabilities');
  assert.ok(change);
  assert.deepEqual(change.before, ['simple_qa']);
  assert.deepEqual(change.after, ['simple_qa', 'web_search', 'research']);
  assert.match(plan.applyYaml, /capabilities: \[simple_qa, web_search, research\]/);
});

test('参数级安全拦截：没有可应用的配置补丁，不输出覆盖块', () => {
  const entry = {
    seq: 11,
    event: 'tool_call',
    decision: 'deny',
    tool: 'read',
    reason: '参数校验拒绝',
    param_guard: { rule: 'path-traversal', field: 'path' },
  };
  const plan = buildApplyPlan(entry, { config: {}, registry: createRegistry() });
  assert.equal(plan.available, false);
  assert.equal(plan.applyYaml, undefined);
  assert.match(plan.reason, /参数/);
});

test('非拒绝记录 / 非工具调用 / 空输入：返回不可用说明而不是抛异常', () => {
  assert.equal(buildApplyPlan(null).available, false);
  assert.equal(buildApplyPlan({ seq: 1, event: 'tool_call', decision: 'allow', tool: 'read' }).available, false);
  assert.equal(buildApplyPlan({ seq: 1, event: 'intent', decision: 'allow' }).available, false);
  const noConfig = buildApplyPlan(unknownToolEntry);
  assert.equal(noConfig.available, true, '缺省配置也能生成方案');
});

test('已包含建议时：noop=true、diff 为空，并提示无需重复应用', () => {
  const entry = {
    seq: 12,
    event: 'tool_call',
    decision: 'deny',
    tool: 'agent_teams',
    reason: '审批被拒',
    intent_tags: ['multi_agent'],
    requires_approval: true,
  };
  const raw = { scenarios: { multi_agent: { approvalMode: 'ask' } } };
  const plan = buildApplyPlan(entry, { config: raw, registry: createRegistry() });
  assert.equal(plan.available, true);
  assert.equal(plan.noop, true);
  assert.deepEqual(plan.changes, []);
  assert.equal(plan.diff, '');
  assert.ok(plan.warnings.some((item) => /已包含/.test(item)));
});

test('原始配置传入优先于归一化配置；pluginId 可配置', () => {
  const raw = { auditDomainName: 'kept_from_raw', scenarios: {} };
  const plan = buildApplyPlan(unknownToolEntry, {
    config: normalizeConfig({ auditDomainName: 'ignored_normalized' }),
    rawConfig: raw,
    registry: createRegistry(),
    pluginId: '@local/dsh-tools-access',
  });
  assert.match(plan.applyYaml, /^\- id: "@local\/dsh-tools-access"$/m);
  assert.match(plan.applyYaml, /^    auditDomainName: kept_from_raw$/m);
  assert.doesNotMatch(plan.applyYaml, /ignored_normalized/);
});

test('YAML 渲染：空对象与空数组不渲染成 null', () => {
  assert.equal(renderPatchYaml({ a: {}, b: [], c: [{}, { x: 1 }] }), 'a: {}\nb: []\nc:\n  - {}\n  -\n    x: 1');
  const block = renderOverrideBlock({ empty: {} });
  assert.match(block, /^    empty: \{\}$/m);
  assert.match(block, /^  config:$/m);
  assert.equal(renderOverrideBlock({}).includes('    {}'), true, '空配置渲染为合法的 {}');
});

test('unified diff：多块变更带上下文，无差异返回空串', () => {
  const diff = buildUnifiedDiff(['a', 'b', 'c'], ['a', 'x', 'c']);
  assert.match(diff, /^@@ -1,3 \+1,3 @@$/m);
  assert.match(diff, /^-b$/m);
  assert.match(diff, /^\+x$/m);
  assert.equal(buildUnifiedDiff(['a'], ['a']), '');

  const longA = Array.from({ length: 30 }, (_, index) => `line ${index}`);
  const longB = [...longA];
  longB[2] = 'changed early';
  longB[27] = 'changed late';
  const multi = buildUnifiedDiff(longA, longB);
  const hunkHeaders = multi.split('\n').filter((line) => line.startsWith('@@'));
  assert.equal(hunkHeaders.length, 2, '相距很远的改动应拆成两个 hunk');
  assert.match(multi, /^\+changed early$/m);
  assert.match(multi, /^\+changed late$/m);
});

test('归档和删除的会话不参与回放，也不出现在审计检索与导出中', async () => {
  const entries = ['visible', 'archived', 'deleted'].map((session_id, i) => ({ ...unknownToolEntry, seq: i + 1, session_id }));
  const handler = createUiHandler({
    config: {}, audit: { listEntries: () => entries },
    knownSessionIds: async () => ['visible', 'archived'], archivedSessionIds: ['archived'],
  });
  const plan = await call(handler, 'POST', '/apply-plan', JSON.stringify({ seq: 1 }));
  assert.equal(plan.json().data.impact.sampled, 1);
  assert.equal((await call(handler, 'POST', '/apply-plan', JSON.stringify({ seq: 2 }))).statusCode, 404);
  assert.equal((await call(handler, 'GET', '/audit')).json().data.total, 1);
  const exported = await call(handler, 'GET', '/audit/export');
  assert.equal(JSON.parse(exported.body()).session_id, 'visible');
});

test('HTTP /apply-plan：按审计序号生成方案，保留原始配置且只读', async () => {
  const entries = [
    { seq: 1, ts: '2026-12-29T01:00:00.000Z', session_id: 's1', event: 'tool_call', decision: 'allow', tool: 'read' },
    { seq: 2, ts: '2026-12-29T01:01:00.000Z', session_id: 's1', event: 'tool_call', decision: 'deny', tool: 'super_tool', reason: '未登记工具：super_tool', intent_tags: ['simple_qa'] },
  ];
  let flushed = 0;
  const audit = { recent: entries, listEntries: () => entries, flush: async () => { flushed += 1; } };
  const raw = { unknownTools: 'deny', auditDomainName: 'raw_domain', budget: { maxCalls: 30 } };
  const handler = createUiHandler({
    config: normalizeConfig({ auditDomainName: 'normalized_domain' }),
    rawConfig: raw,
    registry: createRegistry(),
    states: new Map(),
    audit,
  });

  const res = await call(handler, 'POST', '/apply-plan', JSON.stringify({ seq: 2 }));
  assert.equal(res.statusCode, 200);
  const data = res.json().data;
  assert.equal(data.available, true);
  assert.equal(data.seq, 2);
  assert.equal(data.tool, 'super_tool');
  assert.match(data.applyYaml, /super_tool/);
  assert.match(data.applyYaml, /auditDomainName: raw_domain/);
  assert.doesNotMatch(data.applyYaml, /normalized_domain/);
  assert.ok(data.changes.some((item) => item.path === 'scenarios.simple_qa.policy.allowTools'));
  assert.ok(data.diff.includes('+registryOverrides:'));
  assert.ok(flushed >= 1, '读取前应 flush 审计');
  assert.equal(entries.length, 2, '只读接口不得改动审计');

  // 允许调用没有纠偏建议：返回 available=false 而不是 500
  const allowRes = await call(handler, 'POST', '/apply-plan', JSON.stringify({ seq: 1 }));
  assert.equal(allowRes.statusCode, 200);
  assert.equal(allowRes.json().data.available, false);

  // 未知序号
  const missing = await call(handler, 'POST', '/apply-plan', JSON.stringify({ seq: 999 }));
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, 'AUDIT_NOT_FOUND');

  // 非法序号
  for (const bad of [{}, { seq: 0 }, { seq: -3 }, { seq: 'abc' }, { seq: 1.5 }, { seq: true }]) {
    const badRes = await call(handler, 'POST', '/apply-plan', JSON.stringify(bad));
    assert.equal(badRes.statusCode, 400, JSON.stringify(bad));
    assert.equal(badRes.json().code, 'INVALID_SEQ');
  }

  // 空请求体
  const empty = await call(handler, 'POST', '/apply-plan');
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().code, 'EMPTY_BODY');

  // 方法不允许
  const wrong = await call(handler, 'GET', '/apply-plan');
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.allow, 'POST');
});

test('看板前端：纠偏区具备「生成配置 diff」与「复制覆盖块」入口，且提示整体替换语义', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /apiRequest\('\/apply-plan'/);
  assert.match(source, /生成配置 diff/);
  assert.match(source, /复制覆盖块/);
  assert.match(source, /已复制/);
  assert.match(source, /覆盖块的 config 会整体替换/);
  assert.match(source, /navigator\.clipboard/);
  assert.match(source, /ta-apply-diff/);
});
