/**
 * 纠偏建议 → 可粘贴的完整配置覆盖块 + 可读 diff。
 *
 * DSH 的 loader patch 语义：带 id 的覆盖块会把该行的 config 整体替换、不做深合并
 * （见 Cordis composition reference：config is replaced wholesale, never deep-merged）。
 * 因此这里输出「当前完整配置 + 建议补丁」的结果，而不是局部片段；
 * 局部片段仍由 remediation.patch 提供，只用于阅读变更项。
 *
 * 纯函数：不写配置、不写审计、不调用工具；只读入参与一条审计记录。
 */

import { normalizeConfig, validateConfig } from './config.js';
import { buildRemediation, mergePatch, renderPatchYaml } from './remediation.js';
import { createRegistry } from './registry.js';
import { comparePolicyImpact } from './policy-impact.js';
import { validPersonalRule, parseIntentDetailed } from './intent.js';
import { dryRun } from './ops.js';

export const APPLY_PLUGIN_ID = 'tools-access';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
    const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

/** 递归列出两棵配置树的叶子级差异（数组视为叶子整体比较）。 */
/**
 * 列出两棵配置树的叶子级差异（数组视为叶子整体比较）。
 * @returns {{path: string, kind: 'add'|'change'|'remove', before: any, after: any}[]}
 */
export function diffConfigObjects(before, after) {
  const out = [];
  collectChanges(before, after, '', out);
  return out;
}

function collectChanges(before, after, path, out) {
  if (deepEqual(before, after)) return;
  const beforeIsObject = isPlainObject(before);
  const afterIsObject = isPlainObject(after);
  if (after === undefined) {
    out.push({ path: path || '(root)', kind: 'remove', before });
    return;
  }
  if (afterIsObject && (beforeIsObject || before === undefined)) {
    const left = beforeIsObject ? before : {};
    const keys = [...new Set([...Object.keys(left), ...Object.keys(after)])].filter((key) => left[key] !== undefined || after[key] !== undefined);
    if (keys.length === 0) {
      out.push({ path: path || '(root)', kind: before === undefined ? 'add' : 'change', before, after });
      return;
    }
    for (const key of keys) {
      const nextPath = path ? `${path}.${key}` : key;
      const hasBefore = Object.prototype.hasOwnProperty.call(left, key);
      const hasAfter = Object.prototype.hasOwnProperty.call(after, key);
      if (!hasAfter) out.push({ path: nextPath, kind: 'remove', before: left[key] });
      else collectChanges(hasBefore ? left[key] : undefined, after[key], nextPath, out);
    }
    return;
  }
  out.push({
    path: path || '(root)',
    kind: before === undefined ? 'add' : (after === undefined ? 'remove' : 'change'),
    before,
    after,
  });
}

function toLines(text) {
  if (!text) return [];
  return String(text).split('\n');
}

/** 行级 LCS diff；配置过大时退化为整段替换，避免消耗过多内存。 */
function diffOps(a, b) {
  const n = a.length;
  const m = b.length;
  const ops = [];
  if (n === 0) {
    for (const line of b) ops.push({ type: 'ins', line });
    return ops;
  }
  if (m === 0) {
    for (const line of a) ops.push({ type: 'del', line });
    return ops;
  }
  if ((n + 1) * (m + 1) > 2_000_000) {
    for (const line of a) ops.push({ type: 'del', line });
    for (const line of b) ops.push({ type: 'ins', line });
    return ops;
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', line: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', line: a[i] });
      i += 1;
    } else {
      ops.push({ type: 'ins', line: b[j] });
      j += 1;
    }
  }
  while (i < n) ops.push({ type: 'del', line: a[i++] });
  while (j < m) ops.push({ type: 'ins', line: b[j++] });
  return ops;
}

/**
 * 生成 unified 风格的文本 diff（hunk 带 3 行上下文）。
 * @param {string[]|string} beforeLines
 * @param {string[]|string} afterLines
 * @returns {string} 无差异时返回空串
 */
