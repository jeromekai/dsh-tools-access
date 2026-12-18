#!/usr/bin/env node
/**
 * e2e-collect：把 DSH 审计数据整理成 docs/e2e-matrix.md 需要的矩阵单元格。
 *
 * 定位：**只读整理工具**。真实轮次必须由人在 DSH GUI 发消息产生；本脚本只负责
 * 「人发完消息之后」，把审计里散落的 2000+ 条记录按（会话 + 触发消息）归组成可回填的单元格。
 * 它不发送消息、不调用模型、不启动 GUI、不写审计目录、不修改任何已有文件。
 *
 * 数据来源：<dir>，默认 D:\DSHData\.dsh\storages\tools_access_audit\entries
 *   文件名为 12 位零填充数字 + .json；内容 {"version":1,"record":"<JSON 字符串>"}，
 *   record 需要二次 JSON.parse。
 *
 * 归组口径：
 *   - 触发消息按记录的 user_input_summary 字段匹配，两侧都做
 *     replace(/\s+/g,' ').trim().toLowerCase() 后**精确相等**才算命中（不用“包含”，
 *     避免空摘要命中一切）；空摘要显式丢弃。
 *   - 「继续」只有在同会话更早的 turn 里存在其它非空用户消息轮次时才归入场景 5；
 *     若「继续」是会话第一句话，标 ambiguous-followup，不归入场景 5。
 *     另外单独记录“上一轮是不是场景 1–4 的触发消息”：不是归属门槛，但矩阵里
 *     「继续（接在 multi 之后）」那一行需要前序是场景 4，故必须随单元格输出。
 *   - 单元格记录 = 同会话同 turn 的全部记录；同会话 turn=null 的会话级事件
 *     （冷启动 restrict 等）单列计入 restrict 统计，不混入 records 计数。
 *
 * 三个预设窗口（写死在常量里，来源 docs/e2e-matrix.md §1）：
 *   standard = createRegistry().names() 全集；ptc = ['run_code']；minimal = Windows 8 项。
 *
 * 用法：
 *   node scripts/probes/e2e-collect.mjs [--json] [--dir <审计目录>] [目录]
 * 整个目录为空或无任何匹配时输出 status:"no-data" 并以退出码 3 结束，绝不填猜测值。
 */

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRegistry } from '../../lib/registry.js';
import { dryRun } from '../../lib/ops.js';

const DEFAULT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';

/** 五个触发场景（精确字串）。 */
const SCENARIOS = [
  { id: 1, name: '简单问答', trigger: '你好' },
  { id: 2, name: '编码', trigger: '修复 bug 并运行测试' },
  { id: 3, name: '自动化', trigger: '创建定时任务并持续执行' },
  { id: 4, name: '多 Agent', trigger: '用多个 Agent 并行处理这个任务' },
  { id: 5, name: '后续跟进', trigger: '继续', needsPriorTrigger: true },
];

/** 用于「继续」的先前触发判据：场景 1–4 的触发消息。 */
const PRIMARY_TRIGGERS = SCENARIOS.filter((s) => s.id !== 5).map((s) => s.trigger);

/** minimal 预设（Windows）窗口。 */
const MINIMAL_WINDOW = [
  'read_image',
  'pwsh',
  'terminal_list',
  'terminal_open',
  'terminal_send',
  'terminal_read',
  'terminal_signal',
  'terminal_close',
];

/** 已映射的 tool_call 决策取值；其余原样列出并标 unmapped。 */
const KNOWN_DECISIONS = new Set(['allow', 'ask', 'deny']);

const NOTE = '本工具只是把人工 GUI 产生的审计整理成矩阵；它不产生真实轮次，不能用来判定 E2E 通过。';

// ---------------- 参数 ----------------

const argv = process.argv.slice(2);
let jsonMode = false;
let dirArg = null;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--json') jsonMode = true;
  else if (a === '--dir') { dirArg = argv[i + 1] ?? null; i += 1; }
  else if (a === '--help' || a === '-h') {
    console.log([
      'e2e-collect：把审计数据整理成 E2E 矩阵单元格（只读，不产生真实轮次）',
      '',
      '用法：',
      '  node scripts/probes/e2e-collect.mjs                # 人类可读表格，默认审计目录',
      '  node scripts/probes/e2e-collect.mjs --json         # 机器可读 JSON，便于回填文档',
      '  node scripts/probes/e2e-collect.mjs --dir <目录>    # 指定审计目录（或用位置参数）',
      '',
      '退出码：0 = 有匹配；3 = 目录为空或无任何匹配（输出 status:"no-data"）。',
    ].join('\n'));
    process.exit(0);
  } else if (!a.startsWith('--') && dirArg === null) dirArg = a;
}
const auditDir = dirArg ?? DEFAULT_DIR;

