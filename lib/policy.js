/**
 * 策略引擎：意图标签 -> 工具白名单，默认 deny。
 * 规则优先级：逃生口 > 工具级 > 分组级 > 插件级 > 默认。
 * 导出能力为纯函数，无副作用，便于单测。
 */

import { createRegistry } from './registry.js';
import { normalizeTags, messagesText } from './intent.js';

export const DEFAULT_POLICY = Object.freeze({
  /** 未命中任何规则的默认决定。 */
  defaultAction: 'deny',
  /** 未登记元数据的工具：'deny'（默认安全）或 'allow'（视为低风险）。 */
  unknownTools: 'deny',
  allowTools: [],
  denyTools: [],
  allowGroups: [],
  denyGroups: [],
  allowPlugins: [],
  denyPlugins: [],
  escapeHatch: true,
});

/**
 * 规范化策略列表：只保留非空字符串，并**去重**。
 * 去重是必要的：`mergePolicyConfig` 与场景合并都可能产生重复项，
 * 而下游用 `some()`/`includes()` 判定，重复项不会导致误判但会让审计输出脏（审查发现）。
 */
function list(value) {
  if (Array.isArray(value)) return [...new Set(value.filter((v) => typeof v === 'string' && v.length > 0))];
  if (typeof value === 'string' && value) return [value];
  return [];
}

export function normalizePolicyConfig(config = {}) {
  const input = config && typeof config === 'object' ? config : {};
  const pick = (...keys) => {
    for (const key of keys) {
      if (key in input && input[key] !== undefined) return input[key];
    }
    return undefined;
  };
  return {
    defaultAction: input.defaultAction === 'allow' ? 'allow' : 'deny',
    unknownTools: input.unknownTools === 'allow' ? 'allow' : 'deny',
    allowTools: list(pick('allowTools', 'allowTool')),
    denyTools: list(pick('denyTools', 'denyTool')),
    allowGroups: list(pick('allowGroups', 'allowGroup')),
    denyGroups: list(pick('denyGroups', 'denyGroup')),
    allowPlugins: list(pick('allowPlugins', 'allowPlugin')),
    denyPlugins: list(pick('denyPlugins', 'denyPlugin')),
    escapeHatch: input.escapeHatch !== false,
  };
}

const ESCAPE_RE = /(?:强制启用|强制开启|强制放行|显式放行|显式启用|force[- ]?enable|force[- ]?allow|explicitly\s+allow)\s*[:：]?\s*([A-Za-z0-9_*@/.:-]+|全部工具|全部|所有工具|all)/gi;

/**
 * 检测用户显式逃生口指令。
 * @returns {{active: boolean, all: boolean, targets: string[]}} targets 为工具/分组/插件名或 'all'
 */
export function escapeHatch(messages) {
  const text = messagesText(messages);
  const targets = [];
  let all = false;
  if (text) {
    // 文档约定“全部工具”可作为独立显式指令使用。
    if (/^(?:全部工具|所有工具|all\s+tools|全部放行)[。.!！\s]*$/i.test(text.trim())) {
      all = true;
    }
    ESCAPE_RE.lastIndex = 0;
    let match;
    while ((match = ESCAPE_RE.exec(text)) !== null) {
      const target = match[1].trim();
      const lower = target.toLowerCase();
      if (['all', '*', '全部', '全部工具', '所有工具'].includes(lower)) {
        all = true;
      } else if (target) {
        targets.push(target);
      }
    }
  }
  return { active: all || targets.length > 0, all, targets };
}

