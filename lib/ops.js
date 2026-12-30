/**
 * Phase 10：只读运维辅助——策略干跑与状态快照。
 * 干跑与真实 pre-execute 共用 resolveVisibleTools/registry/config 语义。
 */

import {
  parseIntentDetailed,
  effectiveIntentTags,
  normalizeTags,
  isContextFollowUp,
  applyUpgradeSignals,
  INTENT_VERSION,
  HIGH_RISK_TAGS,
  messagesText,
} from './intent.js';
import { createRegistry } from './registry.js';
import { normalizeConfig, effectiveForIntent } from './config.js';
import { escapeHatch } from './policy.js';
import { computeTurnContext } from './context.js';
import { createProposal, evaluateProposal } from './proposal.js';

/**
 * 预测一条消息在本轮会如何影响工具；不修改任何运行状态。
 *
 * 跟进轮（2026-12-16 补，R10）：真实路径 `index.js` 在 `isFollowUp(text) && previousTags.length > 0`
 * 时直接沿用上一轮意图标签，不再重新解析。`dryRun` 原先缺这一步，导致「继续」只能自解析成
 * `simple_qa`。后果分两层：
 *   ① 不传状态时能力集塌回入口档（实测 78 个工具里 30 个判错）——这一层靠调用方传
 *      `capabilitySet` 即可修正；
 *   ② 即使传了 `capabilitySet`，`effectiveForIntent(config, tags)` 仍按 `simple_qa` 选场景，
 *      配置里为 `multi_agent` 等意图设的 budget / approvalMode 不生效——**这一层是本修复的目标**。
 * 调用方若持有上一轮意图，应通过 `options.previousIntentTags` 传入；未传时保持原行为（只自解析），
 * 不猜测。返回值的 `intentEngine` 标明走了哪条路径（`rule` / `explicit` / `follow_up`）。
 *
 * @returns {{intentTags:string[], capabilitySet:string[], scenario:string|null, approvalMode:string, budget:object,
 *   intentEngine:string, decisions:Array<{tool:string, action:'allow'|'ask'|'deny', reason:string, rule:string, requiresApproval:boolean}>}}
 */
