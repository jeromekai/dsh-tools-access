/**
 * dsh-tools-access：工具门禁 / 按需暴露管理器。
 * 接线层：仅负责挂钩子与维护每个会话/轮次的统一状态对象。
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyUpgradeSignals,
  HIGH_RISK_TAGS,
  INTENT_VERSION,
  classifyIntentWithLlm,
  normalizeTags,
  isContextFollowUp,
  messageText,
  createRuleStats,
  recordRuleStats,
  summarizeRuleHealth,
} from './lib/intent.js';
import { createRegistry } from './lib/registry.js';
import {
  escapeHatch,
} from './lib/policy.js';
import { checkCapabilityGuard, initialCapabilitySet } from './lib/capability.js';
import { computeTurnContext } from './lib/context.js';
import { createProposal, evaluateProposal } from './lib/proposal.js';
import {
  createQuota,
  resetQuota,
  consume,
  checkpoint,
  recordUsage,
  remaining,
  isHardExceeded,
  setQuotaBudget,
} from './lib/quota.js';
import { createAudit } from './lib/audit.js';
import { openLedger, defaultLedgerPath } from './lib/ledger.js';
import { calibrateTurnBudget, primaryTaskType, routeParts } from './lib/calibration.js';
import {
  createPeriodBudgets,
  rollPeriodBudgets,
  checkPeriodBudgets,
  consumePeriodBudgets,
  rollbackPeriodBudgets,
  recordPeriodUsage,
  seedPeriodBudgets,
  periodBudgetView,
} from './lib/period-budget.js';
import { diagnoseCompatDetailed } from './lib/compat.js';
import { normalizeConfig, validateConfig, effectiveForIntent } from './lib/config.js';
import { dryRun, statusSnapshot, predictLlmFallback } from './lib/ops.js';
import { createUiHandler, UI_ROUTE_PREFIX } from './lib/ui-routes.js';
import { observeActivity } from './lib/activity.js';
import { createPolicyHistory, defaultHistoryPath } from './lib/policy-history.js';
import { discoverUnknownTools } from './lib/discovery.js';
import { consultEnhancedBackend } from './lib/backends.js';
import { checkToolParameters } from './lib/paramguard.js';
import {
  isSubagentAgent,
  isIntentMessage,
  intentMessagesText,
  safeParseIntent as safeParseIntentCore,
  pickReferentTags as pickReferentTagsCore,
  pushTurnTags,
} from './lib/intent-helpers.js';

export const name = 'dsh-tools-access';
export const inject = ['tools'];

// 看板与审计页显示的版本号从 package.json 读取，不再维护第二份硬编码。
let PACKAGE_VERSION = '0.0.0';
try {
  PACKAGE_VERSION = String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '0.0.0');
} catch { /* 读取失败时退回 0.0.0，不影响插件运行 */ }

// 插件热重载会重新执行 apply()：旧闭包里的 states 随之丢失，正在进行的同一轮会被重置成
// 入口默认 simple_qa（2026-12-19 实机：改 profile 触发重载后 cua_run_code/pwsh 被拒）。
// 用进程内全局快照按 sessionId 保存会话语义状态（不写盘、不跨进程重启），重载后恢复；
// 真正的 agent/disposed 仍清除快照，避免已结束会话被重新授予能力。
const RELOAD_SNAPSHOT_SYMBOL = Symbol.for('dsh.tools-access.reload-snapshots.v1');
const RELOAD_SNAPSHOT_LIMIT = 200;

function reloadSnapshotStore() {
  let store = globalThis[RELOAD_SNAPSHOT_SYMBOL];
  if (!(store instanceof Map)) {
    store = new Map();
    try {
      Object.defineProperty(globalThis, RELOAD_SNAPSHOT_SYMBOL, { value: store, configurable: true });
    } catch {
      globalThis[RELOAD_SNAPSHOT_SYMBOL] = store;
    }
  }
  return store;
}

function rememberReloadSnapshot(state) {
  try {
    if (!state || !state.sessionId || state.sessionId === 'unknown') return;
    const store = reloadSnapshotStore();
    const existing = store.get(state.sessionId);
    const snapshot = {
      intentTags: normalizeTags(state.intentTags ?? []),
      lastTurnTags: normalizeTags(state.lastTurnTags ?? []),
      capabilitySet: normalizeTags(state.capabilitySet ?? []),
      recentTurnTags: Array.isArray(state.recentTurnTags) ? state.recentTurnTags.map((tags) => normalizeTags(tags ?? [])) : [],
      turn: state.turn ?? null,
      step: state.step ?? null,
      quota: state.quota ? { ...state.quota } : null,
      sessionQuota: state.sessionQuota ? { ...state.sessionQuota } : null,
      budgetRenewals: Number(state.budgetRenewals) || 0,
      leaseStartedAt: state.leaseStartedAt ?? null,
      leaseExpiresAt: state.leaseExpiresAt ?? null,
      modelSelection: state.modelSelection && typeof state.modelSelection === 'object' ? { ...state.modelSelection } : null,
      turnActual: state.turnActual ? { ...state.turnActual } : null,
      savedAt: Date.now(),
    };
    if (existing && existing.savedAt > snapshot.savedAt) return;
    store.delete(state.sessionId);
    store.set(state.sessionId, snapshot);
    while (store.size > RELOAD_SNAPSHOT_LIMIT) store.delete(store.keys().next().value);
  } catch { /* 快照只用于连续性，失败时退化为原有行为 */ }
}

function takeReloadSnapshot(sessionId) {
  try {
    const store = reloadSnapshotStore();
    const snapshot = store.get(sessionId);
    if (!snapshot) return null;
    store.delete(sessionId);
    if (!Array.isArray(snapshot.capabilitySet) || !Array.isArray(snapshot.intentTags)) return null;
    return snapshot;
  } catch {
    return null;
  }
}

function forgetReloadSnapshot(sessionId) {
  try { reloadSnapshotStore().delete(sessionId); } catch { /* 忽略 */ }
}