// ---------------- 读取与规范化 ----------------

function normTrigger(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function loadRecords(dir) {
  if (!existsSync(dir)) return { files: 0, broken: 0, records: [] };
  const names = readdirSync(dir).filter((n) => /^\d{12}\.json$/.test(n)).sort();
  const records = [];
  let broken = 0;
  for (const name of names) {
    try {
      const wrapper = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
      if (!rec || typeof rec !== 'object') throw new Error('record 不是对象');
      rec.__file = name;
      records.push(rec);
    } catch {
      broken += 1;
    }
  }
  // 先按 seq 再按 ts 排序，保证“最后一个观测值”语义稳定。
  records.sort((a, b) => {
    const sa = Number(a.seq ?? 0);
    const sb = Number(b.seq ?? 0);
    if (sa !== sb) return sa - sb;
    const ta = String(a.ts ?? '');
    const tb = String(b.ts ?? '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.__file < b.__file ? -1 : 1;
  });
  return { files: names.length, broken, records };
}

const isCurrentVersion = (r) => Array.isArray(r.capability_set) && r.capability_set.length > 0;

function uniqStrings(list) {
  return [...new Set(list.filter((v) => typeof v === 'string' && v.length > 0))].sort();
}

function lastOf(records, predicate, pick) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (predicate(records[i])) return pick(records[i]);
  }
  return null;
}

// ---------------- 单元格构建 ----------------

const registry = createRegistry();
const WINDOWS = {
  standard: { label: 'standard', tools: registry.names() },
  ptc: { label: 'ptc', tools: ['run_code'] },
  minimal: { label: 'minimal', tools: MINIMAL_WINDOW },
};

