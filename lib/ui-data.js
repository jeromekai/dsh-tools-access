/**
 * 控制台数据适配层。
 *
 * 这里只读运行状态，输出前端可以安全展示的白名单快照：
 * - 不返回工具参数、提示词原文或模型配置凭据；
 * - 不修改策略、配额或审计队列；
 * - 模拟入口只调用纯函数 dryRun，不会执行任何真实工具。
 */

import { dryRun } from './ops.js';
import { normalizeConfig } from './config.js';
import { inferToolSource, isToolSource, sourceInfo } from './registry.js';
import { buildRemediation } from './remediation.js';
import { chargedCalls, periodKeys } from './period-budget.js';
import { forecastCalls, linkOutcomes, taskHealth } from './insights.js';

export const AUDIT_SNAPSHOT_LIMIT = 240;
export const MAX_SIMULATION_CHARS = 4000;
export const REMEDIATION_SNAPSHOT_LIMIT = 10;
export const USAGE_TOP_LIMIT = 10;
const SENSITIVE_KEY = /(?:^|_)(?:args?|arguments?|params?|parameters?|raw_?input|raw_?args|prompt|messages?|conversation|credentials?|secrets?|tokens?_?value|api_?key)(?:$|_)/i;
const OMIT_AUDIT_KEYS = new Set(['proposal', 'allowed_tools', 'exposed_tools', 'capability_set', 'intent_tags']);

/** 面向普通用户解释“工具从哪来”，原始插件 id 仍保留在 plugin 字段供核对。 */
const PLUGIN_LABELS = Object.freeze({
  'dsh-tool-fs': '文件读写',
  'dsh-tool-fs-search': '文件搜索',
  'dsh-tool-str-replace-editor': '文本替换编辑器',
  'dsh-tool-pwsh': 'PowerShell 终端',
  'dsh-tool-bash': 'Bash 终端',
  'dsh-tool-terminal': '终端会话',
  'dsh-tool-web': '网页工具',
  'dsh-tool-ask-user': '向用户提问',
  'dsh-tool-present': '文件交付',
  'dsh-tool-skill': '技能',
  'dsh-tool-document': '文档处理',
  'dsh-tool-goal': '目标管理',
  'dsh-tool-todo': '任务清单',
  'dsh-tool-jobs': '后台任务',
  'dsh-tool-schedule': '定时任务',
  'dsh-tool-session-control': '会话控制',
  'dsh-tool-session-query': '历史会话',
  'dsh-tool-subagent': '子 Agent',
  'dsh-tool-subagent-control': '子 Agent 管理',
  'dsh-tool-agent-team': 'Agent 团队',
  'dsh-tool-workflow': '工作流',
  'dsh-tool-registry-ptc': '代码模式',
  'dsh-tool-workspace-dependencies': '工作区依赖',
  'dsh-tool-exec-host': '运行环境',
  'dsh-tool-cordis': 'Cordis 运行时',
  'dsh-tool-ralph': 'Ralph 自动化循环',
  'include:plugin-manager': '插件管理',
  'billion-context': 'Billion Context',
  '@kenz1117/dsh-engram': 'Engram 记忆',
  '@liustack/modsearch': 'ModSearch 联网',
  '@nanmicoder/dsh-agent-teams': 'Agent Teams',
  '@deepseek-ai/dsh-cua': 'CUA 桌面与浏览器',
  mcp: 'MCP 外部工具',
});

export function pluginLabel(plugin) {
  if (typeof plugin !== 'string' || !plugin || plugin === 'unknown') return '未识别插件';
  return PLUGIN_LABELS[plugin] ?? plugin;
}

export function toolAttribution(plugin, source, baseline) {
  const resolvedSource = isToolSource(source)
    ? source
    : inferToolSource(plugin);
  const info = sourceInfo(resolvedSource);
  return {
    plugin: text(plugin, 160) || 'unknown',
    pluginLabel: pluginLabel(plugin),
    source: resolvedSource,
    sourceLabel: info.label,
    sourceDescription: info.description,
    baseline: baseline === true,
  };
}

