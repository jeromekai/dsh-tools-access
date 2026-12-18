/**
 * Phase 10 一致性验证 v4：配置对齐生产 + 排除 escape + 逐工具决策比对 + 样本去重 + 自检。
 *
 * v1/v2 的方法论问题：拿 2026-12-15 的审计去比 2026-12-16 的代码，属跨版本比较；
 *   并按 turn 整轮回填 escape，把序号在 restrict 之后的 escape 也算进来，导致假差异。
 * v3 修正为"只取带 capability_set 的当前版本记录"，但仍有四个测量口径缺陷，v4 逐个修：
 *
 *   缺陷 1 配置与生产不一致：v3 写死 llmFallback:false，而生产 index.js 的
 *          apply(ctx, rawConfig = {}) 走 normalizeConfig({}) = DEFAULT_CONFIG。
 *          v4 改为从 profile patch 里读 `- id: tools-access` 的 config；读不到/解析失败
 *          一律回退 {}（并在输出里显式说明，不静默）。头部打印关键字段，配置漂移一眼可见。
 *   缺陷 2 未排除 escape 轮次：同 session + turn 内若存在 escape 且其 seq <= restrict.seq，
 *          该 restrict 记为 excluded-escape，单列，不计入严格相等分子分母。
 *          （seq 更大的 escape 发生在 restrict 之后，不影响该条快照，不排除。）
 *   缺陷 3 只比集合不比决策：新增逐工具决策比对。真实取值先做去重统计，映射规则只基于
 *          真实观测到的 {allow, ask, deny}；预算类 deny 与 universe 缺失单列，不混入策略结论；
 *          nested（PTC 内层调用）单独统计，不进根调用总数。
 *   缺陷 4 样本量被夸大：按 (allowed_tools, capability_set, intent_tags) 签名去重，
 *          输出每个签名的记录数，并明确打印"有效独立样本 = N"。
 *   缺陷 5 比对器未验证：--selftest 用合成 fixture 证明比对器不是恒真（含反向断言）。
 *
 * 严格重建口径（同 v3，保持可比）：
 *     available  = 记录的 allowed_tools ∪ deny_tools（当时的 universe）
 *     capability = 记录的 capability_set（当时的会话能力集）
 *     tags       = 记录的 intent_tags
 *   然后 computeTurnContext 重算，比对 allowed_tools 集合是否完全相等。
 *
 * 用法（Node 侧一律通过 Electron 的 ELECTRON_RUN_AS_NODE 运行，不用系统 node）：
 *   phase10-consistency.mjs [审计目录] [--profile=<profile目录>]
 *   phase10-consistency.mjs --selftest
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createRegistry } from '../../lib/registry.js';
import { normalizeConfig, effectiveForIntent } from '../../lib/config.js';
import { computeTurnContext } from '../../lib/context.js';
import { normalizeTags } from '../../lib/intent.js';

const DEFAULT_AUDIT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';
const DEFAULT_PROFILE_DIR = 'D:\\DSHData\\.dsh\\profiles\\desktop';

/** 审计里真实观测到的 tool_call.decision 取值（运行时动态核对，不预设）。 */
const KNOWN_DECISIONS = ['allow', 'ask', 'deny'];

// ---------------------------------------------------------------- 配置来源

/**
 * 从 profile patch（YAML 列表）里读 `- id: tools-access` 条目的 config。
 * 生产 index.js 是 apply(ctx, rawConfig = {})，即无配置时走 DEFAULT_CONFIG；
 * 因此"读不到"必须回退 {}，而不是猜一份配置。
 */