export function dryRun(rawConfig, messages, options = {}) {
  const config = normalizeConfig(rawConfig);
  const registry = options.registry ?? createRegistry(config.registryOverrides);
  const previousIntentTags = Array.isArray(options.previousIntentTags)
    ? normalizeTags(options.previousIntentTags.filter((t) => typeof t === 'string' && t.length > 0))
    : [];
  let intentEngine = 'rule';
  let tags;
  let structured = null;
  if (options.intentTags) {
    tags = normalizeTags(options.intentTags);
    intentEngine = 'explicit';
  } else if (previousIntentTags.length > 0 && isContextFollowUp(messages)) {
    // 与真实路径（index.js 的 follow-up 分支）同语义：继承上一轮，但**本轮仍要解析**——
    // 本轮显式否定/未满足条件必须移除继承来的标签，本轮新增的明确标签必须并入。
    // 旧实现直接 `tags = previousIntentTags`，导致「继续，但不要用多个 Agent」仍保留
    // multi_agent、场景预算/审批全按被否定的标签走（审查发现）。
    const parsed = parseIntentDetailed(messages, { version: config.intentVersion, personalRules: config.personalRules });
    if (parsed.failed) {
      tags = previousIntentTags;
      intentEngine = 'fail-closed';
    } else {
      structured = parsed;
      intentEngine = 'follow_up';
      const excluded = new Set([
        ...(parsed.negated ?? []),
        ...(parsed.conditions ?? []).filter((c) => c && c.satisfied !== true).map((c) => c.tag),
      ]);
      const explicit = (effectiveIntentTags(parsed) ?? []).filter((t) => t !== 'simple_qa' && t !== 'general_task');
      tags = normalizeTags([
        ...previousIntentTags.filter((tag) => !excluded.has(tag)),
        ...explicit,
      ]);
    }
  } else {
    const parsed = parseIntentDetailed(messages, { version: config.intentVersion, personalRules: config.personalRules });
    if (parsed.failed) {
      tags = previousIntentTags.length > 0 ? previousIntentTags : normalizeTags(['simple_qa']);
      intentEngine = 'fail-closed';
    } else {
      structured = parsed;
      tags = effectiveIntentTags(parsed) ?? normalizeTags(['simple_qa']);
    }
  }

  // ⑫ LLM 兜底建模：干跑不调用 LLM（纯函数、无副作用、不计费），
  // 但真实路径在「规则只得到泛化标签 + 文本够长」时会调 LLM 并**合并**其标签。
  // 调用方可用 `options.llmTags` 传入"LLM 会返回什么"的快照，干跑按同一规则合并：
  //   - 只在高风险标签之外合并（LLM 置信度 medium，不能授予 high 风险能力，④）；
  //   - 记录 `llmModeled` 便于运维区分"预测用了 LLM 快照"与"纯规则"。
  let llmTagsApplied = [];
  if (
    Array.isArray(options.llmTags)
    && options.llmTags.length > 0
    && intentEngine === 'rule'
    && tags.length > 0
    && tags.every((t) => t === 'simple_qa' || t === 'general_task')
  ) {
    const accepted = normalizeTags(options.llmTags).filter((tag) => !HIGH_RISK_TAGS.includes(tag));
    if (accepted.length > 0) {
      tags = normalizeTags([...tags, ...accepted]);
      intentEngine = 'llm';
      llmTagsApplied = accepted;
    }
  }
  let pendingSignals = {};
  if (intentEngine !== 'explicit') {
    const gated = applyUpgradeSignals(tags, messages, {
      threshold: config.upgradeSignals.threshold,
      tags: config.upgradeSignals.tags,
      alreadyGranted: Array.isArray(options.capabilitySet) ? options.capabilitySet : [],
    });
    tags = gated.tags;
    pendingSignals = gated.pending;
  }
  const effective = effectiveForIntent(config, tags);
  const available = Array.isArray(options.available)
    ? [...new Set(options.available.filter((name) => typeof name === 'string' && name.length > 0))]
    : registry.names();
  const requestedTags = normalizeTags([...tags, ...(Array.isArray(effective.capabilities) ? effective.capabilities : [])]);
  const context = computeTurnContext({
    previousCapabilitySet: options.capabilitySet ?? options.previousCapabilitySet ?? [],
    tags: requestedTags,
    entry: options.entry ?? config.entry ?? 'cli',
    registry,
    policyConfig: effective.policy,
    available,
    budget: effective.budget,
    quota: options.quota ?? null,
    sessionQuota: options.sessionQuota ?? null,
    approvalMode: effective.approvalMode,
    scenario: effective.scenario,
    messages,
    upgrade: options.upgrade !== false,
  });
  const visible = new Set(context.allowedTools);
  const decisions = [];
  for (const name of available) {
    const meta = registry.metadataFor(name);
    const decision = context.visibleReasons[name]
      ?? { allowed: visible.has(name), reason: visible.has(name) ? '策略允许' : '策略拒绝', rule: visible.has(name) ? 'allow' : 'deny' };
    let action = visible.has(name) ? 'allow' : 'deny';
    let reason = decision.reason;
    let rule = decision.rule;
    if (action === 'allow' && (meta.requiresApproval || (meta.risk === 'high' && !meta.proposalExempt))) {
      const proposal = createProposal({
        tool: name,
        reason: '高风险工具请求执行',
        estimatedCost: meta.estimatedTokens,
        requestedCapability: Array.isArray(meta.requiresIntent) ? meta.requiresIntent[0] ?? null : null,
        meta,
      });
      // 与执行路径一致：默认放行的受信任来源不再被提案能力校验二次拦截。
      const capabilitySet = decision.rule === 'baseline-allow'
        ? [...new Set([...(context.capabilitySet ?? []), ...(meta.requiresIntent ?? [])])]
        : context.capabilitySet;
      const evaluation = evaluateProposal(proposal, {
        config,
        approvalMode: effective.approvalMode,
        capabilitySet,
        quota: options.quota ?? null,
        budget: effective.budget,
      });
      action = evaluation.action;
      reason = evaluation.reason;
      rule = evaluation.rule === 'proposal-ask' ? 'approval-ask' : evaluation.rule === 'proposal-approval-disabled' ? 'approval-disabled' : evaluation.rule;
      if (effective.approvalMode === 'deny' && action === 'deny') rule = 'approval-disabled';
    }
    decisions.push({ tool: name, action, reason, rule, requiresApproval: meta.requiresApproval });
  }

  // ⑫ 额度消耗序列模拟：干跑本身是纯函数（不修改入参、不计费），
  // 但真实路径下"连续调用同一工具 N 次会在第几次被拒"是运维最关心的问题。
  // `options.simulateCalls` 用**副本**跑一遍 consume 序列，回答这个问题而不污染入参。
  const simulation = simulateCallSequence({
    decisions,
    available,
    registry,
    quota: options.quota ?? null,
    sessionQuota: options.sessionQuota ?? null,
    budget: effective.budget,
    requested: options.simulateCalls,
  });

  return {
    intentTags: tags,
    intent: {
      version: structured?.version ?? config.intentVersion ?? INTENT_VERSION,
      tags,
      matched: structured?.matched ?? [],
      details: structured?.details ?? [],
      negated: structured?.negated ?? [],
      conditions: structured?.conditions ?? [],
      confidence: structured?.confidence ?? 'high',
      engine: intentEngine,
      failed: structured?.failed ?? intentEngine === 'fail-closed',
      fallback: structured?.fallback ?? false,
      pendingSignals,
      llmTags: [...llmTagsApplied],
    },
    intentVersion: structured?.version ?? config.intentVersion ?? INTENT_VERSION,
    confidence: structured?.confidence ?? 'high',
    negated: structured?.negated ?? [],
    conditions: structured?.conditions ?? [],
    capabilitySet: context.capabilitySet,
    scenario: effective.scenario,
    approvalMode: effective.approvalMode,
    budget: effective.budget,
    intentEngine,
    llmModeled: llmTagsApplied.length > 0,
    decisions,
    simulation,
  };
}