export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig);
  const registry = createRegistry(config.registryOverrides);
  const logger = ctx.logger ?? console;
  const validation = validateConfig(rawConfig);
  if (validation.errors.length > 0) {
    throw new Error('[tools-access] 配置校验失败：\n- ' + validation.errors.join('\n- '));
  }
  for (const warning of validation.warnings) {
    try { logger.warn?.('[tools-access] 配置警告：' + warning); } catch { /* 忽略日志异常 */ }
  }

  // 策略版本历史：每次应用（启动 / 重载）登记当前配置快照；相同配置只刷新 lastSeenAt。
  // 只写插件自己的数据目录，不写 profile 配置；回滚由看板生成覆盖块后由用户手动应用。
  // 测试环境（NODE_TEST_CONTEXT）默认使用内存历史，避免污染真实数据目录。
  let policyHistory = null;
  try {
    policyHistory = createPolicyHistory({
      path: process.env.DSH_TOOLS_ACCESS_HISTORY
        || (process.env.NODE_TEST_CONTEXT ? ':memory:' : defaultHistoryPath()),
      logger,
    });
    policyHistory.record(rawConfig);
  } catch (error) {
    try { logger.warn?.('[tools-access] 策略版本历史初始化失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
  }

  function getService(serviceName) {
    try {
      if (typeof ctx.get === 'function') return ctx.get(serviceName);
    } catch { /* 可选服务不可用时忽略 */ }
    try {
      return ctx[serviceName];
    } catch {
      return undefined;
    }
  }

  const audit = createAudit({
    storageDomain: getService('storageDomain'),
    logger,
    domainName: config.auditDomainName,
    // storageDomain 的 table.keys() 在热重载后可能落后于磁盘；目录扫描可防止 seq 回退覆盖旧审计。
    auditDirectory: process.env.DSH_TOOLS_ACCESS_AUDIT_DIR
      || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', config.auditDomainName, 'entries'),
    // 审计轮转上限（2026-12-24）。未配置时用 audit.js 的默认 50000 条。
    retentionLimit: config.auditRetentionLimit,
  });
  if (config.audit !== false) void audit.open();

  // P2：持久化原子账本（SQLite WAL），与审计相互独立；审计关闭也照常记账。
  // 测试环境用内存库隔离（需要落盘测试时用 DSH_TOOLS_ACCESS_LEDGER 指向临时文件）。
  let ledger = null;
  try {
    const ledgerPath = process.env.DSH_TOOLS_ACCESS_LEDGER || (process.env.NODE_TEST_CONTEXT ? ':memory:' : defaultLedgerPath());
    ledger = openLedger({ path: ledgerPath });
    ledger.recoverExpired();
  } catch (error) {
    ledger = null;
    try { logger.warn?.('[tools-access] 持久化账本打开失败，退回仅内存预算：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
  }

  // 成本治理（0.6）：按自然日 / 自然月的周期预算；未配置时为 null，不参与任何判定。
  // 首次使用前用审计里的已放行调用重建当前周期用量，避免「重启即清零」绕过预算。
  const periodBudgets = createPeriodBudgets(config);
  let periodHydration = null;
  function ensurePeriodBudgetsReady() {
    if (!periodBudgets) return Promise.resolve();
    if (!periodHydration) {
      periodHydration = (async () => {
        try {
          if (config.audit !== false) await audit.open();
          await audit.flush();
          const entries = typeof audit.listEntries === 'function' ? audit.listEntries() : audit.recent;
          seedPeriodBudgets(periodBudgets, entries, config, Date.now());
        } catch { /* 审计不可用时降级为内存计数 */ }
      })();
    }
    return periodHydration;
  }

  function currentPeriodView() {
    rollPeriodBudgets(periodBudgets, config);
    return periodBudgetView(periodBudgets);
  }

  /** @type {Map<string, any>} 会话/Agent 状态 */
  const states = new Map();
  /** 会话树根 → 共享的会话预算对象（含所有子 Agent 消耗）。 */
  const treeSessionQuotas = new Map();
  const reportedUnknownTools = new Set();
  let disposed = false;
  // restrict()/释放 restriction 会同步触发 tools/change；用深度计数抑制重入，
  // 并把期间发生的工具集变化延后到微任务统一刷新。
  let restrictDepth = 0;
  let pendingToolsRefresh = false;

  function stateKey(agent) {
    return agent?.session?.id ?? agent?.id ?? 'unknown';
  }

  function emptyTurnActual() {
    return { totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  }

  // P2/P3：真实用量账本来自 provider 报告的 assistant/message.usage。
  // agent/pre-step 会累计当前轮，turn/end 时落一条轮样本（同时更新 used_tokens_actual 与 p90 校准历史）。
  ctx.on('session/event', (session, event) => {
    const sessionId = session?.id ?? session?.sessionId;
    const state = sessionId ? states.get(sessionId) : null;
    if (!state || !event || typeof event !== 'object') return;
    if (event.type === 'assistant/message') {
      const usage = event.data?.usage;
      if (!usage || typeof usage !== 'object') return;
      const num = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0);
      const input = num(usage.inputTokens ?? usage.input_tokens);
      const output = num(usage.outputTokens ?? usage.output_tokens);
      const cacheRead = num(usage.cacheReadTokens ?? usage.cache_read_tokens);
      const cacheWrite = num(usage.cacheWriteTokens ?? usage.cache_write_tokens);
      const totalRaw = num(usage.totalTokens ?? usage.total_tokens);
      const total = totalRaw > 0 ? totalRaw : input + output + cacheRead + cacheWrite;
      const acc = state.turnActual ?? (state.turnActual = emptyTurnActual());
      acc.totalTokens += total;
      acc.inputTokens += input;
      acc.outputTokens += output;
      acc.cacheReadTokens += cacheRead;
      acc.cacheWriteTokens += cacheWrite;
      return;
    }
    if (event.type === 'turn/end') {
      const acc = state.turnActual;
      if (acc && acc.totalTokens > 0 && ledger) {
        try {
          const route = routeParts(state.modelSelection);
          ledger.recordTurnUsage({
            sessionId: state.sessionId,
            rootSessionId: state.rootSessionId,
            turn: event.data?.turn ?? state.turn,
            actualTokens: acc.totalTokens,
            inputTokens: acc.inputTokens,
            outputTokens: acc.outputTokens,
            cacheReadTokens: acc.cacheReadTokens,
            cacheWriteTokens: acc.cacheWriteTokens,
            toolCalls: Number(state.quota?.usedCalls) || 0,
            model: route.model,
            effort: route.effort,
            taskType: primaryTaskType(state.intentTags),
          });
        } catch (error) {
          try { logger.warn?.('[tools-access] 真实用量入账失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        }
      }
      state.lastTurnActual = acc ? { ...acc } : null;
      state.turnActual = emptyTurnActual();
    }
  });

  function makeNotice(text, summary = '工具访问策略通知') {
    return {
      id: `tools-access-${randomUUID()}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'tools-access', form: 'notice', summary },
    };
  }

  function offeredTools(agent) {
    const names = new Set();
    const visible = new Set();
    const toolsList = [];
    const candidates = [agent?.ctx?.tools, ctx.tools];
    const scopes = [agent, undefined];

    // 优先读取不受 restriction 影响的工具名（names(scope) 返回 known/restrictable），
    // 否则旧 restriction 会让工具从 universe 消失，导致无法撤销/恢复。
    for (const tools of candidates) {
      if (!tools || typeof tools.names !== 'function') continue;
      let got = false;
      for (const scope of scopes) {
        try {
          const info = scope === undefined ? tools.names() : tools.names(scope);
          if (!info) continue;
          const sources = [];
          if (typeof info === 'object' && !(typeof info[Symbol.iterator] === 'function')) {
            if (info.known) sources.push(info.known);
            if (info.restrictable) sources.push(info.restrictable);
          } else if (typeof info[Symbol.iterator] === 'function') {
            sources.push(info);
          }
          for (const source of sources) {
            if (!source || typeof source[Symbol.iterator] !== 'function') continue;
            for (const item of source) {
              const toolName = typeof item === 'string' ? item : item?.name;
              if (typeof toolName !== 'string' || !toolName) continue;
              if (!names.has(toolName)) {
                names.add(toolName);
                toolsList.push(toolName);
              }
              got = true;
            }
          }
        } catch { /* 尝试下一个 scope */ }
        if (got) break;
      }
      if (got) break;
    }

    // 再合并当前可见列表（getAll 受 restriction 影响）。
    for (const tools of candidates) {
      if (!tools || typeof tools.getAll !== 'function') continue;
      let got = false;
      for (const scope of scopes) {
        try {
          const list = scope === undefined ? tools.getAll() : tools.getAll(scope);
          if (!list || typeof list[Symbol.iterator] !== 'function') continue;
          for (const item of list) {
            const toolName = typeof item === 'string' ? item : item?.name;
            if (typeof toolName !== 'string' || !toolName) continue;
            visible.add(toolName);
            if (!names.has(toolName)) {
              names.add(toolName);
              toolsList.push(toolName);
            }
            got = true;
          }
          if (got) break;
        } catch { /* 尝试下一个 scope */ }
      }
      if (got) break;
    }
    return { names, visible, list: toolsList };
  }

  function collectUniverse(agent) {
    const offered = offeredTools(agent);
    const universe = new Set(offered.names);
    for (const toolName of offered.visible) universe.add(toolName);
    for (const toolName of registry.names()) universe.add(toolName);
    // dsh-cua 的 program 工具 cua_run_code 执行时会调用同插件的 raw 工具 cua。
    // raw 名不在 offered 中，但必须随 cua_run_code 一起进入门禁白名单，否则内层调用会被拒。
    if (universe.has('cua_run_code')) universe.add('cua');
    return { offered: offered.visible, universe };
  }

  function auditEvent(state, event, extra = {}) {
    // 运行监控只保留当前进程中的脱敏状态，与审计落盘开关无关。
    observeActivity(state, event, extra);
    if (config.audit === false) return;
    const toolMeta = typeof extra.tool === 'string' ? registry.metadataFor(extra.tool) : null;
    const attribution = toolMeta?.registered
      ? {
          tool: extra.tool,
          plugin: toolMeta.plugin,
          source: toolMeta.source,
          baseline: toolMeta.baseline,
        }
      : {};
    const entry = {
      session_id: state?.sessionId ?? null,
      turn: state?.turn ?? null,
      step: state?.step ?? null,
      event,
      user_input_summary: state ? summaryText(state.turnText || state.lastText || '') : undefined,
      intent_tags: state?.intentTags ? [...state.intentTags] : undefined,
      intent_engine: state?.engine,
      scenario: state?.scenario ?? undefined,
      capability_set: state?.capabilitySet ? [...state.capabilitySet] : undefined,
      allowed_tools: state?.allowedTools ? [...state.allowedTools] : undefined,
      exposed_tools: state ? [...state.offered].filter((n) => state.allowedTools.has(n)) : undefined,
      budget_remaining: state?.quota ? remaining(state.quota) : undefined,
      session_budget_remaining: state?.sessionQuota ? remaining(state.sessionQuota) : undefined,
      ...(event === 'tool_call' && state ? {
        visibility_rule: state.visibleReasons?.[extra.tool]?.rule,
        visible: state.allowedTools.has(extra.tool),
        parameter_check: !state.allowedTools.has(extra.tool) ? 'skipped'
          : extra.param_guard ? 'deny' : config.parameterGuard.enabled ? 'passed' : 'disabled',
        personal_match: state.intentParsed?.details?.some((item) => item.source === 'personal') ?? false,
      } : {}),
      ...attribution,
      ...extra,
    };
    void audit.record(entry);
  }

  function summaryText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  }

  // ---------- 状态管理与 restrict ----------

  function scheduleToolsRefresh() {
    pendingToolsRefresh = false;
    queueMicrotask(() => {
      if (disposed) return;
      if (restrictDepth > 0) {
        pendingToolsRefresh = true;
        return;
      }
      refreshStatesFromToolsChange();
    });
  }

  function withRestrictGuard(action) {
    restrictDepth += 1;
    try {
      return action();
    } finally {
      restrictDepth -= 1;
      if (restrictDepth === 0 && pendingToolsRefresh) scheduleToolsRefresh();
    }
  }

  function cleanupRestriction(state) {
    const dispose = state.restrictDispose;
    state.restrictDispose = null;
    state.denyKey = null;
    if (!dispose) return;
    withRestrictGuard(() => {
      try { dispose(); } catch { /* 已释放则忽略 */ }
    });
  }

  function cleanupState(state, { persist = true } = {}) {
    // 先保存未释放状态；插件卸载/重应用时保留快照，agent/disposed 显式 persist:false 并清除。
    if (!state.disposed && persist) rememberReloadSnapshot(state);
    state.disposed = true;
    cleanupRestriction(state);
    if (state.agent) {
      const key = stateKey(state.agent);
      if (states.get(key) === state) states.delete(key);
    }
  }

  function applyRestriction(state, reason = 'restrict') {
    if (disposed || state.disposed) return false;
    if (restrictDepth > 0) {
      pendingToolsRefresh = true;
      return false;
    }
    const agent = state.agent;
    const deny = [...state.universe]
      .filter((n) => n !== 'run_code' && !state.allowedTools.has(n))
      .sort();
    const key = deny.join('\n');
    if (key === state.denyKey) return false;

    // 集合变化：先释放旧 restriction，再注册新 deny 集合；期间同步触发
    // tools/change 由 restrictDepth 抑制，避免重入覆盖 disposer。
    return withRestrictGuard(() => {
      cleanupRestriction(state);
      let changed = false;
      if (deny.length > 0) {
        try {
          const dispose = agent.ctx.tools.restrict({ deny });
          let released = false;
          state.restrictDispose = () => {
            if (released) return;
            released = true;
            dispose();
          };
          state.denyKey = key;
          changed = true;
          auditEvent(state, 'restrict', {
            decision: 'restrict',
            reason,
            deny_count: deny.length,
            deny_tools: deny,
            ...(state.escape?.active ? { escape: state.escape } : {}),
          });
        } catch (error) {
          state.denyKey = null;
          // restrict 注册失败时无法保证可见面与 allowedTools 一致：执行层 fail-closed。
          state.restrictFailed = true;
          state.allowedTools = new Set();
          state.visibleReasons = {};
          logger.warn?.('[tools-access] restrict 注册失败：' + (error?.message ?? String(error)));
          auditEvent(state, 'error', { decision: 'error', reason: 'restrict failed: ' + (error?.message ?? String(error)) });
        }
      } else {
        state.denyKey = '';
        changed = true;
      }
      return changed;
    });
  }

  function recomputeAllowedAndRestrict(state, reason) {
    if (!state.agent) return;
    const collected = collectUniverse(state.agent);
    state.offered = collected.offered;
    state.universe = collected.universe;
    reportUnknownTools(state, collected.universe);
    const names = [...state.universe];
    const context = computeTurnContext({
      previousCapabilitySet: state.capabilitySet,
      tags: normalizeTags([...state.intentTags, ...(state.scenarioCapabilities ?? [])]),
      entry: state.entry ?? config.entry ?? 'cli',
      registry,
      policyConfig: state.policyConfig ?? config.policy,
      available: names,
      budget: state.effectiveBudget ?? config.budget,
      quota: state.quota,
      sessionQuota: state.sessionQuota,
      approvalMode: state.approvalMode,
      scenario: state.scenario,
      messages: state.turnText || state.lastText || '',
      escape: state.escape,
      proposal: state.lastProposal ?? null,
    });
    if (state.intentParsed) {
      context.intent = {
        version: state.intentParsed.version ?? INTENT_VERSION,
        tags: [...state.intentTags],
        matched: [...(state.intentParsed.matched ?? [])],
        details: [...(state.intentParsed.details ?? [])],
        negated: [...(state.intentParsed.negated ?? [])],
        conditions: [...(state.intentParsed.conditions ?? [])],
        confidence: state.intentParsed.confidence ?? 'high',
        engine: state.engine,
        failed: Boolean(state.intentParsed.failed),
        fallback: Boolean(state.intentParsed.fallback),
        pendingSignals: { ...(state.pendingSignals ?? {}) },
      };
    }
    state.capabilitySet = context.capabilitySet;
    state.context = context;
    state.visibleReasons = context.visibleReasons;
    state.allowedTools = new Set(context.allowedTools);
    state.capabilityGrant = context.capabilityGrant;
    if (context.capabilityGrant.upgraded) {
      auditEvent(state, 'capability_grant', {
        decision: 'grant',
        capability_grant: {
          added: [...context.capabilityGrant.added],
          reason: context.capabilityGrant.reason,
        },
        reason: `能力升级：新增 ${context.capabilityGrant.added.join(', ')}`,
      });
    }
    applyRestriction(state, reason);
  }

  function reportUnknownTools(state, universe) {
    const unknown = discoverUnknownTools(universe, registry, { unknownTools: config.policy.unknownTools });
    const fresh = unknown.filter((item) => !reportedUnknownTools.has(item.name));
    if (fresh.length === 0) return;
    for (const item of fresh) reportedUnknownTools.add(item.name);
    const message = fresh.map((item) => item.guidance).join(' ');
    try { logger.warn?.('[tools-access] ' + message); } catch { /* 忽略日志异常 */ }
    auditEvent(state, 'discovery', {
      decision: 'warn',
      unknown_tools: fresh.map((item) => item.name),
      suggested: fresh.map((item) => ({ name: item.name, override: item.suggestedOverride })),
      reason: message,
    });
  }

  // ---- 轮预算续期（2026-12-24） ----
  // 长任务一轮内工具调用经常超过初始 maxCalls/maxTokens。开启 budgetRenewal 后：
  // 只要本轮额度已无可用空间（或下一次调用会超限），自动再增加一份“当前生效的一轮预算”，
  // 每次续期写 budget_renewal 审计；次数受 maxRenewals 限制，session/daily/monthly 预算不受影响。

  /** 当前允许工具里最便宜一次的估算 token（允许集为空时退回全工具目录）。 */
  function cheapestVisibleCallCost(state) {
    const names = state.allowedTools && state.allowedTools.size > 0
      ? state.allowedTools
      : (state.universe ?? []);
    let cheapest = Infinity;
    for (const name of names) {
      const meta = registry.metadataFor(name);
      const cost = Number(meta?.estimatedTokens);
      if (Number.isFinite(cost) && cost >= 0 && cost < cheapest) cheapest = cost;
    }
    return Number.isFinite(cheapest) ? cheapest : 0;
  }

  function turnBudgetDepleted(state) {
    const quota = state?.quota;
    if (!quota) return false;
    if (isHardExceeded(quota)) return true;
    const left = remaining(quota);
    if (left.calls <= 0) return true;
    if (left.tokens <= 0) return true;
    const cheapest = cheapestVisibleCallCost(state);
    if (cheapest > 0 && Number(quota.maxTokens) >= cheapest && left.tokens < cheapest) return true;
    return false;
  }

  /** 续期一次；成功返回续期详情，失败（未启用、次数用完、本轮预算为 0）返回 null。 */
  function renewTurnBudget(state, detail = {}) {
    const policy = config.budgetRenewal;
    if (!policy?.enabled) return null;
    const unlimited = policy.maxRenewals === null;
    if (unlimited && policy.allowUnlimitedRenewals !== true) return null;
    const limit = unlimited ? null : Math.max(0, Math.floor(Number(policy.maxRenewals) || 0));
    if (!unlimited && limit <= 0) return null;
    const usedRenewals = Math.max(0, Math.floor(Number(state.budgetRenewals) || 0));
    if (!unlimited && usedRenewals >= limit) return null;
    const budget = state.effectiveBudget ?? config.budget ?? {};
    const addCalls = Math.max(0, Math.floor(Number(budget.maxCalls) || 0));
    const addTokens = Math.max(0, Math.floor(Number(budget.maxTokens) || 0));
    if (addCalls <= 0 && addTokens <= 0) return null;
    // 续期也要受会话树预算与日/月全局硬限约束：硬限已无余量就不续，避免无意义延长租约。
    if (state.sessionQuota) {
      const left = remaining(state.sessionQuota);
      if (isHardExceeded(state.sessionQuota) || left.calls <= 0 || left.tokens <= 0) return null;
    }
    if (periodBudgets && checkPeriodBudgets(periodBudgets, config, 1)) return null;
    const quota = state.quota;
    const before = { maxCalls: quota.maxCalls, maxTokens: quota.maxTokens };
    quota.maxCalls += addCalls;
    quota.maxTokens += addTokens;
    // 新一轮额度按 80% 重新给一次预警；否则续期后用完都不会再提示。
    quota.warned = false;
    state.budgetRenewals = usedRenewals + 1;
    extendLease(state);
    const renewal = state.budgetRenewals;
    auditEvent(state, 'budget_renewal', {
      decision: 'renew',
      reason: unlimited ? `本轮预算续期第 ${renewal} 次（次数不限，受全局硬限约束）` : `本轮预算耗尽，自动续期第 ${renewal}/${limit} 次`,
      renewal,
      max_renewals: limit,
      added_calls: addCalls,
      added_tokens: addTokens,
      budget_before: before,
      budget_after: { maxCalls: quota.maxCalls, maxTokens: quota.maxTokens },
      lease_expires_at: state.leaseExpiresAt ?? null,
      ...detail,
    });
    return { renewal, maxRenewals: limit, addCalls, addTokens };
  }

  function quotaUsedRatio(quota) {
    if (!quota) return 0;
    const callRatio = quota.maxCalls > 0 ? quota.usedCalls / quota.maxCalls : quota.usedCalls > 0 ? 1 : 0;
    const tokenRatio = quota.maxTokens > 0 ? quota.usedTokens / quota.maxTokens : quota.usedTokens > 0 ? 1 : 0;
    return Math.max(callRatio, tokenRatio);
  }

  function leaseTtlMs() {
    const n = Number(config.taskLeaseTtlMs);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /** 新任务租约开始（新的一轮 / “继续”）；TTL 到期后需等下一轮重新获得租约。 */
  function startLease(state, now = Date.now()) {
    state.leaseStartedAt = now;
    const ttl = leaseTtlMs();
    state.leaseExpiresAt = ttl > 0 ? now + ttl : null;
  }

  /** 续期成功时延长 TTL（滚动窗口），次数仍只由 budgetRenewal.maxRenewals 控制。 */
  function extendLease(state, now = Date.now()) {
    if (!state.leaseExpiresAt) return;
    const ttl = leaseTtlMs();
    if (ttl > 0) state.leaseExpiresAt = now + ttl;
  }

  function leaseExpired(state, now = Date.now()) {
    return Boolean(state?.leaseExpiresAt) && now >= Number(state.leaseExpiresAt);
  }

  function periodResetAt(name, now = Date.now()) {
    const date = new Date(now);
    const next = name === 'month'
      ? new Date(date.getFullYear(), date.getMonth() + 1, 1, 0, 0, 0, 0)
      : new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 0, 0);
    return next.toISOString();
  }

  function hardLimitFields(state, scope, quota, estimatedTokens, resetAt = null, extra = {}) {
    const configKey = scope === 'daily' || scope === 'monthly'
      ? (scope === 'daily' ? 'dailyBudget' : 'monthlyBudget')
      : scope === 'session_tree'
        ? 'sessionBudget（会话树）'
        : scope === 'task_lease'
          ? 'taskLeaseTtlMs 或发送“继续”开启新的任务租约（日/月硬限不会重置）'
          : 'budget';
    return {
      scope,
      limit: { calls: Number(quota?.maxCalls) || 0, tokens: Number(quota?.maxTokens) || 0 },
      current: { calls: Number(quota?.usedCalls) || 0, tokens: Number(quota?.usedTokens) || 0 },
      resetAt,
      estimated: Number(estimatedTokens) || 0,
      canRequestIncrease: true,
      increaseHint: scope === 'task_lease'
        ? '发送“继续”开启新一轮，或核对本轮预算和租约设置。会话树与日月硬限不会重置。'
        : `核对 tools-access 配置中 ${configKey} 和已用额度；审批或发送“继续”不会重置此硬限。`,
      ...extra,
    };
  }

  function hardLimitForDecision(state, budgetDecision, estimatedTokens) {
    if (budgetDecision?.ledgerDenied) {
      const denied = budgetDecision.ledgerDenied;
      const scope = denied.scope === 'session_tree' ? 'session_tree' : denied.scope === 'monthly' ? 'monthly' : 'daily';
      return {
        scope,
        limit: { calls: denied.limit?.calls ?? 0, tokens: denied.limit?.tokens ?? 0 },
        current: { calls: denied.current?.calls ?? 0, tokens: denied.current?.tokens ?? 0 },
        resetAt: scope === 'daily' ? periodResetAt('day') : scope === 'monthly' ? periodResetAt('month') : null,
        estimated: Number(denied.estimated ?? estimatedTokens) || 0,
        canRequestIncrease: true,
        increaseHint: `持久化账本硬限（${scope}）：提高 tools-access 配置中 ${scope === 'daily' ? 'dailyBudget' : scope === 'monthly' ? 'monthlyBudget' : 'sessionBudget（会话树）'} 后重载；不会由“继续”重置。`,
        source: 'ledger',
      };
    }
    if (budgetDecision?.source === 'period') {
      const name = budgetDecision.period === 'month' ? 'month' : 'day';
      const quota = (name === 'month' ? periodBudgets?.month : periodBudgets?.day)?.quota ?? {};
      return hardLimitFields(state, name === 'month' ? 'monthly' : 'daily', quota, estimatedTokens, periodResetAt(name));
    }
    if (budgetDecision?.source === 'session') {
      return hardLimitFields(state, 'session_tree', state.sessionQuota ?? {}, estimatedTokens);
    }
    if (budgetDecision?.source === 'lease') {
      const resetAt = state?.leaseExpiresAt ? new Date(Number(state.leaseExpiresAt)).toISOString() : null;
      return hardLimitFields(state, 'task_lease', state?.quota ?? {}, estimatedTokens, resetAt, { source: 'lease' });
    }
    if (budgetDecision?.source === 'turn') {
      return hardLimitFields(state, 'task_lease', state?.quota ?? {}, estimatedTokens, null, {
        reason: 'renewals_exhausted',
        increaseHint: '提高 budget.maxCalls / maxTokens 或 budgetRenewal.maxRenewals 后重载，或发送“继续”开启新一轮任务租约；会话树与日/月硬限不会重置。',
      });
    }
    return null;
  }

  function ensureState(agent, options = {}) {
    if (!agent) return null;
    const key = stateKey(agent);
    let state = states.get(key);
    if (state && state.agent !== agent) {
      // 同一会话换了 Agent 实例：清理旧状态再用新的。
      cleanupState(state);
      state = undefined;
    }
    if (state) return state;

    const collected = collectUniverse(agent);
    // ⑩ 入口档必须真正生效：默认能力集取自 `config.entry`（cli/web/api/cron），
    // 而不是写死 simple_qa；否则四档入口在行为上完全等价。
    const initialEntry = config.entry ?? 'cli';
    const saved = takeReloadSnapshot(key);
    const defaultTags = normalizeTags(initialCapabilitySet(initialEntry));
    const defaultCapabilities = initialCapabilitySet(initialEntry);
    const initialTags = saved && saved.intentTags.length > 0 ? normalizeTags(saved.intentTags) : defaultTags;
    const initialCapabilities = saved && saved.capabilitySet.length > 0 ? normalizeTags(saved.capabilitySet) : defaultCapabilities;
    // 会话树：子 Agent 的 header.parentSession 指向父会话；sessionQuota 以树根共享，
    // 子 Agent 自己的 turn 配额仍独立（子限额），但消耗同时计入父树与全局日/月账。
    const header = agent?.session?.header ?? {};
    const rawParent = typeof header.parentSession === 'string' ? header.parentSession : null;
    const parentSessionId = rawParent && rawParent !== key ? rawParent : null;
    const parentState = parentSessionId ? states.get(parentSessionId) ?? null : null;
    const rootSessionId = parentState?.rootSessionId ?? (parentSessionId ?? key);
    const inheritedSessionQuota = parentState?.sessionQuota ?? treeSessionQuotas.get(rootSessionId) ?? null;
    const localSessionQuota = config.sessionBudget || saved?.sessionQuota
      ? { ...createQuota(config.sessionBudget ?? saved.sessionQuota), ...(saved?.sessionQuota ?? {}) }
      : null;
    const sessionQuota = inheritedSessionQuota ?? localSessionQuota;
    if (sessionQuota) treeSessionQuotas.set(rootSessionId, sessionQuota);
    const restoredEffective = saved ? effectiveForIntent(config, initialTags) : null;
    const initialContext = computeTurnContext({
      previousCapabilitySet: initialCapabilities,
      tags: normalizeTags([...initialTags, ...(restoredEffective?.capabilities ?? [])]),
      entry: initialEntry,
      registry,
      policyConfig: restoredEffective?.policy ?? config.policy,
      available: [...collected.universe],
      budget: restoredEffective?.budget ?? config.budget,
      approvalMode: restoredEffective?.approvalMode ?? config.approvalMode,
      scenario: restoredEffective?.scenario ?? null,
      messages: '',
    });
    state = {
      agent,
      sessionId: key,
      parentSessionId,
      rootSessionId,
      turn: saved?.turn ?? null,
      step: saved?.step ?? null,
      intentTags: initialTags,
      lastTurnTags: saved && saved.lastTurnTags.length > 0 ? normalizeTags(saved.lastTurnTags) : initialTags,
      entry: initialEntry,
      intentParsed: null,
      pendingSignals: {},
      signalStreaks: {},
      signalCountKey: null,
      capabilitySet: initialContext.capabilitySet,
      scenarioCapabilities: Array.isArray(restoredEffective?.capabilities) ? [...restoredEffective.capabilities] : [],
      capabilityGrant: { upgraded: false, added: [], reason: null },
      context: initialContext,
      visibleReasons: initialContext.visibleReasons,
      lastProposal: null,
      lastDeny: null,
      ruleStats: createRuleStats(),
      engine: saved ? 'restored' : 'default',
      scenario: restoredEffective?.scenario ?? null,
      approvalMode: initialContext.approvalMode,
      policyConfig: restoredEffective?.policy ?? config.policy,
      effectiveBudget: restoredEffective?.budget ?? config.budget,
      allowedTools: new Set(initialContext.allowedTools),
      offered: collected.offered,
      universe: collected.universe,
      quota: saved?.quota ? { ...createQuota(config.budget), ...saved.quota } : createQuota(config.budget),
      sessionQuota,
      budgetRenewals: saved && Number.isFinite(Number(saved.budgetRenewals)) ? Math.max(0, Math.floor(Number(saved.budgetRenewals))) : 0,
      leaseStartedAt: saved?.leaseStartedAt ?? null,
      leaseExpiresAt: saved?.leaseExpiresAt ?? null,
      modelSelection: saved?.modelSelection && typeof saved.modelSelection === 'object' ? { ...saved.modelSelection } : null,
      calibration: null,
      turnActual: saved?.turnActual ? { ...emptyTurnActual(), ...saved.turnActual } : emptyTurnActual(),
      lastTurnActual: null,
      turnText: '',
      pendingTexts: [],
      lastText: '',
      denyKey: null,
      restrictDispose: null,
      escape: { active: false, all: false, targets: [] },
      disposed: false,
      warningQueued: null,
      warnedTurns: new Set(),
      consumedCallIds: new Set(),
      reservations: new Map(),
      llmTurn: null,
      // ⑥ 跨轮标签历史：指代轮应继承"被指代的那一轮"，而不是紧邻的上一轮。
      // 只保留最近若干轮的标签，够用且不无限增长。
      recentTurnTags: saved && Array.isArray(saved.recentTurnTags) ? saved.recentTurnTags : [],
    };
    states.set(key, state);

    // D5：restrict 的 disposer 同时挂到 agent.ctx.effect 与插件自身 effect（后者统一清理）。
    try {
      agent.ctx?.effect?.(() => () => cleanupState(state), 'tools-access: restrict');
    } catch { /* agent.ctx 可能不支持 effect */ }

    applyRestriction(state, saved ? 'restored' : 'initial');
    if (!options.silent) {
      auditEvent(state, 'intent', {
        decision: saved ? 'restored' : 'initial',
        intent_engine: saved ? 'restored' : 'default',
      });
    }
    return state;
  }

  function auditEscape(state, escape) {
    if (!escape?.active) return;
    auditEvent(state, 'escape', {
      decision: 'allow',
      reason: '用户显式逃生口覆盖自动路由',
      escape: { all: escape.all, targets: [...escape.targets] },
    });
  }

  function stateForAgent(agent) {
    if (!agent) return null;
    return ensureState(agent, { silent: true });
  }

  function isSubagentAgent(agent) {
    return agent?.session?.header?.origin === 'subagent';
  }

  /**
   * fail-closed 解析：委托 `lib/intent-helpers.js`，这里只注入本实例的 `config.intentVersion`。
   * 抽出的原因：该函数只依赖参数与 config，不碰会话状态，可独立测试。
   */
  function safeParseIntent(text) {
    return safeParseIntentCore(text, config.intentVersion, config.personalRules);
  }

  function setLastDeny(state, payload) {
    if (!state) return;
    state.lastDeny = {
      tool: payload?.tool ?? null,
      reason: payload?.reason ?? null,
      code: payload?.code ?? null,
      decision: payload?.decision ?? 'deny',
      turn: state.turn ?? null,
      ts: new Date().toISOString(),
    };
  }

  /**
   * ⑥ 为指代轮挑选要继承的标签（实现见 `lib/intent-helpers.js` 的 `pickReferentTags`）。
   * 这里只做 state → 参数的适配。
   */
  function pickReferentTags(state) {
    return pickReferentTagsCore(state.intentTags, state.recentTurnTags);
  }

  /** 记录本轮标签到历史（实现见 `lib/intent-helpers.js` 的 `pushTurnTags`）。 */
  function rememberTurnTags(state, tags) {
    if (!state) return;
    state.recentTurnTags = pushTurnTags(state.recentTurnTags, tags);
  }

  /** 根据同步规则结果刷新状态（inserted 中调用，不能 await）。 */
  function refreshFromRules(state, text, extraTags = null, parsed = null, engineOverride = null) {
    let tags;
    let parsedFailed = false;
    if (extraTags != null) tags = extraTags;
    else {
      const parsed = safeParseIntent(text);
      tags = parsed.failed ? state.intentTags : parsed.tags;
      parsedFailed = parsed.failed;
    }
    state.intentTags = normalizeTags(tags);
    // ⑥ 记录本轮标签，供后续指代轮挑选继承目标（同轮只保留一条）。
    rememberTurnTags(state, state.intentTags);
    state.engine = engineOverride ?? (parsedFailed ? 'fail-closed' : 'rule');
    if (parsed) {
      state.intentParsed = {
        ...parsed,
        engine: state.engine,
        tags: [...state.intentTags],
        confidence: state.engine === 'llm' ? 'medium' : parsed.confidence,
      };
    } else if (state.engine === 'follow_up' && state.intentParsed) {
      state.intentParsed = { ...state.intentParsed, engine: 'follow_up', tags: [...state.intentTags] };
    }
    const escape = escapeHatch(state.turnText || text);
    state.escape = escape;
    state.lastText = text;
    recomputeAllowedAndRestrict(state, 'inbox');
    auditEscape(state, escape);
  }

  // ---------- 事件接线 ----------

  // agent/created：为新 Agent 建立初始状态与默认限制。
  ctx.on('agent/created', ({ agent }) => {
    const existing = states.get(stateKey(agent));
    if (existing && existing.agent === agent) return undefined;
    if (existing) cleanupState(existing);
    ensureState(agent, { silent: true });
    return undefined;
  }, { global: true });

  // agent/disposed：释放该 Agent 的 restrict 与状态。
  ctx.on('agent/disposed', ({ agent }) => {
    const key = stateKey(agent);
    const state = states.get(key);
    if (state) cleanupState(state, { persist: false });
    forgetReloadSnapshot(key);
  }, { global: true });

  // session/disposed：会话被删除/关闭后同步清理看板状态，避免已删除会话的残留条目。
  ctx.on('session/disposed', (session) => {
    const key = session && session.id != null ? String(session.id) : '';
    if (!key) return;
    const state = states.get(key);
    if (state) cleanupState(state, { persist: false });
    forgetReloadSnapshot(key);
  }, { global: true });

  // agent/status：记录 running/idle 以便 inserted 判断是否为同一轮中的补充消息。
  ctx.on('agent/status', ({ agent, status }) => {
    const state = states.get(stateKey(agent));
    if (state) state.running = status === 'running';
  }, { global: true });

  // agent/inbox/inserted（emit）：只做同步规则预判并立即更新 restrict，
  // 让当前步的 ToolStep 捕获已看到调整后的工具表。
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    if (!agent || !isIntentMessage(agent, message)) return;
    const state = stateForAgent(agent);
    if (!state) return;
    const text = messageText(message);
    if (!text.trim()) return;

    state.pendingTexts.push(text);
    const combined = state.pendingTexts.join('\n');
    const running = agent.status === 'running' || state.running === true;
    let tags;
    let parsed = null;
    let engine = 'rule';
    if (isContextFollowUp(text) && state.intentTags.length > 0) {
      const current = safeParseIntent(text);
      if (current.failed) {
        tags = state.intentTags;
        engine = 'fail-closed';
        parsed = { ...current, tags: [...tags], engine };
      } else {
        parsed = current;
        engine = 'follow_up';
        // ⑥ 继承"被指代的那一轮"，而不是紧邻的上一轮；本轮显式否定/未满足条件与新增明确标签仍生效（①/②）。
        const referent = pickReferentTags(state);
        const excluded = new Set([
          ...(current.negated ?? []),
          ...(current.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
        ]);
        const explicit = current.tags.filter((t) => t !== 'simple_qa' && t !== 'general_task');
        tags = normalizeTags([
          ...referent.filter((tag) => !excluded.has(tag)),
          ...explicit,
        ]);
      }
    } else {
      const current = safeParseIntent(combined);
      if (current.failed) {
        // fail-closed：解析失败保留当前意图，不扩权。
        tags = state.intentTags;
        engine = 'fail-closed';
        parsed = { ...current, tags: [...tags], engine };
      } else {
        parsed = current;
        tags = current.tags;
        if (running && state.intentTags.length > 0) {
          // 同一轮补充/纠偏：保留既有能力，但显式否定或条件未满足的标签必须移除（①）。
          const excluded = new Set([
            ...(current.negated ?? []),
            ...(current.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
          ]);
          tags = normalizeTags([
            ...state.intentTags.filter((tag) => !excluded.has(tag)),
            ...current.tags,
          ]);
        }
      }
    }
    // ⑨ 连续信号累积：同一轮只计数一次；inserted 与 pre-step 共用计数键。
    const signalKey = `pending:${state.turn}`;
    const shouldCount = !running && state.signalCountKey !== signalKey;
    const gated = applyUpgradeSignals(tags, combined, {
      threshold: config.upgradeSignals.threshold,
      tags: config.upgradeSignals.tags,
      alreadyGranted: state.capabilitySet,
      streak: state.signalStreaks,
      count: shouldCount,
    });
    state.signalStreaks = gated.streak;
    state.pendingSignals = gated.pending;
    if (shouldCount) state.signalCountKey = signalKey;
    tags = gated.tags;

    if (parsed) {
      // 保留解析元数据供审计使用；最终生效标签以信号门结果为准。
      parsed = { ...parsed, engine, tags: [...normalizeTags(tags)], confidence: parsed.confidence };
    } else if (engine === 'follow_up' && state.intentParsed) {
      parsed = { ...state.intentParsed, engine: 'follow_up', tags: [...normalizeTags(tags)] };
    }
    // 轮次文本在 pre-step 之前先拼到临时文本上，确保逃生口能被同步识别。
    if (running) state.turnText = state.turnText ? `${state.turnText}\n${text}` : text;
    else state.turnText = combined;
    refreshFromRules(state, text, tags, parsed, engine);
  });

  // agent/pre-step（waterfall）：权威意图解析（含 LLM 兜底）+ 配额检查 + 最终 restrict。
  ctx.on('agent/pre-step', async (payload, next) => {
    const { agent, messages, signal, turn, step, modelSelection } = payload ?? {};
    if (!agent) return next();
    const state = stateForAgent(agent);
    if (!state) return next();
    if (modelSelection && typeof modelSelection === 'object') state.modelSelection = { ...modelSelection };
    // 在续期判断和意图分类扣费之前完成重建，避免第一轮重复计入分类费用。
    if (periodBudgets) await ensurePeriodBudgetsReady();

    const previousTurn = state.turn;
    const isNewTurn = previousTurn === null || turn !== previousTurn;
    const previousTags = state.lastTurnTags.length > 0 ? state.lastTurnTags : state.intentTags;
    let pending = state.pendingTexts.slice();
    state.pendingTexts = [];

    let payloadText = '';
    let intentReadFailed = false;
    try {
      payloadText = intentMessagesText(agent, messages);
    } catch {
      // 读取/解析意图输入失败：fail-closed，保留当前能力集与预算。
      intentReadFailed = true;
    }
    let text = pending.join('\n').trim();
    if (!text) text = payloadText.trim();

    if (isNewTurn) {
      state.turn = turn;
      state.step = step;
      resetQuota(state.quota);
      state.budgetRenewals = 0;
      state.consumedCallIds.clear();
      state.turnText = '';
      startLease(state);
      state.turnActual = emptyTurnActual();
    } else {
      state.step = step;
    }

    let tags = state.intentTags;
    let engine = 'rule';
    let matchedTags = [];
    let parsedForState = null;
    let intentFailed = intentReadFailed && !text;
    if (intentFailed) engine = 'fail-closed';
    if (text) {
      if (isNewTurn) {
        state.turnText = text;
      } else if (pending.length === 0) {
        // 运行中消息已在 inserted 同步拼入 turnText；只有缺失 inserted 通知（payload 兜底）时才补拼。
        state.turnText = state.turnText ? `${state.turnText}\n${text}` : text;
      }
      state.lastText = text;
      const followUp = isContextFollowUp(text) && previousTags.length > 0;
      {
        const parsed = safeParseIntent(text);
        if (parsed.failed) {
          // fail-closed：解析失败时保留当前能力集与意图，不扩权。
          tags = state.intentTags;
          engine = 'fail-closed';
          intentFailed = true;
        } else if (followUp) {
          parsedForState = parsed;
          engine = 'follow_up';
          matchedTags = parsed.matched;
          // ⑥ 继承"被指代的那一轮"，而不是紧邻的上一轮。
          const referent = pickReferentTags(state);
          const excluded = new Set([
            ...(parsed.negated ?? []),
            ...(parsed.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
          ]);
          const explicit = parsed.tags.filter((t) => t !== 'simple_qa' && t !== 'general_task');
          tags = normalizeTags([
            ...referent.filter((tag) => !excluded.has(tag)),
            ...explicit,
          ]);
        } else {
          parsedForState = parsed;
          tags = parsed.tags;
          matchedTags = parsed.matched;
          if (!isNewTurn && state.intentTags.length > 0) {
            // 同一轮中的补充/纠偏消息：并入已有意图，但显式否定/未满足条件必须移除（①/②）。
            const excluded = new Set([
              ...(parsed.negated ?? []),
              ...(parsed.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
            ]);
            tags = normalizeTags([
              ...state.intentTags.filter((tag) => !excluded.has(tag)),
              ...tags,
            ]);
          }
          engine = 'rule';
        }
      }
    } else if (isNewTurn && payloadText.trim()) {
      state.turnText = payloadText.trim();
      const followUp = isContextFollowUp(payloadText) && previousTags.length > 0;
      {
        const parsed = safeParseIntent(payloadText);
        if (parsed.failed) {
          tags = state.intentTags;
          engine = 'fail-closed';
          intentFailed = true;
        } else if (followUp) {
          parsedForState = parsed;
          engine = 'follow_up';
          matchedTags = parsed.matched;
          // ⑥ 继承"被指代的那一轮"，而不是紧邻的上一轮。
          const referent = pickReferentTags(state);
          const excluded = new Set([
            ...(parsed.negated ?? []),
            ...(parsed.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
          ]);
          const explicit = parsed.tags.filter((t) => t !== 'simple_qa' && t !== 'general_task');
          tags = normalizeTags([
            ...referent.filter((tag) => !excluded.has(tag)),
            ...explicit,
          ]);
        } else {
          parsedForState = parsed;
          tags = parsed.tags;
          matchedTags = parsed.matched;
          engine = 'rule';
        }
      }
    }
    // 连续信号累积键：inserted 与 pre-step 使用同一键，避免同一轮重复计数。
    const signalKey = pending.length > 0 ? `pending:${previousTurn}` : `turn:${turn}`;
    if (intentFailed) {
      auditEvent(state, 'intent', {
        decision: 'fail-closed',
        reason: '意图解析失败，保留当前能力集与预算，不扩展能力',
      });
    }

    // 逃生口
    const escape = escapeHatch(state.turnText);
    state.escape = escape;

    // LLM 兜底：仅规则结果仍是泛化标签、文本较长时尝试；调用计入预算。
    const llm = getService('llm');
    const genericOnly = tags.length > 0 && tags.every((t) => t === 'simple_qa' || t === 'general_task');
    const textForClassify = state.turnText || text;
    const provider = modelSelection?.provider;
    const model = modelSelection?.model;
    let llmWarning = null;
    if (
      config.llmFallback &&
      state.llmTurn !== state.turn &&
      !escape.active &&
      genericOnly &&
      textForClassify.trim().length >= config.llmMinLength &&
      llm && typeof llm.stream === 'function' &&
      provider && model &&
      !isHardExceeded(state.quota) &&
      (!state.sessionQuota || !isHardExceeded(state.sessionQuota))
    ) {
      state.llmTurn = state.turn;
      const result = await classifyIntentWithLlm(textForClassify, {
        llm,
        provider,
        model,
        maxTokens: config.llmMaxTokens,
        timeoutMs: config.llmTimeoutMs,
        signal,
        sessionId: state.sessionId,
        userText: textForClassify,
      });
      let llmBudgetDenied = false;
      if (result.usageTokens > 0) {
        const turnDecision = recordUsage(state.quota, step, result.usageTokens);
        const sessionDecision = state.sessionQuota
          ? recordUsage(state.sessionQuota, step, result.usageTokens)
          : null;
        recordPeriodUsage(periodBudgets, config, result.usageTokens);
        const deniedDecision = turnDecision.kind === 'deny'
          ? turnDecision
          : sessionDecision?.kind === 'deny'
            ? { ...sessionDecision, reason: `[会话预算] ${sessionDecision.reason}` }
            : null;
        if (deniedDecision) {
          llmBudgetDenied = true;
          auditEvent(state, 'budget', {
            decision: 'deny',
            reason: deniedDecision.reason,
            event_detail: 'llm_fallback_usage',
            usage_tokens: result.usageTokens,
          });
        } else if (turnDecision.kind === 'injectWarn' || sessionDecision?.kind === 'injectWarn') {
          const budgetDecision = turnDecision.kind === 'injectWarn' ? turnDecision : sessionDecision;
          llmWarning = `[tools-access] 本轮预算接近上限（含意图解析消耗）：剩余调用 ${budgetDecision.budget_remaining.calls} 次，剩余 token 估算 ${budgetDecision.budget_remaining.tokens}。请精简工具调用。`;
        }
      }
      if (result.error) {
        auditEvent(state, 'llm', { decision: 'error', reason: result.error, engine: 'llm_fallback' });
      }
      if (!llmBudgetDenied && result.usageTokens > 0 && !result.tags.some((tag) => !HIGH_RISK_TAGS.includes(tag))) {
        auditEvent(state, 'llm', { decision: 'usage', engine: 'llm_fallback', usage_tokens: result.usageTokens });
      }
      if (!llmBudgetDenied && result.tags.length > 0) {
        // LLM 标签置信度为 medium：高风险能力要求 high，只接受非高风险标签（④）。
        const acceptedLlmTags = result.tags.filter((tag) => !HIGH_RISK_TAGS.includes(tag));
        if (acceptedLlmTags.length > 0) {
          tags = normalizeTags([...tags, ...acceptedLlmTags]);
          engine = 'llm';
          auditEvent(state, 'llm', {
            decision: 'classified',
            engine: 'llm',
            llm_tags: acceptedLlmTags,
            confidence: 'medium',
            usage_tokens: result.usageTokens,
          });
        }
      }
    }

    // ⑨ 连续信号累积：同一轮只计数一次；显式高风险请求立即放行；未达阈值保持当前能力集。
    const shouldCountSignals = isNewTurn && state.signalCountKey !== signalKey;
    const gated = applyUpgradeSignals(tags, state.turnText || text, {
      threshold: config.upgradeSignals.threshold,
      tags: config.upgradeSignals.tags,
      alreadyGranted: state.capabilitySet,
      streak: state.signalStreaks,
      count: shouldCountSignals,
    });
    state.signalStreaks = gated.streak;
    state.pendingSignals = gated.pending;
    if (shouldCountSignals) state.signalCountKey = signalKey;
    tags = gated.tags;

    state.intentTags = normalizeTags(tags);
    state.lastTurnTags = state.intentTags;
    // ⑥ 记录本轮标签，供后续指代轮挑选继承目标。
    rememberTurnTags(state, state.intentTags);
    state.engine = engine;
    if (parsedForState) {
      state.intentParsed = {
        ...parsedForState,
        engine,
        tags: [...state.intentTags],
        confidence: engine === 'llm' ? 'medium' : parsedForState.confidence,
      };
    } else if (engine === 'follow_up' || engine === 'fail-closed') {
      state.intentParsed = {
        ...(state.intentParsed ?? {
          version: config.intentVersion ?? INTENT_VERSION,
          matched: [],
          details: [],
          negated: [],
          conditions: [],
          confidence: 'high',
          failed: false,
          fallback: false,
        }),
        engine,
        tags: [...state.intentTags],
      };
    }
    const effective = effectiveForIntent(config, state.intentTags);
    state.scenario = effective.scenario;
    state.scenarioCapabilities = Array.isArray(effective.capabilities) ? effective.capabilities : [];
    state.approvalMode = effective.approvalMode;
    state.policyConfig = effective.policy;
    state.effectiveBudget = effective.budget;
    state.calibration = null;
    // P3：有足够历史实际用量时，按模型×思考强度×任务类型的 p90 放大本轮初始租约；
    // 冷启动或样本不足沿用配置保守底档，校准永不缩小底档，也不越过会话/日/月硬限。
    // 同轮后续 step 也要保留校准后的 effectiveBudget（续期金额取自它）；否则 step 2
    // 会退回未校准底档，续期按底档而不是 p90 校准额度追加。
    if (ledger && config.budgetCalibration?.enabled) {
      try {
        const samples = ledger.listUsageSamples(500);
        const calibrated = calibrateTurnBudget(effective.budget, samples, {
          modelSelection: state.modelSelection,
          taskType: primaryTaskType(state.intentTags),
          options: config.budgetCalibration,
        });
        state.calibration = calibrated.calibration ?? null;
        if (state.calibration?.applied) {
          state.effectiveBudget = calibrated;
          if (isNewTurn) {
            auditEvent(state, 'budget_calibration', {
              decision: 'applied',
              reason: `历史实际用量 p90 校准（${state.calibration.samples} 个样本，第 ${Math.min(100, Math.round((state.calibration.samples / state.calibration.minSamples) * 100))}% 门槛达标）`,
              calibration: state.calibration,
              budget: { maxCalls: calibrated.maxCalls, maxTokens: calibrated.maxTokens },
            });
          }
        }
      } catch (error) {
        try { logger.warn?.('[tools-access] 预算校准失败，使用配置底档：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
      }
    }
    if (isNewTurn) {
      setQuotaBudget(state.quota, state.effectiveBudget);
      if (state.sessionQuota && effective.sessionBudget) setQuotaBudget(state.sessionQuota, effective.sessionBudget);
      recordRuleStats(state.ruleStats, {
        engine,
        matched: matchedTags,
        userOverride: escape.active,
      });
    }
    // 本轮还有后续步骤但额度已经用尽：先续期、恢复可见工具，再算工具面；
    // 这样不会因剩余预算为 0 让 computeTurnContext 把工具全部隐藏，长任务被迫停下。
    if (turnBudgetDepleted(state)) {
      renewTurnBudget(state, { event_detail: 'pre_step_checkpoint' });
    }
    recomputeAllowedAndRestrict(state, 'pre-step');

    const ruleHealth = summarizeRuleHealth(state.ruleStats, config.ruleHealth);
    if (isNewTurn || ruleHealth.warnings.length > 0) {
      auditEvent(state, 'rule_health', {
        decision: 'report',
        reason: ruleHealth.warnings.join('; ') || 'ok',
        rule_stats: ruleHealth,
      });
      for (const warning of ruleHealth.warnings) {
        try { logger.warn?.('[tools-access] 规则健康度告警：' + warning); } catch { /* 忽略日志异常 */ }
      }
    }

    auditEvent(state, 'intent', {
      decision: 'route',
      reason: `engine=${engine}`,
      engine,
      intent_version: state.intentParsed?.version ?? INTENT_VERSION,
      confidence: state.intentParsed?.confidence ?? 'high',
      negated_tags: [...(state.intentParsed?.negated ?? [])],
      conditional_tags: (state.intentParsed?.conditions ?? []).map((condition) => condition.tag),
      pending_signals: { ...(state.pendingSignals ?? {}) },
      ...(escape.active ? { escape: { all: escape.all, targets: [...escape.targets] } } : {}),
    });
    auditEscape(state, escape);

    // 配额检查点
    const budget = checkpoint(state.quota);
    if (budget.kind === 'deny') {
      auditEvent(state, 'budget', {
        decision: 'reject',
        reason: budget.reason,
        event_detail: 'pre_step_checkpoint',
      });
      return { kind: 'reject' };
    }

    let warning = null;
    if (budget.kind === 'injectWarn') {
      warning = `[tools-access] 本轮预算接近上限：剩余调用 ${budget.budget_remaining.calls} 次，剩余 token 估算 ${budget.budget_remaining.tokens}。请精简工具调用。`;
      auditEvent(state, 'budget', {
        decision: 'injectWarn',
        reason: budget.reason,
        event_detail: 'pre_step_checkpoint',
      });
    } else if (llmWarning) {
      warning = llmWarning;
      auditEvent(state, 'budget', {
        decision: 'injectWarn',
        reason: '意图解析消耗触发告警线',
        event_detail: 'llm_fallback_usage',
      });
    }
    // 软限：达到 warnRatio（默认 80%）时先预警并自动续租，不等额度耗尽。
    if (quotaUsedRatio(state.quota) >= state.quota.warnRatio) {
      const softRenewal = renewTurnBudget(state, { event_detail: 'pre_step_soft_limit' });
      if (softRenewal) {
        warning = `[tools-access] 本轮预算已到告警线，自动续期第 ${softRenewal.renewal}${softRenewal.maxRenewals == null ? '' : '/' + softRenewal.maxRenewals} 次：当前上限 ${state.quota.maxCalls} 次 / ${state.quota.maxTokens} token。`;
        recomputeAllowedAndRestrict(state, 'budget-renewal');
      }
    }

    const decision = await next();
    if (warning && decision && decision.kind === 'enter' && Array.isArray(decision.messages)) {
      const notice = makeNotice(warning, '预算警告');
      return { ...decision, messages: [...decision.messages, notice] };
    }
    return decision;
  });

  // tools/pre-execute（waterfall）：授权、审批、预算。
  ctx.on('tools/pre-execute', async (exec, next) => {
    const toolName = exec?.name;
    if (typeof toolName !== 'string' || !toolName) return next();

    const agent = exec.agent;
    const state = agent ? stateForAgent(agent) : null;
    const meta = registry.metadataFor(toolName);

    if (!state) {
      const reason = `工具 ${toolName} 无法建立会话状态，默认拒绝`;
      auditEvent(null, 'tool_call', {
        decision: 'deny',
        reason,
        deny_reason: reason,
        tool: toolName,
        call_id: exec.callId,
        estimated_tokens: meta.estimatedTokens,
      });
      return { kind: 'deny', reason, info: { name: 'ToolAccessError', code: 'TOOL_NOT_ALLOWED' } };
    }
    if (!state.allowedTools.has(toolName)) {
        // 拒绝原因优先使用 visibleReasons 里的具体判定（预算/意图/未登记/显式禁用）。
        // 旧实现把泛化的「未在本轮允许列表中」作为返回给模型的 reason，导致预算耗尽
        // 被误读成意图路由问题，排查方向被带偏（2026-12-24 修复）。
        const visibleReason = state.visibleReasons?.[toolName]?.reason;
        const reason = visibleReason
          ?? `工具 ${toolName} 未在本轮允许列表中（意图：${state.intentTags.join(', ')}）`;
        const budgetBlocked = state.visibleReasons?.[toolName]?.rule === 'budget-not-allowed';
        const scope = /会话预算/.test(visibleReason ?? '') ? 'session_tree' : 'task_lease';
        const hardFields = budgetBlocked
          ? hardLimitFields(state, scope, scope === 'session_tree' ? state.sessionQuota ?? {} : state.quota ?? {}, meta.estimatedTokens)
          : null;
        const denyCode = budgetBlocked ? 'BUDGET_HARD_LIMIT' : 'TOOL_NOT_ALLOWED';
        setLastDeny(state, { tool: toolName, reason, code: denyCode });
        if (hardFields) {
          auditEvent(state, 'budget_hard_limit', {
            decision: 'deny',
            reason,
            tool: toolName,
            call_id: exec.callId,
            ...hardFields,
          });
        }
        auditEvent(state, 'tool_call', {
          decision: 'deny',
          reason,
          deny_reason: reason,
          visible_reason: visibleReason,
          deny_code: denyCode,
          ...(hardFields ? { budget_limit: hardFields } : {}),
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
        });
        return { kind: 'deny', reason, info: { name: 'ToolAccessError', code: denyCode, ...(hardFields ?? {}) } };
    }

    // ⑧ 参数级校验（独立安全项）：危险参数在审批与预算之前默认拒绝，且不记录参数值原文。
    const rawToolArgs = exec?.args ?? exec?.arguments ?? exec?.input ?? exec?.params ?? exec?.parameters ?? null;
    const paramCheck = checkToolParameters(toolName, rawToolArgs, config.parameterGuard);
    if (!paramCheck.ok) {
      const reason = paramCheck.reason;
      setLastDeny(state, { tool: toolName, reason, code: paramCheck.code });
      auditEvent(state, 'tool_call', {
        decision: 'deny',
        reason,
        deny_reason: reason,
        tool: toolName,
        call_id: exec.callId,
        estimated_tokens: meta.estimatedTokens,
        param_guard: { rule: paramCheck.rule, field: paramCheck.field },
      });
      return { kind: 'deny', reason, info: { name: 'ToolAccessError', code: paramCheck.code } };
    }

    // 审批型调用也要先完成预算/账本计量：DSH 管线在 pre-execute 返回 ask 后，
    // 用户批准不会再进入 pre-execute，而是直接跑 guard + 工具。
    // 若此处提前 return ask，批准后的调用就会完全绕过预算和 SQLite 账本。
    let approvalAsk = null;
    if (meta.requiresApproval || (meta.risk === 'high' && !meta.proposalExempt)) {
      const approvalMode = state?.approvalMode ?? config.approvalMode;
      const proposal = createProposal({
        tool: toolName,
        reason: '高风险工具请求执行',
        estimatedCost: meta.estimatedTokens,
        requestedCapability: Array.isArray(meta.requiresIntent) ? meta.requiresIntent[0] ?? null : null,
        meta,
        callId: exec.callId,
      });
      if (state) {
        state.lastProposal = proposal;
        if (state.context) state.context = { ...state.context, proposal };
      }
      // 逃生口是用户的显式权利；默认放行的受信任来源已经过策略判断，不应再因缺少
      // “多 Agent / 自动化”等意图标签而在审批后被二次拦截；其他放行仍受能力约束。
      const escapeGrant = state?.visibleReasons?.[toolName]?.rule === 'escape';
      const baselineGrant = state?.visibleReasons?.[toolName]?.rule === 'baseline-allow';
      const capabilitySet = state
        ? [...state.capabilitySet, ...(escapeGrant || baselineGrant ? (meta.requiresIntent ?? []) : [])]
        : ['simple_qa'];
      const evaluation = evaluateProposal(proposal, {
        config,
        approvalMode,
        capabilitySet,
        quota: state?.quota ?? null,
        budget: state?.effectiveBudget ?? config.budget,
      });
      auditEvent(state, 'proposal', {
        decision: evaluation.action,
        reason: evaluation.reason,
        rule: evaluation.rule,
        tool: toolName,
        call_id: exec.callId,
        proposal,
      });
      if (evaluation.action === 'deny') {
        const capabilityDenied = evaluation.rule === 'proposal-capability-denied';
        const code = capabilityDenied ? 'TOOL_NOT_ALLOWED' : 'APPROVAL_DISABLED';
        const reason = capabilityDenied
          ? evaluation.reason
          : `工具 ${toolName} 需要用户审批，但当前审批已禁用，已拒绝执行`;
        setLastDeny(state, { tool: toolName, reason, code });
        auditEvent(state, 'tool_call', {
          decision: 'deny',
          reason,
          deny_reason: reason,
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
          rule: evaluation.rule,
          deny_code: code,
          requires_approval: true,
          proposal,
        });
        return { kind: 'deny', reason, info: { name: 'ToolAccessError', code } };
      }
      if (evaluation.action === 'ask') {
        const reason = `工具 ${toolName} 属于高风险工具，需要用户批准后执行`;
        approvalAsk = {
          reason,
          displayReason: { en: `Tool ${toolName} requires approval.`, 'zh-CN': `工具 ${toolName} 属于高风险工具，需要用户批准。` },
          proposal,
        };
      }
      // allow（低风险自动批）继续走增强后端/预算/guard 校验。
    }

    // Phase 11：可选增强后端只能在本地放行后进一步收紧（deny/ask），失败静默回退。
    if (!approvalAsk && config.enhancedBackend?.enabled) {
      try {
        const backendDecision = await consultEnhancedBackend(getService(config.enhancedBackend.service), {
          agent,
          tool: toolName,
          intentTags: state ? [...state.intentTags] : ['simple_qa'],
          allowed: state ? state.allowedTools.has(toolName) : true,
          meta: {
            cost: meta.cost,
            risk: meta.risk,
            requiresApproval: meta.requiresApproval,
            group: meta.group,
          },
        });
        if (backendDecision) {
          const reason = backendDecision.reason;
          if (backendDecision.action === 'deny') {
            auditEvent(state, 'tool_call', {
              decision: 'deny',
              reason,
              tool: toolName,
              call_id: exec.callId,
              backend: config.enhancedBackend.service,
            });
            return { kind: 'deny', reason, info: { name: 'ToolAccessError', code: 'BACKEND_DENY' } };
          }
          const approvalMode = state?.approvalMode ?? config.approvalMode;
          if (approvalMode === 'deny') {
            const denyReason = '增强后端要求审批，但当前审批已禁用，已拒绝执行';
            auditEvent(state, 'tool_call', {
              decision: 'deny',
              reason: denyReason,
              tool: toolName,
              call_id: exec.callId,
              requires_approval: true,
              backend: config.enhancedBackend.service,
            });
            return { kind: 'deny', reason: denyReason, info: { name: 'ToolAccessError', code: 'APPROVAL_DISABLED' } };
          }
          approvalAsk = {
            reason,
            displayReason: { en: reason, 'zh-CN': reason },
            backend: config.enhancedBackend.service,
          };
        }
      } catch {
        /* 增强后端不可用时静默回退本地策略 */
      }
    }

    if (state) {
      const estimatedTokens = Math.max(0, Math.floor(Number(meta.estimatedTokens) || 0));
      // 周期预算（日 / 月）：先只检查不扣减，等本轮/会话额度也通过后再一起扣减，
      // 避免后续拒绝时把周期用量错误计入。
      await ensurePeriodBudgetsReady();
      const sessionBefore = state.sessionQuota
        ? { usedCalls: state.sessionQuota.usedCalls, usedTokens: state.sessionQuota.usedTokens, warned: state.sessionQuota.warned }
        : null;
      let budgetDecision = null;
      let ledgerReserved = false;
      let ledgerDenied = null;
      if (leaseExpired(state)) {
        budgetDecision = {
          kind: 'deny',
          source: 'lease',
          reason: `[任务租约] 本轮任务租约已于 ${new Date(Number(state.leaseExpiresAt)).toLocaleString('zh-CN', { hour12: false })} 到期；发送“继续”开启新租约，日/月硬限不会重置。`,
        };
      }
      if (!budgetDecision && ledger && typeof exec.callId === 'string' && exec.callId) {
        try {
          const ledgerResult = ledger.reserve({
            callId: exec.callId,
            sessionId: state.sessionId,
            parentSessionId: state.parentSessionId ?? null,
            rootSessionId: state.rootSessionId,
            tool: toolName,
            estimatedTokens,
            limits: {
              daily: config.dailyBudget,
              monthly: config.monthlyBudget,
              sessionTree: config.sessionBudget,
            },
          });
          if (ledgerResult.ok) ledgerReserved = true;
          else ledgerDenied = ledgerResult.denied ?? null;
        } catch (error) {
          try { logger.warn?.('[tools-access] 账本预约失败（本次不记账继续）：' + (error?.message ?? String(error))); } catch { /* 忽略日志异常 */ }
        }
      }
      if (ledgerDenied) {
        const label = ledgerDenied.scope === 'daily' ? '日预算' : ledgerDenied.scope === 'monthly' ? '月预算' : '会话树预算';
        budgetDecision = {
          kind: 'deny',
          reason: `[账本 ${label}] 持久化用量已超硬限（${ledgerDenied.current.calls}/${ledgerDenied.limit.calls} 次，${ledgerDenied.current.tokens}/${ledgerDenied.limit.tokens} token）`,
          ledgerDenied,
        };
      }
      const periodDecision = budgetDecision ? null : checkPeriodBudgets(periodBudgets, config, estimatedTokens);
      if (periodDecision) {
        budgetDecision = { kind: 'deny', reason: periodDecision.reason, source: 'period', period: periodDecision.name };
      }
      if (!budgetDecision && state.sessionQuota) {
        const sessionDecision = consume(state.sessionQuota, exec, meta.estimatedTokens);
        if (sessionDecision.kind === 'deny') {
          budgetDecision = { ...sessionDecision, reason: `[会话预算] ${sessionDecision.reason}`, source: 'session' };
        }
      }
      if (!budgetDecision) {
        // 同一步里模型可能一次发出多个工具调用，没有新的 pre-step 机会续期；
        // 这里在真正扣减前检查，超出本轮额度就自动续期（只影响轮预算，不越过会话/周期预算）。
        let renewed = null;
        let renewGuard = 0;
        while (
          renewGuard < 64
          && (state.quota.usedCalls + 1 > state.quota.maxCalls
            || state.quota.usedTokens + estimatedTokens > state.quota.maxTokens)
        ) {
          const beforeCalls = state.quota.maxCalls;
          const beforeTokens = state.quota.maxTokens;
          const nextRenewal = renewTurnBudget(state, {
            event_detail: 'pre_execute',
            tool: toolName,
            call_id: exec.callId,
          });
          if (!nextRenewal) break;
          renewed = nextRenewal;
          renewGuard += 1;
          if (state.quota.maxCalls === beforeCalls && state.quota.maxTokens === beforeTokens) break;
        }
        if (renewed) {
          // 续期后恢复可能被预算隐藏的可见工具集合。
          recomputeAllowedAndRestrict(state, 'budget-renewal');
        }
        const turnDecision = consume(state.quota, exec, meta.estimatedTokens);
        if (turnDecision.kind === 'deny' && sessionBefore && state.sessionQuota) {
          state.sessionQuota.usedCalls = sessionBefore.usedCalls;
          state.sessionQuota.usedTokens = sessionBefore.usedTokens;
          state.sessionQuota.warned = sessionBefore.warned;
        }
        budgetDecision = turnDecision.kind === 'deny'
          ? { ...turnDecision, source: 'turn' }
          : turnDecision;
      }
      const hardBudgetDeny = budgetDecision.kind === 'deny' && (
        budgetDecision.source === 'session'
        || budgetDecision.source === 'period'
        || budgetDecision.source === 'lease'
        || Boolean(budgetDecision.ledgerDenied)
      );
      const turnBudgetDeny = budgetDecision.kind === 'deny' && budgetDecision.source === 'turn';
      const structuredHardDeny = hardBudgetDeny || turnBudgetDeny;
      const approvalMode = state?.approvalMode ?? config.approvalMode;
      // onBudgetExceeded=ask 只允许对“轮预算不足”转审批；会话树/日/月/租约 TTL/账本硬限
      // 是跨会话真刹车，不能被审批绕过。否则 ask 批准后也没有账本预留，会少记一次调用。
      const budgetAskAllowed = budgetDecision.kind === 'deny'
        && !hardBudgetDeny
        && config.onBudgetExceeded === 'ask'
        && approvalMode !== 'deny';
      if (ledgerReserved && budgetDecision.kind === 'deny' && !budgetAskAllowed) {
        // 内存里的轮/会话/周期检查硬拒绝时，把已经预约的账本预留释放掉。
        try { ledger.rollback(exec.callId, { now: Date.now() }); } catch { /* 账本异常不阻断拒绝 */ }
        ledgerReserved = false;
      }
      if (budgetDecision.kind === 'deny') {
        const hardFields = structuredHardDeny
          ? hardLimitForDecision(state, budgetDecision, estimatedTokens)
          : null;
        const budgetProposal = createProposal({
          tool: toolName,
          reason: budgetDecision.reason,
          estimatedCost: meta.estimatedTokens,
          requestedCapability: null,
          meta: { risk: 'low', cost: 'low', requiresApproval: false, requiresIntent: [] },
          callId: exec.callId,
        });
        if (state) state.lastProposal = budgetProposal;
        if (budgetAskAllowed) {
          // 轮预算不足转审批：预留一次调用并登记 callId。ledgerReserved 若已为 true，
          // 保留账本预留不 rollback；批准后 tools/result 会 commit，拒绝则 rollback。
          state.quota.usedCalls += 1;
          state.quota.usedTokens += estimatedTokens;
          if (state.sessionQuota) {
            state.sessionQuota.usedCalls += 1;
            state.sessionQuota.usedTokens += estimatedTokens;
          }
          const periodKeys = consumePeriodBudgets(periodBudgets, config, 1, estimatedTokens);
          if (typeof exec.callId === 'string' && exec.callId) state.consumedCallIds.add(exec.callId);
          const reservation = typeof exec.callId === 'string' && exec.callId
            ? { callId: exec.callId, calls: 1, tokens: estimatedTokens, session: Boolean(state.sessionQuota), turn: state.turn, periodKeys }
            : null;
          if (reservation) state.reservations.set(exec.callId, reservation);
          auditEvent(state, 'proposal', {
            decision: 'ask',
            reason: budgetDecision.reason,
            rule: 'budget-ask',
            tool: toolName,
            call_id: exec.callId,
            proposal: budgetProposal,
            ...(reservation ? { reservation: { callId: exec.callId, pending: true } } : {}),
          });
          auditEvent(state, 'tool_call', {
            decision: 'ask',
            reason: budgetDecision.reason,
            tool: toolName,
            call_id: exec.callId,
            estimated_tokens: meta.estimatedTokens,
            period_keys: periodKeys,
            proposal: budgetProposal,
            ...(reservation ? { reservation: { callId: exec.callId, pending: true } } : {}),
          });
          return {
            kind: 'ask',
            reason: budgetDecision.reason,
            displayReason: { en: `Tool budget exceeded: ${budgetDecision.reason}`, 'zh-CN': `工具预算超限：${budgetDecision.reason}` },
          };
        }
        const denyCode = hardFields ? 'BUDGET_HARD_LIMIT' : 'BUDGET_EXCEEDED';
        setLastDeny(state, { tool: toolName, reason: budgetDecision.reason, code: denyCode });
        if (hardFields) {
          auditEvent(state, 'budget_hard_limit', {
            decision: 'deny',
            reason: budgetDecision.reason,
            tool: toolName,
            call_id: exec.callId,
            ...hardFields,
          });
        }
        auditEvent(state, 'tool_call', {
          decision: 'deny',
          reason: budgetDecision.reason,
          deny_reason: budgetDecision.reason,
          deny_code: denyCode,
          ...(hardFields ? { budget_limit: hardFields } : {}),
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
        });
        return { kind: 'deny', reason: budgetDecision.reason, info: { name: 'ToolAccessError', code: denyCode, ...(hardFields ?? {}) } };
      }
      if (budgetDecision.kind === 'injectWarn') {
        const warning = `[tools-access] 本轮预算接近上限：剩余调用 ${budgetDecision.budget_remaining.calls} 次，剩余 token 估算 ${budgetDecision.budget_remaining.tokens}。`;
        auditEvent(state, 'budget', { decision: 'injectWarn', reason: budgetDecision.reason, event_detail: 'pre_execute' });
        if (agent && typeof agent.inject === 'function') {
          try { agent.inject(makeNotice(warning, '预算警告')); } catch { /* 注入失败不影响执行 */ }
        }
      }
      // 本轮 / 会话额度均已通过：同时计入周期预算。
      const periodKeys = consumePeriodBudgets(periodBudgets, config, 1, estimatedTokens);
      // 记录已被 pre-execute 计入预算的调用；guard 在本次调用链路末尾执行同一 callId，需据此放行。
      if (typeof exec.callId === 'string' && exec.callId) {
        state.consumedCallIds.add(exec.callId);
        while (state.consumedCallIds.size > 256) {
          state.consumedCallIds.delete(state.consumedCallIds.values().next().value);
        }
      }
      if (approvalAsk) {
        const askReservation = typeof exec.callId === 'string' && exec.callId
          ? { callId: exec.callId, calls: 1, tokens: estimatedTokens, session: Boolean(state.sessionQuota), turn: state.turn, periodKeys }
          : null;
        if (askReservation) state.reservations.set(exec.callId, askReservation);
        auditEvent(state, 'tool_call', {
          decision: 'ask',
          reason: approvalAsk.reason,
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
          period_keys: periodKeys,
          requires_approval: true,
          ...(approvalAsk.proposal ? { proposal: approvalAsk.proposal } : {}),
          ...(approvalAsk.backend ? { backend: approvalAsk.backend } : {}),
          ...(askReservation ? { reservation: { callId: exec.callId, pending: true } } : {}),
        });
        return { kind: 'ask', reason: approvalAsk.reason, displayReason: approvalAsk.displayReason };
      }
      auditEvent(state, 'tool_call', {
        decision: 'allow',
        reason: '策略允许',
        visible_reason: state.visibleReasons?.[toolName]?.reason,
        tool: toolName,
        call_id: exec.callId,
        estimated_tokens: meta.estimatedTokens,
        period_keys: periodKeys,
      });
    }

    return next();
  });

  // guard：同步兜底，与 restrict 共用同一份 allowedTools。
  const disposeGuard = ctx.tools.guard((exec) => {
    const toolName = exec?.name;
    if (typeof toolName !== 'string' || !toolName) return undefined;
    const agent = exec.agent;
    const state = agent ? stateForAgent(agent) : null;
    if (!state) {
      const reason = `工具 ${toolName} 无法建立会话状态，guard 默认拒绝`;
      auditEvent(null, 'guard', {
        decision: 'deny',
        reason,
        deny_reason: reason,
        tool: toolName,
        call_id: exec.callId,
      });
      return { reason, info: { name: 'ToolAccessError', code: 'TOOL_NOT_ALLOWED' } };
    }
    {
      const meta = registry.metadataFor(toolName);
      const allowed = state.allowedTools.has(toolName);
      const rule = state.visibleReasons?.[toolName]?.rule;
      const escapeGrant = rule === 'escape';
      const baselineGrant = rule === 'baseline-allow';
      const required = Array.isArray(meta.requiresIntent) ? meta.requiresIntent : [];
      const capabilitySet = state.capabilitySet ?? [];
      // 当前流程数学不可达（allowedTools 与 capabilitySet 同源 + normalizeTags 只删不增），
      // 保留能力校验为上游变更防御；warn 分支仅作灰度回滚。
      const capabilityCheck = checkCapabilityGuard([toolName], capabilitySet, config.capabilityGuard, registry);
      const capabilityOk = escapeGrant || baselineGrant || capabilityCheck.ok;
      const deniedReason = !allowed
        ? `工具 ${toolName} 不在本轮允许列表中`
        : capabilityCheck.reason || `工具 ${toolName} 需要能力 [${required.join(', ')}]，当前能力集 [${capabilitySet.join(', ')}]`;
      if (!allowed || !capabilityOk) {
        setLastDeny(state, { tool: toolName, reason: deniedReason, code: 'TOOL_NOT_ALLOWED' });
        auditEvent(state, 'guard', {
          decision: 'deny',
          reason: deniedReason,
          deny_reason: deniedReason,
          tool: toolName,
          call_id: exec.callId,
        });
        return { reason: `工具 ${toolName} 未被本轮策略允许，调用被拒绝。`, info: { name: 'ToolAccessError', code: 'TOOL_NOT_ALLOWED' } };
      }
      if (!escapeGrant && !baselineGrant && capabilityCheck.decision === 'warn') {
        auditEvent(state, 'guard', {
          decision: 'warn',
          reason: capabilityCheck.reason,
          tool: toolName,
          call_id: exec.callId,
        });
      }
      const ownCall = typeof exec.callId === 'string' && exec.callId
        ? state.consumedCallIds.has(exec.callId)
        : false;
      const rem = remaining(state.quota);
      const sessionRem = state.sessionQuota ? remaining(state.sessionQuota) : null;
      const noRoom = rem.calls <= 0 || rem.tokens < meta.estimatedTokens;
      const sessionNoRoom = Boolean(sessionRem) && (sessionRem.calls <= 0 || sessionRem.tokens < meta.estimatedTokens);
      const hard = isHardExceeded(state.quota) || (state.sessionQuota ? isHardExceeded(state.sessionQuota) : false);
      if (!ownCall && (hard || noRoom || sessionNoRoom)) {
        const reason = hard ? '本轮预算已超限' : '本轮预算不足，无法执行下一次调用';
        setLastDeny(state, { tool: toolName, reason, code: 'BUDGET_EXCEEDED' });
        auditEvent(state, 'guard', {
          decision: 'deny',
          reason,
          deny_reason: reason,
          tool: toolName,
          call_id: exec.callId,
        });
        return { reason: '本轮工具预算已超限或不足，调用被拒绝。', info: { name: 'ToolAccessError', code: 'BUDGET_EXCEEDED' } };
      }
      // 宿主批准后直接进入 guard，不会再次经过 pre-execute。
      observeActivity(state, 'guard', { decision: 'allow', call_id: exec.callId });
      return undefined;
    }
  });

  // tools/result：审计实际结果（不记录参数与内容正文）。
  ctx.on('tools/result', (exec, result) => {
    const toolName = exec?.name;
    const state = exec?.agent ? states.get(stateKey(exec.agent)) : null;
    let approvalDenied = false;
    if (state && typeof exec?.callId === 'string') {
      const reservation = state.reservations?.get(exec.callId);
      if (reservation) {
        const code = result?.error?.info?.code;
        approvalDenied = Boolean(result?.isError) && (
          result?.error?.info?.name === 'ApprovalError'
          || ['APPROVAL_REJECTED', 'APPROVAL_CANCELLED', 'APPROVAL_UNAVAILABLE'].includes(code)
        );
        if (approvalDenied) {
          if (reservation.turn === state.turn) {
            state.quota.usedCalls = Math.max(0, state.quota.usedCalls - reservation.calls);
            state.quota.usedTokens = Math.max(0, state.quota.usedTokens - reservation.tokens);
          }
          if (reservation.session && state.sessionQuota) {
            state.sessionQuota.usedCalls = Math.max(0, state.sessionQuota.usedCalls - reservation.calls);
            state.sessionQuota.usedTokens = Math.max(0, state.sessionQuota.usedTokens - reservation.tokens);
          }
          rollbackPeriodBudgets(periodBudgets, reservation.calls, reservation.tokens, reservation.periodKeys);
        }
        state.reservations.delete(exec.callId);
        auditEvent(state, 'reservation', {
          decision: approvalDenied ? 'released' : 'settled',
          reason: approvalDenied ? '审批拒绝或不可用，回滚预算预留' : '调用结果已确认，保留预留消耗',
          tool: toolName,
          call_id: exec.callId,
          reservation: { calls: reservation.calls, tokens: reservation.tokens, session: reservation.session },
        });
      }
      state.consumedCallIds.delete(exec.callId);
    }
    let outputChars = 0;
    try {
      if (result && Array.isArray(result.content)) outputChars = JSON.stringify(result.content).length;
    } catch { outputChars = 0; }
    const outputTokensEstimated = outputChars > 0 ? Math.ceil(outputChars / 4) : 0;
    if (ledger && typeof exec?.callId === 'string' && exec.callId) {
      try {
        if (approvalDenied) ledger.rollback(exec.callId, { now: Date.now() });
        // used_tokens 记估算账；used_tokens_actual 只由 session/event 的 provider usage 写入。
        else ledger.commit(exec.callId, { now: Date.now() });
      } catch (error) {
        try { logger.warn?.('[tools-access] 账本结算失败：' + (error?.message ?? String(error))); } catch { /* 忽略日志异常 */ }
      }
    }
    const meta = typeof toolName === 'string' ? registry.metadataFor(toolName) : null;
    auditEvent(state, 'tool_result', {
      decision: result?.isError ? 'error' : 'success',
      tool: toolName,
      call_id: exec?.callId,
      is_error: Boolean(result?.isError),
      output_chars: outputChars,
      output_tokens_estimated: outputTokensEstimated,
      estimated_tokens: meta?.estimatedTokens,
      nested: Boolean(exec?.parent),
    });
  });

  // tools/change：工具集变化时更新 universe 并重新应用限制（集合不变则不会调用 restrict）。
  function refreshStatesFromToolsChange() {
    if (disposed) return;
    for (const state of [...states.values()]) {
      if (state.disposed) continue;
      const offeredBefore = state.offered;
      const collected = collectUniverse(state.agent);
      const offeredChanged = collected.offered.size !== offeredBefore.size
        || [...collected.offered].some((n) => !offeredBefore.has(n));
      const universeChanged = collected.universe.size !== state.universe.size
        || [...collected.universe].some((n) => !state.universe.has(n));
      if (!offeredChanged && !universeChanged) continue;
      recomputeAllowedAndRestrict(state, 'tools-change');
    }
  }

  ctx.on('tools/change', () => {
    if (disposed) return;
    if (restrictDepth > 0) {
      pendingToolsRefresh = true;
      return;
    }
    refreshStatesFromToolsChange();
  }, { global: true });

  // Phase 9：同类门禁插件冲突检测。默认 warn，不自动停用或接管其他插件；
  // 显式 compat=merge 仅记录“接受共存”，实际 deny 仍由各门禁取并集。
  //
  // 2026-12-16 实机测试发现：desktop 宿主 `ctx.get('config')` 为 undefined，原实现
  // 因此在守卫处短路返回 []，导致"未检测"与"无冲突"在审计中无法区分。
  // 现改为：
  //   1) 优先用 config 服务；
  //   2) 不可用时降级到 profileContext.startedBundles（能力弱，仅覆盖 bundles 列表）；
  //   3) 两者都不可用时显式写出 decision='none' 的 compat 事件，禁止伪装成"无冲突"。
  // 每次激活都写一条 compat 事件，带 source 字段，便于运维判断检测是否真的执行。
  try {
    const compatDiag = diagnoseCompatDetailed(
      {
        configService: getService('config'),
        profileContext: getService('profileContext'),
      },
      config.compat,
    );
    if (compatDiag.message) {
      const log = compatDiag.level === 'warn' ? logger.warn : logger.info;
      if (typeof log === 'function') log.call(logger, compatDiag.message);
    }
    if (compatDiag.level !== null) {
      auditEvent(null, 'compat', {
        decision: compatDiag.level,
        mode: compatDiag.mode,
        source: compatDiag.source,
        conflicts: compatDiag.conflicts,
        reason: compatDiag.message,
      });
    } else if (compatDiag.source !== 'none') {
      // 检测确实执行且无冲突：显式记一条 ok，使"检测过"有据可查。
      auditEvent(null, 'compat', {
        decision: 'ok',
        mode: compatDiag.mode,
        source: compatDiag.source,
        conflicts: [],
        reason: 'compat 检测已执行，未发现同类门禁插件',
      });
    }
  } catch (error) {
    try { logger.warn?.('[tools-access] compat 检测失败：' + (error?.message ?? String(error))); } catch { /* 忽略日志异常 */ }
  }

  // 处理插件安装前已存在的 Agent。
  try {
    const agentsService = getService('agents');
    const existing = typeof agentsService?.list === 'function' ? agentsService.list() : [];
    for (const agent of existing) ensureState(agent, { silent: true });
  } catch { /* 无 agents 服务时忽略 */ }

  // D5：插件卸载时清理所有 restrict、guard、命令；并关闭审计域。
  let disposeCommand = null;
  ctx.effect(() => () => {
    disposed = true;
    for (const state of [...states.values()]) cleanupState(state);
    states.clear();
    try { disposeGuard?.(); } catch { /* 已释放则忽略 */ }
    try { disposeCommand?.(); } catch { /* 已释放则忽略 */ }
    try { ledger?.close(); } catch { /* 账本关闭失败忽略 */ }
    // Domain 由调用方拥有；不关闭会在插件重载后触发 already-open，导致审计降级为内存。
    void Promise.resolve(audit.close()).catch(() => {});
  }, 'tools-access: cleanup');

  // 运维只读入口：/tools-access status，读取内存 state 后输出统一状态快照。
  try {
    const commands = getService('commands');
    if (commands && typeof commands.register === 'function') {
      disposeCommand = commands.register({
        name: 'tools-access',
        description: '查看当前会话的工具访问策略状态',
        input: { hint: 'status' },
        handler: ({ agent, rawInput } = {}) => {
          const command = String(rawInput ?? '').trim();
          if (command && command !== 'status') {
            return { kind: 'error', text: '用法：/tools-access status' };
          }
          const state = agent ? states.get(stateKey(agent)) : null;
          if (!state) return { kind: 'error', text: '当前会话尚无工具访问状态' };
          const snapshot = statusSnapshot({
            scenario: state.scenario,
            intentTags: state.intentTags,
            capabilitySet: state.capabilitySet,
            allowedTools: [...state.allowedTools],
            exposedTools: [...state.offered].filter((name) => state.allowedTools.has(name)),
            quota: state.quota,
            sessionQuota: state.sessionQuota,
            periodBudget: currentPeriodView(),
            lastDeny: state.lastDeny,
            lastProposal: state.lastProposal,
            reservations: state.reservations ? [...state.reservations.values()] : [],
          });
          return { kind: 'success', text: JSON.stringify(snapshot, null, 2) };
        },
      });
    }
  } catch (error) {
    try { logger.warn?.('[tools-access] status 命令注册失败：' + (error?.message ?? String(error))); } catch { /* 忽略日志异常 */ }
  }

  // Web 控制台只读数据面。webServer 是可选服务：CLI / headless 环境不注入也能正常工作。
  // 路由显式要求已认证访问，不把会话意图、工具目录或审计快照暴露给匿名请求。
  try {
    const registerWebConsole = (webCtx) => {
      const webServer = webCtx?.webServer ?? getService('webServer');
      if (!webServer || typeof webServer.register !== 'function') return;
      const handler = createUiHandler({
        config,
        rawConfig,
        policyHistory,
        registry,
        states,
        audit,
        archivedSessionIds: () => {
          try {
            const workspaceRegistry = ctx.workspaceRegistry ?? getService('workspaceRegistry');
            return workspaceRegistry?.archivedSessionIds ?? [];
          } catch { return []; }
        },
        knownSessionIds: async () => {
          const ids = new Set();
          let complete = false;
          try {
            const sessions = getService('sessions');
            if (sessions && typeof sessions.list === 'function') {
              const live = sessions.list();
              if (Array.isArray(live)) {
                complete = true;
                for (const session of live) if (session?.id != null) ids.add(String(session.id));
              }
            }
          } catch (error) {
            try { logger.warn?.('[tools-access] 读取实时会话失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
          }
          const persistence = getService('sessionPersistence');
          if (persistence && typeof persistence.list === 'function') {
            try {
              const snapshots = await persistence.list();
              if (Array.isArray(snapshots)) {
                complete = true;
                for (const snapshot of snapshots) {
                  const id = snapshot?.header?.id ?? snapshot?.id;
                  if (id != null) ids.add(String(id));
                }
              }
            } catch (error) {
              try { logger.warn?.('[tools-access] 读取会话存储清单失败，本次跳过已删除会话过滤：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
              return null;
            }
          }
          return complete ? [...ids] : null;
        },
        periodBudget: async () => {
          await ensurePeriodBudgetsReady();
          return currentPeriodView();
        },
        usageSamples: () => ledger?.listUsageSamples(500) ?? null,
        version: PACKAGE_VERSION,
        logger,
      });
      webCtx.effect(() => webServer.register({
        kind: 'prefix',
        path: UI_ROUTE_PREFIX,
        handler,
        auth: 'required',
      }), 'tools-access: read-only console routes');
    };
    if (typeof ctx.inject === 'function') ctx.inject(['webServer'], registerWebConsole);
    else if (typeof ctx.on === 'function') ctx.on('ready', () => registerWebConsole(ctx));
  } catch (error) {
    try { logger.warn?.('[tools-access] 控制台只读接口注册失败：' + (error?.message ?? String(error))); } catch { /* 忽略日志异常 */ }
  }
}

export { validateConfig, dryRun, statusSnapshot, predictLlmFallback };