export function loadProductionConfig(profileDir = DEFAULT_PROFILE_DIR) {
  const patchPath = join(profileDir, 'cordis.patch.yml');
  const result = {
    patchPath,
    profileDir,
    source: 'defaults',
    rawConfig: {},
    note: '',
    entryFound: false,
  };
  if (!existsSync(patchPath)) {
    result.note = `未找到 ${patchPath}，按生产默认配置 normalizeConfig({}) 计`;
    return result;
  }
  let doc;
  try {
    const yamlPath = join(profileDir, 'node_modules', 'js-yaml');
    if (!existsSync(yamlPath)) throw new Error(`未找到 ${yamlPath}`);
    const require = createRequire(join(profileDir, '__probe_require__.js'));
    const yaml = require(yamlPath);
    const text = readFileSync(patchPath, 'utf8');
    doc = yaml.load(text);
  } catch (error) {
    result.note = `profile patch 解析失败，已回退 {}（原因：${error?.message ?? String(error)}）`;
    return result;
  }
  if (!Array.isArray(doc)) {
    result.note = `profile patch 顶层不是 YAML 数组（实际为 ${typeof doc}），已回退 {}`;
    return result;
  }
  const entry = doc.find((item) => item && typeof item === 'object' && item.id === 'tools-access');
  if (!entry) {
    result.note = 'profile patch 中没有 `- id: tools-access` 配置块（生产实际即默认配置）';
    return result;
  }
  result.entryFound = true;
  result.source = 'profile-patch';
  result.rawConfig = entry.config && typeof entry.config === 'object' ? entry.config : {};
  result.note = '已从 profile patch 读取 tools-access 配置';
  return result;
}

function printConfigHeader(loaded, config) {
  console.log('--- 配置来源（缺陷 1：必须与生产一致）---');
  console.log(`配置来源: ${loaded.source}${loaded.source === 'profile-patch' ? '（' + loaded.patchPath + ' → id: tools-access）' : '（normalizeConfig({}) = DEFAULT_CONFIG）'}`);
  console.log(`说明: ${loaded.note}`);
  if (loaded.entryFound) console.log(`patch 内 config 键: ${Object.keys(loaded.rawConfig).sort().join(', ') || '(空对象)'}`);
  console.log(`llmFallback: ${config.llmFallback}`);
  console.log(`approvalMode: ${config.approvalMode}`);
  console.log(`budget.maxCalls/maxTokens: ${config.budget.maxCalls} / ${config.budget.maxTokens}（warnRatio ${config.budget.warnRatio}）`);
  console.log(`sessionBudget: ${config.sessionBudget ? JSON.stringify(config.sessionBudget) : '不存在（null）'}`);
  console.log(`onBudgetExceeded: ${config.onBudgetExceeded}；capabilityGuard: ${config.capabilityGuard}；scenarios: ${Object.keys(config.scenarios).length} 个`);
  console.log(`policy.allowTools: [${config.policy.allowTools.join(', ')}]；policy.denyTools: [${config.policy.denyTools.join(', ')}]；escapeHatch: ${config.policy.escapeHatch}`);
}

// ---------------------------------------------------------------- 纯比对器（可被 selftest 直接验证）

function toSortedList(value) {
  return Array.isArray(value) ? [...value].sort() : [];
}

/** 集合比对：预测集合 vs 记录集合。返回差异，用于判定 pass/fail。 */
export function compareAllowedSets(predictedList, actualList) {
  const predicted = new Set(Array.isArray(predictedList) ? predictedList : []);
  const actual = new Set(Array.isArray(actualList) ? actualList : []);
  const onlyPredicted = [...predicted].filter((x) => !actual.has(x)).sort();
  const onlyActual = [...actual].filter((x) => !predicted.has(x)).sort();
  return {
    ok: onlyPredicted.length === 0 && onlyActual.length === 0,
    predictedSize: predicted.size,
    actualSize: actual.size,
    onlyPredicted,
    onlyActual,
  };
}

/**
 * 逐工具决策映射（规则只基于真实观测到的取值）。
 *   allow : 在预测 allowedTools 内，且不需要审批
 *   ask   : 在预测 allowedTools 内，但 requiresApproval 或 risk=high（且非 proposalExempt）
 *   deny  : 不在预测 allowedTools 内
 */
export function predictAction(tool, allowedSet, registry) {
  const set = allowedSet instanceof Set ? allowedSet : new Set(allowedSet ?? []);
  if (!set.has(tool)) return 'deny';
  const meta = registry.metadataFor(tool);
  if (meta.requiresApproval) return 'ask';
  if (meta.risk === 'high' && !meta.proposalExempt) return 'ask';
  return 'allow';
}

/**
 * 单条真实 tool_call 的归类。
 * 返回 verdict：
 *   agree / disagree        —— 策略判定维度的一致 / 不一致
 *   unmapped                —— 真实 decision 取值不在已知集合内（不猜）
 *   budget                  —— 真实 deny 来自预算（本比对不建模配额消耗，单列）
 *   universe-miss           —— 工具不在该快照的 universe 内（快照外新增工具，单列）
 */