export function buildUnifiedDiff(beforeLines, afterLines, { context = 3, beforeLabel = '当前配置', afterLabel = '应用建议后的配置' } = {}) {
  const a = Array.isArray(beforeLines) ? beforeLines : toLines(beforeLines);
  const b = Array.isArray(afterLines) ? afterLines : toLines(afterLines);
  const ops = diffOps(a, b);
  const changeIdx = [];
  ops.forEach((op, index) => { if (op.type !== 'equal') changeIdx.push(index); });
  if (changeIdx.length === 0) return '';

  const ranges = [];
  let start = Math.max(0, changeIdx[0] - context);
  let end = Math.min(ops.length - 1, changeIdx[0] + context);
  for (let k = 1; k < changeIdx.length; k += 1) {
    const nextStart = Math.max(0, changeIdx[k] - context);
    const nextEnd = Math.min(ops.length - 1, changeIdx[k] + context);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      ranges.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  ranges.push([start, end]);

  const lines = [`--- ${beforeLabel}`, `+++ ${afterLabel}`];
  for (const [rangeStart, rangeEnd] of ranges) {
    let oldBefore = 0;
    let newBefore = 0;
    for (let k = 0; k < rangeStart; k += 1) {
      if (ops[k].type !== 'ins') oldBefore += 1;
      if (ops[k].type !== 'del') newBefore += 1;
    }
    let oldCount = 0;
    let newCount = 0;
    for (let k = rangeStart; k <= rangeEnd; k += 1) {
      if (ops[k].type !== 'ins') oldCount += 1;
      if (ops[k].type !== 'del') newCount += 1;
    }
    const oldStart = oldCount === 0 ? oldBefore : oldBefore + 1;
    const newStart = newCount === 0 ? newBefore : newBefore + 1;
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (let k = rangeStart; k <= rangeEnd; k += 1) {
      const op = ops[k];
      const prefix = op.type === 'equal' ? ' ' : (op.type === 'del' ? '-' : '+');
      lines.push(prefix + op.line);
    }
  }
  return lines.join('\n');
}

function safeId(text) {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(text) ? text : JSON.stringify(text);
}

/**
 * 渲染可直接追加到 profile `cordis.patch.yml` 末尾的覆盖块。
 * 只包含 `id` 与 `config`：不写 `name`，因此保留现有插件行的名称/来源。
 */
export function renderOverrideBlock(config, pluginId = APPLY_PLUGIN_ID) {
  const body = renderPatchYaml(config) || '{}';
  const indented = body.split('\n').map((line) => `    ${line}`).join('\n');
  return [
    '# 工具访问策略覆盖块：整段追加到 profile 的 cordis.patch.yml 末尾，或替换已有的 tools-access 覆盖块。',
    '# 覆盖块的 config 会整体替换该插件行的配置（不会与现有配置深合并），所以这里给出完整配置。',
    `- id: ${safeId(String(pluginId || APPLY_PLUGIN_ID))}`,
    '  config:',
    indented,
    '',
  ].join('\n');
}

/**
 * 为一条审计记录生成「配置 diff + 完整覆盖块」方案。
 *
 * @param {object} entry 审计条目（tool_call + deny 才有意义）
 * @param {{config?: object, rawConfig?: object, registry?: object, pluginId?: string, remediation?: object, entries?: object[]}} [context]
 *   config/rawConfig：当前生效的原始配置（未经 normalize 的宿主传入值优先）；
 *   registry：可复用宿主注册表；remediation：可传入已算好的纠偏建议，避免重复计算。
 * @returns {object} available=false 时带 reason；available=true 时带 changes / diff / applyYaml / validation / warnings
 */
export function buildApplyPlan(entry, context = {}) {
  if (!entry || typeof entry !== 'object') {
    return { available: false, seq: null, reason: '缺少调用记录，无法生成配置建议。' };
  }
  const seq = entry.seq ?? null;
  const baseConfig = isPlainObject(context.rawConfig)
    ? context.rawConfig
    : (isPlainObject(context.config) ? context.config : {});
  const normalizedBase = normalizeConfig(baseConfig);
  const registry = context.registry ?? createRegistry(normalizedBase.registryOverrides);
  const remediation = context.remediation ?? buildRemediation(entry, { config: normalizedBase, registry });
  if (!remediation) {
    return { available: false, seq, reason: '这条记录不是被拒绝的工具调用，或没有可用的修复建议。' };
  }
  if (!remediation.patch) {
    return {
      available: false,
      seq,
      code: remediation.code,
      title: remediation.title,
      reason: remediation.explanation || '这条拒绝没有可应用的配置补丁。',
    };
  }

  const after = mergePatch(baseConfig, remediation.patch);
  const validation = validateConfig(after);
  if (!validation.ok) {
    return {
      available: false,
      seq,
      code: remediation.code,
      title: remediation.title,
      reason: '按建议修改后的配置未通过校验，已拒绝输出可粘贴片段。',
      errors: validation.errors,
    };
  }

  const warnings = [];
  if (remediation.verification?.improved === false) warnings.push(remediation.verification.summary);
  const normalizedAfter = normalizeConfig(after);
  const verifiedCandidate = normalizeConfig(mergePatch(normalizedBase, remediation.patch));
  if (!deepEqual(normalizedAfter, verifiedCandidate)) {
    warnings.push('合并到当前配置后的语义与 dryRun 预验证所用配置存在差异，建议先在「调用预演」里复核。');
  }
  if (validation.warnings.length > 0) {
    warnings.push(...validation.warnings);
  }

  const changes = diffConfigObjects(baseConfig, after);
  const noop = changes.length === 0;
  if (noop) warnings.push('当前配置已包含这条建议，无需重复应用。');

  const diff = buildUnifiedDiff(toLines(renderPatchYaml(baseConfig)), toLines(renderPatchYaml(after)));
  const pluginId = typeof context.pluginId === 'string' && context.pluginId ? context.pluginId : APPLY_PLUGIN_ID;
  return {
    available: true,
    seq,
    tool: typeof entry.tool === 'string' ? entry.tool : null,
    code: remediation.code,
    title: remediation.title,
    pluginId,
    noop,
    changes,
    diff,
    applyYaml: renderOverrideBlock(after, pluginId),
    validation: { ok: true, warnings: validation.warnings },
    warnings,
    verification: remediation.verification ?? null,
    impact: context.entries ? comparePolicyImpact(context.entries, baseConfig, after) : null,
  };
}

/**
 * 回滚方案：把某个历史版本的完整配置与当前生效配置对比，生成可粘贴的覆盖块。
 * 纯函数、只读；不会写配置或写历史。
 *
 * @param {{currentConfig?: object, targetConfig?: object, targetId?: string|null, currentId?: string|null, pluginId?: string, entries?: object[]}} [options]
 */
export function buildRollbackPlan({
  currentConfig = {},
  targetConfig = null,
  targetId = null,
  currentId = null,
  pluginId = APPLY_PLUGIN_ID,
  entries = null,
} = {}) {
  if (!isPlainObject(targetConfig)) {
    return { available: false, targetId, currentId, reason: '目标版本不存在，或已从历史记录中裁剪。' };
  }
  return targetPlan({ currentConfig, targetConfig, targetId, currentId, pluginId, entries, noopText: '目标版本与当前生效配置一致，无需回滚。' });
}

/** 只允许选择服务端内置模板，不接收客户端提交的任意配置。 */
export const POLICY_TEMPLATES = [
  { id: 'simple_qa', name: '日常问答', maxCalls: 12, maxTokens: 12000 },
  { id: 'coding', name: '编程开发', maxCalls: 80, maxTokens: 80000 },
  { id: 'research', name: '深度调研', maxCalls: 100, maxTokens: 120000 },
  { id: 'multi_agent', name: '多 Agent 协作', maxCalls: 40, maxTokens: 60000 },
  { id: 'economy', name: '节省用量' },
];

export function buildTemplatePlan(id, currentConfig = {}, entries = []) {
  const template = POLICY_TEMPLATES.find((item) => item.id === id);
  if (!template) return null;
  const { maxCalls, maxTokens } = template;
  const patch = id === 'economy'
    ? (normalizeConfig(currentConfig).budgetRenewal.enabled ? { budgetRenewal: { enabled: false } } : {})
    : { scenarios: { [id]: { budget: { maxCalls, maxTokens } } } };
  const targetConfig = mergePatch(currentConfig, patch);
  const plan = targetPlan({
    currentConfig, targetConfig, targetId: id, currentId: null, pluginId: APPLY_PLUGIN_ID, entries,
    noopText: '当前配置已包含此模板，无需重复应用。',
  });
  if (plan.available && !plan.noop && id !== 'economy') {
    const config = normalizeConfig(targetConfig);
    if (config.budgetRenewal.enabled) plan.warnings.push('模板设置的是初始额度，自动续期仍然生效。');
    if (!Object.hasOwn(currentConfig.scenarios ?? {}, id)) {
      plan.warnings.push('新增场景可能改变多意图任务的场景选择，请检查回放中的权限和审批变化。');
    }
  }
  return plan;
}

/** 反馈由浏览器保管。只接受可见审计中能复核的轮次，不把反馈写回配置或历史。 */
export function buildIntentPlan({ phrase, feedback } = {}, currentConfig = {}, entries = []) {
  const unavailable = (reason) => ({ available: false, reason });
  if (!Array.isArray(feedback) || !feedback.length || feedback.length > 100) return unavailable('请先保存意图纠正。');
  const votes = new Map();
  for (const item of feedback) {
    if (Number.isInteger(item?.seq) && typeof item.ts === 'string') votes.set(item.seq, item);
  }
  const tags = new Set(feedback.map((item) => item?.tag));
  if (tags.size !== 1) return unavailable('同一短语的反馈存在分歧，请先检查或撤销冲突记录。');
  const [tag] = tags;
  const rule = { phrase, tag };
  if (!validPersonalRule(rule)) return unavailable('该短语或标签只支持记录反馈，不生成规则。可选普通任务标签和 2–24 字的非条件、非否定短语。');
  const config = normalizeConfig(currentConfig);
  if (config.personalRules.some((item) => item.phrase.toLowerCase() === phrase.toLowerCase())) {
    return unavailable('当前配置已有该短语，请在配置中检查原规则。');
  }
  const personalRules = [...config.personalRules, rule];
  if (personalRules.length > 32) return unavailable('已达到 32 条个人规则上限。');
  const turns = new Map();
  for (const entry of entries) {
    const vote = votes.get(entry.seq);
    if (!vote || entry.ts !== vote.ts || !entry.session_id || entry.turn == null
      || !['intent', 'tool_call'].includes(entry.event) || !Array.isArray(entry.intent_tags)
      || !entry.intent_tags.length || entry.intent_tags.some((value) => !['simple_qa', 'general_task'].includes(value))) continue;
    const text = entry.user_input_summary;
    if (typeof text !== 'string' || !text.toLowerCase().includes(phrase.toLowerCase())) continue;
    const parsed = parseIntentDetailed(text, { version: config.intentVersion, personalRules });
    if (!parsed.details.some((detail) => detail.source === 'personal' && detail.tag === tag)) continue;
    turns.set(JSON.stringify([entry.session_id, entry.turn]), text);
  }
  if (turns.size < 2) return unavailable(`可复核的泛化任务有 ${turns.size} 轮。至少需要两轮同一短语、同一标签的反馈。`);
  const targetConfig = { ...currentConfig, personalRules };
  const plan = targetPlan({ currentConfig, targetConfig, targetId: 'personal', pluginId: APPLY_PLUGIN_ID, entries: null });
  if (!plan.available) return plan;
  // 标签规则会改变输入解析，不能沿用固定历史标签的回放。逐条用摘要做对照预演。
  const changed = new Set();
  for (const text of new Set(turns.values())) {
    const before = dryRun(currentConfig, text);
    const after = dryRun(targetConfig, text);
    const old = new Map(before.decisions.map((item) => [item.tool, item.action]));
    for (const item of after.decisions) {
      if (old.get(item.tool) !== item.action) changed.add(`${item.tool}：${old.get(item.tool)} → ${item.action}`);
    }
  }
  plan.evidence = { turns: turns.size, tag, changed: [...changed] };
  plan.warnings.push('仅使用历史摘要预演，不能还原完整上下文。新规则可能改变可用工具，确认后再手动应用。');
  return plan;
}

function targetPlan({ currentConfig, targetConfig, targetId, currentId, pluginId, entries, noopText }) {
  const validation = validateConfig(targetConfig);
  if (!validation.ok) {
    return {
      available: false,
      targetId,
      currentId,
      reason: '目标配置未通过校验，已拒绝输出可粘贴片段。',
      errors: validation.errors,
    };
  }
  const baseConfig = isPlainObject(currentConfig) ? currentConfig : {};
  const changes = diffConfigObjects(baseConfig, targetConfig);
  const noop = changes.length === 0;
  const warnings = [];
  if (noop) warnings.push(noopText);
  if (validation.warnings.length > 0) warnings.push(...validation.warnings);
  const diff = buildUnifiedDiff(renderPatchYaml(baseConfig), renderPatchYaml(targetConfig));
  return {
    available: true,
    targetId,
    currentId,
    pluginId,
    noop,
    changes,
    diff,
    applyYaml: renderOverrideBlock(targetConfig, pluginId),
    impact: entries ? comparePolicyImpact(entries, baseConfig, targetConfig) : null,
    validation: { ok: true, warnings: validation.warnings },
    warnings,
  };
}