/**
 * ⑫ 模拟连续调用序列下的额度消耗。
 *
 * 真实路径用 `consume(quota, step, tokens)` 逐次扣减；干跑不修改入参，
 * 因此这里**复制**配额后按同样的规则跑一遍，回答"第几次会被拒"。
 *
 * @param {{decisions:Array, available:string[], registry:object, quota:object|null,
 *   sessionQuota:object|null, budget:object, requested:*}} input
 * @returns {{enabled:boolean, calls:Array<{index:number, tool:string|null, action:string, usedCalls:number,
 *   usedTokens:number, remainingCalls:number, remainingTokens:number, reason:string|null}>}|null}
 */
function simulateCallSequence(input) {
  const { decisions, registry, quota, sessionQuota, budget, requested } = input;
  if (requested == null || requested === false) return null;

  // 只接受两种合法写法：
  //   ① 工具名数组（按顺序调用）——过滤掉非字符串/空串；
  //   ② 正整数（连续调用同一工具 N 次）。
  // 其它值（负数、小数、字符串、布尔、对象）视为**未启用**，返回 null 而不是空序列
  // ——否则 `{enabled:true, calls:[]}` 会被误读成"模拟了但没调用"，与"没启用"混淆（审查发现）。
  // 注意不能用 `Number(requested)` 粗转：`Number(true) === 1`、`Number('3') === 3` 都会被误当合法值。
  const isArrayInput = Array.isArray(requested);
  const isPositiveInt = typeof requested === 'number' && Number.isInteger(requested) && requested > 0;
  if (!isArrayInput && !isPositiveInt) return null;

  const sequence = isArrayInput
    ? requested.filter((name) => typeof name === 'string' && name)
    : null;
  const repeatCount = isPositiveInt ? requested : 0;
  if (isArrayInput && sequence.length === 0) return null;
  // 上限保护：避免误传大数（如 1e6）时生成百万条记录撑爆内存（审查发现）。
  const MAX_SIMULATED_CALLS = 1000;
  if (sequence !== null && sequence.length > MAX_SIMULATED_CALLS) return null;
  if (repeatCount > MAX_SIMULATED_CALLS) return null;

  // 决定"重复调用哪个工具"：优先取当前 allow 的第一个，否则取第一个可见工具。
  const allowed = (decisions ?? []).filter((d) => d.action === 'allow').map((d) => d.tool);
  const repeatTool = allowed[0] ?? (decisions ?? [])[0]?.tool ?? null;
  const calls = sequence ?? (repeatCount > 0 && repeatTool ? Array.from({ length: repeatCount }, () => repeatTool) : []);
  if (calls.length === 0) return { enabled: true, calls: [] };

  const decisionMap = new Map((decisions ?? []).map((d) => [d.tool, d]));
  // 复制配额：干跑必须无副作用。
  const turnQuota = quota
    ? { maxCalls: Number(quota.maxCalls ?? 0), maxTokens: Number(quota.maxTokens ?? 0), usedCalls: Number(quota.usedCalls ?? 0), usedTokens: Number(quota.usedTokens ?? 0) }
    : { maxCalls: Number(budget?.maxCalls ?? 0), maxTokens: Number(budget?.maxTokens ?? 0), usedCalls: 0, usedTokens: 0 };
  const sessQuota = sessionQuota
    ? { maxCalls: Number(sessionQuota.maxCalls ?? 0), maxTokens: Number(sessionQuota.maxTokens ?? 0), usedCalls: Number(sessionQuota.usedCalls ?? 0), usedTokens: Number(sessionQuota.usedTokens ?? 0) }
    : null;

  const out = [];
  for (const [index, tool] of calls.entries()) {
    const meta = registry.metadataFor(tool);
    const cost = Math.max(0, Math.floor(Number(meta.estimatedTokens) || 0));
    const policyAction = decisionMap.get(tool)?.action ?? 'deny';
    let action = policyAction;
    let reason = decisionMap.get(tool)?.reason ?? null;

    if (action === 'allow') {
      // 与真实路径同规则：先看会话预算，再看本轮预算；超限即 deny 且不累计。
      if (sessQuota && (sessQuota.usedCalls + 1 > sessQuota.maxCalls || sessQuota.usedTokens + cost > sessQuota.maxTokens)) {
        action = 'deny';
        reason = '[会话预算] 调用次数或 token 估算超预算';
      } else if (turnQuota.usedCalls + 1 > turnQuota.maxCalls || turnQuota.usedTokens + cost > turnQuota.maxTokens) {
        action = 'deny';
        reason = '调用次数或 token 估算超预算';
      } else {
        turnQuota.usedCalls += 1;
        turnQuota.usedTokens += cost;
        if (sessQuota) {
          sessQuota.usedCalls += 1;
          sessQuota.usedTokens += cost;
        }
      }
    }

    out.push({
      index: index + 1,
      tool,
      action,
      reason,
      usedCalls: turnQuota.usedCalls,
      usedTokens: turnQuota.usedTokens,
      remainingCalls: Math.max(0, turnQuota.maxCalls - turnQuota.usedCalls),
      remainingTokens: Math.max(0, turnQuota.maxTokens - turnQuota.usedTokens),
    });
  }
  return { enabled: true, calls: out };
}