function text(value, max = 400) {
  if (typeof value !== 'string') return value == null ? null : String(value).slice(0, max);
  return value.slice(0, max);
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function stringList(value, limit = 100) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string' && item.length > 0).slice(0, limit);
}

function safeAuditValue(value, depth = 0) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.slice(0, 1200);
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 60).map((item) => safeAuditValue(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 80)) {
      if (SENSITIVE_KEY.test(key)) continue;
      const safe = safeAuditValue(item, depth + 1);
      if (safe !== undefined) out[key] = safe;
    }
    return out;
  }
  return undefined;
}

/** 在已脱敏的审计记录上再做一层字段白名单与尺寸上限。 */
export function safeAuditEntry(entry = {}) {
  const out = {};
  for (const [key, value] of Object.entries(entry || {})) {
    if (SENSITIVE_KEY.test(key)) continue;
    const safe = safeAuditValue(value);
    if (safe !== undefined) out[key] = safe;
  }
  // 只保留检查结论，不放宽对参数值和嵌套对象的过滤。
  if (['passed', 'disabled', 'deny', 'skipped'].includes(entry.parameter_check)) {
    out.parameter_check = entry.parameter_check;
  }
  out.event = text(entry.event, 80) || 'unknown';
  out.seq = Number.isFinite(Number(entry.seq)) ? Number(entry.seq) : null;
  out.ts = text(entry.ts, 64);
  return out;
}

export function quotaView(quota) {
  if (!quota || typeof quota !== 'object') return null;
  const maxCalls = Math.max(0, finite(quota.maxCalls));
  const maxTokens = Math.max(0, finite(quota.maxTokens));
  const usedCalls = Math.max(0, finite(quota.usedCalls));
  const usedTokens = Math.max(0, finite(quota.usedTokens));
  const callRatio = maxCalls > 0 ? Math.min(1, usedCalls / maxCalls) : usedCalls > 0 ? 1 : 0;
  const tokenRatio = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : usedTokens > 0 ? 1 : 0;
  return {
    maxCalls,
    maxTokens,
    usedCalls,
    usedTokens,
    remainingCalls: Math.max(0, maxCalls - usedCalls),
    remainingTokens: Math.max(0, maxTokens - usedTokens),
    callRatio,
    tokenRatio,
    ratio: Math.max(callRatio, tokenRatio),
    warnRatio: Math.min(1, Math.max(0, finite(quota.warnRatio, 0.8))),
    warned: quota.warned === true,
  };
}

function safeProposal(proposal) {
  if (!proposal || typeof proposal !== 'object') return null;
  return {
    id: text(proposal.id, 80),
    tool: text(proposal.tool, 120),
    reason: text(proposal.reason, 400),
    estimatedCost: finite(proposal.estimatedCost),
    requestedCapability: text(proposal.requestedCapability, 100),
    risk: text(proposal.risk, 30),
    cost: text(proposal.cost, 30),
    requiresApproval: proposal.requiresApproval === true,
    createdAt: text(proposal.createdAt, 64),
  };
}

function safeDeny(deny) {
  if (!deny || typeof deny !== 'object') return null;
  return {
    tool: text(deny.tool, 120),
    reason: text(deny.reason, 500),
    code: text(deny.code, 100),
    decision: text(deny.decision, 30) || 'deny',
    turn: deny.turn == null ? null : finite(deny.turn),
    ts: text(deny.ts, 64),
  };
}

/** 单个会话状态的只读视图。 */
export function stateView(id, state) {
  const allowedTools = [...(state.allowedTools || [])].filter((name) => typeof name === 'string').sort();
  const offered = state.offered || new Set();
  const allowedSet = new Set(allowedTools);
  return {
    id: text(id, 200) || 'unknown',
    sessionId: text(state.sessionId ?? id, 200) || 'unknown',
    turn: finite(state.turn),
    step: finite(state.step),
    scenario: text(state.scenario, 100),
    intentTags: stringList(state.intentTags, 40),
    lastTurnTags: stringList(state.lastTurnTags, 40),
    capabilitySet: stringList(state.capabilitySet, 60),
    engine: text(state.engine, 50),
    entry: text(state.entry, 40),
    allowedTools,
    exposedTools: [...offered].filter((name) => allowedSet.has(name)).sort(),
    offeredCount: offered.size || 0,
    pendingReservations: state.reservations?.size ?? 0,
    budget: quotaView(state.quota),
    sessionBudget: quotaView(state.sessionQuota),
    lastDeny: safeDeny(state.lastDeny),
    lastProposal: safeProposal(state.lastProposal),
  };
}

