/**
 * dsh-tools-access：工具门禁 / 按需暴露管理器。
 * 接线层：仅负责挂钩子与维护每个会话/轮次的统一状态对象。
 */

import { randomUUID } from 'node:crypto';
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
import { diagnoseCompatDetailed } from './lib/compat.js';
import { normalizeConfig, validateConfig, effectiveForIntent } from './lib/config.js';
import { dryRun, statusSnapshot, predictLlmFallback } from './lib/ops.js';
import { createUiHandler, UI_ROUTE_PREFIX } from './lib/ui-routes.js';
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
    // 审计轮转上限（2026-12-24）。未配置时用 audit.js 的默认 50000 条。
    retentionLimit: config.auditRetentionLimit,
  });
  if (config.audit !== false) void audit.open();

  /** @type {Map<string, any>} 会话/Agent 状态 */
  const states = new Map();
  const reportedUnknownTools = new Set();
  let disposed = false;
  // restrict()/释放 restriction 会同步触发 tools/change；用深度计数抑制重入，
  // 并把期间发生的工具集变化延后到微任务统一刷新。
  let restrictDepth = 0;
  let pendingToolsRefresh = false;

  function stateKey(agent) {
    return agent?.session?.id ?? agent?.id ?? 'unknown';
  }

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
      sessionQuota: config.sessionBudget || saved?.sessionQuota
        ? { ...createQuota(config.sessionBudget ?? saved.sessionQuota), ...(saved?.sessionQuota ?? {}) }
        : null,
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
    return safeParseIntentCore(text, config.intentVersion);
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
      state.consumedCallIds.clear();
      state.turnText = '';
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
    if (isNewTurn) {
      setQuotaBudget(state.quota, effective.budget);
      if (state.sessionQuota && effective.sessionBudget) setQuotaBudget(state.sessionQuota, effective.sessionBudget);
      recordRuleStats(state.ruleStats, {
        engine,
        matched: matchedTags,
        userOverride: escape.active,
      });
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
        setLastDeny(state, { tool: toolName, reason, code: 'TOOL_NOT_ALLOWED' });
        auditEvent(state, 'tool_call', {
          decision: 'deny',
          reason,
          deny_reason: reason,
          visible_reason: visibleReason,
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
        });
        return { kind: 'deny', reason, info: { name: 'ToolAccessError', code: 'TOOL_NOT_ALLOWED' } };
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
          requires_approval: true,
          proposal,
        });
        return { kind: 'deny', reason, info: { name: 'ToolAccessError', code } };
      }
      if (evaluation.action === 'ask') {
        const reason = `工具 ${toolName} 属于高风险工具，需要用户批准后执行`;
        auditEvent(state, 'tool_call', {
          decision: 'ask',
          reason,
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
          requires_approval: true,
          proposal,
        });
        return { kind: 'ask', reason, displayReason: { en: `Tool ${toolName} requires approval.`, 'zh-CN': `工具 ${toolName} 属于高风险工具，需要用户批准。` } };
      }
      // allow（低风险自动批）继续走增强后端/预算/guard 校验。
    }

    // Phase 11：可选增强后端只能在本地放行后进一步收紧（deny/ask），失败静默回退。
    if (config.enhancedBackend?.enabled) {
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
          auditEvent(state, 'tool_call', {
            decision: 'ask',
            reason,
            tool: toolName,
            call_id: exec.callId,
            requires_approval: true,
            backend: config.enhancedBackend.service,
          });
          return { kind: 'ask', reason, displayReason: { en: reason, 'zh-CN': reason } };
        }
      } catch {
        /* 增强后端不可用时静默回退本地策略 */
      }
    }

    if (state) {
      const estimatedTokens = Math.max(0, Math.floor(Number(meta.estimatedTokens) || 0));
      const sessionBefore = state.sessionQuota
        ? { usedCalls: state.sessionQuota.usedCalls, usedTokens: state.sessionQuota.usedTokens, warned: state.sessionQuota.warned }
        : null;
      let budgetDecision = null;
      if (state.sessionQuota) {
        const sessionDecision = consume(state.sessionQuota, exec, meta.estimatedTokens);
        if (sessionDecision.kind === 'deny') {
          budgetDecision = { ...sessionDecision, reason: `[会话预算] ${sessionDecision.reason}`, source: 'session' };
        }
      }
      if (!budgetDecision) {
        const turnDecision = consume(state.quota, exec, meta.estimatedTokens);
        if (turnDecision.kind === 'deny' && sessionBefore && state.sessionQuota) {
          state.sessionQuota.usedCalls = sessionBefore.usedCalls;
          state.sessionQuota.usedTokens = sessionBefore.usedTokens;
          state.sessionQuota.warned = sessionBefore.warned;
        }
        budgetDecision = turnDecision;
      }
      if (budgetDecision.kind === 'deny') {
        const budgetProposal = createProposal({
          tool: toolName,
          reason: budgetDecision.reason,
          estimatedCost: meta.estimatedTokens,
          requestedCapability: null,
          meta: { risk: 'low', cost: 'low', requiresApproval: false, requiresIntent: [] },
          callId: exec.callId,
        });
        if (state) state.lastProposal = budgetProposal;
        const approvalMode = state?.approvalMode ?? config.approvalMode;
        if (config.onBudgetExceeded === 'ask' && approvalMode !== 'deny') {
          // 预留一次调用并登记 callId：用户批准后 guard 放行并可正常完成调用。
          state.quota.usedCalls += 1;
          state.quota.usedTokens += estimatedTokens;
          if (state.sessionQuota) {
            state.sessionQuota.usedCalls += 1;
            state.sessionQuota.usedTokens += estimatedTokens;
          }
          if (typeof exec.callId === 'string' && exec.callId) state.consumedCallIds.add(exec.callId);
          const reservation = typeof exec.callId === 'string' && exec.callId
            ? { callId: exec.callId, calls: 1, tokens: estimatedTokens, session: Boolean(state.sessionQuota) }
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
            proposal: budgetProposal,
            ...(reservation ? { reservation: { callId: exec.callId, pending: true } } : {}),
          });
          return {
            kind: 'ask',
            reason: budgetDecision.reason,
            displayReason: { en: `Tool budget exceeded: ${budgetDecision.reason}`, 'zh-CN': `工具预算超限：${budgetDecision.reason}` },
          };
        }
        setLastDeny(state, { tool: toolName, reason: budgetDecision.reason, code: 'BUDGET_EXCEEDED' });
        auditEvent(state, 'tool_call', {
          decision: 'deny',
          reason: budgetDecision.reason,
          deny_reason: budgetDecision.reason,
          tool: toolName,
          call_id: exec.callId,
          estimated_tokens: meta.estimatedTokens,
        });
        return { kind: 'deny', reason: budgetDecision.reason, info: { name: 'ToolAccessError', code: 'BUDGET_EXCEEDED' } };
      }
      if (budgetDecision.kind === 'injectWarn') {
        const warning = `[tools-access] 本轮预算接近上限：剩余调用 ${budgetDecision.budget_remaining.calls} 次，剩余 token 估算 ${budgetDecision.budget_remaining.tokens}。`;
        auditEvent(state, 'budget', { decision: 'injectWarn', reason: budgetDecision.reason, event_detail: 'pre_execute' });
        if (agent && typeof agent.inject === 'function') {
          try { agent.inject(makeNotice(warning, '预算警告')); } catch { /* 注入失败不影响执行 */ }
        }
      }
      // 记录已被 pre-execute 计入预算的调用；guard 在本次调用链路末尾执行同一 callId，需据此放行。
      if (typeof exec.callId === 'string' && exec.callId) {
        state.consumedCallIds.add(exec.callId);
        while (state.consumedCallIds.size > 256) {
          state.consumedCallIds.delete(state.consumedCallIds.values().next().value);
        }
      }
      auditEvent(state, 'tool_call', {
        decision: 'allow',
        reason: '策略允许',
        visible_reason: state.visibleReasons?.[toolName]?.reason,
        tool: toolName,
        call_id: exec.callId,
        estimated_tokens: meta.estimatedTokens,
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
      return undefined;
    }
  });

  // tools/result：审计实际结果（不记录参数与内容正文）。
  ctx.on('tools/result', (exec, result) => {
    const toolName = exec?.name;
    const state = exec?.agent ? states.get(stateKey(exec.agent)) : null;
    if (state && typeof exec?.callId === 'string') {
      const reservation = state.reservations?.get(exec.callId);
      if (reservation) {
        const code = result?.error?.info?.code;
        const approvalDenied = Boolean(result?.isError) && (
          result?.error?.info?.name === 'ApprovalError'
          || ['APPROVAL_REJECTED', 'APPROVAL_CANCELLED', 'APPROVAL_UNAVAILABLE'].includes(code)
        );
        if (approvalDenied) {
          state.quota.usedCalls = Math.max(0, state.quota.usedCalls - reservation.calls);
          state.quota.usedTokens = Math.max(0, state.quota.usedTokens - reservation.tokens);
          if (reservation.session && state.sessionQuota) {
            state.sessionQuota.usedCalls = Math.max(0, state.sessionQuota.usedCalls - reservation.calls);
            state.sessionQuota.usedTokens = Math.max(0, state.sessionQuota.usedTokens - reservation.tokens);
          }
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
    const meta = typeof toolName === 'string' ? registry.metadataFor(toolName) : null;
    auditEvent(state, 'tool_result', {
      decision: result?.isError ? 'error' : 'success',
      tool: toolName,
      call_id: exec?.callId,
      is_error: Boolean(result?.isError),
      output_chars: outputChars,
      output_tokens_estimated: Math.ceil(outputChars / 4),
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
        version: '0.1.3',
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