/**
 * ⑫ 判定"真实路径此刻会不会走 LLM 兜底"。
 *
 * 干跑不调用 LLM（纯函数、无副作用、不计费），但运维需要知道：
 * 给定这段文本与配置，生产环境**是否会**触发 LLM 分类、以及该把什么传给 `options.llmTags`。
 *
 * 判定条件与 `index.js` 的 pre-step 保持一致：
 * 规则结果只剩泛化标签、文本长度 ≥ `llmMinLength`、未被逃生口接管、`llmFallback` 开启。
 *
 * @returns {{wouldCall:boolean, reason:string, genericTags:string[], textLength:number, minLength:number}}
 */
export function predictLlmFallback(rawConfig, messages, options = {}) {
  const config = normalizeConfig(rawConfig);
  const text = typeof messages === 'string' ? messages : messagesText(messages);
  const trimmed = text.trim();
  const parsed = parseIntentDetailed(messages, { version: config.intentVersion, personalRules: config.personalRules });
  const effective = parsed.failed ? [] : (effectiveIntentTags(parsed) ?? []);
  const genericTags = effective.filter((t) => t === 'simple_qa' || t === 'general_task');
  const genericOnly = effective.length > 0 && genericTags.length === effective.length;
  const escape = options.escape ?? escapeHatch(messages);
  const minLength = Number(config.llmMinLength) || 0;
  const base = {
    genericTags: [...genericTags],
    textLength: trimmed.length,
    minLength,
  };
  if (config.llmFallback === false) return { wouldCall: false, reason: 'llmFallback 已关闭', ...base };
  if (escape?.active) return { wouldCall: false, reason: '逃生口已接管本轮', ...base };
  if (!genericOnly) return { wouldCall: false, reason: '规则已给出具体标签', ...base };
  if (trimmed.length < minLength) return { wouldCall: false, reason: `文本长度 ${trimmed.length} < llmMinLength ${minLength}`, ...base };
  return { wouldCall: true, reason: '规则只有泛化标签且文本够长，真实路径会调用 LLM', ...base };
}