/** 工具目录：包含精确名称与通配规则。 */
export function buildCatalog(registry) {
  if (!registry || typeof registry.entries !== 'function') return [];
  return registry.entries().map(([name, meta]) => {
    const attribution = toolAttribution(meta.plugin, meta.source, meta.baseline);
    return {
      name: text(name, 200),
      pattern: name.includes('*'),
      group: text(meta.group, 60) || 'other',
      extraGroups: stringList(meta.extraGroups, 12),
      plugin: attribution.plugin,
      pluginLabel: attribution.pluginLabel,
      source: attribution.source,
      sourceLabel: attribution.sourceLabel,
      sourceDescription: attribution.sourceDescription,
      baseline: attribution.baseline,
      cost: text(meta.cost, 20) || 'low',
      risk: text(meta.risk, 20) || 'low',
      requiresIntent: stringList(meta.requiresIntent, 30),
      requiresApproval: meta.requiresApproval === true,
      estimatedTokens: Math.max(0, finite(meta.estimatedTokens, 500)),
      baseAllow: meta.baseAllow === true,
      proposalExempt: meta.proposalExempt === true,
    };
  });
}

/** 配置摘要：只输出控制台展示所需的非敏感字段。 */
export function buildPolicySummary(config) {
  const policy = config?.policy && typeof config.policy === 'object' ? config.policy : {};
  const budget = config?.budget && typeof config.budget === 'object' ? config.budget : {};
  const parameterGuard = config?.parameterGuard && typeof config.parameterGuard === 'object' ? config.parameterGuard : {};
  return {
    approvalMode: text(config?.approvalMode, 30) || 'ask',
    onBudgetExceeded: text(config?.onBudgetExceeded, 30) || 'deny',
    capabilityGuard: text(config?.capabilityGuard, 30) || 'enforce',
    entry: text(config?.entry, 40) || 'cli',
    intentVersion: text(config?.intentVersion, 50),
    auditEnabled: config?.audit !== false,
    auditDomainName: text(config?.auditDomainName, 100),
    llmFallback: config?.llmFallback !== false,
    defaultAction: text(policy.defaultAction, 30) || 'deny',
    unknownTools: text(policy.unknownTools, 30) || 'deny',
    escapeHatch: policy.escapeHatch !== false,
    budget: {
      maxCalls: Math.max(0, finite(budget.maxCalls, 60)),
      maxTokens: Math.max(0, finite(budget.maxTokens, 60000)),
      warnRatio: Math.min(1, Math.max(0, finite(budget.warnRatio, 0.8))),
    },
    sessionBudget: config?.sessionBudget ? {
      maxCalls: Math.max(0, finite(config.sessionBudget.maxCalls)),
      maxTokens: Math.max(0, finite(config.sessionBudget.maxTokens)),
    } : null,
    parameterGuard: {
      enabled: parameterGuard.enabled !== false,
      pathTraversal: parameterGuard.pathTraversal !== false,
      dangerousCommands: parameterGuard.dangerousCommands !== false,
    },
    proposal: {
      autoApprove: config?.proposal?.autoApprove === true,
      allowLowRisk: config?.proposal?.allowLowRisk !== false,
    },
    scenarioCount: config?.scenarios && typeof config.scenarios === 'object' ? Object.keys(config.scenarios).length : 0,
    registryOverrideCount: config?.registryOverrides && typeof config.registryOverrides === 'object'
      ? Object.keys(config.registryOverrides).length
      : 0,
  };
}

function decisionOf(entry) {
  const value = entry?.decision;
  if (value === 'allow' || value === 'ask' || value === 'deny') return value;
  if (value === 'warn' || value === 'error' || value === 'ok') return value;
  return null;
}

function countDecisions(entries) {
  const counts = { allow: 0, ask: 0, deny: 0 };
  for (const entry of entries) {
    const decision = decisionOf(entry);
    if (decision && Object.prototype.hasOwnProperty.call(counts, decision)) counts[decision] += 1;
  }
  return counts;
}

