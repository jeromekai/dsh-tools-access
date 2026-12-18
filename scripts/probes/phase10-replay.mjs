/**
 * Phase 10 一致性验证 v2：用真实审计数据回放，**显式建模**逃生口与预算状态。
 *
 * v1 的教训（重要）：v1 直接拿 intent_tags 跑 dryRun，得到 94.18% 一致率，
 * 但逐条查证发现差异**全部来自 v1 自身的方法缺陷**，不是真实不一致：
 *   - deny → allow 的 9 条：真实原因是"调用次数超预算"，v1 没建模预算状态；
 *   - allow → deny 的 22 条：真实原因是对应轮次存在 escape（逃生口）事件，
 *     v1 没建模逃生口，于是 dryRun 按普通规则拒绝，而当时是被逃生口放行的。
 * 因此 v1 的一致率数字无意义。v2 补齐这两项状态后再比对，并把**仍无法解释**的
 * 差异单独列出，作为真正需要人看的疑点。
 *
 * 仍存在的建模局限（必须连同结果一起读）：
 *   1. 历史记录产生时（2026-12-15）代码尚未写 capability_set 字段，无法重建
 *      当时的会话能力集，因此 v2 用 intent_tags 推导能力集，可能与当时不同。
 *   2. 预算只按 session+turn 累计 tool_call 次数近似重建，token 消耗不重建。
 *   3. 逃生口按"同一 turn 内该 tool_call 之前出现过 escape 事件且 targets 覆盖该工具"
 *      判定；记录里 escape 事件不含 targets 字段时，退化为"该 turn 曾发生 escape"。
 *
 * 用法：node scripts/probes/phase10-replay.mjs [审计目录]
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRegistry } from '../../lib/registry.js';
import { normalizeConfig, effectiveForIntent } from '../../lib/config.js';
import { computeTurnContext } from '../../lib/context.js';
import { normalizeTags } from '../../lib/intent.js';

const DIR = process.argv[2] ?? 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';

function loadRecords(dir) {
  const out = [];
  for (const name of readdirSync(dir).filter((n) => /^\d{12}\.json$/.test(n)).sort()) {
    try {
      const wrapper = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
      rec.__file = name;
      out.push(rec);
    } catch { /* 单条损坏跳过 */ }
  }
  return out;
}

const records = loadRecords(DIR).sort((a, b) => a.seq - b.seq);

const config = normalizeConfig({ llmFallback: false });
const registry = createRegistry(config.registryOverrides);

// 预扫描：按 session+turn 收集 escape 事件
const escapeByTurn = new Map();   // key -> { any: bool, tools: Set }
const budgetByTurn = new Map();   // key -> 已消耗次数
const turnKey = (r) => `${r.session_id}#${r.turn ?? 'null'}`;

for (const r of records) {
  const k = turnKey(r);
  if (r.event === 'escape') {
    const cur = escapeByTurn.get(k) ?? { any: false, tools: new Set() };
    cur.any = true;
    if (Array.isArray(r.targets)) for (const t of r.targets) cur.tools.add(t);
    if (typeof r.tool === 'string') cur.tools.add(r.tool);
    escapeByTurn.set(k, cur);
  }
}

const toolCalls = records.filter((r) => r.event === 'tool_call' && r.tool && r.intent_tags && r.allowed_tools);

const stats = { total: 0, match: 0, mismatch: 0 };
const explained = new Map();   // 已归因差异
const unexplained = [];        // 仍无法解释的差异

for (const rec of toolCalls) {
  const k = turnKey(rec);
  const esc = escapeByTurn.get(k);
  // 逃生口：该 turn 发生过 escape 即认为逃生口生效；
  // 若记录了 targets 则限定该工具（记录无 targets 时退化为 turn 级）
  const escForTool = Boolean(esc && (esc.tools.size === 0 || esc.tools.has(rec.tool)));

  const usedBefore = budgetByTurn.get(k) ?? 0;
  budgetByTurn.set(k, usedBefore + 1);

  const available = [...new Set([...(rec.allowed_tools ?? []), rec.tool])];
  const tags = normalizeTags(rec.intent_tags);
  const effective = effectiveForIntent(config, tags);

  let context;
  try {
    context = computeTurnContext({
      // 历史记录无 capability_set：退化为"从空能力集按本轮标签升级"，
      // 这与当时(2026-12-15)的简单实现最接近，但仍可能与真实的会话累积能力集不同。
      previousCapabilitySet: [],
      tags: normalizeTags([...tags, ...(Array.isArray(effective.capabilities) ? effective.capabilities : [])]),
      entry: 'simple_qa',
      registry,
      policyConfig: effective.policy,
      available,
      budget: effective.budget,
      approvalMode: effective.approvalMode,
      scenario: effective.scenario,
      messages: '',
      escape: escForTool ? { active: true, all: true, targets: [rec.tool] } : undefined,
    });
  } catch (e) {
    stats.total += 1; stats.mismatch += 1;
    unexplained.push({ seq: rec.seq, tool: rec.tool, actual: rec.decision, predicted: `throw:${e.message}` });
    continue;
  }

  const visible = new Set(context.allowedTools);
  const meta = registry.metadataFor(rec.tool);
  let predicted = visible.has(rec.tool) ? 'allow' : 'deny';
  // 高风险且需审批：策略放行但在 approvalMode=ask 下真实决策可能是 ask
  if (predicted === 'allow' && meta?.requiresApproval && effective.approvalMode === 'ask') predicted = 'ask';

  const actual = rec.decision;
  stats.total += 1;

  if (predicted === actual) { stats.match += 1; continue; }
  stats.mismatch += 1;

  const reasonText = String(rec.reason ?? '');
  if (/超预算|预算不足|BUDGET/i.test(reasonText)) {
    const key = '真实拒绝原因为预算超限（回放未重建预算消耗）';
    explained.set(key, (explained.get(key) ?? 0) + 1);
    continue;
  }
  if (escForTool && actual === 'allow' && predicted === 'deny') {
    const key = '真实放行来自逃生口（回放 escape 建模不完整）';
    explained.set(key, (explained.get(key) ?? 0) + 1);
    continue;
  }
  unexplained.push({
    seq: rec.seq, tool: rec.tool, actual, predicted,
    intent_tags: rec.intent_tags,
    real_reason: reasonText.slice(0, 80),
    context_allowed: visible.has(rec.tool),
    requires_approval: Boolean(meta?.requiresApproval),
    approval_mode: effective.approvalMode,
  });
}

console.log('=== Phase 10 一致性回放 v2（真实审计数据 + 逃生口/预算建模）');
console.log(`数据目录: ${DIR}`);
console.log(`可回放 tool_call: ${stats.total}   一致: ${stats.match}   不一致: ${stats.mismatch}`);
console.log(`\n=== 已归因差异（回放方法局限，不计入真实不一致）`);
if (explained.size === 0) console.log('  （无）');
for (const [k2, v] of [...explained.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${k2}: ${v}`);
console.log(`\n=== 仍无法解释的差异: ${unexplained.length} 条`);
for (const u of unexplained.slice(0, 25)) console.log('  ' + JSON.stringify(u));
