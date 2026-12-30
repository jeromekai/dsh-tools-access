// 每个 Agent 仅保留少量运行元数据，随会话状态释放。禁止存储参数、消息或工具输出。
const activity = new WeakMap();
const WINDOW_MS = 5 * 60_000;
const SLOW_MS = 2 * 60_000;
const MAX_PENDING = 128;
const MAX_RECENT = 48;

function finish(runtime, tool, status, now, startedAt = now) {
  runtime.recent.push({ tool, status, at: now, durationMs: Math.max(0, now - startedAt) });
  if (runtime.recent.length > MAX_RECENT) runtime.recent.shift();
}

/** 只观察判定和结果，不参与授权。没有调用 ID 时不能可靠地匹配并发结果。 */
export function observeActivity(state, event, data, now = Date.now()) {
  if (!state || !['tool_call', 'tool_result', 'guard', 'reservation', 'budget_renewal'].includes(event)) return;
  let runtime = activity.get(state);
  if (!runtime) {
    runtime = { pending: new Map(), recent: [], renewedAt: null };
    activity.set(state, runtime);
  }
  if (event === 'budget_renewal') {
    runtime.renewedAt = now;
    return;
  }
  const id = data.call_id;
  const pending = runtime.pending.get(id);
  if (event === 'tool_call') {
    const tool = typeof data.tool === 'string' ? data.tool.slice(0, 120) : '';
    if (!tool) return;
    if (data.decision === 'deny') {
      finish(runtime, tool, 'denied', now);
    } else if (typeof id === 'string' && id && !pending) {
      runtime.pending.set(id, {
        tool, status: data.decision === 'ask' ? 'approval' : 'running',
        startedAt: now, turn: state.turn ?? null,
      });
      if (runtime.pending.size > MAX_PENDING) runtime.pending.delete(runtime.pending.keys().next().value);
    }
    return;
  }
  if (!pending) return;
  if (event === 'guard' && data.decision === 'allow' && pending.status === 'approval') {
    // 人工审批等待时间不应计入工具运行耗时。
    pending.startedAt = now;
    pending.status = 'running';
    return;
  }
  let status;
  if (event === 'guard' && data.decision === 'deny') status = 'denied';
  if (event === 'reservation' && data.decision === 'released') status = 'cancelled';
  if (event === 'tool_result') status = data.is_error ? 'failed' : 'success';
  if (!status) return;
  runtime.pending.delete(id);
  finish(runtime, pending.tool, status, now, pending.startedAt);
}

/** 只读取内存，不扫描审计或账本。异常按同一会话、同一工具的完成顺序判断。 */
export function activitySnapshot(states, hidden, now = Date.now()) {
  const tasks = [];
  const alerts = [];
  const recent = [];
  let running = 0;
  let approval = 0;
  for (const [id, state] of states ?? []) {
    const runtime = activity.get(state);
    if (!runtime || state.disposed || hidden(id, state.sessionId)) continue;
    const sessionId = String(state.sessionId ?? id).slice(0, 200);
    for (const call of runtime.pending.values()) {
      const elapsedMs = Math.max(0, now - call.startedAt);
      if (call.status === 'approval') approval++;
      else running++;
      tasks.push({ ...call, sessionId, elapsedMs });
      if (elapsedMs >= SLOW_MS) {
        alerts.push({ sessionId, tool: call.tool, type: call.status === 'approval' ? 'waiting' : 'slow', at: call.startedAt });
      }
    }
    const streaks = new Map();
    for (const item of runtime.recent) {
      if (now - item.at > WINDOW_MS) continue;
      recent.push({ ...item, sessionId });
      const last = streaks.get(item.tool);
      const count = last?.status === item.status ? last.count + 1 : 1;
      streaks.set(item.tool, { status: item.status, count, at: item.at });
    }
    for (const [tool, item] of streaks) {
      if (item.count >= 3 && ['failed', 'denied'].includes(item.status)) {
        alerts.push({ sessionId, tool, type: item.status, count: item.count, at: item.at });
      }
    }
    if (state.budgetRenewals >= 3 && runtime.renewedAt != null && now - runtime.renewedAt <= WINDOW_MS) {
      alerts.push({ sessionId, type: 'renewals', count: state.budgetRenewals, at: runtime.renewedAt });
    }
  }
  const newest = (a, b) => b.at - a.at;
  return {
    generatedAt: new Date(now).toISOString(), running, approval, alertCount: alerts.length,
    tasks: tasks.sort((a, b) => a.startedAt - b.startedAt).slice(0, 50),
    alerts: alerts.sort(newest).slice(0, 12),
    recent: recent.sort(newest).slice(0, 12),
  };
}
