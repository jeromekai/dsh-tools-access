/**
 * Phase 10：配置规范化、可操作校验与按场景策略解析。
 * 纯函数，无副作用，便于单测；index.js 与 dry-run 共用同一套配置语义。
 */

import { normalizePolicyConfig } from './policy.js';
import { normalizeCompatConfig } from './compat.js';
import { normalizeEnhancedBackend } from './backends.js';
import { validateIntentRules, validPersonalRule, normalizeIntentVersion, HIGH_RISK_TAGS, INTENT_VERSION, DEFAULT_UPGRADE_SIGNAL_THRESHOLD, sortTagsByPriority } from './intent.js';
import { normalizeParameterGuard } from './paramguard.js';
import { entryApprovalMode } from './capability.js';
import { DEFAULT_BUDGET_CALIBRATION } from './calibration.js';

export const ENTRY_KINDS = Object.freeze(['cli', 'web', 'api', 'cron']);
export const DEFAULT_ENTRY_KIND = 'cli';

export const DEFAULT_BUDGET = Object.freeze({
  maxCalls: 60,
  maxTokens: 60000,
  warnRatio: 0.8,
});

/** 轮预算续期：耗尽时自动再加一份“本轮生效预算”，每次用完上限递增。 */
export const DEFAULT_BUDGET_RENEWAL = Object.freeze({
  enabled: false,
  maxRenewals: 3,
  allowUnlimitedRenewals: false,
});

export const DEFAULT_CONFIG = Object.freeze({
  policy: {},
  registryOverrides: {},
  budget: { maxCalls: 60, maxTokens: 60000, warnRatio: 0.8 },
  llmFallback: true,
  llmMaxTokens: 200,
  llmTimeoutMs: 15000,
  llmMinLength: 40,
  approvalMode: 'ask',
  compat: { mode: 'warn' },
  audit: true,
  auditDomainName: 'tools_access_audit',
  auditRetentionLimit: 50000,
  scenarios: {},
  enhancedBackend: { enabled: false, service: 'toolsAccessBackend' },
  onBudgetExceeded: 'deny',
  sessionBudget: null,
  dailyBudget: null,
  monthlyBudget: null,
  budgetRenewal: { ...DEFAULT_BUDGET_RENEWAL },
  /** 任务租约 TTL（毫秒）；默认 30 分钟，续期会滚动延长；0 关闭。 */
  taskLeaseTtlMs: 30 * 60 * 1000,
  budgetCalibration: { ...DEFAULT_BUDGET_CALIBRATION },
  capabilityGuard: 'enforce',
  proposal: { autoApprove: false, allowLowRisk: true },
  ruleHealth: { minTurns: 5, fallbackWarnRatio: 0.5, staleTurns: 50 },
  entry: DEFAULT_ENTRY_KIND,
  intentVersion: INTENT_VERSION,
  personalRules: Object.freeze([]),
  upgradeSignals: { threshold: DEFAULT_UPGRADE_SIGNAL_THRESHOLD, tags: [...HIGH_RISK_TAGS] },
  parameterGuard: { enabled: true, pathTraversal: true, dangerousCommands: true },
  /** ② 多场景冲突裁决：'priority'（默认，按规则优先级取第一个）或 'strictest'（逐维度取更严格档）。 */
  scenarioConflict: 'priority',
});

const POLICY_SHORTCUT_KEYS = [
  'defaultAction', 'unknownTools',
  'allowTool', 'denyTool', 'allowTools', 'denyTools',
  'allowGroup', 'denyGroup', 'allowGroups', 'denyGroups',
  'allowPlugin', 'denyPlugin', 'allowPlugins', 'denyPlugins',
  'escapeHatch',
];

const POLICY_LIST_KEYS = [
  'allowTool', 'denyTool', 'allowTools', 'denyTools',
  'allowGroup', 'denyGroup', 'allowGroups', 'denyGroups',
  'allowPlugin', 'denyPlugin', 'allowPlugins', 'denyPlugins',
];

