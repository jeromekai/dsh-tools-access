import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  createPolicyHistory,
  hashConfig,
  stableStringify,
  defaultHistoryPath,
  DEFAULT_MAX_VERSIONS,
} from '../lib/policy-history.js';
import { buildRollbackPlan } from '../lib/apply-plan.js';
import { createUiHandler, UI_ROUTE_PREFIX } from '../lib/ui-routes.js';
import { createRegistry } from '../lib/registry.js';
import { apply } from '../index.js';

function tempHistoryFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-hist-'));
  return { dir, file: path.join(dir, 'nested', 'versions.json') };
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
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

function makeRequest(method, urlPath, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(String(body), 'utf8')]);
  req.method = method;
  req.url = UI_ROUTE_PREFIX + urlPath;
  return req;
}

async function call(handler, method, urlPath, body) {
  const res = makeResponse();
  await handler(makeRequest(method, urlPath, body), res);
  return res;
}

const VERSION_A = {
  audit: false,
  budget: { maxCalls: 60, maxTokens: 60000 },
  scenarios: { coding: { approvalMode: 'deny' }, simple_qa: { approvalMode: 'deny' } },
};
const VERSION_B = {
  audit: false,
  budget: { maxCalls: 60, maxTokens: 60000 },
  scenarios: { coding: { approvalMode: 'ask' }, simple_qa: { approvalMode: 'deny' } },
};

test('stableStringify / hashConfig：键顺序无关，值不同则哈希不同', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), stableStringify({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  assert.equal(hashConfig({ a: 1, b: 2 }), hashConfig({ b: 2, a: 1 }));
  assert.notEqual(hashConfig({ a: 1 }), hashConfig({ a: 2 }));
  assert.notEqual(hashConfig({ a: [1, 2] }), hashConfig({ a: [2, 1] }), '数组顺序有意义');
});

test('defaultHistoryPath：遵循 DSH_TOOLS_ACCESS_HISTORY 与 DSH_HOME', () => {
  assert.equal(defaultHistoryPath({ DSH_TOOLS_ACCESS_HISTORY: 'X:/custom/v.json', DSH_HOME: 'Y:/home' }), 'X:/custom/v.json');
  const p = defaultHistoryPath({ DSH_HOME: 'Y:/home' });
  assert.match(p, /tools_access_history/);
  assert.match(p, /versions\.json$/);
});

test('record：相同配置键顺序不同也不产生新版本，只刷新 lastSeenAt', () => {
  const { dir, file } = tempHistoryFile();
  try {
    let now = 1_700_000_000_000;
    const history = createPolicyHistory({ path: file, clock: () => now });
    const first = history.record(VERSION_A);
    assert.equal(first.recorded, true);
    assert.equal(first.currentId, 'v1');
    const createdAt = first.version.createdAt;

    now += 60_000;
    const reordered = {
      scenarios: { simple_qa: { approvalMode: 'deny' }, coding: { approvalMode: 'deny' } },
      budget: { maxTokens: 60000, maxCalls: 60 },
      audit: false,
    };
    const second = history.record(reordered);
    assert.equal(second.recorded, false);
    assert.equal(second.unchanged, true);
    assert.equal(second.currentId, 'v1');
    const listing = history.list();
    assert.equal(listing.count, 1);
    assert.equal(listing.versions[0].createdAt, createdAt, 'createdAt 不变');
    assert.notEqual(listing.versions[0].lastSeenAt, createdAt, 'lastSeenAt 刷新');
    assert.equal(listing.currentId, 'v1');
  } finally {
    cleanup(dir);
  }
});

test('record：配置变化产生新版本并记录相对上一版本的 changes；校验失败或不可序列化被拒绝', () => {
  const { dir, file } = tempHistoryFile();
  try {
    let now = 1_700_000_000_000;
    const history = createPolicyHistory({ path: file, clock: () => now });
    history.record(VERSION_A);
    now += 1000;
    const res = history.record(VERSION_B);
    assert.equal(res.recorded, true);
    assert.equal(res.currentId, 'v2');
    assert.equal(res.version.changeCount, 1);
    assert.deepEqual(res.version.changes, [{
      path: 'scenarios.coding.approvalMode',
      kind: 'change',
      before: 'deny',
      after: 'ask',
    }]);
    // 非法输入不写版本
    assert.equal(history.record(null).recorded, false);
    assert.equal(history.record([1, 2]).recorded, false);
    assert.equal(history.record({ bad: 1n }).recorded, false);
    assert.equal(history.record({ bad: 1n }).reason, 'serialize-failed');
    assert.equal(history.list().count, 2);
  } finally {
    cleanup(dir);
  }
});