function buildCell(scenarioDef, session, turn, cellRecords, sessionRecords, sessionTurnless) {
  const hasCapabilitySet = cellRecords.some(isCurrentVersion);

  // capability_set / intent_tags：同格取值理论上恒定，多值时取并集并记录变体数。
  const capVariants = new Set();
  const tagVariants = new Set();
  for (const r of cellRecords) {
    if (Array.isArray(r.capability_set) && r.capability_set.length > 0) capVariants.add(uniqStrings(r.capability_set).join(','));
    if (Array.isArray(r.intent_tags) && r.intent_tags.length > 0) tagVariants.add(uniqStrings(r.intent_tags).join(','));
  }
  const lastCap = lastOf(cellRecords, (r) => Array.isArray(r.capability_set) && r.capability_set.length > 0, (r) => uniqStrings(r.capability_set));
  const lastTags = lastOf(cellRecords, (r) => Array.isArray(r.intent_tags) && r.intent_tags.length > 0, (r) => uniqStrings(r.intent_tags));
  const capabilitySet = lastCap ?? [];
  const intentTags = lastTags ?? [];

  // allowed_tools：取该格最后一个观测值，同时记录变体数。
  const allowedVariants = new Set();
  for (const r of cellRecords) {
    if (Array.isArray(r.allowed_tools) && r.allowed_tools.length > 0) allowedVariants.add(uniqStrings(r.allowed_tools).join(','));
  }
  const allowedTools = lastOf(
    cellRecords,
    (r) => Array.isArray(r.allowed_tools) && r.allowed_tools.length > 0,
    (r) => uniqStrings(r.allowed_tools),
  ) ?? [];

  // restrict：分两堆统计——
  //   1) 本轮内（turn 与本格相同）的 restrict，才算这一格的 restrict 次数；
  //   2) 同会话 turn=null 的会话级 restrict（冷启动 initial、重载重新 apply），
  //      无法归属到任何一轮，单列，绝不计入格内次数。
  const restrictCell = cellRecords.filter((r) => r.event === 'restrict');
  const restrictTurnless = turn === null ? [] : sessionTurnless.filter((r) => r.event === 'restrict');
  const restrictEvents = [...restrictTurnless, ...restrictCell];
  const byReason = {};
  const sessionLevelByReason = {};
  const restrictItems = [];
  const allowedCounts = [];
  for (const r of restrictEvents) {
    const reason = typeof r.reason === 'string' ? r.reason : '(无 reason)';
    const isSessionLevel = restrictTurnless.includes(r);
    const bucket = isSessionLevel ? sessionLevelByReason : byReason;
    bucket[reason] = (bucket[reason] ?? 0) + 1;
    const allowedCount = Array.isArray(r.allowed_tools) ? r.allowed_tools.length : null;
    if (allowedCount !== null) allowedCounts.push(allowedCount);
    restrictItems.push({
      reason,
      denyCount: typeof r.deny_count === 'number' ? r.deny_count : null,
      allowedToolCount: allowedCount,
      denyToolCount: Array.isArray(r.deny_tools) ? r.deny_tools.length : null,
      turn: r.turn ?? null,
      scope: isSessionLevel ? 'session-turnless' : 'turn',
      decision: r.decision ?? null,
      seq: r.seq ?? null,
    });
  }
  const denyTools = uniqStrings(restrictEvents.flatMap((r) => (Array.isArray(r.deny_tools) ? r.deny_tools : [])));

  // capability_grant
  const grantEvents = cellRecords.filter((r) => r.event === 'capability_grant');
  const grantAdded = uniqStrings(grantEvents.flatMap((r) => (Array.isArray(r.capability_grant?.added) ? r.capability_grant.added : [])));

  // proposal
  const proposalEvents = cellRecords.filter((r) => r.event === 'proposal');
  const proposalTools = uniqStrings(proposalEvents.map((r) => r.tool ?? r.proposal?.tool));

  // tool_call
  const callEvents = cellRecords.filter((r) => r.event === 'tool_call');
  const byDecision = {};
  const unmappedDecisions = [];
  const callItems = callEvents.map((r) => {
    const decision = typeof r.decision === 'string' ? r.decision : String(r.decision);
    byDecision[decision] = (byDecision[decision] ?? 0) + 1;
    const unmapped = !KNOWN_DECISIONS.has(decision);
    if (unmapped) unmappedDecisions.push(decision);
    return {
      tool: typeof r.tool === 'string' ? r.tool : null,
      decision,
      unmapped,
      hasDenyReason: typeof r.deny_reason === 'string' && r.deny_reason.length > 0,
      denyReasonFieldPresent: Object.prototype.hasOwnProperty.call(r, 'deny_reason'),
      denyReason: typeof r.deny_reason === 'string' ? r.deny_reason : null,
      // 字段缺失视为 false（当前版本 tool_call 记录不带 nested）
      nested: r.nested === true,
      nestedFieldPresent: Object.prototype.hasOwnProperty.call(r, 'nested'),
      turn: r.turn ?? null,
      seq: r.seq ?? null,
    };
  });
  // 旧版本 deny 记录可能整条没有 deny_reason 字段：显式计数，避免把“字段缺失”读成“没有拒绝理由”。
  const deniesMissingDenyReasonField = callItems.filter((i) => i.decision === 'deny' && !i.denyReasonFieldPresent).length;

  // tool_result
  const resultEvents = cellRecords.filter((r) => r.event === 'tool_result');
  const errorCount = resultEvents.filter((r) => r.is_error === true).length;

  // deny_reason 汇总（去重；来自 tool_call / guard）。
  // 旧版本 deny 记录可能只有 reason 没有 deny_reason，因此并列输出 reason 作为兜底来源，并注明来源字段。
  const denyReasons = uniqStrings(cellRecords.map((r) => r.deny_reason));
  const denyReasonFallbacks = uniqStrings(
    cellRecords
      .filter((r) => (r.decision === 'deny' || r.event === 'guard') && !(typeof r.deny_reason === 'string' && r.deny_reason))
      .map((r) => r.reason),
  );

  // budget
  const budgetRec = lastOf(cellRecords, (r) => r.budget_remaining && typeof r.budget_remaining === 'object', (r) => ({
    remaining: r.budget_remaining,
    seq: r.seq ?? null,
    turn: r.turn ?? null,
    ts: r.ts ?? null,
  }));
  const sessionBudgetRec = lastOf(
    cellRecords,
    (r) => r.session_budget_remaining && typeof r.session_budget_remaining === 'object',
    (r) => ({ remaining: r.session_budget_remaining, seq: r.seq ?? null, turn: r.turn ?? null, ts: r.ts ?? null }),
  );

  // 该会话的 distinct turn 列表（会话级，非格级）
  const sessionTurns = [...new Set(sessionRecords.map((r) => r.turn).filter((t) => t !== null && t !== undefined))]
    .sort((a, b) => Number(a) - Number(b));

  // 三个预设窗口 ∩ allowed_tools
  const windows = {};
  for (const [key, win] of Object.entries(WINDOWS)) {
    const set = new Set(win.tools);
    const inter = allowedTools.filter((t) => set.has(t));
    windows[key] = { windowSize: win.tools.length, size: inter.length, tools: inter };
  }

  // dryRun 预测：available = allowed_tools ∪ deny_tools
  const available = uniqStrings([...allowedTools, ...denyTools]);
  let prediction = { ok: false, error: null, availableSize: available.length, counts: null, decisions: [] };
  try {
    const result = dryRun({ llmFallback: false }, scenarioDef.trigger, {
      available,
      capabilitySet,
      intentTags,
    });
    const counts = { allow: 0, ask: 0, deny: 0 };
    for (const d of result.decisions) {
      if (counts[d.action] !== undefined) counts[d.action] += 1;
      else counts[d.action] = (counts[d.action] ?? 0) + 1;
    }
    prediction = {
      ok: true,
      error: null,
      availableSize: available.length,
      counts,
      predictedCapabilitySet: uniqStrings(result.capabilitySet ?? []),
      decisions: result.decisions.map((d) => ({ tool: d.tool, action: d.action, reason: d.reason, rule: d.rule })),
    };
  } catch (error) {
    prediction = { ...prediction, ok: false, error: error?.message ?? String(error) };
  }

  // 预测 vs 真实：逐条真实 tool_call 对照（nested 调用来自 PTC 内层，根窗口预测不适用，单列排除）
  const predictedMap = new Map(prediction.decisions.map((d) => [d.tool, d.action]));
  const comparisons = [];
  let nestedExcluded = 0;
  for (const item of callItems) {
    if (item.nested) { nestedExcluded += 1; continue; }
    if (!item.tool) {
      comparisons.push({ tool: null, predicted: null, actual: item.decision, verdict: 'unpredicted', reason: '记录缺少 tool 字段' });
      continue;
    }
    const predicted = predictedMap.has(item.tool) ? predictedMap.get(item.tool) : null;
    if (predicted === null) {
      comparisons.push({ tool: item.tool, predicted: null, actual: item.decision, verdict: 'unpredicted', reason: '真实调用工具不在 available（allowed_tools ∪ deny_tools）内' });
      continue;
    }
    const same = predicted === item.decision;
    comparisons.push({
      tool: item.tool,
      predicted,
      actual: item.decision,
      verdict: same ? '一致' : '不一致',
      reason: same ? null : `dryRun 预测 ${predicted}，审计记录 ${item.decision}`,
    });
  }
  const mismatched = [...new Set(comparisons.filter((c) => c.verdict === '不一致').map((c) => c.tool))];
  const unpredicted = [...new Set(comparisons.filter((c) => c.verdict === 'unpredicted').map((c) => c.tool))];
  const comparedCount = comparisons.filter((c) => c.verdict !== 'unpredicted').length;
  let consistency;
  if (mismatched.length > 0) consistency = '不一致';
  else if (comparedCount === 0) consistency = '无可比调用';
  else consistency = '一致';
  // 旧版本单元格（无 capability_set）：dryRun 会退回入口默认 simple_qa 起算，
  // 与本轮真实能力集无关，预测仅供对照，不能作为不一致的结论。
  const consistencyNote = hasCapabilitySet
    ? null
    : '该格记录不含 capability_set（旧版本），dryRun 只能从入口默认 simple_qa 起算，预测仅供对照，不能据此断定实现与策略不一致';

  return {
    scenarioId: scenarioDef.id,
    scenarioTrigger: scenarioDef.trigger,
    session,
    turn,
    records: cellRecords.length,
    currentVersionRecords: cellRecords.filter(isCurrentVersion).length,
    legacyRecords: cellRecords.filter((r) => !isCurrentVersion(r)).length,
    sessionTurnlessRecords: sessionTurnless.length,
    hasCapabilitySet,
    capabilitySet,
    capabilitySetVariants: capVariants.size,
    intentTags,
    intentTagsVariants: tagVariants.size,
    allowedTools,
    allowedToolsVariants: allowedVariants.size,
    sessionTurns,
    restrict: {
      count: restrictEvents.length,
      turnScoped: restrictCell.length,
      turnless: restrictTurnless.length,
      byReason,
      sessionLevelByReason,
      allowedToolCounts: allowedCounts,
      items: restrictItems,
    },
    denyTools,
    capabilityGrant: { count: grantEvents.length, added: grantAdded },
    proposal: { count: proposalEvents.length, tools: proposalTools },
    toolCall: {
      count: callItems.length,
      byDecision,
      unmappedDecisions: [...new Set(unmappedDecisions)],
      deniesMissingDenyReasonField,
      items: callItems,
    },
    toolResult: { count: resultEvents.length, isError: errorCount },
    denyReasons,
    denyReasonFallbacks,
    budget: budgetRec,
    sessionBudgetRemaining: sessionBudgetRec,
    windows,
    prediction,
    compare: {
      consistency,
      consistencyNote,
      comparedCount,
      nestedExcluded,
      mismatchedTools: mismatched,
      unpredictedTools: unpredicted,
      items: comparisons,
    },
  };
}