const POLICY_MERGE_GROUPS = [
  ['defaultAction', ['defaultAction']],
  ['unknownTools', ['unknownTools']],
  ['allowTools', ['allowTools', 'allowTool']],
  ['denyTools', ['denyTools', 'denyTool']],
  ['allowGroups', ['allowGroups', 'allowGroup']],
  ['denyGroups', ['denyGroups', 'denyGroup']],
  ['allowPlugins', ['allowPlugins', 'allowPlugin']],
  ['denyPlugins', ['denyPlugins', 'denyPlugin']],
  ['escapeHatch', ['escapeHatch']],
];

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeBudgetNumber(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function normalizeRatio(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return fallback;
  return n;
}

/** 正数规范化：非有限值或 <= 0 时回退默认（审查发现：负数/0 会破坏阈值语义）。 */
function normalizePositiveNumber(value, fallback) {
  // 注意：Number(null) === 0、Number('') === 0，必须显式排除 null/undefined/空串，
  // 否则 "未配置" 会被误当成 0 而非回退默认。
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

/** 非负数规范化：非有限值或 < 0 时回退默认（用于 llmMinLength 这类可为零的阈值）。 */
function normalizeNonNegativeNumber(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function normalizeBudget(raw, fallback = DEFAULT_CONFIG.budget) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    maxCalls: normalizeBudgetNumber(input.maxCalls, fallback.maxCalls),
    maxTokens: normalizeBudgetNumber(input.maxTokens, fallback.maxTokens),
    warnRatio: normalizeRatio(input.warnRatio, fallback.warnRatio),
  };
}

function normalizeBudgetPartial(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (hasOwn(input, 'maxCalls')) {
    const n = Number(input.maxCalls);
    if (Number.isFinite(n) && n >= 0) out.maxCalls = Math.floor(n);
  }
  if (hasOwn(input, 'maxTokens')) {
    const n = Number(input.maxTokens);
    if (Number.isFinite(n) && n >= 0) out.maxTokens = Math.floor(n);
  }
  if (hasOwn(input, 'warnRatio')) {
    const n = Number(input.warnRatio);
    if (Number.isFinite(n) && n > 0 && n <= 1) out.warnRatio = n;
  }
  return out;
}

function normalizeScenario(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (input.budget && typeof input.budget === 'object') out.budget = normalizeBudgetPartial(input.budget);
  if (input.approvalMode === 'ask' || input.approvalMode === 'deny') out.approvalMode = input.approvalMode;
  if (input.policy && typeof input.policy === 'object') out.policy = { ...input.policy };
  if (Array.isArray(input.capabilities)) {
    out.capabilities = input.capabilities.filter((tag) => typeof tag === 'string' && tag.length > 0);
  }
  return out;
}

function normalizeOptionalBudget(raw, fallback = DEFAULT_CONFIG.budget) {
  if (raw === undefined || raw === null) return null;
  return normalizeBudget(raw, fallback);
}

function normalizeBudgetRenewal(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const unlimited = input.maxRenewals === null;
  const maxRaw = Number(input.maxRenewals);
  const maxRenewals = unlimited
    ? null
    : Number.isInteger(maxRaw) && maxRaw >= 0 && maxRaw <= 50
      ? maxRaw
      : DEFAULT_BUDGET_RENEWAL.maxRenewals;
  return {
    enabled: input.enabled === true,
    maxRenewals,
    allowUnlimitedRenewals: input.allowUnlimitedRenewals === true,
  };
}

function normalizeBudgetCalibration(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const intInRange = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const numInRange = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  return {
    enabled: input.enabled !== false,
    minSamples: intInRange(input.minSamples, DEFAULT_BUDGET_CALIBRATION.minSamples, 1, 100),
    safetyFactor: numInRange(input.safetyFactor, DEFAULT_BUDGET_CALIBRATION.safetyFactor, 1, 10),
    maxMultiplier: numInRange(input.maxMultiplier, DEFAULT_BUDGET_CALIBRATION.maxMultiplier, 1, 100),
  };
}

function normalizeProposalConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    autoApprove: input.autoApprove === true,
    allowLowRisk: input.allowLowRisk !== false,
  };
}

function normalizeRuleHealthConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const num = (value, fallback, min = 0) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  return {
    minTurns: Math.floor(num(input.minTurns, DEFAULT_CONFIG.ruleHealth.minTurns)),
    fallbackWarnRatio: num(input.fallbackWarnRatio, DEFAULT_CONFIG.ruleHealth.fallbackWarnRatio, 0),
    staleTurns: Math.floor(num(input.staleTurns, DEFAULT_CONFIG.ruleHealth.staleTurns)),
  };
}

function normalizeEntryKind(raw) {
  return ENTRY_KINDS.includes(raw) || ['simple_qa', 'general_task', 'multi_agent'].includes(raw)
    ? raw
    : DEFAULT_ENTRY_KIND;
}

function normalizeUpgradeSignalsConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const thresholdRaw = Number(input.threshold);
  const threshold = Number.isInteger(thresholdRaw) && thresholdRaw >= 1
    ? thresholdRaw
    : DEFAULT_UPGRADE_SIGNAL_THRESHOLD;
  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.filter((tag) => typeof tag === 'string' && HIGH_RISK_TAGS.includes(tag)))]
    : [...HIGH_RISK_TAGS];
  return { threshold, tags };
}

function normalizeIntentVersionConfig(raw) {
  const normalized = normalizeIntentVersion(raw);
  return normalized ?? INTENT_VERSION;
}

export function normalizeScenarios(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const [name, value] of Object.entries(input)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    out[name] = normalizeScenario(value);
  }
  return out;
}

