/**
 * 预算 / 配额：调用次数 + token 估算双维度累计，任一超限即触发。
 * 纯逻辑，无外部依赖，便于单测。
 */

export const DEFAULT_BUDGET = Object.freeze({
  maxCalls: 60,
  maxTokens: 60000,
  warnRatio: 0.8,
});

function nonNegInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function ratio(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return fallback;
  return n;
}

/** 创建一轮的配额状态。 */
export function createQuota(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  return {
    maxCalls: nonNegInt(input.maxCalls, DEFAULT_BUDGET.maxCalls),
    maxTokens: nonNegInt(input.maxTokens, DEFAULT_BUDGET.maxTokens),
    warnRatio: ratio(input.warnRatio, DEFAULT_BUDGET.warnRatio),
    usedCalls: 0,
    usedTokens: 0,
    warned: false,
  };
}

/** 重置一轮的用量（保留限额配置）。 */
export function resetQuota(quota) {
  quota.usedCalls = 0;
  quota.usedTokens = 0;
  quota.warned = false;
  return quota;
}

/** 按场景更新本轮限额（保留已用用量）。 */
export function setQuotaBudget(quota, budget) {
  if (!quota || !budget || typeof budget !== 'object') return quota;
  if (Number.isFinite(Number(budget.maxCalls)) && Number(budget.maxCalls) >= 0) quota.maxCalls = Math.floor(Number(budget.maxCalls));
  if (Number.isFinite(Number(budget.maxTokens)) && Number(budget.maxTokens) >= 0) quota.maxTokens = Math.floor(Number(budget.maxTokens));
  if (Number.isFinite(Number(budget.warnRatio)) && Number(budget.warnRatio) > 0 && Number(budget.warnRatio) <= 1) {
    quota.warnRatio = Number(budget.warnRatio);
  }
  return quota;
}

export function remaining(quota) {
  return {
    calls: Math.max(0, quota.maxCalls - quota.usedCalls),
    tokens: Math.max(0, quota.maxTokens - quota.usedTokens),
  };
}

export function snapshot(quota) {
  return {
    maxCalls: quota.maxCalls,
    maxTokens: quota.maxTokens,
    usedCalls: quota.usedCalls,
    usedTokens: quota.usedTokens,
    warnRatio: quota.warnRatio,
    warned: quota.warned,
    budget_remaining: remaining(quota),
  };
}

function usedRatio(quota) {
  const callRatio = quota.maxCalls > 0 ? quota.usedCalls / quota.maxCalls : quota.usedCalls > 0 ? 1 : 0;
  const tokenRatio = quota.maxTokens > 0 ? quota.usedTokens / quota.maxTokens : quota.usedTokens > 0 ? 1 : 0;
  return Math.max(callRatio, tokenRatio);
}

function exceededReason(quota) {
  if (quota.usedCalls > quota.maxCalls) return `调用次数超预算（${quota.usedCalls}/${quota.maxCalls}）`;
  if (quota.usedTokens > quota.maxTokens) return `token 估算超预算（${quota.usedTokens}/${quota.maxTokens}）`;
  return null;
}

function decision(quota, kind, reason = null) {
  return {
    kind,
    reason,
    budget_remaining: remaining(quota),
    used: { calls: quota.usedCalls, tokens: quota.usedTokens },
    limits: { calls: quota.maxCalls, tokens: quota.maxTokens },
  };
}

/**
 * 检查点（pre-step 使用）：当前用量已超硬限则 deny；越过告警线则一次性 injectWarn。
 */
export function checkpoint(quota) {
  const hard = exceededReason(quota);
  if (hard) return decision(quota, 'deny', hard);
  if (!quota.warned && usedRatio(quota) >= quota.warnRatio) {
    quota.warned = true;
    return decision(quota, 'injectWarn', `预算已使用 ${Math.round(usedRatio(quota) * 100)}%`);
  }
  return decision(quota, 'allow');
}

/**
 * 扣减一次调用预算（tools/pre-execute 使用）。
 * 预计会超限时拒绝且不累计；否则累计次数与 estimatedTokens。
 */
export function consume(quota, step, estimatedTokens = 0) {
  const tokens = nonNegInt(estimatedTokens, 0);
  if (quota.usedCalls + 1 > quota.maxCalls) {
    return decision(quota, 'deny', `调用次数超预算（${quota.usedCalls + 1}/${quota.maxCalls}）`);
  }
  if (quota.usedTokens + tokens > quota.maxTokens) {
    return decision(quota, 'deny', `token 估算超预算（${quota.usedTokens + tokens}/${quota.maxTokens}）`);
  }
  quota.usedCalls += 1;
  quota.usedTokens += tokens;
  if (!quota.warned && usedRatio(quota) >= quota.warnRatio) {
    quota.warned = true;
    return decision(quota, 'injectWarn', `预算已使用 ${Math.round(usedRatio(quota) * 100)}%`);
  }
  return decision(quota, 'allow');
}

/**
 * 记录 LLM 兜底等已发生的额外 token 消耗（不占工具调用次数）。
 * 超过硬限返回 deny，由调用方在下一检查点拒绝。
 */
export function recordUsage(quota, step, tokens = 0) {
  const n = nonNegInt(tokens, 0);
  quota.usedTokens += n;
  const hard = exceededReason(quota);
  if (hard) return decision(quota, 'deny', hard);
  if (!quota.warned && usedRatio(quota) >= quota.warnRatio) {
    quota.warned = true;
    return decision(quota, 'injectWarn', `预算已使用 ${Math.round(usedRatio(quota) * 100)}%`);
  }
  return decision(quota, 'allow');
}

export function isHardExceeded(quota) {
  return exceededReason(quota) !== null;
}