// ---------------- 主流程 ----------------

const loaded = loadRecords(auditDir);
const allRecords = loaded.records;
const currentVersionRecords = allRecords.filter(isCurrentVersion);

const sessions = new Map();
for (const r of allRecords) {
  const sid = r.session_id ?? '(null)';
  if (!sessions.has(sid)) sessions.set(sid, []);
  sessions.get(sid).push(r);
}

/**
 * 「继续」的归属上下文。
 *
 * 判定口径（写在脚本里，报告同口径复述）：
 *   - 归属为场景 5 的必要条件：**同会话、更早的 turn 里存在 event=intent 且摘要非空
 *     的用户消息**（即「继续」不是一个会话的第一句话）。理由是「继续」本身不携带意图，
 *     只有存在前序用户轮次时才可能是 follow-up。
 *   - 若同会话没有任何更早的用户消息轮次，单条「继续」不归入场景 5，标 ambiguous-followup。
 *   - 额外记录更早那条消息**是不是场景 1–4 的触发消息**（priorIsPrimaryTrigger）。
 *     这不是归属门槛，但矩阵里「继续（接在 multi 之后）」那一格要求前序是场景 4，
 *     因此该字段必须随单元格输出，供回填人自行判断该格能否用于该行。
 */
function followupContext(sessionRecords, triggerRec, wantedNorm) {
  const selfIdx = sessionRecords.indexOf(triggerRec);
  const selfTurn = triggerRec.turn ?? null;
  const prior = [];
  for (let idx = 0; idx < sessionRecords.length; idx += 1) {
    const r = sessionRecords[idx];
    if (idx >= selfIdx) break;
    if (r.event !== 'intent') continue;
    if ((r.turn ?? null) === selfTurn) continue;
    const n = normTrigger(r.user_input_summary);
    if (!n || n === wantedNorm) continue;
    prior.push({ summary: r.user_input_summary, turn: r.turn ?? null, norm: n });
  }
  const lastAny = prior.length > 0 ? prior[prior.length - 1] : null;
  const lastIsPrimary = Boolean(lastAny && PRIMARY_TRIGGERS.some((t) => normTrigger(t) === lastAny.norm));
  return {
    hasPriorUserTurn: prior.length > 0,
    priorUserTurns: [...new Set(prior.map((p) => p.turn).filter((t) => t !== null))].sort((a, b) => Number(a) - Number(b)),
    lastPriorSummary: lastAny ? String(lastAny.summary).slice(0, 120) : null,
    lastPriorTurn: lastAny ? lastAny.turn : null,
    priorIsPrimaryTrigger: lastIsPrimary,
  };
}

