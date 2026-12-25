/**
 * 周期预算：在「每轮 / 会话」之外增加「按自然日 / 自然月」累计的用量闸。
 *
 * - 默认不配置 `dailyBudget` / `monthlyBudget` 时完全不参与判定（返回 null）。
 * - 用量按本地日历日 / 月滚动；跨日或跨月自动清零并采用新的额度配置。
 * - 进程重启后的用量由审计里的 tool_call（decision=allow）按相同时间窗重建，
 *   避免「重启即清零」变成绕过预算的路径；审计不可用时降级为内存计数（文档已注明）。
 */

import { createQuota } from './quota.js';

function nonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/** 本地日历 key：day = YYYY-MM-DD，month = YYYY-MM。 */
export function periodKeys(now = Date.now()) {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return { day: `${year}-${month}-${day}`, month: `${year}-${month}` };
}

/**
 * 由配置创建周期预算状态；两个预算都未配置时返回 null。
 * @param {object} config 已规范化配置
 */
export function createPeriodBudgets(config, now = Date.now()) {
  const day = config?.dailyBudget && typeof config.dailyBudget === 'object' ? config.dailyBudget : null;
  const month = config?.monthlyBudget && typeof config.monthlyBudget === 'object' ? config.monthlyBudget : null;
  if (!day && !month) return null;
  const keys = periodKeys(now);
  return {
    day: day ? { key: keys.day, quota: createQuota(day) } : null,
    month: month ? { key: keys.month, quota: createQuota(month) } : null,
  };
}

/** 跨日 / 跨月时重置对应周期的用量（保留新周期限额）。 */
export function rollPeriodBudgets(periods, config, now = Date.now()) {
  if (!periods) return false;
  const keys = periodKeys(now);
  let rolled = false;
  if (periods.day && periods.day.key !== keys.day) {
    periods.day = { key: keys.day, quota: createQuota(config?.dailyBudget ?? {}) };
    rolled = true;
  }
  if (periods.month && periods.month.key !== keys.month) {
    periods.month = { key: keys.month, quota: createQuota(config?.monthlyBudget ?? {}) };
    rolled = true;
  }
  return rolled;
}

/**
 * 只检查不扣减：任一周期超限返回 { name, reason }，否则 null。
 * 在真正 consume 之前调用，确保后续会话/轮次预算拒绝时不会误扣周期用量。
 */
export function checkPeriodBudgets(periods, config, estimatedTokens = 0, now = Date.now()) {
  if (!periods) return null;
  rollPeriodBudgets(periods, config, now);
  const cost = nonNegInt(estimatedTokens);
  const layers = [['day', '日预算'], ['month', '月预算']];
  for (const [name, label] of layers) {
    const period = periods[name];
    if (!period) continue;
    const quota = period.quota;
    if (quota.usedCalls + 1 > quota.maxCalls) {
      return { name, reason: `[${label}] 调用次数超预算（${quota.usedCalls + 1}/${quota.maxCalls}）` };
    }
    if (quota.usedTokens + cost > quota.maxTokens) {
      return { name, reason: `[${label}] token 估算超预算（${quota.usedTokens + cost}/${quota.maxTokens}）` };
    }
  }
  return null;
}

/** 扣减周期用量（调用次数 + token 估算）。不返回判定，判定请先用 checkPeriodBudgets。 */
export function consumePeriodBudgets(periods, config, calls = 1, estimatedTokens = 0, now = Date.now()) {
  if (!periods) return;
  rollPeriodBudgets(periods, config, now);
  const count = nonNegInt(calls);
  const cost = nonNegInt(estimatedTokens);
  for (const period of [periods.day, periods.month]) {
    if (!period) continue;
    period.quota.usedCalls += count;
    period.quota.usedTokens += cost;
  }
}

/** 回滚一次预留（审批拒绝或取消时）。 */
export function rollbackPeriodBudgets(periods, calls = 1, estimatedTokens = 0) {
  if (!periods) return;
  const count = nonNegInt(calls);
  const cost = nonNegInt(estimatedTokens);
  for (const period of [periods.day, periods.month]) {
    if (!period) continue;
    period.quota.usedCalls = Math.max(0, period.quota.usedCalls - count);
    period.quota.usedTokens = Math.max(0, period.quota.usedTokens - cost);
  }
}

/** 记录 LLM 兜底等已发生的额外 token 消耗（不增加调用次数）。 */
export function recordPeriodUsage(periods, config, tokens = 0, now = Date.now()) {
  if (!periods) return;
  rollPeriodBudgets(periods, config, now);
  const cost = nonNegInt(tokens);
  for (const period of [periods.day, periods.month]) {
    if (!period) continue;
    period.quota.usedTokens += cost;
  }
}

/**
 * 从审计记录重建当前周期的已用额度（用于进程重启/插件重载后继续计数）。
 * 只统计已放行（allow）的 tool_call；被拒绝或待审批的调用未消耗预算。
 * @returns {boolean} 是否重建成功（审计结构不符时返回 false，保留内存现状）
 */
export function seedPeriodBudgets(periods, entries, config, now = Date.now()) {
  if (!periods) return false;
  if (!Array.isArray(entries)) return false;
  const keys = periodKeys(now);
  for (const entry of entries) {
    if (!entry || entry.event !== 'tool_call' || entry.decision !== 'allow') continue;
    const ts = Date.parse(entry.ts);
    if (!Number.isFinite(ts)) continue;
    const entryKeys = periodKeys(ts);
    const tokens = nonNegInt(entry.estimated_tokens);
    if (periods.day && entryKeys.day === keys.day) {
      periods.day.quota.usedCalls += 1;
      periods.day.quota.usedTokens += tokens;
    }
    if (periods.month && entryKeys.month === keys.month) {
      periods.month.quota.usedCalls += 1;
      periods.month.quota.usedTokens += tokens;
    }
  }
  return true;
}

/** 只读视图：给状态输出与看板显示当前周期用量与限额。 */
export function periodBudgetView(periods) {
  if (!periods) return null;
  const view = (period) => period ? {
    key: period.key,
    maxCalls: period.quota.maxCalls,
    maxTokens: period.quota.maxTokens,
    usedCalls: period.quota.usedCalls,
    usedTokens: period.quota.usedTokens,
    remainingCalls: Math.max(0, period.quota.maxCalls - period.quota.usedCalls),
    remainingTokens: Math.max(0, period.quota.maxTokens - period.quota.usedTokens),
  } : null;
  return { day: view(periods.day), month: view(periods.month) };
}