/** 生成只读状态快照（可由调用方传入当前轮字段）。 */
export function statusSnapshot(input = {}) {
  // `input = {}` 只兜住 undefined；显式传 null 会漏进去并抛异常（审查发现）。
  const src = input && typeof input === 'object' ? input : {};
  const {
    scenario = null,
    intentTags = [],
    capabilitySet = [],
    allowedTools = [],
    exposedTools = [],
    quota = null,
    sessionQuota = null,
    periodBudget = null,
    reservations = [],
    lastDeny = null,
    lastProposal = null,
  } = src;
  const usedCalls = quota?.usedCalls ?? 0;
  const usedTokens = quota?.usedTokens ?? 0;
  const maxCalls = quota?.maxCalls ?? 0;
  const maxTokens = quota?.maxTokens ?? 0;
  return {
    scenario,
    intentTags: [...intentTags],
    capabilitySet: [...capabilitySet],
    allowedTools: [...allowedTools],
    exposedTools: [...exposedTools],
    budget: {
      maxCalls,
      maxTokens,
      usedCalls,
      usedTokens,
      remainingCalls: Math.max(0, maxCalls - usedCalls),
      remainingTokens: Math.max(0, maxTokens - usedTokens),
    },
    sessionBudget: sessionQuota ? {
      maxCalls: sessionQuota.maxCalls ?? 0,
      maxTokens: sessionQuota.maxTokens ?? 0,
      usedCalls: sessionQuota.usedCalls ?? 0,
      usedTokens: sessionQuota.usedTokens ?? 0,
      remainingCalls: Math.max(0, (sessionQuota.maxCalls ?? 0) - (sessionQuota.usedCalls ?? 0)),
      remainingTokens: Math.max(0, (sessionQuota.maxTokens ?? 0) - (sessionQuota.usedTokens ?? 0)),
    } : null,
    periodBudget,
    pendingReservations: Array.isArray(reservations) ? [...reservations] : [],
    lastProposal,
    lastDeny,
  };
}