const scenarioReports = [];
for (const def of SCENARIOS) {
  const wanted = normTrigger(def.trigger);
  const cells = [];
  const ambiguousCells = [];

  for (const [sid, sessionRecords] of sessions) {
    // 命中该触发消息的 (turn) 集合，按记录顺序去重
    const hitTurns = [];
    const hitRecs = [];
    for (const r of sessionRecords) {
      if (r.event !== 'intent') continue;
      const n = normTrigger(r.user_input_summary);
      if (!n) continue; // 空摘要显式丢弃，绝不用“包含”兜底
      if (n !== wanted) continue;
      const turn = r.turn ?? null;
      if (!hitRecs.some((x) => (x.turn ?? null) === turn)) hitRecs.push({ turn, rec: r });
      if (!hitTurns.some((t) => t === turn)) hitTurns.push(turn);
    }
    for (const turn of hitTurns) {
      const cellRecords = sessionRecords.filter((r) => (r.turn ?? null) === turn);
      const sessionTurnless = sessionRecords.filter((r) => r.turn === null || r.turn === undefined);
      const cell = buildCell(def, sid, turn, cellRecords, sessionRecords, sessionTurnless);
      if (def.needsPriorTrigger) {
        const triggerRec = hitRecs.find((x) => x.turn === turn)?.rec;
        const info = triggerRec ? followupContext(sessionRecords, triggerRec, wanted) : null;
        cell.attributionInfo = info;
        if (info?.hasPriorUserTurn) {
          cell.attribution = 'scenario-5-followup';
          cells.push(cell);
        } else {
          cell.attribution = 'ambiguous-followup';
          cell.attributionNote = '同会话在此之前没有任何其它用户消息轮次，单条「继续」不能归入场景 5';
          ambiguousCells.push(cell);
        }
      } else {
        cell.attribution = `scenario-${def.id}`;
        cells.push(cell);
      }
    }
  }

  const attributable = cells.length > 0;
  const ambiguousRecords = ambiguousCells.reduce((sum, c) => sum + c.records, 0);
  const cellsWithPrimaryTriggerPrior = cells.filter((c) => c.attributionInfo?.priorIsPrimaryTrigger === true).length;
  // status 只用四种取值：matched / ambiguous-followup / missing / no-data。
  // 「继续」的上下文是否真的接在场景 1–4 之后，不改变归属结果，但用独立字段标注，
  // 避免这一格被误用到矩阵「继续（接在 multi 之后）」那一行。
  const status = attributable ? 'matched' : (ambiguousRecords > 0 ? 'ambiguous-followup' : 'missing');
  const contextNote = def.needsPriorTrigger && attributable && cellsWithPrimaryTriggerPrior === 0
    ? `有 ${cells.length} 格「继续」命中，但没有任何一格的上一轮是场景 1–4 的触发消息：只能证明存在 follow-up 轮次，不能直接用于矩阵「继续（接在 multi 之后）」那一行`
    : null;

  scenarioReports.push({
    id: def.id,
    name: def.name,
    trigger: def.trigger,
    status,
    contextNote,
    records: cells.reduce((sum, c) => sum + c.records, 0) + ambiguousRecords,
    attributedRecords: cells.reduce((sum, c) => sum + c.records, 0),
    ambiguousRecords,
    // 版本分层单列：当前版本（含 capability_set）才具备矩阵判据资格。
    currentVersionRecords: [...cells, ...ambiguousCells].reduce((sum, c) => sum + c.currentVersionRecords, 0),
    legacyRecords: [...cells, ...ambiguousCells].reduce((sum, c) => sum + c.legacyRecords, 0),
    cellsWithCurrentVersion: cells.filter((c) => c.hasCapabilitySet).length,
    cellsWithPrimaryTriggerPrior,
    cells,
    ambiguousCells,
  });
}

