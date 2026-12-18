/**
 * restrict 调用频率测量 v2（真实审计数据驱动，失败即报"无数据"）。
 *
 * 数据来源：D:\DSHData\.dsh\storages\tools_access_audit\entries（真实运行产生的审计）
 * 不读模拟脚本、不读 measure-restrict.mjs 的输出、不内联任何硬编码数字。
 *
 * 输出口径（严格定义，避免歧义）：
 *   1. 冷启动次数 = 每个会话的**首个** `restrict/initial` 事件数
 *      （同会话后续的 `initial` 是重载重新应用，单列，不计入冷启动）
 *   2. 集合变化次数 = 每条 `reason !== "initial"` 的 restrict 中，
 *      deny 集合与**同会话上一条 restrict**（含 initial，不含 capability_grant 等非 restrict 记录）
 *      不相同的条数。注意：不能与"上一条任意记录"比，因为 capability_grant 记录
 *      携带的已是升级后的 allowed 集合，与 restrict 的 deny 集合语义不同，会造成误判。
 *      （v2 修正：不再以 reason 作为分类依据，reason 只作为 byReason 明细，
 *        这样 reason="tools-change" 的 restrict 不会再"凭空消失"。）
 *   3. 集合不变次数 = (a) deny 集合与上一条 restrict **完全相同**却仍然发起 restrict 的次数
 *                         （计入新增桶 redundantAny，并写入 anomalies 数组）
 *                     + (b) 有 intent 但整轮无 restrict 的轮次数
 *   4. 热缓存轮次 = 同会话中，第 2 个及之后的"无 restrict"轮次
 *   5. 额外触发 = restrict 总数 − 冷启动次数 − 重载 initial 重复数
 *      （恒等式：extraTriggers === setChanged + redundantAny）
 *   6. 均值分母 = 有 intent 的 distinct (session, turn) 轮次数，详见 denominatorRule
 *
 * 版本边界：记录若不含 `capability_set` 字段，视为旧版本代码产生（跨版本），
 * 默认排除；用 --include-legacy 纳入并在报告中标注。
 *
 * 用法：
 *   node scripts/probes/measure-restrict-audit.mjs [审计目录] [--include-legacy]
 * 无数据时输出 "no-data" 并以退出码 3 结束，绝不填充任何数字。
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';
const args = process.argv.slice(2);
const includeLegacy = args.includes('--include-legacy');
const dir = args.find((a) => !a.startsWith('--')) ?? DEFAULT_DIR;

/** turn 是否有效（0 也算有效，null/undefined/空串不算）。 */
const hasTurn = (turn) => turn !== null && turn !== undefined && String(turn).trim() !== '';

/** 读取全部审计记录；单条损坏跳过并计数；目录不可读时记录错误而不抛出。 */
function load(dirPath) {
  const out = [];
  let broken = 0;
  let total = 0;
  let names = [];
  try {
    names = readdirSync(dirPath).filter((n) => /^\d{12}\.json$/.test(n)).sort();
  } catch (err) {
    return { records: out, total, broken, dirError: String(err && err.message ? err.message : err) };
  }
  for (const name of names) {
    total += 1;
    try {
      const wrapper = JSON.parse(readFileSync(join(dirPath, name), 'utf8'));
      const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
      out.push(rec);
    } catch {
      broken += 1;
    }
  }
  return { records: out, total, broken, dirError: null };
}

const { records: allRecords, total: fileTotal, broken, dirError } = load(dir);

// 版本过滤：带 capability_set 视为当前版本
const isCurrentVersion = (r) => Array.isArray(r.capability_set) && r.capability_set.length > 0;
const versionFiltered = includeLegacy ? allRecords : allRecords.filter(isCurrentVersion);
const excludedLegacy = allRecords.length - versionFiltered.length;