export function classifyRealDecision(call, allowedSet, universeSet, registry) {
  const real = typeof call?.decision === 'string' ? call.decision : '';
  const reason = String(call?.reason ?? '');
  if (!KNOWN_DECISIONS.includes(real)) {
    return { verdict: 'unmapped', real, predicted: null, reason };
  }
  if (real === 'deny' && /预算/.test(reason)) {
    return { verdict: 'budget', real, predicted: null, reason };
  }
  const tool = String(call?.tool ?? '');
  if (!universeSet.has(tool)) {
    return { verdict: 'universe-miss', real, predicted: null, reason };
  }
  const predicted = predictAction(tool, allowedSet, registry);
  return { verdict: predicted === real ? 'agree' : 'disagree', real, predicted, reason };
}

/** nested 判定：tool_call 记录本身没有 nested 字段，只有 tool_result 有；
 *  实测内层 PTC 调用的 call_id 形如 `call_xx...:ptc:N`，以此推导并统计。 */
export function isNestedCall(call) {
  if (call && call.nested === true) return true;
  return /:ptc:\d+$/.test(String(call?.call_id ?? ''));
}

// ---------------------------------------------------------------- 审计读取

function loadRecords(dir) {
  const out = [];
  for (const name of readdirSync(dir).filter((n) => /^\d{12}\.json$/.test(n)).sort()) {
    try {
      const wrapper = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
      rec.__file = name;
      out.push(rec);
    } catch { /* 单条损坏跳过 */ }
  }
  return out;
}

const bySeq = (a, b) => Number(a?.seq ?? 0) - Number(b?.seq ?? 0);
const turnOf = (rec) => (rec?.turn === undefined || rec?.turn === null ? '' : String(rec.turn));
const sessionOf = (rec) => String(rec?.session_id ?? '');
const groupKey = (rec) => `${sessionOf(rec)}|${turnOf(rec)}`;

function indexBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function buildContext(rec, config, registry) {
  const universe = [...new Set([...(rec.allowed_tools ?? []), ...(rec.deny_tools ?? [])])];
  const tags = normalizeTags(rec.intent_tags ?? []);
  const effective = effectiveForIntent(config, tags);
  const ctx = computeTurnContext({
    previousCapabilitySet: rec.capability_set,
    tags: normalizeTags([...tags, ...(Array.isArray(effective.capabilities) ? effective.capabilities : [])]),
    entry: 'simple_qa',
    registry,
    policyConfig: effective.policy,
    available: universe,
    budget: effective.budget,
    sessionBudget: effective.sessionBudget,
    approvalMode: effective.approvalMode,
    scenario: effective.scenario,
    messages: '',
  });
  return { universe, tags, effective, ctx };
}

function tally() {
  return {
    compared: 0, agree: 0, disagree: 0, unmapped: 0, budget: 0, universeMiss: 0,
    root: { compared: 0, agree: 0, disagree: 0 },
    nested: { compared: 0, agree: 0, disagree: 0 },
    details: [],
  };
}

function scoreCall(target, call, snapshot, registry) {
  const allowedSet = snapshot.predicted;
  const universeSet = new Set(snapshot.universe);
  const res = classifyRealDecision(call, allowedSet, universeSet, registry);
  target.compared += 1;
  const bucket = isNestedCall(call) ? target.nested : target.root;
  bucket.compared += 1;
  if (res.verdict === 'agree') { target.agree += 1; bucket.agree += 1; }
  if (res.verdict === 'disagree') { target.disagree += 1; bucket.disagree += 1; }
  if (res.verdict === 'unmapped') target.unmapped += 1;
  if (res.verdict === 'budget') target.budget += 1;
  if (res.verdict === 'universe-miss') target.universeMiss += 1;
  if (target.details.length < 40 && res.verdict !== 'agree') {
    target.details.push({
      seq: call.seq, tool: call.tool, real: res.real, predicted: res.predicted,
      verdict: res.verdict, nested: isNestedCall(call), reason: res.reason.slice(0, 90),
    });
  }
  return res;
}

