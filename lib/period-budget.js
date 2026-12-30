/**
 * 周期预算：在「每轮 / 会话」之外增加「按自然日 / 自然月」累计的用量闸。
 *
 * - 默认不配置 `dailyBudget` / `monthlyBudget` 时完全不参与判定（返回 null）。
 * - 用量按本地日历日 / 月滚动；跨日或跨月自动清零并采用新的额度配置。
 * - 进程重启后的用量由审计里的直接放行、已结算审批和意图分类用量按相同时间窗重建，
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
  if (!periods) return null;
  rollPeriodBudgets(periods, config, now);
  const count = nonNegInt(calls);
  const cost = nonNegInt(estimatedTokens);
  for (const period of [periods.day, periods.month]) {
    if (!period) continue;
    period.quota.usedCalls += count;
    period.quota.usedTokens += cost;
  }
  return { day: periods.day?.key, month: periods.month?.key };
}

/** 只退回预留时的周期。跨日但未跨月时仍需退回月额度。 */
export function rollbackPeriodBudgets(periods, calls = 1, estimatedTokens = 0, reservedKeys = null) {
  if (!periods) return;
  const count = nonNegInt(calls);
  const cost = nonNegInt(estimatedTokens);
  for (const name of ['day', 'month']) {
    const period = periods[name];
    if (!period || (reservedKeys && reservedKeys[name] !== period.key)) continue;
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

/** 按审计顺序关联预留与结果。旧记录没有周期键，使用原调用的时间而非批准时间。 */
export function* chargedCalls(entries) {
  const pending = new Map();
  for (const entry of entries) {
    if (entry?.event === 'tool_call' && entry.decision === 'allow') {
      yield entry;
      continue;
    }
    if (!entry?.call_id || (entry.event !== 'reservation' && entry.event !== 'tool_call')) continue;
    const key = JSON.stringify([entry.session_id, entry.call_id]);
    if (entry.event === 'tool_call' && entry.decision === 'ask') pending.set(key, entry);
    if (entry.event !== 'reservation') continue;
    const call = pending.get(key);
    pending.delete(key);
    if (call && entry.decision === 'settled') yield call;
  }
}

/** 从升序审计重建当前周期；重复重建不叠加。 */
export function seedPeriodBudgets(periods, entries, config, now = Date.now()) {
  if (!periods) return false;
  if (!Array.isArray(entries)) return false;
  rollPeriodBudgets(periods, config, now);
  for (const period of [periods.day, periods.month]) {
    if (!period) continue;
    period.quota.usedCalls = 0;
    period.quota.usedTokens = 0;
  }
  const add = (entry, calls, tokens) => {
    const ts = Date.parse(entry.ts);
    if (!Number.isFinite(ts)) return;
    const keys = periodKeys(ts);
    for (const name of ['day', 'month']) {
      const period = periods[name];
      if (!period || period.key !== (entry.period_keys?.[name] ?? keys[name])) continue;
      period.quota.usedCalls += calls;
      period.quota.usedTokens += nonNegInt(tokens);
    }
  };
  for (const call of chargedCalls(entries)) add(call, 1, call.estimated_tokens);
  for (const entry of entries) {
    if ((entry?.event === 'llm' && entry.usage_tokens > 0)
      || (entry?.event === 'budget' && entry.event_detail === 'llm_fallback_usage')) add(entry, 0, entry.usage_tokens);
  }
  return true;
}

/** 只读视图：给状态输出与看板显示当前周期用量与限额。 */
export function periodBudgetView(periods) {
  if (!periods) return null;
  const view = (period) => period ? {
    key: period.key,
    warnRatio: period.quota.warnRatio,
    maxCalls: period.quota.maxCalls,
    maxTokens: period.quota.maxTokens,
    usedCalls: period.quota.usedCalls,
    usedTokens: period.quota.usedTokens,
    remainingCalls: Math.max(0, period.quota.maxCalls - period.quota.usedCalls),
    remainingTokens: Math.max(0, period.quota.maxTokens - period.quota.usedTokens),
  } : null;
  return { day: view(periods.day), month: view(periods.month) };
}