function matchesTarget(target, name, meta, registry) {
  const t = target.toLowerCase();
  if (name.toLowerCase() === t) return true;
  if (meta?.group && meta.group.toLowerCase() === t) return true;
  if (meta?.plugin && meta.plugin.toLowerCase() === t) return true;
  // 分组匹配必须走 groupsOf：它包含「隐式 heavy」（cost/risk=high 自动归入），
  // 不能要求 extraGroups 存在——那样 cost=high 的工具就永远匹配不到 heavy（审查发现）。
  if (registry && typeof registry.groupsOf === 'function') {
    if (registry.groupsOf(meta).some((g) => g.toLowerCase() === t)) return true;
  } else if (Array.isArray(meta?.extraGroups)) {
    // 无 registry 时退化到 extraGroups（不含隐式 heavy）
    if (meta.extraGroups.some((g) => String(g).toLowerCase() === t)) return true;
  }
  // 逃生口支持通配符（如 mcp_*）
  if (t.includes('*')) {
    const re = new RegExp('^' + t.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    if (re.test(name)) return true;
  }
  return false;
}

function escapesTool(name, meta, registry, escape) {
  if (!escape || !escape.active) return false;
  if (escape.all) return true;
  return escape.targets.some((target) => matchesTarget(target, name, meta, registry));
}

/**
 * 评估单个工具是否放行。
 * @param {string} name 工具名
 * @param {string[]} intentTags 意图标签
 * @param {*} messages 用户消息
 * @param {{config?: object, registry?: object, escape?: {active:boolean,all:boolean,targets:string[]}}} [options]
 * @returns {{allowed: boolean, reason: string, rule: string, escaped: boolean}}
 */
export function evaluateTool(name, intentTags, messages, options = {}) {
  const registry = options.registry ?? createRegistry(options.registryOverrides);
  const config = normalizePolicyConfig(options.config);
  const tags = normalizeTags(intentTags);
  const meta = registry.metadataFor(name);
  const escape = options.escape ?? escapeHatch(messages);
  const lower = (arr) => arr.some((v) => v.toLowerCase() === String(name).toLowerCase());

  if (config.escapeHatch && escapesTool(name, meta, registry, escape)) {
    return { allowed: true, reason: `逃生口指令强制启用 ${name}`, rule: 'escape', escaped: true };
  }

  // 工具级
  if (lower(config.denyTools)) return { allowed: false, reason: '工具被工具级规则禁用', rule: 'tool-deny', escaped: false };
  if (lower(config.allowTools)) return { allowed: true, reason: '工具被工具级规则放行', rule: 'tool-allow', escaped: false };

  // 分组级（主分组 + 隐式 heavy）
  const groups = typeof registry.groupsOf === 'function' ? registry.groupsOf(meta) : (meta.group ? [meta.group] : []);
  if (groups.some((g) => config.denyGroups.some((d) => d.toLowerCase() === g.toLowerCase()))) {
    return { allowed: false, reason: `分组 ${meta.group} 被禁用`, rule: 'group-deny', escaped: false };
  }
  if (groups.some((g) => config.allowGroups.some((d) => d.toLowerCase() === g.toLowerCase()))) {
    return { allowed: true, reason: `分组 ${meta.group} 被放行`, rule: 'group-allow', escaped: false };
  }

  // 插件级
  if (meta.plugin && config.denyPlugins.some((p) => p.toLowerCase() === meta.plugin.toLowerCase())) {
    return { allowed: false, reason: `插件 ${meta.plugin} 被禁用`, rule: 'plugin-deny', escaped: false };
  }
  if (meta.plugin && config.allowPlugins.some((p) => p.toLowerCase() === meta.plugin.toLowerCase())) {
    return { allowed: true, reason: `插件 ${meta.plugin} 被放行`, rule: 'plugin-allow', escaped: false };
  }

  // 受信任来源默认放行：DSH 内置工具、上下文压缩和上下文记忆。
  // 放在显式拒绝之后、意图匹配之前：无需为这些高频工具先猜中意图标签；
  // 但不会绕过高风险审批、预算、参数校验或当前的会话可见工具清单。
  if (meta.registered && meta.baseline) {
    return {
      allowed: true,
      reason: '来自默认放行的受信任来源（内置、上下文压缩或记忆），仍受审批、预算与参数校验保护',
      rule: 'baseline-allow',
      escaped: false,
    };
  }

  // 未登记工具：策略必须明确，默认 deny。
  if (!meta.registered) {
    if (config.unknownTools === 'allow') {
      return { allowed: true, reason: '未登记工具按配置默认放行', rule: 'unknown-allow', escaped: false };
    }
    return {
      allowed: false,
      reason: `未登记工具 ${name} 默认禁用：请在 registryOverrides 登记元数据，或在 policy.allowTools 中显式放行`,
      rule: 'unknown-deny',
      escaped: false,
    };
  }
  // 已登记且声明了意图要求：命中任一意图标签才放行。
  if (meta.requiresIntent.length > 0) {
    const hit = meta.requiresIntent.some((t) => tags.includes(t));
    if (hit) return { allowed: true, reason: `意图命中 ${meta.requiresIntent.filter((t) => tags.includes(t)).join(',')}`, rule: 'intent', escaped: false };
    return { allowed: false, reason: `需要意图 [${meta.requiresIntent.join(', ')}]，当前 [${tags.join(', ')}]`, rule: 'intent', escaped: false };
  }
  if (meta.cost === 'high' || meta.risk === 'high') {
    return { allowed: false, reason: '高成本/高风险工具无明确意图要求，默认禁用', rule: 'default-deny', escaped: false };
  }
  // 余下情况：已登记、无意图要求、低/中风险工具。内置基础工具保留显式兜底放行；
  // 其余工具才由 defaultAction 决定，避免默认 deny 把 read/glob/grep/ask_user_question 一并裁掉。
  if (meta.baseAllow) {
    return { allowed: true, reason: '已登记基础工具默认放行', rule: 'base-allow', escaped: false };
  }
  if (config.defaultAction === 'allow') {
    return { allowed: true, reason: '已登记工具按默认策略放行', rule: 'base-allow', escaped: false };
  }
  return { allowed: false, reason: '已登记工具被默认策略拒绝', rule: 'default-deny', escaped: false };
}

/**
 * 根据意图标签计算允许工具白名单（默认 deny）。
 * @param {string[]} intentTags 能力标签
 * @param {*} messages 用户消息（用于逃生口检测）
 * @param {{config?: object, registry?: object, available?: string[], registryOverrides?: object}} [options]
 * @returns {string[]} 允许的工具名
 */
export function allowedTools(intentTags, messages, options = {}) {
  const registry = options.registry ?? createRegistry(options.registryOverrides);
  const config = normalizePolicyConfig(options.config);
  const escape = escapeHatch(messages);
  const names = Array.isArray(options.available)
    ? [...new Set(options.available.filter((n) => typeof n === 'string' && n))]
    : registry.names();
  const tags = normalizeTags(intentTags);
  const out = [];
  for (const name of names) {
    const decision = evaluateTool(name, tags, messages, { registry, config, escape });
    if (decision.allowed) out.push(name);
  }
  return out;
}

/** 预算维度：预算允许（考虑已用配额与工具估算成本）。 */
function budgetAllowsTool(meta, budget) {
  if (!budget || typeof budget !== 'object') return true;
  const maxCalls = Number(budget.maxCalls);
  if (Number.isFinite(maxCalls) && maxCalls <= 0) return false;
  const usedCalls = Number(budget.usedCalls ?? 0);
  if (Number.isFinite(maxCalls) && Number.isFinite(usedCalls) && usedCalls >= maxCalls) return false;
  const maxTokens = Number(budget.maxTokens);
  const usedTokens = Number(budget.usedTokens ?? 0);
  if (Number.isFinite(maxTokens)) {
    const cost = Number(meta?.estimatedTokens ?? 0);
    if (Number.isFinite(cost) && maxTokens < cost) return false;
    if (Number.isFinite(cost) && Number.isFinite(usedTokens) && usedTokens + cost > maxTokens) return false;
  }
  return true;
}

function quotaToBudget(quota) {
  if (!quota || typeof quota !== 'object') return null;
  return {
    maxCalls: quota.maxCalls,
    maxTokens: quota.maxTokens,
    warnRatio: quota.warnRatio,
    usedCalls: quota.usedCalls,
    usedTokens: quota.usedTokens,
  };
}

/**
 * Phase 10B：可见工具交集统一计算——能力集 ∩ 预算允许 ∩ 已登记（策略判定）。
 * restrict / pre-execute / guard / dryRun 共用。
 * @param {{capabilitySet?:string[], intentTags?:string[], messages?:*, turnText?:string,
 *   escape?:object, registry?:object, registryOverrides?:object, policyConfig?:object,
 *   config?:object, available?:string[], budget?:object, quota?:object}} [context]
 * @returns {{tools:string[], reasons:Record<string,{allowed:boolean,reason:string,rule:string,escaped:boolean}>}}
 */
export function resolveVisibleToolsDetailed(context = {}) {
  const registry = context.registry ?? createRegistry(context.registryOverrides);
  const config = normalizePolicyConfig(context.policyConfig ?? context.config);
  const tags = normalizeTags(context.capabilitySet ?? context.intentTags);
  const messages = context.messages ?? context.turnText ?? '';
  const escape = context.escape ?? escapeHatch(messages);
  const names = Array.isArray(context.available)
    ? [...new Set(context.available.filter((n) => typeof n === 'string' && n))]
    : registry.names();
  const budget = context.quota ? quotaToBudget(context.quota) : (context.budget ?? null);
  const sessionBudget = context.sessionQuota ? quotaToBudget(context.sessionQuota) : (context.sessionBudget ?? null);
  const tools = [];
  const reasons = {};
  for (const name of names) {
    const meta = registry.metadataFor(name);
    if (!meta.registered) {
      // 未登记工具默认 deny；显式策略/逃生口放行仍按 evaluateTool 判定。
      const decision = evaluateTool(name, tags, messages, { registry, config, escape });
      reasons[name] = decision;
      if (decision.allowed && budgetAllowsTool(meta, budget) && budgetAllowsTool(meta, sessionBudget)) tools.push(name);
      else if (decision.allowed && !budgetAllowsTool(meta, budget)) reasons[name] = { allowed: false, reason: '工具成本超出本轮预算允许范围', rule: 'budget-not-allowed', escaped: false };
      else if (decision.allowed && !budgetAllowsTool(meta, sessionBudget)) reasons[name] = { allowed: false, reason: '工具成本超出会话预算允许范围', rule: 'budget-not-allowed', escaped: false };
      continue;
    }
    if (!budgetAllowsTool(meta, budget)) {
      reasons[name] = { allowed: false, reason: '工具成本超出本轮预算允许范围', rule: 'budget-not-allowed', escaped: false };
      continue;
    }
    if (!budgetAllowsTool(meta, sessionBudget)) {
      reasons[name] = { allowed: false, reason: '工具成本超出会话预算允许范围', rule: 'budget-not-allowed', escaped: false };
      continue;
    }
    const decision = evaluateTool(name, tags, messages, { registry, config, escape });
    reasons[name] = decision;
    if (decision.allowed) tools.push(name);
  }
  return { tools, reasons };
}

/**
 * 可见工具列表（统一入口）。
 * @param {object} [context] 同 resolveVisibleToolsDetailed
 * @returns {string[]}
 */
export function resolveVisibleTools(context = {}) {
  return resolveVisibleToolsDetailed(context).tools;
}

export function policySummary(intentTags, messages, options = {}) {
  const escape = escapeHatch(messages);
  return {
    intentTags: normalizeTags(intentTags),
    escape,
  };
}