test('落盘与重载：createPolicyHistory 从已有文件恢复，版本与 currentId 一致', () => {
  const { dir, file } = tempHistoryFile();
  try {
    const writer = createPolicyHistory({ path: file });
    writer.record(VERSION_A);
    writer.record(VERSION_B);
    assert.equal(fs.existsSync(file), true);

    const reader = createPolicyHistory({ path: file });
    const listing = reader.list();
    assert.equal(listing.count, 2);
    assert.equal(listing.currentId, 'v2');
    assert.deepEqual(listing.versions.map((item) => item.id), ['v2', 'v1']);
    assert.equal(listing.versions[0].isCurrent, true);
    assert.equal(listing.versions[1].isCurrent, false);
    assert.deepEqual(reader.configFor('v1'), VERSION_A);
    assert.deepEqual(reader.configFor('v2'), VERSION_B);
    assert.equal(reader.configFor('v999'), null);
    assert.equal(listing.versions.some((item) => 'config' in item), false, '列表不暴露完整配置');
  } finally {
    cleanup(dir);
  }
});

test('有界历史：超过 maxVersions 裁剪最旧版本，新版本号继续递增', () => {
  const { dir, file } = tempHistoryFile();
  try {
    const history = createPolicyHistory({ path: file, maxVersions: 2 });
    assert.equal(history.maxVersions, 2);
    history.record({ budget: { maxCalls: 10 } });
    history.record({ budget: { maxCalls: 20 } });
    history.record({ budget: { maxCalls: 30 } });
    const listing = history.list();
    assert.equal(listing.count, 2);
    assert.deepEqual(listing.versions.map((item) => item.id), ['v3', 'v2']);
    assert.equal(history.configFor('v1'), null);
    assert.equal(history.configFor('v2').budget.maxCalls, 20);
    assert.equal(listing.versions[0].changes[0].path, 'budget.maxCalls');
    assert.equal(listing.versions[0].changes[0].before, 20);
    assert.equal(listing.versions[0].changes[0].after, 30);
    assert.equal(DEFAULT_MAX_VERSIONS, 30);
  } finally {
    cleanup(dir);
  }
});

test('历史写入失败时报告内存状态；下次写入成功后恢复', () => {
  const { dir, file } = tempHistoryFile();
  try {
    fs.writeFileSync(path.dirname(file), '阻止创建同名目录', 'utf8');
    const history = createPolicyHistory({ path: file, logger: { warn() {} } });
    history.record(VERSION_A);
    assert.equal(history.list().storage, 'memory');
    assert.equal(history.list().writeFailed, true);
    fs.unlinkSync(path.dirname(file));
    history.record(VERSION_A);
    assert.equal(history.list().storage, 'file');
    assert.equal(history.list().writeFailed, false);
    assert.deepEqual(createPolicyHistory({ path: file }).configFor('v1'), VERSION_A);
  } finally {
    cleanup(dir);
  }
});

test('内存模式与损坏文件：不写盘、按空历史继续', () => {
  const memory = createPolicyHistory({ path: ':memory:' });
  memory.record(VERSION_A);
  assert.equal(memory.list().storage, 'memory');
  assert.equal(memory.list().count, 1);

  const { dir, file } = tempHistoryFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not valid json', 'utf8');
    const broken = createPolicyHistory({ path: file });
    assert.equal(broken.list().count, 0);
    const res = broken.record(VERSION_B);
    assert.equal(res.recorded, true);
    assert.equal(res.currentId, 'v1');
    const reread = createPolicyHistory({ path: file });
    assert.equal(reread.list().count, 1);
    assert.deepEqual(reread.configFor('v1'), VERSION_B);
  } finally {
    cleanup(dir);
  }
});