const tsKey = (r) => String(r.ts ?? '');
const seqKey = (r) => (Number.isFinite(Number(r.seq)) ? Number(r.seq) : -1);
/** 时间序：主键 ts，次键 seq（同一毫秒内多条时保证稳定）。 */
const byTime = (a, b) => (tsKey(a) < tsKey(b) ? -1 : tsKey(a) > tsKey(b) ? 1 : seqKey(a) - seqKey(b));

const restricts = versionFiltered.filter((r) => r.event === 'restrict').sort(byTime);

// ---- 分母口径（显式写出，便于对账） ----
const DENOMINATOR_RULE =
  'distinct (session_id, turn)，其中 turn 非空（null/undefined/空串不计），且该轮至少有一条 event="intent" 事件';

const turnKey = (r) => `${r.session_id ?? '(null)'}#${r.turn}`;

// 口径 A：有 intent 的轮次（= 均值分母 measuredTurns）
const turnsWithIntentSet = new Set(
  versionFiltered.filter((r) => r.event === 'intent' && hasTurn(r.turn)).map(turnKey),
);
// 口径 B：任意记录出现过的轮次（宽口径，便于对账分母差异）
const turnsAnySet = new Set(
  versionFiltered.filter((r) => hasTurn(r.turn)).map(turnKey),
);

// ---- 无数据判定：宁报无数据，不填数字 ----
if (restricts.length === 0 || turnsWithIntentSet.size === 0) {
  const report = {
    status: 'no-data',
    reason: dirError
      ? `审计目录不可读（${dirError}），不产生任何数字`
      : restricts.length === 0
        ? `审计目录中无符合条件的 restrict 事件（文件 ${fileTotal} 个，损坏 ${broken} 个，旧版本排除 ${excludedLegacy} 条）`
        : `有 ${restricts.length} 条 restrict，但没有 intent 轮次可用于计算均值`,
    dir,
    fileTotal,
    broken,
    dirError,
    excludedLegacy,
    includeLegacy,
    denominatorRule: DENOMINATOR_RULE,
  };
  console.log(JSON.stringify(report, null, 2));
  process.exit(3);
}

// ---- 逐会话分组 ----
const bySession = new Map();
for (const r of restricts) {
  const k = r.session_id ?? '(null)';
  if (!bySession.has(k)) bySession.set(k, []);
  bySession.get(k).push(r);
}
// 按时间排序确保"上一条 restrict"语义正确
for (const [, list] of bySession) list.sort(byTime);

/** deny 集合指纹：排序后序列化，忽略顺序差异，只反映集合是否变化。 */
const denyKeyOf = (r) => JSON.stringify([...(Array.isArray(r.deny_tools) ? r.deny_tools : [])].map(String).sort());
const denySizeOf = (r) => (Array.isArray(r.deny_tools) ? r.deny_tools.length : 0);
const allowSizeOf = (r) => (Array.isArray(r.allowed_tools) ? r.allowed_tools.length : 0);

/** reason 归入 byReason 明细桶。 */
const reasonBucket = (reason) => {
  const x = String(reason ?? '(missing)');
  if (x === 'inbox') return 'inbox';
  if (x === 'pre-step' || x === 'pre_step') return 'pre-step';
  if (x === 'tools-change' || x === 'tools_change') return 'tools-change';
  return 'other';
};

let coldStarts = 0;        // 每会话首个 initial
let reloadInits = 0;       // 同会话后续 initial（重载）
let setChanged = 0;        // 非 initial 且 deny 集合与上一条 restrict 不同
let redundantAny = 0;      // 非 initial 但 deny 集合与上一条 restrict 完全相同（疑似短路失效）
let redundantInbox = 0;    // 兼容旧字段：其中 reason === 'inbox' 的部分
let changedNoPrev = 0;     // 非 initial 但没有可比较的前序 restrict（无基线，保守计入 setChanged）

const setChangedByReason = { inbox: 0, 'pre-step': 0, 'tools-change': 0, other: 0 };
const redundantByReason = { inbox: 0, 'pre-step': 0, 'tools-change': 0, other: 0 };
const anomalies = [];      // deny 集合完全相同的多余触发明细