/**
 * 从完整审计里聚合工具调用用量（只统计 tool_call 事件）。
 * 与看板里的统计同口径使用脱敏后的条目；不返回参数或用户输入。
 */
export function buildUsageSnapshot(entries = []) {
  const rows = Array.isArray(entries) ? entries : [];
  const charged = new Set(chargedCalls(rows));
  const empty = () => ({ calls: 0, allow: 0, ask: 0, deny: 0, estimatedTokens: 0, chargedTokens: 0, chargedCalls: 0 });
  const total = empty();
  const tools = new Map();
  const sessions = new Map();
  const days = new Map();
  const bucket = (map, key) => {
    if (!map.has(key)) map.set(key, empty());
    return map.get(key);
  };
  for (const entry of rows) {
    if (!entry || entry.event !== 'tool_call') continue;
    const decision = entry.decision === 'allow' || entry.decision === 'ask' || entry.decision === 'deny' ? entry.decision : null;
    const tokens = Math.max(0, finite(entry.estimated_tokens));
    const add = (target) => {
      target.calls += 1;
      if (decision) target[decision] += 1;
      target.estimatedTokens += tokens;
      if (charged.has(entry)) {
        target.chargedCalls++;
        target.chargedTokens += tokens;
      }
    };
    add(total);
    add(bucket(tools, text(entry.tool, 120) || 'unknown'));
    add(bucket(sessions, text(entry.session_id, 200) || 'unknown'));
    const timestamp = Date.parse(entry.ts);
    const day = Number.isFinite(timestamp) ? periodKeys(timestamp).day : null;
    if (day) add(bucket(days, day));
  }
  const top = (map, key) => [...map.entries()]
    .map(([name, value]) => ({ [key]: name, ...value }))
    .sort((a, b) => b.calls - a.calls || b.estimatedTokens - a.estimatedTokens || String(a[key]).localeCompare(String(b[key])))
    .slice(0, USAGE_TOP_LIMIT);
  return {
    total,
    byTool: top(tools, 'tool'),
    byCost: [...tools].filter(([, item]) => item.chargedCalls > 0)
      .sort((a, b) => b[1].chargedTokens - a[1].chargedTokens)
      .slice(0, 5).map(([tool, item]) => ({ tool, ...item })),
    bySession: top(sessions, 'sessionId'),
    byDay: [...days.entries()]
      .map(([day, value]) => ({ day, ...value }))
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, 31),
  };
}

/** 真实模型用量按轮汇总；不能把同一轮的用量重复分配给每次工具调用。 */
function providerUsage(samples, isHiddenSession, days) {
  if (!Array.isArray(samples)) return null;
  const models = new Map();
  let turns = 0;
  let tokens = 0;
  for (const sample of samples) {
    if (!sample || isHiddenSession(sample.sessionId) || isHiddenSession(sample.rootSessionId)) continue;
    const cost = Math.max(0, finite(sample.actualTokens));
    if (!cost) continue;
    const model = text(sample.model, 100) || '未知模型';
    models.set(model, (models.get(model) ?? 0) + cost);
    if (Number.isFinite(sample.createdAt)) {
      const day = days.get(periodKeys(sample.createdAt).day);
      if (day) day.actualTokens = (day.actualTokens ?? 0) + cost;
    }
    turns++;
    tokens += cost;
  }
  return {
    turns, tokens,
    byModel: [...models].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([model, actualTokens]) => ({ model, actualTokens })),
  };
}

// 以宿主本地日历为准。没有样本的日期保留 null，不能将缺失误报为零消耗。
function weekDays(now, usage) {
  const days = new Map();
  const date = new Date(now);
  for (let offset = 6; offset >= 0; offset--) {
    const local = new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
    const day = periodKeys(local).day;
    const row = usage.byDay.find((item) => item.day === day);
    days.set(day, { day, calls: row?.calls ?? null, chargedTokens: row?.chargedTokens ?? null, actualTokens: null });
  }
  return days;
}