function printTally(label, t) {
  const denom = t.compared;
  console.log(`\n${label}`);
  console.log(`  可比调用: ${denom}（根调用 ${t.root.compared} / nested ${t.nested.compared}）`);
  console.log(`  一致: ${t.agree} / ${denom}；不一致: ${t.disagree}；unmapped: ${t.unmapped}；预算类: ${t.budget}；universe 缺失: ${t.universeMiss}`);
  console.log(`  根调用: 一致 ${t.root.agree} / ${t.root.compared}，不一致 ${t.root.disagree}`);
  console.log(`  nested: 一致 ${t.nested.agree} / ${t.nested.compared}，不一致 ${t.nested.disagree}（单独统计，不并入总数结论）`);
  if (t.details.length) {
    console.log('  明细（最多 40 条）:');
    for (const d of t.details) console.log('    ' + JSON.stringify(d));
  }
}

// ---------------------------------------------------------------- 自检

function selftest(config, registry) {
  console.log('=== Phase 10 一致性 v4 —— 比对器自检（--selftest）===');
  console.log(`配置来源: defaults/profile 无关（自检只验证比对器，不做真实重建）`);
  console.log(`llmFallback: ${config.llmFallback}（自检不依赖此字段）`);
  const results = [];

  // fixture (a)：预测与记录完全一致 → 必须 pass
  {
    const actual = ['read', 'glob', 'grep'];
    const predicted = ['grep', 'read', 'glob'];
    const cmp = compareAllowedSets(predicted, actual);
    results.push({
      name: '(a) 预测与记录完全一致 → 必须判 pass',
      expect: 'ok=true',
      got: `ok=${cmp.ok} onlyPredicted=[${cmp.onlyPredicted}] onlyActual=[${cmp.onlyActual}]`,
      ok: cmp.ok === true,
    });
  }

  // fixture (b)：预测少一个工具 → 必须判 mismatch 并指出缺哪个
  {
    const actual = ['read', 'glob', 'grep', 'pwsh'];
    const predicted = ['read', 'glob', 'grep'];
    const cmp = compareAllowedSets(predicted, actual);
    const named = cmp.onlyActual.includes('pwsh');
    results.push({
      name: '(b) 预测少一个工具 pwsh → 必须判 mismatch 并指出 pwsh',
      expect: 'ok=false 且 onlyActual 含 pwsh',
      got: `ok=${cmp.ok} onlyActual=[${cmp.onlyActual}]`,
      ok: cmp.ok === false && named,
    });
  }

  // fixture (c)：逐决策——真实 allow，预测 deny → 必须判出决策不一致
  {
    // read 是 baseAllow 低风险工具；给它一个空 allowedTools 即预测 deny。
    const call = { seq: 1, tool: 'read', decision: 'allow', reason: '策略允许', call_id: 'call_00_selftest' };
    const res = classifyRealDecision(call, new Set(), new Set(['read', 'glob']), registry);
    results.push({
      name: '(c) 真实 allow / 预测 deny → 必须判 disagree',
      expect: "verdict='disagree'，predicted='deny'",
      got: `verdict=${res.verdict} predicted=${res.predicted} real=${res.real}`,
      ok: res.verdict === 'disagree' && res.predicted === 'deny',
    });
    // 反向对照：真实 deny / 预测 allow 也必须判出（防止只在一个方向上恒真）
    const call2 = { seq: 2, tool: 'read', decision: 'deny', reason: '工具 read 未在本轮允许列表中', call_id: 'call_01_selftest' };
    const res2 = classifyRealDecision(call2, new Set(['read']), new Set(['read']), registry);
    results.push({
      name: '(c2) 反向：真实 deny / 预测 allow → 必须判 disagree',
      expect: "verdict='disagree'，predicted='allow'",
      got: `verdict=${res2.verdict} predicted=${res2.predicted} real=${res2.real}`,
      ok: res2.verdict === 'disagree' && res2.predicted === 'allow',
    });
  }

  // fixture (d)：escape 时间序——只排除 seq <= restrict.seq 的 escape
  {
    const restrict = { seq: 100, session_id: 's1', turn: '3' };
    const before = { seq: 90, session_id: 's1', turn: '3' };
    const after = { seq: 120, session_id: 's1', turn: '3' };
    const otherTurn = { seq: 50, session_id: 's1', turn: '4' };
    const excludedBefore = isExcludedByEscape(restrict, new Map([[groupKey(restrict), 90]]));
    const excludedAfter = isExcludedByEscape(restrict, new Map([[groupKey(restrict), 120]]));
    const excludedOtherTurn = isExcludedByEscape(restrict, new Map([[groupKey(otherTurn), 50]]));
    void before; void after;
    results.push({
      name: '(d) escape 时间序：seq<=restrict 才排除',
      expect: 'before=true, after=false, 其他轮次=false',
      got: `before=${excludedBefore} after=${excludedAfter} otherTurn=${excludedOtherTurn}`,
      ok: excludedBefore === true && excludedAfter === false && excludedOtherTurn === false,
    });
  }

  let allOk = true;
  for (const r of results) {
    console.log(`${r.ok ? '[PASS]' : '[FAIL]'} ${r.name}`);
    console.log(`        预期: ${r.expect}`);
    console.log(`        实际: ${r.got}`);
    if (!r.ok) allOk = false;
  }
  console.log(`\n自检结论: ${allOk ? '全部符合预期（' + results.length + '/' + results.length + '）' : '存在不符合预期的 fixture，退出码 1'}`);
  return allOk;
}