const perSession = [];
for (const [sid, list] of bySession) {
  let firstInitialSeen = false;
  let cold = 0;
  let reload = 0;
  let changed = 0;
  let redundant = 0;
  let redundantInb = 0;
  let prevRestrict = null;
  let prevDenyKey = null;
  for (const r of list) {
    const denyKey = denyKeyOf(r);
    if (r.reason === 'initial') {
      if (!firstInitialSeen) { firstInitialSeen = true; cold += 1; } else { reload += 1; }
    } else if (prevRestrict === null) {
      // 会话内第一条 restrict 就是非 initial：没有基线可比，保守计入变化集合并留痕
      changed += 1;
      changedNoPrev += 1;
      setChangedByReason[reasonBucket(r.reason)] += 1;
    } else if (prevDenyKey === denyKey) {
      redundant += 1;
      redundantAny += 1;
      redundantByReason[reasonBucket(r.reason)] += 1;
      if (r.reason === 'inbox') { redundantInbox += 1; redundantInb += 1; }
      anomalies.push({
        type: 'redundant-restrict',
        detail: 'deny 集合与同会话上一条 restrict 逐项完全相同，restrict 仍被发起（疑似 applyRestriction 的 key===state.denyKey 短路未生效）',
        session: sid,
        seq: r.seq ?? null,
        ts: r.ts ?? null,
        turn: hasTurn(r.turn) ? r.turn : null,
        step: r.step ?? null,
        reason: r.reason ?? null,
        denyCount: denySizeOf(r),
        prevSeq: prevRestrict.seq ?? null,
        prevTs: prevRestrict.ts ?? null,
        prevReason: prevRestrict.reason ?? null,
        prevDenyCount: denySizeOf(prevRestrict),
      });
    } else {
      changed += 1;
      setChangedByReason[reasonBucket(r.reason)] += 1;
    }
    prevRestrict = r;
    prevDenyKey = denyKey;
  }
  coldStarts += cold;
  reloadInits += reload;
  setChanged += changed;
  perSession.push({
    session: sid,
    restrictTotal: list.length,
    coldStarts: cold,
    reloadInits: reload,
    setChanged: changed,
    redundantAny: redundant,
    redundantInbox: redundantInb,
  });
}

// ---- 集合不变 / 热缓存（按轮次） ----
// 每个会话中，有 intent 但没有 restrict 的 turn 视为"集合不变"
const restrictTurns = new Set(
  restricts.filter((r) => r.reason !== 'initial' && hasTurn(r.turn)).map(turnKey),
);
const turnsBySession = new Map();
for (const r of versionFiltered.filter((x) => x.event === 'intent' && hasTurn(x.turn))) {
  const k = r.session_id ?? '(null)';
  if (!turnsBySession.has(k)) turnsBySession.set(k, new Set());
  turnsBySession.get(k).add(r.turn);
}
let unchangedTurns = 0;
let hotCacheTurns = 0;
for (const [sid, turns] of turnsBySession) {
  const sorted = [...turns].filter((t) => t != null).sort((a, b) => a - b);
  let seenUnchanged = 0;
  for (const t of sorted) {
    if (!restrictTurns.has(`${sid}#${t}`)) {
      unchangedTurns += 1;
      seenUnchanged += 1;
      if (seenUnchanged >= 2) hotCacheTurns += 1; // 第 2 个及之后
    }
  }
}

const total = restricts.length;
const extra = total - coldStarts - reloadInits;
const denom = turnsWithIntentSet.size;
const setUnchanged = unchangedTurns + redundantAny;