/**
 * 为最近的拒绝调用生成纠偏建议。只读：remediation 内部只用 dryRun 验证补丁，
 * 不修改配置、不执行工具。limit 默认 10，避免看板 JSON 过大。
 */
export function buildRemediations(entries = [], { config, registry, limit = REMEDIATION_SNAPSHOT_LIMIT } = {}) {
  const out = [];
  const max = Math.max(0, Math.min(50, Math.floor(finite(limit, REMEDIATION_SNAPSHOT_LIMIT))));
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (out.length >= max) break;
    if (!entry || entry.event !== 'tool_call' || entry.decision !== 'deny') continue;
    let remediation = null;
    try {
      remediation = buildRemediation(entry, { config, registry });
    } catch {
      remediation = null;
    }
    if (!remediation) continue;
    out.push({
      seq: entry.seq ?? null,
      ts: entry.ts ?? null,
      sessionId: text(entry.session_id, 200) || null,
      tool: text(entry.tool, 120) || null,
      reason: text(entry.reason, 500) || null,
      ...remediation,
    });
  }
  return out;
}

export function hiddenSessionFilter({ archivedSessionIds = [], knownSessionIds = null } = {}) {
  // 归档/删除的会话必须在聚合之前剔除：会话卡片、调用记录、最近活动与统计
  // 都只看同一份可见集合，避免“会话已隐藏但统计仍计入旧数据”的残留。
  // archivedSessionIds 覆盖“归档”（仍保留会话文件）；knownSessionIds 是宿主当前
  // 真实存在的会话（实时 + 持久化），用于识别已彻底删除、连归档列表都不再包含的会话。
  // knownSessionIds 为 null 表示宿主未提供/暂时不可用，此时仅按归档集合过滤。
  const hiddenSessions = new Set(
    (Array.isArray(archivedSessionIds) ? archivedSessionIds : []).map(String),
  );
  const knownSessions = knownSessionIds == null
    ? null
    : new Set((Array.isArray(knownSessionIds) || knownSessionIds instanceof Set ? [...knownSessionIds] : []).map(String));
  return (...ids) => {
    const present = ids.filter((id) => id != null && String(id) !== '').map(String);
    if (present.some((id) => hiddenSessions.has(id))) return true;
    return knownSessions !== null && present.length > 0 && !present.some((id) => knownSessions.has(id));
  };
}