export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const base = DEFAULT_CONFIG;
  const policyRaw = { ...(input.policy && typeof input.policy === 'object' ? input.policy : {}) };
  for (const key of POLICY_SHORTCUT_KEYS) {
    if (key in input) policyRaw[key] = input[key];
  }
  const budgetRaw = input.budget && typeof input.budget === 'object' ? input.budget : {};
  const turnBudgetRaw = input.turnBudget && typeof input.turnBudget === 'object' ? input.turnBudget : budgetRaw;
  const turnBudget = normalizeBudget(turnBudgetRaw);
  const entry = normalizeEntryKind(input.entry);
  return {
    policy: normalizePolicyConfig(policyRaw),
    registryOverrides: input.registryOverrides && typeof input.registryOverrides === 'object' ? input.registryOverrides : {},
    budget: turnBudget,
    turnBudget,
    sessionBudget: normalizeOptionalBudget(input.sessionBudget, turnBudget),
    // 周期预算（0.6）：按本地自然日 / 自然月累计；未配置时为 null，不参与判定。
    dailyBudget: normalizeOptionalBudget(input.dailyBudget, turnBudget),
    monthlyBudget: normalizeOptionalBudget(input.monthlyBudget, turnBudget),
    onBudgetExceeded: input.onBudgetExceeded === 'ask' ? 'ask' : 'deny',
    budgetRenewal: normalizeBudgetRenewal(input.budgetRenewal),
    taskLeaseTtlMs: (input.taskLeaseTtlMs === 0 || input.taskLeaseTtlMs === '0')
      ? 0
      : normalizePositiveNumber(input.taskLeaseTtlMs, base.taskLeaseTtlMs ?? 30 * 60 * 1000),
    budgetCalibration: normalizeBudgetCalibration(input.budgetCalibration),
    capabilityGuard: input.capabilityGuard === 'warn' ? 'warn' : 'enforce',
    proposal: normalizeProposalConfig(input.proposal),
    ruleHealth: normalizeRuleHealthConfig(input.ruleHealth),
    llmFallback: input.llmFallback !== false,
    llmMaxTokens: normalizePositiveNumber(input.llmMaxTokens, base.llmMaxTokens),
    llmTimeoutMs: normalizePositiveNumber(input.llmTimeoutMs, base.llmTimeoutMs),
    // llmMinLength 必须 >= 0：负数会让"文本长度 >= 阈值"恒真，LLM 兜底对每条消息都触发（审查发现）。
    llmMinLength: normalizeNonNegativeNumber(input.llmMinLength, base.llmMinLength),
    approvalMode: input.approvalMode === 'deny' ? 'deny' : input.approvalMode === 'ask' ? 'ask' : entryApprovalMode(entry),
    compat: normalizeCompatConfig(input.compat),
    audit: input.audit !== false,
    auditDomainName: typeof input.auditDomainName === 'string' ? input.auditDomainName : base.auditDomainName,
    // 0 表示关闭轮转；非数字/负数回退默认值。
    auditRetentionLimit: input.auditRetentionLimit === 0
      ? 0
      : normalizePositiveNumber(input.auditRetentionLimit, base.auditRetentionLimit),
    scenarios: normalizeScenarios(input.scenarios),
    enhancedBackend: normalizeEnhancedBackend(input.enhancedBackend),
    entry,
    intentVersion: normalizeIntentVersionConfig(input.intentVersion),
    personalRules: Array.isArray(input.personalRules) && input.personalRules.length <= 32
      && input.personalRules.every(validPersonalRule)
      && new Set(input.personalRules.map((rule) => rule.phrase.toLowerCase())).size === input.personalRules.length
      ? input.personalRules.map(({ phrase, tag }) => ({ phrase, tag })) : [],
    upgradeSignals: normalizeUpgradeSignalsConfig(input.upgradeSignals),
    parameterGuard: normalizeParameterGuard(input.parameterGuard),
    scenarioConflict: input.scenarioConflict === 'strictest' ? 'strictest' : 'priority',
  };
}

function validateBudget(raw, prefix, errors) {
  if (raw === undefined) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${prefix} 必须是对象`);
    return;
  }
  if (hasOwn(raw, 'maxCalls')) {
    const n = Number(raw.maxCalls);
    if (!Number.isInteger(n) || n < 0) errors.push(`${prefix}.maxCalls 必须是 >=0 的整数（当前 ${JSON.stringify(raw.maxCalls)}）`);
  }
  if (hasOwn(raw, 'maxTokens')) {
    const n = Number(raw.maxTokens);
    if (!Number.isInteger(n) || n < 0) errors.push(`${prefix}.maxTokens 必须是 >=0 的整数（当前 ${JSON.stringify(raw.maxTokens)}）`);
  }
  if (hasOwn(raw, 'warnRatio')) {
    const n = Number(raw.warnRatio);
    if (!Number.isFinite(n) || n <= 0 || n > 1) errors.push(`${prefix}.warnRatio 必须在 (0, 1] 之间（当前 ${JSON.stringify(raw.warnRatio)}）`);
  }
}

function validatePolicyRaw(raw, prefix, errors) {
  if (raw === undefined) return;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${prefix} 必须是对象`);
    return;
  }
  if (hasOwn(raw, 'defaultAction') && !['deny', 'allow'].includes(raw.defaultAction)) errors.push(`${prefix}.defaultAction 必须是 "deny" 或 "allow"`);
  if (hasOwn(raw, 'unknownTools') && !['deny', 'allow'].includes(raw.unknownTools)) errors.push(`${prefix}.unknownTools 必须是 "deny" 或 "allow"`);
  if (hasOwn(raw, 'escapeHatch') && typeof raw.escapeHatch !== 'boolean') errors.push(`${prefix}.escapeHatch 必须是布尔值`);
  for (const key of POLICY_LIST_KEYS) {
    if (!hasOwn(raw, key)) continue;
    const value = raw[key];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0)) {
      errors.push(`${prefix}.${key} 必须是非空字符串组成的数组`);
    }
  }
}