const report = {
  status: 'measured',
  dir,
  fileTotal,
  broken,
  includeLegacy,
  excludedLegacy,
  versionScope: includeLegacy ? '含旧版本记录（跨版本，仅供参考）' : '仅当前版本（含 capability_set 字段）',
  denominatorRule: DENOMINATOR_RULE,
  totals: {
    restrictEvents: total,
    coldStarts,
    reloadInits,
    extraTriggers: extra,
    setChanged,
    redundantInbox,      // 兼容旧字段：reason==='inbox' 且 deny 完全相同的次数
    redundantAny,        // 新增：任意 reason 但 deny 完全相同的次数（redundantInbox 是其子集）
    unchangedTurns,
    hotCacheTurns,
    measuredTurns: denom,
    turnsWithIntent: turnsWithIntentSet.size,
    turnsAny: turnsAnySet.size,
    sessions: bySession.size,
    setChangedByReason,
    redundantByReason,
    changedWithoutBaseline: changedNoPrev,
  },
  averages: {
    // 均值分母统一为 measuredTurns（= turnsWithIntent）
    extraPerTurn: denom > 0 ? Number((extra / denom).toFixed(3)) : null,
    totalPerTurn: denom > 0 ? Number((total / denom).toFixed(3)) : null,
    coldStartPerSession: bySession.size > 0 ? Number((coldStarts / bySession.size).toFixed(3)) : null,
    setChangedPerTurn: denom > 0 ? Number((setChanged / denom).toFixed(3)) : null,
  },
  buckets: {
    coldStart: coldStarts,
    setChanged,
    setUnchanged,
    hotCache: hotCacheTurns,
    redundantAny,
  },
  bucketDefinition: {
    coldStart: '每会话首个 restrict/initial（真正的一次性冷启动成本）',
    setChanged: 'reason!=="initial" 且 deny 集合与同会话上一条 restrict 不同（设计预期内的必要 restrict；reason 明细见 totals.setChangedByReason）',
    setUnchanged: '有 intent 但整轮无 restrict 的轮次数 + deny 完全相同却仍 restrict 的次数（后者单列为 redundantAny，是其子集）',
    hotCache: '同会话第 2 个及之后的"无 restrict 轮次"（热缓存命中，属 setUnchanged 子集，不与其它桶相加）',
    redundantAny: 'reason!=="initial" 但 deny 集合与同会话上一条 restrict 逐项完全相同 —— 疑似短路失效的多余触发（明细见 anomalies）',
  },
  reconciliation: {
    restrictEvents: total,
    formula: 'restrictEvents = coldStarts + reloadInits + setChanged + redundantAny',
    sum: coldStarts + reloadInits + setChanged + redundantAny,
    balanced: coldStarts + reloadInits + setChanged + redundantAny === total,
    extraTriggers: extra,
    extraTriggersFormula: 'extraTriggers = setChanged + redundantAny',
    extraTriggersSum: setChanged + redundantAny,
    extraTriggersBalanced: extra === setChanged + redundantAny,
  },
  anomalies,
  warnings: [
    redundantAny > 0
      ? `发现 ${redundantAny} 次 restrict 但 deny 集合与同会话上一条 restrict 逐项完全相同 —— 与"集合不变不调用 restrict"的设计不符，需人工确认（见 anomalies）`
      : null,
    redundantInbox > 0
      ? `其中 ${redundantInbox} 次 reason 为 inbox`
      : null,
    changedNoPrev > 0
      ? `${changedNoPrev} 条非 initial restrict 在会话内没有可比较的前序 restrict，已保守计入 setChanged`
      : null,
    reloadInits > 0
      ? `${reloadInits} 次 initial 来自同会话重复激活（重载/重新应用），已单列，未计入冷启动与额外触发`
      : null,
    excludedLegacy > 0 && !includeLegacy
      ? `已排除 ${excludedLegacy} 条旧版本记录（无 capability_set 字段）`
      : null,
    turnsAnySet.size !== turnsWithIntentSet.size
      ? `宽口径 turnsAny=${turnsAnySet.size}，分母口径 turnsWithIntent=${turnsWithIntentSet.size}，均值仅使用后者`
      : null,
  ].filter(Boolean),
  perSession,
};

console.log(JSON.stringify(report, null, 2));