// ---------------------------------------------------------------- escape 排除

function escapeIndex(escapes) {
  const map = new Map();
  for (const rec of escapes) {
    const key = groupKey(rec);
    const seq = Number(rec.seq ?? 0);
    const prev = map.get(key);
    if (prev === undefined || seq < prev) map.set(key, seq);
  }
  return map;
}

/**
 * 缺陷 2：同 session + turn 内存在 escape 且 seq <= restrict.seq → 该快照受逃生口影响，排除。
 * seq 更大的 escape 发生在快照之后，不能回填到快照（v2 的时间序错误）。
 */
export function isExcludedByEscape(rec, escapeMinSeq) {
  const min = escapeMinSeq.get(groupKey(rec));
  if (min === undefined) return false;
  return min <= Number(rec.seq ?? 0);
}

// ---------------------------------------------------------------- 主流程

function main() {
  const args = process.argv.slice(2);
  const selftestMode = args.includes('--selftest');
  const profileArg = args.find((a) => a.startsWith('--profile='));
  const positional = args.filter((a) => !a.startsWith('--'));

  const loaded = loadProductionConfig(profileArg ? profileArg.slice('--profile='.length) : DEFAULT_PROFILE_DIR);
  // 生产口径：apply(ctx, rawConfig = {}) → normalizeConfig(rawConfig)
  const config = normalizeConfig(loaded.rawConfig);
  const registry = createRegistry(config.registryOverrides);

  if (selftestMode) {
    const ok = selftest(config, registry);
    process.exit(ok ? 0 : 1);
  }

  const dir = positional[0] ?? DEFAULT_AUDIT_DIR;
  console.log('=== Phase 10 一致性 v4（配置对齐生产 + 排除 escape + 逐决策比对）===');
  console.log(`数据目录: ${dir}`);
  printConfigHeader(loaded, config);

  const records = loadRecords(dir);
  const restricts = records.filter((r) => r.event === 'restrict');
  const toolCalls = records.filter((r) => r.event === 'tool_call');
  const escapes = records.filter((r) => r.event === 'escape');
  const grants = records.filter((r) => r.event === 'capability_grant');

  console.log('\n--- 审计概况 ---');
  console.log(`总记录: ${records.length}`);
  const eventCounts = {};
  for (const r of records) eventCounts[String(r.event)] = (eventCounts[String(r.event)] ?? 0) + 1;
  console.log('事件分布: ' + Object.entries(eventCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', '));

  // 缺陷 3 前置：真实观测到的 tool_call 结构与取值
  console.log('\n--- tool_call 真实结构与取值（不猜测）---');
  const decisionCounts = {};
  for (const c of toolCalls) decisionCounts[String(c.decision)] = (decisionCounts[String(c.decision)] ?? 0) + 1;
  console.log('decision 取值去重: ' + Object.entries(decisionCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', '));
  const hasField = (name) => toolCalls.some((c) => Object.prototype.hasOwnProperty.call(c, name));
  console.log(`字段: tool=${hasField('tool')}, call_id=${hasField('call_id')}, nested=${hasField('nested')}, deny_reason=${hasField('deny_reason')}, visible_reason=${hasField('visible_reason')}, estimated_tokens=${hasField('estimated_tokens')}`);
  const denyReasons = {};
  for (const c of toolCalls.filter((x) => x.decision === 'deny')) {
    const key = /预算/.test(String(c.reason)) ? `预算类：${String(c.reason).replace(/\d+\/\d+/, 'N/M')}` : String(c.reason);
    denyReasons[key] = (denyReasons[key] ?? 0) + 1;
  }
  console.log('deny 原因分类:');
  for (const [k, v] of Object.entries(denyReasons).sort((a, b) => b[1] - a[1])) console.log(`  ${v} × ${k}`);
  const nestedByCallId = toolCalls.filter((c) => isNestedCall(c)).length;
  const toolResults = records.filter((r) => r.event === 'tool_result');
  const nestedByResult = toolResults.filter((r) => r.nested === true).length;
  console.log(`nested 推导: tool_call 无 nested 字段；call_id 含 ':ptc:N' 的 ${nestedByCallId} 条；tool_result.nested=true 的 ${nestedByResult} 条（两者一致 → 用 call_id 推导内层调用）`);

  // 同版本判据：带 capability_set 字段（Phase 10A 之后才写入）
  const sameVersion = restricts.filter((r) => (
    Array.isArray(r.capability_set) && r.capability_set.length > 0
    && Array.isArray(r.allowed_tools)
    && Array.isArray(r.deny_tools)
  ));
  console.log('\n--- 样本口径 ---');
  console.log(`restrict 记录: ${restricts.length}`);
  console.log(`同版本可严格比对记录（带 capability_set）: ${sameVersion.length}`);

  // 缺陷 2：escape 排除
  const escMin = escapeIndex(escapes);
  const excluded = [];
  const included = [];
  for (const rec of sameVersion) {
    if (isExcludedByEscape(rec, escMin)) excluded.push(rec);
    else included.push(rec);
  }
  console.log(`\n--- escape 轮次排除（缺陷 2）---`);
  console.log(`escape 事件: ${escapes.length} 条，涉及 ${new Set(escapes.map(groupKey)).size} 个 session|turn 组合`);
  console.log(`判定规则: 同 session + turn 内存在 escape 且 escape.seq <= restrict.seq → excluded-escape`);
  console.log(`排除: ${excluded.length} 条；不排除（seq 更大的 escape 不回填）: ${(sameVersion.length - included.length) === 0 ? '无' : (sameVersion.length - included.length) + ' 条'}`);
  if (excluded.length === 0) {
    console.log('被排除的 escape 记录清单: 无（本次同版本记录所在 session|turn 内没有 seq<=restrict.seq 的 escape）');
    const sameSessionEscapes = escapes.filter((e) => new Set(sameVersion.map(sessionOf)).has(sessionOf(e)));
    console.log(`交叉核对: 同版本记录所在 session 内的 escape 共 ${sameSessionEscapes.length} 条` +
      (sameSessionEscapes.length ? '（其 turn 与本轮快照不同，按规则不排除）' : '（该 session 无 escape 事件）'));
  } else {
    console.log('被排除的 escape 记录清单:');
    for (const rec of excluded) {
      const escSeq = escMin.get(groupKey(rec));
      console.log(`  seq=${rec.seq} session=${sessionOf(rec)} turn='${turnOf(rec)}' escape_seq=${escSeq} capability_set=[${(rec.capability_set ?? []).join(',')}]`);
    }
  }
  console.log(`排除后进入严格比对: ${included.length}`);
  const excludedSet = new Set(excluded.map((r) => r.__file));

  if (included.length === 0) {
    console.log('\n结论: 排除 escape 后样本为 0，无法判定 Phase 10 一致性。不给出任何通过结论。');
    process.exit(0);
  }

  // 严格重建 + 集合比对
  const snapshots = [];
  const failures = [];
  for (const rec of included) {
    let built;
    try {
      built = buildContext(rec, config, registry);
    } catch (error) {
      failures.push({ seq: rec.seq, error: error?.message ?? String(error) });
      continue;
    }
    snapshots.push({
      rec,
      universe: built.universe,
      ctx: built.ctx,
      predicted: new Set(built.ctx.allowedTools),
      actual: new Set(rec.allowed_tools),
      effective: built.effective,
    });
  }

  let setPass = 0;
  for (const snap of snapshots) {
    const cmp = compareAllowedSets([...snap.predicted], [...snap.actual]);
    snap.setCompare = cmp;
    if (cmp.ok) setPass += 1;
    else {
      failures.push({
        seq: snap.rec.seq, ts: snap.rec.ts, session: sessionOf(snap.rec), turn: turnOf(snap.rec),
        capability_set: snap.rec.capability_set, intent_tags: snap.rec.intent_tags,
        universeSize: snap.universe.length, actualSize: cmp.actualSize, predictedSize: cmp.predictedSize,
        onlyPredicted: cmp.onlyPredicted, onlyActual: cmp.onlyActual,
      });
    }
  }

  console.log('\n--- 集合比对（allowed_tools 完全相等）---');
  console.log(`严格相等: ${setPass} / ${snapshots.length}`);
  if (failures.length) {
    console.log(`不一致/异常: ${failures.length}`);
    for (const f of failures) console.log('  ' + JSON.stringify(f));
  } else {
    console.log('集合维度未发现不一致。注意：这不等于"已验证充分"，样本量与决策维度见下。');
  }

  // 缺陷 4：签名去重
  const sigMap = new Map();
  for (const snap of snapshots) {
    const key = [
      toSortedList(snap.rec.allowed_tools).join(','),
      toSortedList(snap.rec.capability_set).join(','),
      toSortedList(snap.rec.intent_tags).join(','),
    ].join('||');
    if (!sigMap.has(key)) {
      sigMap.set(key, {
        count: 0,
        seqs: [],
        allowedSize: snap.actual.size,
        capability_set: toSortedList(snap.rec.capability_set),
        intent_tags: toSortedList(snap.rec.intent_tags),
      });
    }
    const entry = sigMap.get(key);
    entry.count += 1;
    entry.seqs.push(Number(snap.rec.seq ?? 0));
  }
  const sigs = [...sigMap.values()].sort((a, b) => b.count - a.count);
  console.log('\n--- 签名去重（缺陷 4：allowed_tools + capability_set + intent_tags）---');
  console.log('| # | 记录数 | 工具数 | capability_set | intent_tags | seq 列表 |');
  console.log('|---|---|---|---|---|---|');
  sigs.forEach((s, i) => {
    console.log(`| ${i + 1} | ${s.count} | ${s.allowedSize} | ${s.capability_set.join(',') || '(空)'} | ${s.intent_tags.join(',') || '(空)'} | ${s.seqs.sort((a, b) => a - b).join(', ')} |`);
  });
  console.log(`有效独立样本 = ${sigs.length}`);
  console.log(`（记录数 ${snapshots.length} 条，其中重复 ${snapshots.length - sigs.length} 条；两者量级不同，不得互相替代）`);

  // 缺陷 3：逐工具决策比对
  const callsBySession = indexBy(toolCalls, sessionOf);
  const callsByTurn = indexBy(toolCalls, groupKey);
  const boundaries = records
    .filter((r) => r.event === 'restrict' || r.event === 'capability_grant')
    .sort(bySeq);

  // 口径 A：同 (session, turn) 内序号最靠前的 restrict 作为该轮快照
  const perTurn = new Map();
  for (const snap of snapshots) {
    const turn = turnOf(snap.rec);
    if (!turn) continue;
    const key = groupKey(snap.rec);
    const prev = perTurn.get(key);
    if (!prev || Number(snap.rec.seq) < Number(prev.rec.seq)) perTurn.set(key, snap);
  }
  const tallyA = tally();
  const skippedPreSnapshot = [];
  for (const [key, snap] of perTurn) {
    const calls = (callsByTurn.get(key) ?? []).filter((c) => Number(c.seq) > Number(snap.rec.seq));
    const before = (callsByTurn.get(key) ?? []).filter((c) => Number(c.seq) <= Number(snap.rec.seq));
    skippedPreSnapshot.push({ key, snapshotSeq: snap.rec.seq, postSnapshot: calls.length, preSnapshot: before.length });
    for (const call of calls) scoreCall(tallyA, call, snap, registry);
  }

  // 口径 B：快照状态延续到下一个状态边界之前（seq 排序，纯时间序，不做整轮回填）
  const tallyB = tally();
  const windowsB = [];
  for (const snap of [...snapshots].sort((a, b) => Number(a.rec.seq) - Number(b.rec.seq))) {
    const session = sessionOf(snap.rec);
    const nextBoundary = boundaries
      .filter((b) => sessionOf(b) === session && Number(b.seq) > Number(snap.rec.seq))
      .sort(bySeq)[0];
    const endSeq = nextBoundary ? Number(nextBoundary.seq) : Infinity;
    const calls = (callsBySession.get(session) ?? [])
      .filter((c) => Number(c.seq) > Number(snap.rec.seq) && Number(c.seq) < endSeq);
    windowsB.push({
      snapshotSeq: snap.rec.seq, session, turn: turnOf(snap.rec), endSeq: nextBoundary ? endSeq : 'inf',
      nextBoundary: nextBoundary ? `${nextBoundary.event}@${nextBoundary.seq}` : '无', calls: calls.length,
    });
    for (const call of calls) scoreCall(tallyB, call, snap, registry);
  }

  console.log('\n--- 逐工具决策比对（缺陷 3）---');
  console.log('映射规则（基于真实观测到的取值）:');
  console.log('  allow: 工具在预测 allowedTools 内且元数据无需审批');
  console.log('  ask  : 工具在预测 allowedTools 内但 requiresApproval=true 或 risk=high（且非 proposalExempt）');
  console.log('  deny : 工具不在预测 allowedTools 内');
  console.log('  预算类 deny（reason 含「预算」）单列不判：本比对没有建模配额消耗，不能算策略不一致');
  console.log('  工具不在快照 universe 内 → universe-miss 单列');
  console.log('  unmapped: 真实 decision 取值不在 ' + JSON.stringify(KNOWN_DECISIONS) + ' 内，不猜');

  console.log('\n口径 A（同 session+turn；多条 restrict 取序号最靠前者作快照）:');
  console.log('  快照选择说明: 同一轮内 restrict 可能多次出现（能力升级/inbox 重算），取最靠前的那条作为该轮上下文快照');
  if (perTurn.size === 0) {
    console.log('  无带 turn 的快照记录 → 口径 A 无法比对');
  } else {
    for (const s of skippedPreSnapshot) {
      console.log(`  ${s.key}: 快照 seq=${s.snapshotSeq}，快照后调用 ${s.postSnapshot} 条，快照前调用 ${s.preSnapshot} 条（快照前属于上一状态，不计入）`);
    }
    if (tallyA.compared === 0) {
      console.log('  → 口径 A 可比调用为 0：本轮快照都发生在该轮所有 tool_call 之后（restrict 在收尾重算时写入），');
      console.log('    同轮窗口内没有"快照之后"的调用可比。这不是"一致"，是"没有可比样本"，不能计入任何通过结论。');
    }
  }
  printTally('  口径 A 统计:', tallyA);

  console.log('\n口径 B（快照状态按 seq 延续到下一个 restrict/capability_grant 之前，可跨轮）:');
  for (const w of windowsB) {
    console.log(`  快照 seq=${w.snapshotSeq} turn='${w.turn}' → 边界 ${w.nextBoundary}，窗口内 tool_call ${w.calls} 条`);
  }
  const coveredCalls = windowsB.reduce((sum, w) => sum + w.calls, 0);
  console.log(`  覆盖率: ${coveredCalls} / ${toolCalls.length} 条 tool_call 落在某个快照窗口内（其余属于无 capability_set 的历史版本，无快照可比）`);
  if (tallyB.compared === 0) {
    console.log('  → 口径 B 可比调用为 0，不能计入任何通过结论。');
  }
  printTally('  口径 B 统计:', tallyB);

  console.log('\n--- 结论 ---');
  console.log(`集合维度: 严格相等 ${setPass} / ${snapshots.length}（记录数），有效独立样本 = ${sigs.length}`);
  console.log(`排除 escape: ${excluded.length} 条（已从分子分母剔除）`);
  console.log(`逐决策: 口径A ${tallyA.agree}/${tallyA.compared}；口径B ${tallyB.agree}/${tallyB.compared}（根调用 ${tallyB.root.agree}/${tallyB.root.compared}，nested 另计 ${tallyB.nested.agree}/${tallyB.nested.compared}）`);
  console.log('Phase 10 仍需 GUI 真实轮次才能判通过；本脚本只修正了测量口径。');
}

main();
