import { effectiveForIntent, normalizeConfig } from './config.js';
import { dryRun } from './ops.js';
import { createRegistry } from './registry.js';

// 只重放最近的可见调用，限制一次配置预览占用宿主事件循环的时间。
export const IMPACT_SAMPLE_LIMIT = 100;

function evaluator(raw) {
  const config = normalizeConfig(raw);
  const registry = createRegistry(config.registryOverrides);
  return (entry) => {
    const tags = entry.intent_tags;
    const current = entry.budget_limit?.current;
    const quota = current ? {
      ...effectiveForIntent(config, tags).budget,
      usedCalls: current.calls,
      usedTokens: current.tokens,
    } : null;
    const result = dryRun(config, [], {
      registry, available: [entry.tool], intentTags: tags, quota,
      capabilitySet: Array.isArray(entry.capability_set) ? entry.capability_set : [],
    });
    return result.decisions.find((item) => item.tool === entry.tool)?.action;
  };
}

/** 使用相同的历史意图分别推演两份配置，不把历史结果当作当前策略的结果。 */
export function comparePolicyImpact(entries, beforeConfig, afterConfig) {
  const before = evaluator(beforeConfig);
  const after = evaluator(afterConfig);
  const impact = { sampled: 0, skipped: 0, unchanged: 0, allow: 0, ask: 0, deny: 0, examples: [] };
  for (let i = entries.length - 1; i >= 0 && impact.sampled < IMPACT_SAMPLE_LIMIT; i--) {
    const entry = entries[i];
    if (entry?.event !== 'tool_call') continue;
    impact.sampled++;
    const limit = entry.budget_limit;
    const budgetBlocked = limit || entry.deny_code === 'BUDGET_HARD_LIMIT' || /预算|租约|budget/i.test(entry.reason ?? '');
    const hasTurnSnapshot = limit?.scope === 'task_lease' && limit.source !== 'lease'
      && Number.isFinite(limit.current?.calls) && Number.isFinite(limit.current?.tokens);
    if (!entry.tool || !Array.isArray(entry.intent_tags) || !entry.intent_tags.length
      || entry.param_guard || entry.backend || (budgetBlocked && !hasTurnSnapshot)) {
      impact.skipped++;
      continue;
    }
    try {
      const from = before(entry);
      const to = after(entry);
      if (!from || !to) impact.skipped++;
      else if (from === to) impact.unchanged++;
      else {
        impact[to]++;
        if (impact.examples.length < 5) impact.examples.push({ seq: entry.seq, tool: entry.tool, from, to });
      }
    } catch {
      // 不完整的旧审计不能使整个配置预览失败。
      impact.skipped++;
    }
  }
  return impact;
}