/** 构造总览快照。auditRecent 传入 createAudit().recent（调用前已 flush）。 */
export function buildDashboardSnapshot({
  config,
  registry,
  states,
  auditRecent = [],
  auditAll = null,
  periodBudget = null,
  usageSamples = null,
  archivedSessionIds = [],
  knownSessionIds = null,
  version = '0.0.0',
  now = Date.now(),
} = {}) {
  const safeConfig = normalizeConfig(config ?? {});
  const catalog = buildCatalog(registry);
  const isHiddenSession = hiddenSessionFilter({ archivedSessionIds, knownSessionIds });
  const sessions = [];
  for (const [id, state] of states || []) {
    const session = stateView(id, state);
    if (isHiddenSession(session.id, session.sessionId)) continue;
    sessions.push(session);
  }

  const allAudit = (Array.isArray(auditRecent) ? auditRecent : [])
    .filter((raw) => !isHiddenSession(raw?.session_id, raw?.sessionId))
    .map((raw) => {
      const entry = safeAuditEntry(raw);
      const meta = typeof entry.tool === 'string' && registry?.metadataFor
        ? registry.metadataFor(entry.tool)
        : null;
      const attributed = meta?.registered
        ? toolAttribution(entry.plugin ?? meta.plugin, entry.source ?? meta.source, entry.baseline ?? meta.baseline)
        : (typeof entry.plugin === 'string' && entry.plugin
            ? toolAttribution(entry.plugin, entry.source ?? inferToolSource(entry.plugin), entry.baseline === true)
            : null);
      return attributed ? { ...entry, ...attributed } : entry;
    })
    .sort((a, b) => {
      if (a.seq != null && b.seq != null && a.seq !== b.seq) return b.seq - a.seq;
      return String(b.ts || '').localeCompare(String(a.ts || ''));
    });
  const audit = allAudit.slice(0, AUDIT_SNAPSHOT_LIMIT);
  linkOutcomes(audit);
  const decisionCounts = countDecisions(allAudit);
  // 用量聚合看完整审计（若调用方提供），否则退回快照窗口内的条目。
  // 完整审计也必须先做同一套会话过滤与脱敏，避免已归档会话的用量漏进统计。
  const usageSource = Array.isArray(auditAll)
    ? auditAll
      .filter((raw) => !isHiddenSession(raw?.session_id, raw?.sessionId))
      .map((raw) => safeAuditEntry(raw))
    : [...allAudit].reverse();
  const usage = buildUsageSnapshot(usageSource);
  const days = weekDays(now, usage);
  usage.provider = providerUsage(usageSamples, isHiddenSession, days);
  usage.week = [...days.values()];
  const remediations = buildRemediations(audit, { config: safeConfig, registry });

  const lastActivity = new Map();
  const currentCalls = new Map();
  const costs = new Map();
  for (const session of sessions) {
    currentCalls.set(session.sessionId, { turn: session.turn, rows: [] });
    costs.set(session.sessionId, []);
  }
  for (const call of chargedCalls(usageSource)) {
    const samples = costs.get(call.session_id);
    if (!samples || !Number.isFinite(call.estimated_tokens) || call.estimated_tokens < 0) continue;
    samples.push(call.estimated_tokens);
    if (samples.length > 30) samples.shift();
  }
  for (const entry of audit) {
    const sid = entry.session_id;
    const group = currentCalls.get(sid);
    if (group && entry.event === 'tool_call' && entry.turn === group.turn) group.rows.push(entry);
    if (typeof sid === 'string' && sid && !lastActivity.has(sid)) lastActivity.set(sid, entry.ts || null);
  }
  for (const session of sessions) {
    session.health = taskHealth(currentCalls.get(session.sessionId).rows, session.budget);
    session.forecast = forecastCalls(costs.get(session.sessionId), session, periodBudget);
    session.lastActivityAt = lastActivity.get(session.id) || lastActivity.get(session.sessionId) || null;
    session.allowedCount = session.allowedTools.length;
    session.isRestricted = session.allowedCount < session.offeredCount;
  }
  sessions.sort((a, b) => {
    const rank = String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || ''));
    return rank || a.id.localeCompare(b.id);
  });

  const highRisk = catalog.filter((tool) => tool.risk === 'high' || tool.requiresApproval).length;
  const riskDistribution = { low: 0, medium: 0, high: 0 };
  for (const tool of catalog) {
    if (Object.prototype.hasOwnProperty.call(riskDistribution, tool.risk)) riskDistribution[tool.risk] += 1;
  }
  const sourceDistribution = { builtin: 0, context: 0, memory: 0, extension: 0, unknown: 0 };
  for (const tool of catalog) {
    if (Object.prototype.hasOwnProperty.call(sourceDistribution, tool.source)) sourceDistribution[tool.source] += 1;
  }
  const totalAllowed = sessions.reduce((sum, session) => sum + session.allowedCount, 0);
  const totalExposed = sessions.reduce((sum, session) => sum + session.exposedTools.length, 0);

  return {
    generatedAt: new Date(now).toISOString(),
    version: text(version, 40) || '0.0.0',
    config: buildPolicySummary(safeConfig),
    stats: {
      tools: catalog.length,
      highRisk,
      activeSessions: sessions.length,
      restrictedSessions: sessions.filter((session) => session.isRestricted).length,
      allowedTools: totalAllowed,
      exposedTools: totalExposed,
      auditTotal: allAudit.length,
      auditLimit: AUDIT_SNAPSHOT_LIMIT,
      decisions: decisionCounts,
      riskDistribution,
      sourceDistribution,
      baselineTools: catalog.filter((tool) => tool.baseline === true).length,
      exactTools: catalog.filter((tool) => tool.pattern !== true).length,
      patternTools: catalog.filter((tool) => tool.pattern === true).length,
    },
    sessions,
    tools: catalog,
    audit,
    usage,
    periodBudget: periodBudget && typeof periodBudget === 'object' ? periodBudget : null,
    remediation: remediations,
  };
}