test('buildRollbackPlan：生成从当前到目标版本的 diff 与完整覆盖块；无需回滚时 noop', () => {
  const plan = buildRollbackPlan({
    currentConfig: VERSION_B,
    targetConfig: VERSION_A,
    targetId: 'v1',
    currentId: 'v2',
  });
  assert.equal(plan.available, true);
  assert.equal(plan.targetId, 'v1');
  assert.equal(plan.currentId, 'v2');
  assert.equal(plan.noop, false);
  assert.deepEqual(plan.changes, [{ path: 'scenarios.coding.approvalMode', kind: 'change', before: 'ask', after: 'deny' }]);
  assert.match(plan.diff, /^-    approvalMode: ask$/m);
  assert.match(plan.diff, /^\+    approvalMode: deny$/m);
  assert.match(plan.applyYaml, /^- id: tools-access$/m);
  assert.match(plan.applyYaml, /audit: false/);
  assert.match(plan.applyYaml, /simple_qa/);
  assert.match(plan.applyYaml, /approvalMode: deny/);

  const noop = buildRollbackPlan({ currentConfig: VERSION_A, targetConfig: VERSION_A, targetId: 'v1', currentId: 'v1' });
  assert.equal(noop.available, true);
  assert.equal(noop.noop, true);
  assert.deepEqual(noop.changes, []);
  assert.equal(noop.diff, '');
  assert.ok(noop.warnings.some((item) => /无需回滚/.test(item)));

  const missing = buildRollbackPlan({ currentConfig: VERSION_A, targetConfig: null, targetId: 'v9' });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /不存在|裁剪/);

  const invalid = buildRollbackPlan({ currentConfig: VERSION_A, targetConfig: { budget: 'oops' }, targetId: 'v1' });
  assert.equal(invalid.available, false);
  assert.ok(Array.isArray(invalid.errors) && invalid.errors.length > 0);
});

test('HTTP 路由：版本列表与回滚方案（只读、校验 id、404/400/405）', async () => {
  const { dir, file } = tempHistoryFile();
  try {
    let now = 1_700_000_000_000;
    const history = createPolicyHistory({ path: file, clock: () => now });
    history.record(VERSION_A);
    now += 60_000;
    history.record(VERSION_B);
    const handler = createUiHandler({
      config: VERSION_B,
      rawConfig: VERSION_B,
      policyHistory: history,
      registry: createRegistry(),
      states: new Map(),
      audit: { recent: [], listEntries: () => [], flush: async () => {} },
    });

    const list = await call(handler, 'GET', '/policy-versions');
    assert.equal(list.statusCode, 200);
    const listing = list.json().data;
    assert.equal(listing.available, true);
    assert.equal(listing.count, 2);
    assert.equal(listing.currentId, 'v2');
    assert.deepEqual(listing.versions.map((item) => item.id), ['v2', 'v1']);
    assert.equal(listing.versions[0].isCurrent, true);
    assert.equal(listing.versions[1].isCurrent, false);
    assert.equal(listing.versions.some((item) => 'config' in item), false);
    assert.equal(listing.versions[0].changeCount, 1);
    assert.equal(listing.versions[1].lastSeenAt, new Date(1_700_000_000_000).toISOString());

    const head = await call(handler, 'HEAD', '/policy-versions');
    assert.equal(head.statusCode, 200);
    assert.equal(head.body(), '');

    const rollback = await call(handler, 'POST', '/policy-versions/rollback-plan', JSON.stringify({ id: 'v1' }));
    assert.equal(rollback.statusCode, 200);
    const plan = rollback.json().data;
    assert.equal(plan.available, true);
    assert.equal(plan.impact.sampled, 0);
    assert.equal(plan.targetId, 'v1');
    assert.equal(plan.noop, false);
    assert.ok(plan.applyYaml.includes('approvalMode: deny'));
    assert.ok(plan.diff.includes('-    approvalMode: ask'));
    assert.ok(plan.diff.includes('+    approvalMode: deny'));
    assert.ok(plan.changes.some((item) => item.path === 'scenarios.coding.approvalMode'));

    const current = await call(handler, 'POST', '/policy-versions/rollback-plan', JSON.stringify({ id: 'v2' }));
    assert.equal(current.statusCode, 200);
    assert.equal(current.json().data.noop, true);
    assert.ok(current.json().data.warnings.some((item) => /无需回滚/.test(item)));

    const unknown = await call(handler, 'POST', '/policy-versions/rollback-plan', JSON.stringify({ id: 'v99' }));
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.json().code, 'VERSION_NOT_FOUND');

    for (const bad of [{}, { id: '' }, { id: 7 }, { id: 'x'.repeat(65) }]) {
      const res = await call(handler, 'POST', '/policy-versions/rollback-plan', JSON.stringify(bad));
      assert.equal(res.statusCode, 400, JSON.stringify(bad));
      assert.equal(res.json().code, 'INVALID_VERSION_ID');
    }

    const wrongMethod1 = await call(handler, 'POST', '/policy-versions', '{}');
    assert.equal(wrongMethod1.statusCode, 405);
    assert.equal(wrongMethod1.headers.allow, 'GET, HEAD');
    const wrongMethod2 = await call(handler, 'GET', '/policy-versions/rollback-plan');
    assert.equal(wrongMethod2.statusCode, 405);
    assert.equal(wrongMethod2.headers.allow, 'POST');

    // 未注入历史时优雅降级
    const bare = createUiHandler({ config: VERSION_A, registry: createRegistry(), states: new Map() });
    const bareList = await call(bare, 'GET', '/policy-versions');
    assert.equal(bareList.statusCode, 200);
    assert.equal(bareList.json().data.available, false);
    assert.deepEqual(bareList.json().data.versions, []);
    const bareRollback = await call(bare, 'POST', '/policy-versions/rollback-plan', JSON.stringify({ id: 'v1' }));
    assert.equal(bareRollback.statusCode, 404);
    assert.equal(bareRollback.json().code, 'VERSION_NOT_FOUND');
  } finally {
    cleanup(dir);
  }
});

