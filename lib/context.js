/**
 * Phase 10A：统一本轮上下文。
 * 在 agent/inbox/inserted 与 agent/pre-step 计算一次：
 * capabilitySet / allowedTools / budget / intentTags / proposal。
 * 可见工具统一走 policy.resolveVisibleTools（能力集 ∩ 预算允许 ∩ 已登记）。
 */

import { normalizeTags } from './intent.js';
import { escapeHatch, resolveVisibleToolsDetailed } from './policy.js';
import { initialCapabilitySet, upgradeCapabilitySet } from './capability.js';

function quotaBudget(quota) {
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
 * 计算统一上下文（纯函数）。
 * @param {object} options
 * @param {string[]} [options.previousCapabilitySet] 会话当前能力集
 * @param {string[]} [options.tags] 本轮解析出的意图标签
 * @param {string} [options.entry] 入口默认（默认 simple_qa）
 * @param {object} [options.registry]
 * @param {object} [options.policyConfig]
 * @param {string[]} [options.available] 候选工具全集（universe）
 * @param {object} [options.quota] 本轮配额（用于预算允许判断）
 * @param {object} [options.sessionQuota] 会话级配额（用于预算允许判断）
 * @param {object|null} [options.sessionBudget] 无 sessionQuota 时的会话预算配置
 * @param {object|null} [options.budget] 无 quota 时的预算配置
 * @param {string} [options.approvalMode]
 * @param {string|null} [options.scenario]
 * @param {string|object} [options.messages] 本轮文本 / messages（逃生口检测）
 * @param {object} [options.escape] 已计算的逃生口
 * @param {object|null} [options.proposal] 最近 proposal
 * @param {boolean} [options.upgrade] 是否执行能力单向升级（默认 true）
 */
export function computeTurnContext(options = {}) {
  const {
    previousCapabilitySet = [],
    tags = [],
    entry = 'simple_qa',
    registry,
    policyConfig,
    available = [],
    quota = null,
    sessionQuota = null,
    budget = null,
    sessionBudget = null,
    approvalMode = 'ask',
    scenario = null,
    messages = '',
    escape,
    proposal = null,
    upgrade = true,
  } = options;

  const base = previousCapabilitySet && previousCapabilitySet.length > 0
    ? normalizeTags(previousCapabilitySet)
    : initialCapabilitySet(entry);
  const requested = normalizeTags(Array.isArray(tags) ? tags : []);
  const upgraded = upgrade
    ? upgradeCapabilitySet(base, requested)
    : { capabilitySet: base, added: [], upgraded: false };
  const capabilitySet = upgraded.capabilitySet;
  const escapeState = escape ?? escapeHatch(messages);
  const effectiveBudget = quotaBudget(quota) ?? (budget ? { ...budget } : null);
  const effectiveSessionBudget = quotaBudget(sessionQuota) ?? (sessionBudget ? { ...sessionBudget } : null);
  const detailed = resolveVisibleToolsDetailed({
    capabilitySet,
    messages,
    turnText: typeof messages === 'string' ? messages : '',
    escape: escapeState,
    registry,
    policyConfig,
    available,
    budget: effectiveBudget,
    quota,
    sessionQuota,
    sessionBudget: effectiveSessionBudget,
  });

  return {
    capabilitySet,
    intentTags: requested,
    allowedTools: detailed.tools,
    visibleReasons: detailed.reasons,
    escape: escapeState,
    budget: effectiveBudget,
    sessionBudget: effectiveSessionBudget,
    approvalMode,
    scenario,
    proposal,
    capabilityGrant: {
      upgraded: upgraded.upgraded,
      added: upgraded.added,
      reason: upgraded.upgraded ? 'intent-upgrade' : null,
    },
  };
}

/** 审计/状态用的能力集摘要。 */
export function describeContext(context) {
  if (!context) return null;
  return {
    capabilitySet: [...(context.capabilitySet ?? [])],
    allowedTools: [...(context.allowedTools ?? [])],
    budget: context.budget ?? null,
    intentTags: [...(context.intentTags ?? [])],
    proposal: context.proposal ?? null,
  };
}