/**
 * 可操作配置校验：返回错误与警告数组，不抛异常。
 */
export function validateConfig(raw) {
  const errors = [];
  const warnings = [];
  const input = raw == null ? {} : raw;
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['根配置必须是对象'], warnings };
  }
  const knownTop = new Set([
    'policy', 'registryOverrides', 'budget', 'llmFallback', 'llmMaxTokens', 'llmTimeoutMs', 'llmMinLength',
    'approvalMode', 'compat', 'audit', 'auditDomainName', 'auditRetentionLimit', 'scenarios', 'enhancedBackend',
    'turnBudget', 'sessionBudget', 'dailyBudget', 'monthlyBudget', 'budgetRenewal', 'taskLeaseTtlMs', 'budgetCalibration', 'onBudgetExceeded', 'capabilityGuard', 'proposal', 'ruleHealth',
    'entry', 'intentVersion', 'personalRules', 'upgradeSignals', 'parameterGuard', 'scenarioConflict',
    ...POLICY_SHORTCUT_KEYS,
  ]);
  for (const key of Object.keys(input)) {
    if (!knownTop.has(key)) warnings.push(`config.${key} 是未知配置项，将被忽略`);
  }
  if (hasOwn(input, 'budget')) validateBudget(input.budget, 'budget', errors);
  if (hasOwn(input, 'turnBudget')) validateBudget(input.turnBudget, 'turnBudget', errors);
  if (hasOwn(input, 'sessionBudget')) validateBudget(input.sessionBudget, 'sessionBudget', errors);
  if (hasOwn(input, 'dailyBudget')) validateBudget(input.dailyBudget, 'dailyBudget', errors);
  if (hasOwn(input, 'monthlyBudget')) validateBudget(input.monthlyBudget, 'monthlyBudget', errors);
  if (hasOwn(input, 'budgetRenewal')) {
    const renewal = input.budgetRenewal;
    if (!renewal || typeof renewal !== 'object' || Array.isArray(renewal)) {
      errors.push('budgetRenewal 必须是对象，例如 { enabled: true, maxRenewals: 5 }');
    } else {
      if (hasOwn(renewal, 'enabled') && typeof renewal.enabled !== 'boolean') {
        errors.push('budgetRenewal.enabled 必须是布尔值');
      }
      if (hasOwn(renewal, 'maxRenewals')) {
        const n = renewal.maxRenewals;
        if (n !== null && (!Number.isInteger(n) || n < 0 || n > 50)) {
          errors.push('budgetRenewal.maxRenewals 必须是 0–50 的整数，或 null（无限续期）');
        }
      }
      if (hasOwn(renewal, 'allowUnlimitedRenewals') && typeof renewal.allowUnlimitedRenewals !== 'boolean') {
        errors.push('budgetRenewal.allowUnlimitedRenewals 必须是布尔值');
      }
      if (renewal.maxRenewals === null) {
        if (renewal.allowUnlimitedRenewals !== true) {
          errors.push('budgetRenewal.maxRenewals 为 null（无限续期）时必须显式设置 allowUnlimitedRenewals: true');
        }
        const hasGlobal = Boolean(input.dailyBudget) || Boolean(input.monthlyBudget);
        if (!hasGlobal) {
          errors.push('无限续期要求至少配置一个全局硬预算：dailyBudget 或 monthlyBudget 不能为 null');
        }
      }
      if (renewal.enabled === true && !input.dailyBudget && !input.monthlyBudget) {
        warnings.push('budgetRenewal.enabled=true 但 dailyBudget/monthlyBudget 均为空：续期没有全局硬上限兜底');
      }
    }
  }
  if (hasOwn(input, 'onBudgetExceeded') && !['deny', 'ask'].includes(input.onBudgetExceeded)) {
    errors.push('onBudgetExceeded 必须是 "deny" 或 "ask"');
  }
  if (hasOwn(input, 'taskLeaseTtlMs')) {
    const n = Number(input.taskLeaseTtlMs);
    if (!Number.isInteger(n) || n < 0) errors.push('taskLeaseTtlMs 必须是 >=0 的整数（毫秒；0 表示关闭任务租约 TTL）');
  }
  if (hasOwn(input, 'budgetCalibration')) {
    const calibration = input.budgetCalibration;
    if (!calibration || typeof calibration !== 'object' || Array.isArray(calibration)) {
      errors.push('budgetCalibration 必须是对象，例如 { enabled: true, minSamples: 5, safetyFactor: 1.2, maxMultiplier: 4 }');
    } else {
      if (hasOwn(calibration, 'enabled') && typeof calibration.enabled !== 'boolean') {
        errors.push('budgetCalibration.enabled 必须是布尔值');
      }
      if (hasOwn(calibration, 'minSamples') && (!Number.isInteger(Number(calibration.minSamples)) || Number(calibration.minSamples) < 1 || Number(calibration.minSamples) > 100)) {
        errors.push('budgetCalibration.minSamples 必须是 1–100 的整数');
      }
      if (hasOwn(calibration, 'safetyFactor') && (!Number.isFinite(Number(calibration.safetyFactor)) || Number(calibration.safetyFactor) < 1 || Number(calibration.safetyFactor) > 10)) {
        errors.push('budgetCalibration.safetyFactor 必须在 [1, 10] 之间');
      }
      if (hasOwn(calibration, 'maxMultiplier') && (!Number.isFinite(Number(calibration.maxMultiplier)) || Number(calibration.maxMultiplier) < 1 || Number(calibration.maxMultiplier) > 100)) {
        errors.push('budgetCalibration.maxMultiplier 必须在 [1, 100] 之间');
      }
    }
  }
  if (hasOwn(input, 'capabilityGuard') && !['warn', 'enforce'].includes(input.capabilityGuard)) {
    errors.push('capabilityGuard 必须是 "warn" 或 "enforce"');
  }
  if (hasOwn(input, 'entry') && !ENTRY_KINDS.includes(input.entry) && !['simple_qa', 'general_task', 'multi_agent'].includes(input.entry)) {
    errors.push(`entry 必须是 ${[...ENTRY_KINDS, 'simple_qa', 'general_task', 'multi_agent'].join('/')} 之一`);
  }
  if (hasOwn(input, 'intentVersion') && !normalizeIntentVersion(input.intentVersion)) {
    errors.push('intentVersion 必须是已知意图词表版本（当前支持 intent-v1、intent-v2）');
  }
  if (hasOwn(input, 'personalRules')) {
    const rules = input.personalRules;
    if (!Array.isArray(rules) || rules.length > 32 || !rules.every(validPersonalRule)) {
      errors.push('personalRules 最多 32 条；每条需包含有效的普通任务标签和 2–24 字的非条件、非否定短语');
    } else if (new Set(rules.map((rule) => rule.phrase.toLowerCase())).size !== rules.length) {
      errors.push('personalRules 中的短语不能重复');
    }
  }
  if (hasOwn(input, 'scenarioConflict') && !['priority', 'strictest'].includes(input.scenarioConflict)) {
    errors.push('scenarioConflict 必须是 "priority" 或 "strictest"');
  }
  if (hasOwn(input, 'upgradeSignals')) {
    const signals = input.upgradeSignals;
    if (!signals || typeof signals !== 'object' || Array.isArray(signals)) {
      errors.push('upgradeSignals 必须是对象');
    } else {
      if (hasOwn(signals, 'threshold') && (!Number.isInteger(Number(signals.threshold)) || Number(signals.threshold) < 1)) {
        errors.push('upgradeSignals.threshold 必须是 >=1 的整数');
      }
      if (hasOwn(signals, 'tags') && (!Array.isArray(signals.tags) || signals.tags.some((tag) => typeof tag !== 'string' || !HIGH_RISK_TAGS.includes(tag)))) {
        errors.push(`upgradeSignals.tags 必须是高风险标签数组（${HIGH_RISK_TAGS.join('、')}）`);
      }
    }
  }
  if (hasOwn(input, 'parameterGuard')) {
    const guard = input.parameterGuard;
    if (!guard || typeof guard !== 'object' || Array.isArray(guard)) {
      errors.push('parameterGuard 必须是对象');
    } else {
      for (const key of ['enabled', 'pathTraversal', 'dangerousCommands']) {
        if (hasOwn(guard, key) && typeof guard[key] !== 'boolean') errors.push(`parameterGuard.${key} 必须是布尔值`);
      }
    }
  }
  if (hasOwn(input, 'proposal')) {
    const proposal = input.proposal;
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
      errors.push('proposal 必须是对象');
    } else {
      if (hasOwn(proposal, 'autoApprove') && typeof proposal.autoApprove !== 'boolean') errors.push('proposal.autoApprove 必须是布尔值');
      if (hasOwn(proposal, 'allowLowRisk') && typeof proposal.allowLowRisk !== 'boolean') errors.push('proposal.allowLowRisk 必须是布尔值');
    }
  }
  if (hasOwn(input, 'ruleHealth')) {
    const health = input.ruleHealth;
    if (!health || typeof health !== 'object' || Array.isArray(health)) {
      errors.push('ruleHealth 必须是对象');
    } else {
      for (const key of ['minTurns', 'staleTurns']) {
        if (hasOwn(health, key) && (!Number.isInteger(Number(health[key])) || Number(health[key]) < 0)) {
          errors.push(`ruleHealth.${key} 必须是 >=0 的整数`);
        }
      }
      if (hasOwn(health, 'fallbackWarnRatio')) {
        const n = Number(health.fallbackWarnRatio);
        if (!Number.isFinite(n) || n < 0 || n > 1) errors.push('ruleHealth.fallbackWarnRatio 必须在 [0, 1] 之间');
      }
    }
  }
  const ruleCheck = validateIntentRules();
  for (const error of ruleCheck.errors) errors.push(`intentRules: ${error}`);
  if (hasOwn(input, 'approvalMode') && !['ask', 'deny'].includes(input.approvalMode)) errors.push('approvalMode 必须是 "ask" 或 "deny"');
  if (hasOwn(input, 'compat')) {
    const compat = input.compat;
    if (typeof compat === 'string') {
      if (!['off', 'warn', 'merge'].includes(compat)) errors.push('compat 必须是 "off"、"warn" 或 "merge"');
    } else if (compat && typeof compat === 'object' && !Array.isArray(compat)) {
      if (hasOwn(compat, 'mode') && !['off', 'warn', 'merge'].includes(compat.mode)) errors.push('compat.mode 必须是 "off"、"warn" 或 "merge"');
      if (hasOwn(compat, 'packages') && (!Array.isArray(compat.packages) || compat.packages.some((p) => typeof p !== 'string' || p.length === 0))) {
        errors.push('compat.packages 必须是非空字符串组成的数组');
      }
    } else {
      errors.push('compat 必须是字符串或 { mode, packages } 对象');
    }
  }
  if (hasOwn(input, 'policy') && (input.policy === null || typeof input.policy !== 'object' || Array.isArray(input.policy))) {
    errors.push('policy 必须是对象');
  } else {
    const policyView = { ...(input.policy && typeof input.policy === 'object' ? input.policy : {}) };
    for (const key of POLICY_SHORTCUT_KEYS) {
      if (hasOwn(input, key)) policyView[key] = input[key];
    }
    validatePolicyRaw(policyView, 'policy', errors);
  }
  if (hasOwn(input, 'registryOverrides') && (input.registryOverrides === null || typeof input.registryOverrides !== 'object' || Array.isArray(input.registryOverrides))) {
    errors.push('registryOverrides 必须是对象');
  }
  if (hasOwn(input, 'llmFallback') && typeof input.llmFallback !== 'boolean') errors.push('llmFallback 必须是布尔值');
  if (hasOwn(input, 'llmMinLength')) {
    const n = Number(input.llmMinLength);
    if (!Number.isFinite(n) || n < 0) errors.push('llmMinLength 必须是 >=0 的有限数（负数会让 LLM 兜底恒触发）');
  }
  if (hasOwn(input, 'llmMaxTokens')) {
    const n = Number(input.llmMaxTokens);
    if (!Number.isFinite(n) || n <= 0) errors.push('llmMaxTokens 必须是 >0 的有限数');
  }
  if (hasOwn(input, 'llmTimeoutMs')) {
    const n = Number(input.llmTimeoutMs);
    if (!Number.isFinite(n) || n <= 0) errors.push('llmTimeoutMs 必须是 >0 的有限数');
  }
  if (hasOwn(input, 'audit') && typeof input.audit !== 'boolean') errors.push('audit 必须是布尔值');
  if (hasOwn(input, 'scenarios')) {
    if (!input.scenarios || typeof input.scenarios !== 'object' || Array.isArray(input.scenarios)) {
      errors.push('scenarios 必须是对象');
    } else {
      for (const [name, scenario] of Object.entries(input.scenarios)) {
        const prefix = `scenarios.${name}`;
        if (!/^[a-z0-9_]+$/i.test(name)) warnings.push(`${prefix} 名称不是意图标签常用格式，将按原始字符串匹配`);
        if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) {
          errors.push(`${prefix} 必须是对象`);
          continue;
        }
        for (const key of Object.keys(scenario)) {
          if (!['budget', 'approvalMode', 'policy', 'capabilities'].includes(key)) warnings.push(`${prefix}.${key} 是未知配置项，将被忽略`);
        }
        if (hasOwn(scenario, 'budget')) validateBudget(scenario.budget, `${prefix}.budget`, errors);
        if (hasOwn(scenario, 'approvalMode') && !['ask', 'deny'].includes(scenario.approvalMode)) errors.push(`${prefix}.approvalMode 必须是 "ask" 或 "deny"`);
        if (hasOwn(scenario, 'policy')) validatePolicyRaw(scenario.policy, `${prefix}.policy`, errors);
        if (hasOwn(scenario, 'capabilities') && (!Array.isArray(scenario.capabilities) || scenario.capabilities.some((tag) => typeof tag !== 'string' || !tag))) {
          errors.push(`${prefix}.capabilities 必须是非空字符串组成的数组`);
        }
      }
    }
  }
  if (hasOwn(input, 'enhancedBackend')) {
    const backend = input.enhancedBackend;
    if (!backend || typeof backend !== 'object' || Array.isArray(backend)) {
      errors.push('enhancedBackend 必须是对象');
    } else {
      if (hasOwn(backend, 'enabled') && typeof backend.enabled !== 'boolean') errors.push('enhancedBackend.enabled 必须是布尔值');
      if (hasOwn(backend, 'service') && (typeof backend.service !== 'string' || !backend.service)) errors.push('enhancedBackend.service 必须是非空字符串');
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** 将场景 policy 覆盖合并到已规范化的全局 policy。 */
export function mergePolicyConfig(base, overrideRaw) {
  const raw = { ...(base && typeof base === 'object' ? base : {}) };
  if (overrideRaw && typeof overrideRaw === 'object') {
    for (const [target, keys] of POLICY_MERGE_GROUPS) {
      for (const key of keys) {
        if (hasOwn(overrideRaw, key)) {
          raw[target] = overrideRaw[key];
          break;
        }
      }
    }
  }
  return normalizePolicyConfig(raw);
}

/**
 * 按意图标签选择场景（③ 优先级链）。
 *
 * 旧实现按 `intentTags` 的**词表顺序**取第一个命中，导致「修复 bug 并开多个 agent 团队」
 * 选中 `coding`（priority 70）而不是 `multi_agent`（priority 75），更严格的场景被跳过。
 * 现在按规则 `priority` 降序取第一个有场景配置的标签；同优先级按词表顺序保证稳定。
 *
 * 同时支持 `strictest`（② 冲突取更严格档）：开启后不是"取第一个"，而是把**所有**命中场景
 * 的预算/审批合并，预算取更小值、审批取更严格档（deny > ask），避免"高优先级场景更宽松"时放水。
 */
export function resolveScenario(scenarios, intentTags, options = {}) {
  const map = scenarios && typeof scenarios === 'object' ? scenarios : {};
  const tags = sortTagsByPriority(Array.isArray(intentTags) ? intentTags : []);
  const matched = tags.filter((tag) => map[tag]);
  if (matched.length === 0) {
    if (map.default) return { name: 'default', ...map.default };
    return { name: null, budget: null, approvalMode: null, policy: null };
  }
  if (options.strictest === true && matched.length > 1) {
    return mergeStrictestScenarios(map, matched);
  }
  const name = matched[0];
  return { name, ...map[name] };
}

/** 审批严格度：deny 比 ask 严格；未设置视为不约束。 */
function approvalRank(mode) {
  if (mode === 'deny') return 2;
  if (mode === 'ask') return 1;
  return 0;
}

/** 合并多个场景，逐维度取更严格档（②）：预算取更小值，审批取更严格，策略取并集。 */
function mergeStrictestScenarios(map, names) {
  const merged = { name: names[0], budget: null, approvalMode: null, policy: null, capabilities: null, sources: [...names] };
  const budgets = [];
  const policies = [];
  // capabilities 与 allow* 是**放宽**维度：`strictest` 语义下必须取交集，
  // 取并集反而授予更多能力（审查发现，与"更严格"矛盾）。
  const capabilityLists = [];
  const allowToolLists = [];
  const allowGroupLists = [];
  const allowPluginLists = [];
  for (const name of names) {
    const scenario = map[name] ?? {};
    if (scenario.budget) budgets.push(scenario.budget);
    if (scenario.approvalMode && approvalRank(scenario.approvalMode) > approvalRank(merged.approvalMode)) {
      merged.approvalMode = scenario.approvalMode;
    }
    if (scenario.policy) policies.push(scenario.policy);
    // 只统计显式声明了 capabilities 的场景；未声明的场景视为"不约束"，不参与交集
    if (Array.isArray(scenario.capabilities) && scenario.capabilities.length > 0) {
      capabilityLists.push(scenario.capabilities);
    }
    // 单数别名（allowTool/allowGroup/allowPlugin）与复数必须一视同仁，
    // 否则「coding 用 allowTool、multi_agent 用 allowTools」时交集会被算错（审查发现）。
    const pickList = (singular, plural) => {
      const v = Array.isArray(scenario.policy?.[plural]) && scenario.policy[plural].length > 0
        ? scenario.policy[plural]
        : Array.isArray(scenario.policy?.[singular]) && scenario.policy[singular].length > 0
          ? scenario.policy[singular]
          : null;
      return v;
    };
    const at = pickList('allowTool', 'allowTools');
    if (at) allowToolLists.push(at);
    const ag = pickList('allowGroup', 'allowGroups');
    if (ag) allowGroupLists.push(ag);
    const ap = pickList('allowPlugin', 'allowPlugins');
    if (ap) allowPluginLists.push(ap);
  }
  if (budgets.length > 0) {
    const mergedBudget = {};
    for (const key of ['maxCalls', 'maxTokens']) {
      const values = budgets.map((b) => b[key]).filter((v) => Number.isFinite(Number(v))).map(Number);
      if (values.length > 0) mergedBudget[key] = Math.min(...values);
    }
    const ratios = budgets.map((b) => b.warnRatio).filter((v) => Number.isFinite(Number(v)) && Number(v) > 0).map(Number);
    if (ratios.length > 0) mergedBudget.warnRatio = Math.min(...ratios);
    merged.budget = mergedBudget;
  }
  if (policies.length > 0) {
    const denyTools = new Set();
    const denyGroups = new Set();
    const denyPlugins = new Set();
    // 单数别名同样参与并集（审查发现：只读复数会漏掉 denyTool 这类写法）
    const collect = (singular, plural) => {
      const out = new Set();
      for (const policy of policies) {
        const list = Array.isArray(policy[plural]) && policy[plural].length > 0 ? policy[plural] : policy[singular];
        for (const t of Array.isArray(list) ? list : []) out.add(t);
      }
      return out;
    };
    for (const t of collect('denyTool', 'denyTools')) denyTools.add(t);
    for (const t of collect('denyGroup', 'denyGroups')) denyGroups.add(t);
    for (const t of collect('denyPlugin', 'denyPlugins')) denyPlugins.add(t);

    // allow* 取交集（放宽维度）；只有一个场景声明时保持原样。
    const allowed = intersectLists(allowToolLists);
    const allowedGroups = intersectLists(allowGroupLists);
    const allowedPlugins = intersectLists(allowPluginLists);

    // 标量维度取更严格档（审查发现：defaultAction/unknownTools/escapeHatch 冲突时原先直接丢弃）
    const strictestScalar = (key, strictValue, looseValue, fallback) => {
      const values = policies.map((p) => p[key]).filter((v) => v !== undefined);
      if (values.length === 0) return fallback;
      // 只要有一个场景要求严格档，就取严格档
      if (values.includes(strictValue)) return strictValue;
      if (values.includes(looseValue)) return looseValue;
      return fallback;
    };

    merged.policy = {
      ...(denyTools.size > 0 ? { denyTools: [...denyTools] } : {}),
      ...(denyGroups.size > 0 ? { denyGroups: [...denyGroups] } : {}),
      ...(denyPlugins.size > 0 ? { denyPlugins: [...denyPlugins] } : {}),
      ...(allowed !== null ? { allowTools: allowed } : {}),
      ...(allowedGroups !== null ? { allowGroups: allowedGroups } : {}),
      ...(allowedPlugins !== null ? { allowPlugins: allowedPlugins } : {}),
      defaultAction: strictestScalar('defaultAction', 'deny', 'allow', undefined),
      unknownTools: strictestScalar('unknownTools', 'deny', 'allow', undefined),
      escapeHatch: strictestScalar('escapeHatch', false, true, undefined),
    };
    // 去掉值为 undefined 的标量，避免覆盖全局配置
    for (const k of ['defaultAction', 'unknownTools', 'escapeHatch']) {
      if (merged.policy[k] === undefined) delete merged.policy[k];
    }
  }
  // capabilities 取交集（放宽维度）；交集为空时**不回退**——空集意味着"没有任何能力被所有场景共同授予"，
  // 此时应当保守地什么都不给（fail-closed），而不是悄悄放宽成最高优先级场景的能力集。
  const caps = intersectLists(capabilityLists);
  if (caps !== null) merged.capabilities = caps;
  return merged;
}

/**
 * 多个列表取交集（② 放宽维度）。
 * - 输入为空数组的项被跳过（视为"该场景不约束此维度"）。
 * - 全部为空 → 返回 null（表示"没有任何场景声明该维度"，调用方不应设置）。
 * - 交集为空集 → 返回 `[]`（明确表示"没有共同项"，fail-closed）。
 * - 结果**去重**：与 denyTools 用 Set 的处理保持一致（审查发现重复项会让输出不干净）。
 */
function intersectLists(lists) {
  const valid = lists.filter((l) => Array.isArray(l) && l.length > 0);
  if (valid.length === 0) return null;
  if (valid.length === 1) return [...new Set(valid[0])];
  const [first, ...rest] = valid;
  const sets = rest.map((l) => new Set(l));
  return [...new Set(first.filter((item) => sets.every((s) => s.has(item))))];
}

/** 根据场景生成本轮生效的预算、审批模式与策略。 */
export function effectiveForIntent(normalizedConfig, intentTags) {
  const scenario = resolveScenario(normalizedConfig.scenarios, intentTags, {
    strictest: normalizedConfig.scenarioConflict === 'strictest',
  });
  const turnBase = normalizedConfig.turnBudget ?? normalizedConfig.budget;
  return {
    scenario: scenario.name,
    // `strictest` 模式下可能合并了多个场景，把来源一并暴露，便于审计判断
    // "这一轮到底按哪几个场景算的"（审查发现：原先只给 scenario.name，看不到合并来源）。
    sources: Array.isArray(scenario.sources) ? [...scenario.sources] : (scenario.name ? [scenario.name] : []),
    budget: { ...turnBase, ...(scenario.budget ?? {}) },
    sessionBudget: normalizedConfig.sessionBudget ? { ...normalizedConfig.sessionBudget } : null,
    dailyBudget: normalizedConfig.dailyBudget ? { ...normalizedConfig.dailyBudget } : null,
    monthlyBudget: normalizedConfig.monthlyBudget ? { ...normalizedConfig.monthlyBudget } : null,
    capabilities: Array.isArray(scenario.capabilities) ? [...scenario.capabilities] : null,
    approvalMode: scenario.approvalMode ?? normalizedConfig.approvalMode,
    policy: scenario.policy ? mergePolicyConfig(normalizedConfig.policy, scenario.policy) : normalizedConfig.policy,
  };
}
