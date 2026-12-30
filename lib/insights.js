import { percentile90 } from './calibration.js';

/** 仅在已脱敏、按时间倒序的看板副本上关联结果。拒绝不等于工具执行失败。 */
export function linkOutcomes(audit) {
  const calls = new Map();
  for (let i = audit.length - 1; i >= 0; i--) {
    const row = audit[i];
    if (!row.call_id || !row.session_id) continue;
    const key = JSON.stringify([row.session_id, row.call_id]);
    if (row.event === 'tool_call') {
      if (row.decision === 'deny') calls.delete(key);
      else calls.set(key, row);
      continue;
    }
    const call = calls.get(key);
    if (!call || (row.tool && row.tool !== call.tool)) continue;
    if (row.event === 'reservation' && ['released', 'settled'].includes(row.decision)) {
      call.reservation_status = row.decision;
      if (row.decision === 'released') call.outcome = 'cancelled';
    }
    if (row.event === 'guard' && row.decision === 'warn') call.guard_warning = true;
    if (row.event === 'guard' && row.decision === 'deny') call.outcome = 'blocked';
    if (row.event === 'tool_result') {
      if (row.is_error === true || row.decision === 'error') call.outcome = 'failed';
      else if (row.is_error === false || row.decision === 'success') call.outcome = 'success';
    }
    if (call.outcome) calls.delete(key);
  }
}

/** 分数只解释当前轮最近的已知结果；不因正常重复读文件或用户取消审批扣分。 */
export function taskHealth(calls, budget) {
  const known = calls.filter((item) => item.decision === 'deny' || ['success', 'failed', 'blocked'].includes(item.outcome)).slice(0, 20);
  if (!known.length) return null;
  const failures = known.filter((item) => item.outcome === 'failed').length;
  const denied = known.filter((item) => item.decision === 'deny' || item.outcome === 'blocked').length;
  let retries = 0;
  for (let i = 1; i < known.length; i++) {
    if (known[i].tool === known[i - 1].tool && known[i].outcome !== 'success' && known[i - 1].outcome !== 'success') retries++;
  }
  const deductions = [];
  const add = (points, label) => { if (points > 0) deductions.push({ points, label }); };
  add(Math.round(45 * failures / known.length), `执行失败 ${failures} 次`);
  add(Math.round(30 * denied / known.length), `策略拦截 ${denied} 次`);
  add(Math.min(20, retries * 5), `连续未成功的同名工具调用 ${retries} 次`);
  if (budget?.ratio >= 1) add(20, '本轮额度已用完');
  else if (budget?.ratio >= 0.8) add(10, '本轮额度已用至少 80%');
  const score = Math.max(0, 100 - deductions.reduce((sum, item) => sum + item.points, 0));
  return { score, samples: known.length, failures, denied, retries, deductions };
}

/** 使用同会话已计费调用的估算分布，不用整轮实报代替单次工具成本。 */
export function forecastCalls(costs, session, periods) {
  const layers = [
    ['本轮', session.budget], ['会话树', session.sessionBudget],
    ['今日', periods?.day], ['本月', periods?.month],
  ].filter(([, quota]) => quota && Number.isFinite(quota.remainingCalls) && Number.isFinite(quota.remainingTokens));
  if (!layers.length || costs.length < 5) return { samples: costs.length, available: false };
  const mean = Math.ceil(costs.reduce((value, cost) => value + cost, 0) / costs.length);
  if (!mean) return { samples: costs.length, available: false };
  const p90 = Math.max(1, percentile90(costs));
  const estimate = (cost) => Math.min(...layers.map(([, quota]) =>
    Math.min(quota.remainingCalls, Math.floor(quota.remainingTokens / cost))));
  const typical = estimate(mean);
  const conservative = estimate(Math.max(p90, mean));
  const limiting = layers.find(([, quota]) =>
    Math.min(quota.remainingCalls, Math.floor(quota.remainingTokens / mean)) === typical);
  return {
    available: true, samples: costs.length, mean, p90, typical, conservative,
    limiting: limiting[0] + (limiting[1].remainingCalls === typical ? '次数' : ' Token'),
    risk: conservative <= 2 ? 'high' : conservative <= 5 ? 'medium' : 'low',
  };
}