function cloneQuota(quota) {
  if (!quota || typeof quota !== 'object') return undefined;
  return {
    ...quota,
    ...(quota.breakdown && typeof quota.breakdown === 'object' ? { breakdown: { ...quota.breakdown } } : {}),
  };
}

function boundedSimulation(result, registry) {
  const decisions = Array.isArray(result.decisions)
    ? result.decisions.map((decision) => {
        const meta = registry?.metadataFor ? registry.metadataFor(decision.tool) : null;
        const attribution = meta?.registered
          ? toolAttribution(meta.plugin, meta.source, meta.baseline)
          : toolAttribution('unknown', 'unknown', false);
        return {
          tool: text(decision.tool, 200),
          action: ['allow', 'ask', 'deny'].includes(decision.action) ? decision.action : 'deny',
          reason: text(decision.reason, 500),
          rule: text(decision.rule, 80),
          requiresApproval: decision.requiresApproval === true,
          ...attribution,
        };
      })
    : [];
  const tags = stringList(result.intentTags, 50);
  return {
    intentTags: tags,
    intentEngine: text(result.intentEngine, 50),
    intentVersion: text(result.intentVersion, 50),
    confidence: text(result.confidence, 30),
    negated: stringList(result.negated, 50),
    conditions: Array.isArray(result.conditions) ? result.conditions.slice(0, 20).map((c) => ({
      tag: text(c?.tag, 80),
      satisfied: c?.satisfied === true,
      reason: text(c?.reason, 300),
    })) : [],
    capabilitySet: stringList(result.capabilitySet, 80),
    scenario: text(result.scenario, 100),
    approvalMode: text(result.approvalMode, 30),
    budget: {
      maxCalls: finite(result.budget?.maxCalls),
      maxTokens: finite(result.budget?.maxTokens),
      warnRatio: finite(result.budget?.warnRatio, 0.8),
    },
    llmModeled: result.llmModeled === true,
    decisions,
    simulation: result.simulation && typeof result.simulation === 'object' ? safeAuditValue(result.simulation) : null,
  };
}

/**
 * 只读策略模拟。输入文本最多 4000 字，不写入状态或审计。
 * 有对应 sessionId 时使用该会话的可用工具与配额副本作为上下文。
 */
export function simulateForDashboard({
  config,
  registry,
  states,
  sessionId,
  message,
} = {}) {
  const input = typeof message === 'string' ? message.trim() : '';
  if (!input) return { ok: false, status: 400, error: '请输入要推演的用户请求。', code: 'EMPTY_MESSAGE' };
  if (input.length > MAX_SIMULATION_CHARS) {
    return {
      ok: false,
      status: 413,
      error: `推演文本不能超过 ${MAX_SIMULATION_CHARS} 个字符。`,
      code: 'MESSAGE_TOO_LONG',
    };
  }
  const state = sessionId ? states?.get(sessionId) : null;
  const available = state?.offered?.size
    ? [...state.offered]
    : (typeof registry?.names === 'function' ? registry.names() : []);
  const options = {
    available,
    registry: registry || undefined,
  };
  if (state) {
    options.capabilitySet = Array.isArray(state.capabilitySet) ? [...state.capabilitySet] : [];
    options.previousIntentTags = Array.isArray(state.intentTags) ? [...state.intentTags] : [];
    options.quota = cloneQuota(state.quota);
    options.sessionQuota = cloneQuota(state.sessionQuota);
    options.entry = state.entry ?? undefined;
  }
  try {
    const result = dryRun(config, [{ role: 'user', content: input }], options);
    return { ok: true, status: 200, data: { ...boundedSimulation(result, registry), contextSessionId: state ? sessionId : null, simulatedAt: new Date().toISOString() } };
  } catch (error) {
    return {
      ok: false,
      status: 500,
      error: '策略推演失败：' + text(error?.message ?? String(error), 400),
      code: 'SIMULATION_FAILED',
    };
  }
}

export function auditSnapshotForExport(snapshot) {
  return {
    exportedAt: new Date().toISOString(),
    version: snapshot?.version ?? '0.0.0',
    total: Array.isArray(snapshot?.audit) ? snapshot.audit.length : 0,
    entries: Array.isArray(snapshot?.audit) ? snapshot.audit : [],
  };
}