function makeApplyContext() {
  const handlers = new Map();
  return {
    logger: { warn() {}, info() {}, debug() {} },
    get() { return undefined; },
    tools: {
      guard() { return () => {}; },
      getAll() { return ['read', 'write']; },
      names() { return { known: new Set(['read', 'write']), restrictable: new Set(['read', 'write']) }; },
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    effect(fn) { fn(); return () => {}; },
  };
}

test('apply 接线：启动/重载登记策略版本，相同配置不重复，变化后产生新版本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-hist-apply-'));
  const file = path.join(dir, 'versions.json');
  const previousHistory = process.env.DSH_TOOLS_ACCESS_HISTORY;
  const previousLedger = process.env.DSH_TOOLS_ACCESS_LEDGER;
  process.env.DSH_TOOLS_ACCESS_HISTORY = file;
  process.env.DSH_TOOLS_ACCESS_LEDGER = ':memory:';
  try {
    apply(makeApplyContext(), { llmFallback: false, audit: false, budget: { maxCalls: 12, maxTokens: 3400 } });
    const first = createPolicyHistory({ path: file });
    assert.equal(first.list().count, 1);
    assert.equal(first.list().currentId, 'v1');
    assert.deepEqual(first.configFor('v1'), { llmFallback: false, audit: false, budget: { maxCalls: 12, maxTokens: 3400 } });

    // 同配置、不同键顺序重载：不产生新版本
    apply(makeApplyContext(), { budget: { maxTokens: 3400, maxCalls: 12 }, audit: false, llmFallback: false });
    const second = createPolicyHistory({ path: file });
    assert.equal(second.list().count, 1);

    // 配置变化：产生 v2 并记录 changes
    apply(makeApplyContext(), { llmFallback: false, audit: false, budget: { maxCalls: 24, maxTokens: 3400 } });
    const third = createPolicyHistory({ path: file });
    const listing = third.list();
    assert.equal(listing.count, 2);
    assert.equal(listing.currentId, 'v2');
    assert.equal(listing.versions[0].changes.some((item) => item.path === 'budget.maxCalls' && item.before === 12 && item.after === 24), true);
    assert.deepEqual(third.configFor('v1'), { llmFallback: false, audit: false, budget: { maxCalls: 12, maxTokens: 3400 } });
  } finally {
    if (previousHistory === undefined) delete process.env.DSH_TOOLS_ACCESS_HISTORY;
    else process.env.DSH_TOOLS_ACCESS_HISTORY = previousHistory;
    if (previousLedger === undefined) delete process.env.DSH_TOOLS_ACCESS_LEDGER;
    else process.env.DSH_TOOLS_ACCESS_LEDGER = previousLedger;
    cleanup(dir);
  }
});

test('看板前端：新增「策略版本」页签与回滚覆盖块入口', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(source, /id: 'versions', label: '策略版本'/);
  assert.match(source, /apiRequest\('\/policy-versions'\)/);
  assert.match(source, /apiRequest\('\/policy-versions\/rollback-plan'/);
  assert.match(source, /生成回滚覆盖块/);
  assert.match(source, /复制覆盖块/);
  assert.match(source, /回滚到 ' \+ selected\.id/);
  assert.match(source, /ta-version-item/);
});