// ---- 无数据判定：宁报无数据，不填猜测值 ----
const anyMatched = scenarioReports.some((s) => s.status === 'matched');
const anyRecords = scenarioReports.some((s) => s.records > 0);

const scanSummary = {
  files: loaded.files,
  broken: loaded.broken,
  records: allRecords.length,
  currentVersionRecords: currentVersionRecords.length,
  sessions: sessions.size,
  // 当前版本（含 capability_set）单独的会话数与轮次数——矩阵只认这套口径。
  currentVersionSessions: new Set(currentVersionRecords.map((r) => r.session_id ?? '(null)')).size,
  currentVersionTurns: new Set(
    currentVersionRecords
      .filter((r) => r.turn !== null && r.turn !== undefined)
      .map((r) => `${r.session_id}#${r.turn}`),
  ).size,
  turnsWithIntent: new Set(
    currentVersionRecords
      .filter((r) => r.event === 'intent' && r.turn !== null && r.turn !== undefined)
      .map((r) => `${r.session_id}#${r.turn}`),
  ).size,
};

if (allRecords.length === 0 || !anyRecords || !anyMatched) {
  const report = {
    status: 'no-data',
    note: NOTE,
    dir: auditDir,
    scan: scanSummary,
    reason: allRecords.length === 0
      ? '审计目录为空或不存在（无 12 位数字命名的 .json 记录）'
      : anyRecords
        ? '有触发消息记录，但没有任何一格可以确定归属（全部为 ambiguous-followup）'
        : '审计目录里没有任何一条 user_input_summary 精确命中五个触发消息',
    scenarios: scenarioReports.map((s) => ({ id: s.id, trigger: s.trigger, status: s.status, records: s.records })),
  };
  if (jsonMode) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('=== e2e-collect 审计矩阵整理 ===');
    console.log(`审计目录: ${auditDir}`);
    console.log(`状态: no-data —— ${report.reason}`);
    console.log(`扫描: 文件 ${scanSummary.files} / 损坏 ${scanSummary.broken} / 记录 ${scanSummary.records} / 当前版本 ${scanSummary.currentVersionRecords} / 会话 ${scanSummary.sessions}`);
    for (const s of scenarioReports) console.log(`  场景 ${s.id}「${s.trigger}」: status=${s.status} records=${s.records}`);
    // ambiguous-followup 的格虽然不计入场景 5，仍要把证据摊开，否则无法判断下一步该补发什么消息。
    for (const s of scenarioReports) {
      for (const cell of s.ambiguousCells) {
        console.log('');
        printCell(cell);
      }
    }
    console.log(`\n${NOTE}`);
  }
  process.exit(3);
}

