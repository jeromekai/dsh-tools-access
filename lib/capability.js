/**
 * Phase 10A：会话能力集（capability set）。
 * 能力标签与意图标签同一套词表；能力集在会话内单向升级（只增不减）。
 */

import { INTENT_TAGS, normalizeTags } from './intent.js';
import { createRegistry } from './registry.js';

export const CAPABILITY_TAGS = INTENT_TAGS;

/**
 * 入口/模式默认能力集（⑩）。
 * cli/web/api/cron 四档入口默认均只含 simple_qa，不含 shell/agent_teams 等高风险能力；
 * 入口能力集只可被单向升级。旧 simple_qa/general_task/multi_agent 档位保留兼容。
 *
 * `approvalMode` 是四档入口的**真实差异点**：api/cron 没有交互用户可点批准，
 * 高风险工具只能 deny（问也问不到人），cli/web 才有 `ask` 的余地。
 * `config.approvalMode` 显式配置优先于入口默认，入口默认只在未显式配置时生效。
 */
export const ENTRY_PROFILES = Object.freeze({
  cli: Object.freeze({ label: 'CLI 入口', capabilities: Object.freeze(['simple_qa']), approvalMode: 'ask' }),
  web: Object.freeze({ label: 'Web 入口', capabilities: Object.freeze(['simple_qa']), approvalMode: 'ask' }),
  api: Object.freeze({ label: 'API 入口', capabilities: Object.freeze(['simple_qa']), approvalMode: 'deny' }),
  cron: Object.freeze({ label: 'Cron 入口', capabilities: Object.freeze(['simple_qa']), approvalMode: 'deny' }),
  simple_qa: Object.freeze({ label: '简单问答', capabilities: Object.freeze(['simple_qa']), approvalMode: 'ask' }),
  general_task: Object.freeze({ label: '通用任务', capabilities: Object.freeze(['general_task']), approvalMode: 'ask' }),
  multi_agent: Object.freeze({ label: '多 Agent', capabilities: Object.freeze(['multi_agent']), approvalMode: 'ask' }),
});

export const DEFAULT_ENTRY = 'cli';

export function entryProfile(entry = DEFAULT_ENTRY) {
  return ENTRY_PROFILES[entry] ?? ENTRY_PROFILES[DEFAULT_ENTRY];
}

/** 入口默认审批模式：无交互用户可审批的入口（api/cron）默认 deny。 */
export function entryApprovalMode(entry = DEFAULT_ENTRY) {
  return entryProfile(entry).approvalMode ?? 'ask';
}

/** 规范化能力集：只保留已知能力标签；空集合回退到入口默认。 */
export function normalizeCapabilitySet(input, entry = DEFAULT_ENTRY) {
  const raw = input instanceof Set ? [...input] : Array.isArray(input) ? input : typeof input === 'string' ? [input] : [];
  const tags = normalizeTags(raw);
  if (tags.length > 0) return tags;
  return normalizeTags(entryProfile(entry).capabilities);
}

/** 入口默认能力集。 */
export function initialCapabilitySet(entry = DEFAULT_ENTRY) {
  return normalizeTags(entryProfile(entry).capabilities);
}

/**
 * 单向升级：只把请求的新能力并入当前能力集，不删除已授予能力。
 * @returns {{capabilitySet:string[], added:string[], upgraded:boolean}}
 */
export function upgradeCapabilitySet(current, requested) {
  const base = normalizeCapabilitySet(current);
  const wanted = normalizeTags(Array.isArray(requested) ? requested : []);
  const next = normalizeTags([...base, ...wanted]);
  const baseSet = new Set(base);
  const added = next.filter((tag) => !baseSet.has(tag));
  return { capabilitySet: next, added, upgraded: added.length > 0 };
}

/** 显式多 Agent 能力只能由 multi_agent / parallel 意图请求升级（由策略与意图共同约束）。 */
export function canUpgradeToMultiAgent(requestedTags = []) {
  const tags = normalizeTags(requestedTags);
  return tags.includes('multi_agent') || tags.includes('parallel');
}

/**
 * scenarios 兼容映射：场景名视为能力配置；支持新增 capabilities 字段。
 * @returns {{name:string, capabilities:string[]}|null}
 */
export function scenarioCapabilityProfile(name, scenario = {}) {
  if (!name) return null;
  const caps = Array.isArray(scenario?.capabilities)
    ? normalizeTags(scenario.capabilities)
    : INTENT_TAGS.includes(name) ? [name] : normalizeTags([name]);
  if (name === 'default' && caps.length === 0) return { name, capabilities: [] };
  return { name, capabilities: caps };
}

/** 把旧 scenarios 配置映射为 capability profile 表（保留 default 键）。 */
export function buildCapabilityProfiles(scenarios = {}) {
  const out = {};
  if (!scenarios || typeof scenarios !== 'object') return out;
  for (const [name, scenario] of Object.entries(scenarios)) {
    const profile = scenarioCapabilityProfile(name, scenario);
    if (profile) out[name] = profile;
  }
  return out;
}

/** 记录规则命中/兜底/用户覆盖统计（Phase 11A 规则健康度）。 */
export function capabilitySummary(capabilitySet) {
  return normalizeCapabilitySet(capabilitySet);
}

/**
 * Phase 10D 防御性能力校验（纯函数）：
 * 检查 allowedTools 中是否存在当前 capabilitySet 未授予的工具。
 * - enforce：存在违规则 deny；
 * - warn：记录告警但放行（灰度回滚）。
 * 当前流程中 allowedTools 与 capabilitySet 同源，该分支数学不可达，保留为上游变更防御。
 * @param {string|Iterable<string>} allowedTools 可见/允许工具集合
 * @param {string[]|Set<string>} capabilitySet 当前能力集
 * @param {'enforce'|'warn'} [mode] 校验模式
 * @param {object} [registry] 可选工具元数据注册表（默认内置 registry）
 */
export function checkCapabilityGuard(allowedTools, capabilitySet, mode = 'enforce', registry) {
  const reg = registry ?? createRegistry();
  const names = typeof allowedTools === 'string'
    ? [allowedTools]
    : allowedTools instanceof Set
      ? [...allowedTools]
      : Array.isArray(allowedTools)
        ? allowedTools
        : [];
  const caps = normalizeTags(capabilitySet);
  const violations = [];
  for (const tool of names) {
    if (typeof tool !== 'string' || !tool) continue;
    const meta = reg.metadataFor(tool);
    const required = Array.isArray(meta?.requiresIntent) ? meta.requiresIntent : [];
    if (required.length > 0 && !required.some((tag) => caps.includes(tag))) {
      violations.push({ tool, required: [...required], capabilitySet: [...caps] });
    }
  }
  const denied = violations.length > 0;
  return {
    ok: !denied || mode === 'warn',
    decision: denied ? (mode === 'warn' ? 'warn' : 'deny') : 'allow',
    violations,
    reason: denied
      ? violations
        .map((v) => `工具 ${v.tool} 需要能力 [${v.required.join(', ')}]，当前能力集 [${v.capabilitySet.join(', ')}]`)
        .join('；')
      : '',
  };
}
