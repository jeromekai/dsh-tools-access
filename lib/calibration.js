/**
 * 轮初始租约校准（P3，2026-12-24）。
 *
 * - 冷启动：使用配置的保守初始预算，不多给；
 * - 有历史：按「模型 × 思考强度 × 任务类型」分组，取实际轮用量 p90，乘安全系数后作为初始额度；
 * - 校准只会放大，不会缩小配置底档（避免历史低用量让预算比配置更紧）；
 * - 放大倍数受 maxMultiplier 限制，且仍受会话树/日/月硬限约束。
 */

export const DEFAULT_BUDGET_CALIBRATION = Object.freeze({
  enabled: true,
  minSamples: 5,
  safetyFactor: 1.2,
  maxMultiplier: 4,
});

const TASK_TYPES = Object.freeze([
  'multi_agent',
  'coding',
  'automation',
  'data_analysis',
  'writing',
  'research',
  'dsh',
  'simple_qa',
  'general_task',
]);

/** 取一个有代表性的任务类型，避免把临时标签顺序带进校准 key。 */
export function primaryTaskType(tags) {
  const list = Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string' && tag) : [];
  for (const type of TASK_TYPES) if (list.includes(type)) return type;
  return list[0] ?? 'general_task';
}

/** 从 modelSelection / 持久化样本中提取稳定的 model 与思考强度。 */
export function routeParts(modelSelection) {
  const input = modelSelection && typeof modelSelection === 'object' ? modelSelection : {};
  const rawModel = input.model ?? input.modelId ?? null;
  const rawEffort = input.reasoningEffort ?? input.reasoning_effort ?? input.effort
    ?? input.thinkingLevel ?? input.thinking?.effort
    ?? (typeof input.reasoning === 'string' ? input.reasoning : input.reasoning?.effort)
    ?? null;
  return {
    model: rawModel == null ? null : String(rawModel),
    effort: rawEffort == null ? null : String(rawEffort),
  };
}

export function calibrationKey({ model = null, effort = null, taskType = 'general_task' } = {}) {
  return `${model ?? '*'}|${effort ?? 'default'}|${taskType ?? 'general_task'}`;
}

/** 线性插值 p90；空数组返回 0。 */
export function percentile90(values) {
  const sorted = (Array.isArray(values) ? values : [])
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * 0.9;
  const low = Math.floor(pos);
  const high = Math.ceil(pos);
  if (low === high) return sorted[low];
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (pos - low));
}

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function nonNegInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/**
 * @param {{maxCalls?:number,maxTokens?:number,warnRatio?:number}|null} baseBudget 配置的保守底档
 * @param {{model?:string|null, effort?:string|null, taskType?:string, actualTokens?:number, toolCalls?:number}[]} samples
 * @param {{modelSelection?:object, taskType?:string, options?:object}} input
 */
export function calibrateTurnBudget(baseBudget, samples, input = {}) {
  const base = baseBudget && typeof baseBudget === 'object' ? baseBudget : {};
  const options = { ...DEFAULT_BUDGET_CALIBRATION, ...(input.options && typeof input.options === 'object' ? input.options : {}) };
  const minSamples = Math.max(1, nonNegInt(options.minSamples, DEFAULT_BUDGET_CALIBRATION.minSamples));
  const safetyFactor = Math.max(1, positive(options.safetyFactor, DEFAULT_BUDGET_CALIBRATION.safetyFactor));
  const maxMultiplier = Math.max(1, positive(options.maxMultiplier, DEFAULT_BUDGET_CALIBRATION.maxMultiplier));
  const route = routeParts(input.modelSelection);
  const taskType = typeof input.taskType === 'string' && input.taskType ? input.taskType : 'general_task';
  const key = calibrationKey({ ...route, taskType });
  const matching = (Array.isArray(samples) ? samples : []).filter((sample) => {
    if (!sample || typeof sample !== 'object') return false;
    return String(sample.model ?? '') === String(route.model ?? '')
      && String(sample.effort ?? '') === String(route.effort ?? '')
      && String(sample.taskType ?? sample.task_type ?? '') === taskType;
  });
  if (!options.enabled || matching.length < minSamples) {
    return {
      ...base,
      calibration: {
        applied: false,
        reason: !options.enabled ? 'disabled' : 'cold_start',
        key,
        samples: matching.length,
        minSamples,
      },
    };
  }
  const baseCalls = nonNegInt(base.maxCalls, 0);
  const baseTokens = nonNegInt(base.maxTokens, 0);
  // 历史样本只统计真实轮消耗；0 次调用的样本不应把初始额度压到 0。
  const callValues = matching.map((sample) => Math.max(1, nonNegInt(sample.toolCalls ?? sample.tool_calls, 0)));
  const tokenValues = matching.map((sample) => Math.max(1, nonNegInt(sample.actualTokens ?? sample.actual_tokens, 0)));
  const p90Calls = Math.ceil(percentile90(callValues) * safetyFactor);
  const p90Tokens = Math.ceil(percentile90(tokenValues) * safetyFactor);
  const capCalls = baseCalls > 0 ? Math.ceil(baseCalls * maxMultiplier) : baseCalls;
  const capTokens = baseTokens > 0 ? Math.ceil(baseTokens * maxMultiplier) : baseTokens;
  const maxCalls = baseCalls > 0 ? Math.min(capCalls, Math.max(baseCalls, p90Calls)) : baseCalls;
  const maxTokens = baseTokens > 0 ? Math.min(capTokens, Math.max(baseTokens, p90Tokens)) : baseTokens;
  return {
    ...base,
    maxCalls,
    maxTokens,
    calibration: {
      applied: true,
      reason: 'p90',
      key,
      samples: matching.length,
      minSamples,
      safetyFactor,
      maxMultiplier,
      p90Calls,
      p90Tokens,
    },
  };
}