const report = {
  status: 'ok',
  note: NOTE,
  dir: auditDir,
  scan: scanSummary,
  windows: Object.fromEntries(Object.entries(WINDOWS).map(([k, v]) => [k, { size: v.tools.length, tools: [...v.tools] }])),
  scenarios: scenarioReports,
};

// ---------------- 输出 ----------------

function fmtList(list, max = 12) {
  if (!list || list.length === 0) return '无';
  if (list.length <= max) return `[${list.join(', ')}]`;
  return `[${list.slice(0, max).join(', ')} … 共 ${list.length} 项]`;
}

function printCell(cell) {
  const head = cell.attribution === 'ambiguous-followup'
    ? `  ── 单元格（ambiguous-followup，未归入场景 5）session=${cell.session} turn=${cell.turn}`
    : `  ── 单元格 session=${cell.session} turn=${cell.turn}`;
  console.log(head);
  if (cell.attributionNote) console.log(`     ⚠ ${cell.attributionNote}`);
  if (cell.attributionInfo) {
    const info = cell.attributionInfo;
    console.log(`     前序上下文: 更早用户轮次 [${info.priorUserTurns.join(', ')}]；上一条「${info.lastPriorSummary ?? '—'}」；是否场景 1–4 触发消息: ${info.priorIsPrimaryTrigger ? '是' : '否'}`);
  }
  console.log(`     记录: ${cell.records}（turn 内；当前版本 ${cell.currentVersionRecords} / 旧版本 ${cell.legacyRecords}）+ ${cell.sessionTurnlessRecords}（会话级 turn=null）`);
  console.log(`     含 capability_set（当前版本判据）: ${cell.hasCapabilitySet ? '是' : '否'}`);
  console.log(`     capability_set: ${fmtList(cell.capabilitySet, 40)}${cell.capabilitySetVariants > 1 ? `（${cell.capabilitySetVariants} 种变体，取最后一个）` : ''}`);
  console.log(`     intent_tags: ${fmtList(cell.intentTags, 40)}${cell.intentTagsVariants > 1 ? `（${cell.intentTagsVariants} 种变体，取最后一个）` : ''}`);
  console.log(`     allowed_tools: ${cell.allowedTools.length} 个${cell.allowedToolsVariants > 1 ? `（${cell.allowedToolsVariants} 种变体，取最后一个）` : ''}`);
  const fmtCounts = (obj) => (Object.keys(obj).length ? Object.entries(obj).map(([k, v]) => `${k}=${v}`).join(', ') : '无');
  console.log(`     restrict（本轮 turn=${cell.turn ?? 'null'} 内）: ${cell.restrict.turnScoped} 条；按 reason: ${fmtCounts(cell.restrict.byReason)}`);
  if (cell.restrict.turnless > 0) {
    const list = cell.restrict.items.filter((i) => i.scope === 'session-turnless');
    const seqRange = list.length ? `${list[0].seq ?? '—'}–${list[list.length - 1].seq ?? '—'}` : '—';
    console.log(`     restrict（会话级 turn=null，不可逐轮归属，可能在该格之前或之后）: ${cell.restrict.turnless} 条；按 reason: ${fmtCounts(cell.restrict.sessionLevelByReason)}；seq ${seqRange}`);
  }
  for (const it of cell.restrict.items) {
    console.log(`       · reason=${it.reason} deny_count=${it.denyCount ?? '—'} allowed_tools=${it.allowedToolCount ?? '—'} deny_tools=${it.denyToolCount ?? '—'} scope=${it.scope} turn=${it.turn ?? 'null'} seq=${it.seq ?? '—'}`);
  }
  console.log(`     capability_grant: ${cell.capabilityGrant.count} 条${cell.capabilityGrant.count ? `，added=${fmtList(cell.capabilityGrant.added)}` : ''}`);
  console.log(`     proposal: ${cell.proposal.count} 条${cell.proposal.count ? `，tool=${fmtList(cell.proposal.tools)}` : ''}`);
  console.log(`     tool_call: ${cell.toolCall.count} 条；决策: ${Object.keys(cell.toolCall.byDecision).length ? Object.entries(cell.toolCall.byDecision).map(([k, v]) => `${k}=${v}`).join(', ') : '无'}；unmapped 决策: ${cell.toolCall.unmappedDecisions.length ? cell.toolCall.unmappedDecisions.join(', ') : '无'}${cell.toolCall.deniesMissingDenyReasonField ? `；其中 ${cell.toolCall.deniesMissingDenyReasonField} 条 deny 记录整条没有 deny_reason 字段（旧版本）` : ''}`);
  for (const it of cell.toolCall.items) {
    let denyField;
    if (it.hasDenyReason) denyField = `「${it.denyReason}」`;
    else if (it.denyReasonFieldPresent) denyField = '有字段但为空';
    else denyField = '无该字段';
    console.log(`       · tool=${it.tool ?? '(缺失)'} decision=${it.decision}${it.unmapped ? ' [unmapped]' : ''} deny_reason=${denyField} nested=${it.nested ? '是' : '否'}`);
  }
  console.log(`     tool_result: ${cell.toolResult.count} 条；is_error=${cell.toolResult.isError}`);
  console.log(`     deny_reason 汇总: ${cell.denyReasons.length ? cell.denyReasons.map((r) => `「${r}」`).join(' ') : '无'}`);
  if (cell.denyReasonFallbacks.length) console.log(`     deny_reason 缺失时兜底的 reason 字段: ${cell.denyReasonFallbacks.map((r) => `「${r}」`).join(' ')}`);
  console.log(`     budget 最后观测: ${cell.budget ? `calls=${cell.budget.remaining.calls} tokens=${cell.budget.remaining.tokens}（seq=${cell.budget.seq ?? '—'} turn=${cell.budget.turn ?? 'null'}）` : '无观测'}`);
  console.log(`     session_budget_remaining 最后观测: ${cell.sessionBudgetRemaining ? `calls=${cell.sessionBudgetRemaining.remaining.calls} tokens=${cell.sessionBudgetRemaining.remaining.tokens}` : '无观测'}`);
  console.log(`     该会话 distinct turn: [${cell.sessionTurns.join(', ')}]`);
  console.log('     预设窗口 ∩ allowed_tools:');
  for (const [key, w] of Object.entries(cell.windows)) {
    console.log(`       · ${key}: ${w.size}/${w.windowSize} ${fmtList(w.tools, 40)}`);
  }
  if (!cell.prediction.ok) {
    console.log(`     dryRun 预测: 失败 —— ${cell.prediction.error}`);
  } else {
    console.log(`     dryRun 预测（available=${cell.prediction.availableSize}，allowed_tools ∪ deny_tools）: ${Object.entries(cell.prediction.counts).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
  console.log(`     预测 vs 真实: ${cell.compare.consistency}（可比 ${cell.compare.comparedCount} 条，nested 排除 ${cell.compare.nestedExcluded} 条）`);
  if (cell.compare.consistencyNote) console.log(`       ⚠ ${cell.compare.consistencyNote}`);
  if (cell.compare.mismatchedTools.length) console.log(`       差异工具: ${cell.compare.mismatchedTools.map((t) => `${t}(${cell.compare.items.filter((i) => i.tool === t && i.verdict === '不一致').map((i) => `真实 ${i.actual} / 预测 ${i.predicted}`).join('; ')})`).join(', ')}`);
  if (cell.compare.unpredictedTools.length) console.log(`       不可预测工具（不在 available 内）: ${cell.compare.unpredictedTools.join(', ')}`);
}

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('=== e2e-collect 审计矩阵整理 ===');
  console.log(`审计目录: ${auditDir}`);
  console.log(`扫描: 文件 ${report.scan.files} / 损坏 ${report.scan.broken} / 记录 ${report.scan.records} / 当前版本(capability_set) ${report.scan.currentVersionRecords} / 会话 ${report.scan.sessions} / 有 intent 的 (session,turn) ${report.scan.turnsWithIntent}`);
  console.log(`预设窗口: standard=${WINDOWS.standard.tools.length} / ptc=${WINDOWS.ptc.tools.length} / minimal=${WINDOWS.minimal.tools.length}`);
  console.log('');
  for (const s of report.scenarios) {
    console.log(`场景 ${s.id} ${s.name}「${s.trigger}」: status=${s.status} records=${s.records}（当前版本 ${s.currentVersionRecords} / 旧版本 ${s.legacyRecords}）${s.status === 'ambiguous-followup' ? `；ambiguous ${s.ambiguousRecords}` : ''}`);
    if (s.contextNote) console.log(`  ⚠ ${s.contextNote}`);
    if (s.cellsWithCurrentVersion < s.cells.length) {
      console.log(`  ⚠ ${s.cells.length} 格中仅 ${s.cellsWithCurrentVersion} 格含 capability_set（当前版本）；其余格属旧版本记录，判定口径与当前版本不同。`);
    }
    for (const cell of s.cells) printCell(cell);
    for (const cell of s.ambiguousCells) printCell(cell);
    if (s.status === 'missing') console.log('  （当前审计中该触发消息 0 条记录，不填充任何猜测值）');
    console.log('');
  }
  console.log(NOTE);
}
