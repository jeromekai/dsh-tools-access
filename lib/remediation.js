/**
 * 误拒纠偏闭环：从一条被拒绝的调用记录生成可复制的配置修复建议，
 * 并用纯函数 dryRun 预验证「改前 / 改后」目标工具的决定。
 *
 * 只产出建议与配置片段，不修改任何运行配置、不写审计、不调用工具。
 * 与真实执行共用同一份策略语义（normalizeConfig / effectiveForIntent / dryRun）。
 */

import { normalizeConfig, effectiveForIntent } from './config.js';
import { createRegistry } from './registry.js';
import { suggestRegistration } from './discovery.js';
import { sortTagsByPriority } from './intent.js';
import { dryRun } from './ops.js';

const GENERIC_TAGS = new Set(['simple_qa', 'general_task']);

function plain(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function uniqStrings(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((item) => typeof item === 'string' && item.length > 0))];
}

/** 当前会话最有代表性的具体意图标签（泛化标签靠后）。 */
function pickScenarioTag(tags) {
  const ordered = sortTagsByPriority(uniqStrings(tags));
  const specific = ordered.filter((tag) => !GENERIC_TAGS.has(tag));
  return specific[0] ?? ordered[0] ?? null;
}

/**
 * 深合并补丁：对象逐键合并，数组整体替换（与场景策略的覆盖语义一致）。
 * 纯函数，不修改入参。
 */
export function mergePatch(base, patch) {
  if (Array.isArray(patch)) return patch.map((item) => (plain(item) || Array.isArray(item) ? mergePatch(undefined, item) : item));
  if (plain(patch)) {
    const out = plain(base) ? { ...base } : {};
    for (const [key, value] of Object.entries(patch)) {
      out[key] = value === undefined ? out[key] : mergePatch(out[key], value);
    }
    return out;
  }
  return patch;
}

function yamlScalar(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value);
  if (/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(text) && !/^(?:true|false|null|yes|no|on|off)$/i.test(text)) return text;
  return JSON.stringify(text);
}

function yamlKey(key) {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(String(key)) ? String(key) : JSON.stringify(String(key));
}

function isScalar(value) {
  return value === null || typeof value !== 'object';
}

function renderYamlLines(value, indent, out) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${pad}[]`);
      return;
    }
    for (const item of value) {
      if (isScalar(item)) {
        out.push(`${pad}- ${yamlScalar(item)}`);
      } else if (Array.isArray(item) && item.every(isScalar)) {
        out.push(`${pad}- [${item.map(yamlScalar).join(', ')}]`);
      } else if (plain(item) && Object.keys(item).length === 0) {
        out.push(`${pad}- {}`);
      } else {
        out.push(`${pad}-`);
        renderYamlLines(item, indent + 2, out);
      }
    }
    return;
  }
  if (plain(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (isScalar(item)) {
        out.push(`${pad}${yamlKey(key)}: ${yamlScalar(item)}`);
      } else if (Array.isArray(item) && item.every(isScalar)) {
        out.push(`${pad}${yamlKey(key)}: [${item.map(yamlScalar).join(', ')}]`);
      } else if (Array.isArray(item) && item.length === 0) {
        out.push(`${pad}${yamlKey(key)}: []`);
      } else if (plain(item) && Object.keys(item).length === 0) {
        out.push(`${pad}${yamlKey(key)}: {}`);
      } else {
        out.push(`${pad}${yamlKey(key)}:`);
        renderYamlLines(item, indent + 2, out);
      }
    }
    return;
  }
  out.push(`${pad}${yamlScalar(value)}`);
}

/**
 * 把配置补丁渲染为 YAML 片段（零依赖的小型渲染器，覆盖建议里用到的结构）。
 * @param {object} patch
 * @returns {string}
 */
export function renderPatchYaml(patch) {
  if (!plain(patch) || Object.keys(patch).length === 0) return '';
  const lines = [];
  renderYamlLines(patch, 0, lines);
  return lines.join('\n');
}

function sceneEntry(config, scenarioKey) {
  const scenarios = plain(config.scenarios) ? config.scenarios : {};
  return plain(scenarios[scenarioKey]) ? scenarios[scenarioKey] : {};
}

function scenePolicyAllow(config, scenarioKey, tool) {
  const scene = sceneEntry(config, scenarioKey);
  const policy = plain(scene.policy) ? scene.policy : {};
  const existing = uniqStrings([
    ...(Array.isArray(policy.allowTools) ? policy.allowTools : []),
    ...(Array.isArray(policy.allowTool) ? policy.allowTool : []),
  ]);
  return uniqStrings([...existing, tool]);
}

function baseInfo(entry) {
  const tool = typeof entry.tool === 'string' ? entry.tool : '';
  const tags = uniqStrings(Array.isArray(entry.intent_tags) ? entry.intent_tags : entry.intentTags).slice(0, 40);
  return { tool, tags };
}

/** 从一条审计记录判断当前该给出哪类修复建议。 */
function classify(entry, config, registry) {
  const { tool, tags } = baseInfo(entry);
  const meta = registry.metadataFor(tool);
  const reason = String(entry.reason ?? entry.deny_reason ?? '');
  if (entry.param_guard) return 'parameter-guard';
  if (!meta.registered || /未登记/.test(reason)) return 'register-tool';
  if (/预算|budget/i.test(reason)) return 'raise-budget';
  if (entry.requires_approval === true || /审批|批准/.test(reason)) return 'enable-approval';
  if (Array.isArray(meta.requiresIntent) && meta.requiresIntent.length > 0) return 'grant-capability';
  return 'allow-tool';
}

function buildRegisterPatch(entry, config, registry) {
  const { tool, tags } = baseInfo(entry);
  const effective = effectiveForIntent(config, tags);
  const scenarioKey = effective.scenario ?? pickScenarioTag(tags) ?? 'default';
  const suggestion = suggestRegistration(tool, { unknownTools: config.policy?.unknownTools });
  const override = { ...suggestion.suggestedOverride, requiresIntent: [] };
  return {
    patch: {
      registryOverrides: { [tool]: override },
      scenarios: {
        [scenarioKey]: {
          policy: { allowTools: scenePolicyAllow(config, scenarioKey, tool) },
        },
      },
    },
    scenarioKey,
    title: `为未登记工具 ${tool} 补登记，并在当前场景放行`,
    explanation: `工具 ${tool} 还没有登记元数据，默认按「未登记工具」拒绝。先补一条 registryOverrides 登记来源与成本，再在场景「${scenarioKey}」下显式放行这个工具。若不需要这个工具，可以忽略本建议。`,
  };
}

function buildCapabilityPatch(entry, config, registry) {
  const { tool, tags } = baseInfo(entry);
  const meta = registry.metadataFor(tool);
  const effective = effectiveForIntent(config, tags);
  const scenarioKey = effective.scenario ?? pickScenarioTag(tags) ?? 'default';
  const scene = sceneEntry(config, scenarioKey);
  const required = uniqStrings(meta.requiresIntent);
  const existing = uniqStrings(Array.isArray(scene.capabilities) ? scene.capabilities : []);
  const capabilities = uniqStrings([...existing, ...required]);
  return {
    patch: { scenarios: { [scenarioKey]: { capabilities } } },
    scenarioKey,
    title: `在场景「${scenarioKey}」补齐 ${tool} 需要的能力标签`,
    explanation: `工具 ${tool} 需要意图/能力 [${required.join('、')}]，当前会话没有命中。为场景「${scenarioKey}」增加这些能力标签后，使用该场景的会话即可放行该工具。只在你确认该场景确实需要这个工具时采用。`,
  };
}

function buildAllowToolPatch(entry, config) {
  const { tool, tags } = baseInfo(entry);
  const effective = effectiveForIntent(config, tags);
  const scenarioKey = effective.scenario ?? pickScenarioTag(tags) ?? 'default';
  return {
    patch: { scenarios: { [scenarioKey]: { policy: { allowTools: scenePolicyAllow(config, scenarioKey, tool) } } } },
    scenarioKey,
    title: `在场景「${scenarioKey}」显式放行 ${tool}`,
    explanation: `当前策略默认拒绝工具 ${tool}。若它是该场景确实需要的工具，可在场景「${scenarioKey}」的 policy.allowTools 里显式放行（只影响该场景）。`,
  };
}

function buildApprovalPatch(entry, config) {
  const { tool, tags } = baseInfo(entry);
  const effective = effectiveForIntent(config, tags);
  const scenarioKey = effective.scenario ?? pickScenarioTag(tags) ?? 'default';
  return {
    patch: { scenarios: { [scenarioKey]: { approvalMode: 'ask' } } },
    scenarioKey,
    title: `在场景「${scenarioKey}」允许 ${tool} 走审批`,
    explanation: `工具 ${tool} 属于高风险操作，本应经用户批准；当前审批模式为 deny（无法询问用户），所以直接拒绝。把场景「${scenarioKey}」的 approvalMode 设为 ask 后，调用会先请求你批准，而不是直接拦截。审批仍然保留。`,
  };
}

function buildBudgetPatch(entry, config) {
  const { tool, tags } = baseInfo(entry);
  const effective = effectiveForIntent(config, tags);
  const scenarioKey = effective.scenario ?? pickScenarioTag(tags) ?? 'default';
  const budget = effective.budget ?? {};
  const reason = String(entry.reason ?? entry.deny_reason ?? '');
  const isCalls = /调用次数|调用.{0,4}次数|maxCalls/i.test(reason) || /超预算/.test(reason);
  const isTokens = /token/i.test(reason);
  const next = { ...budget };
  // 在现有额度基础上按当前峰值追加一倍，避免凭感觉填一个离谱的大数。
  if (isTokens && !isCalls) {
    next.maxTokens = Math.max(1, Math.floor(Number(budget.maxTokens) || 0)) * 2;
  } else if (isCalls && !isTokens) {
    next.maxCalls = Math.max(1, Math.floor(Number(budget.maxCalls) || 0)) * 2;
  } else {
    next.maxCalls = Math.max(1, Math.floor(Number(budget.maxCalls) || 0)) * 2;
    next.maxTokens = Math.max(1, Math.floor(Number(budget.maxTokens) || 0)) * 2;
  }
  const patchBudget = {};
  if (next.maxCalls !== budget.maxCalls) patchBudget.maxCalls = next.maxCalls;
  if (next.maxTokens !== budget.maxTokens) patchBudget.maxTokens = next.maxTokens;
  if (Object.keys(patchBudget).length === 0) {
    patchBudget.maxCalls = Math.max(1, Math.floor(Number(budget.maxCalls) || 0)) * 2;
    patchBudget.maxTokens = Math.max(1, Math.floor(Number(budget.maxTokens) || 0)) * 2;
  }
  return {
    patch: { scenarios: { [scenarioKey]: { budget: patchBudget } } },
    scenarioKey,
    budgetPatch: patchBudget,
    title: `给场景「${scenarioKey}」提高预算额度`,
    explanation: `工具 ${tool} 的调用因「${reason || '额度不足'}」被拒。建议把场景「${scenarioKey}」的预算提高一倍（${Object.entries(patchBudget).map(([k, v]) => `${k}=${v}`).join('，')}）。预算只是放开当前场景的上限，不会改审批或参数校验。`,
  };
}

/**
 * 为一个被拒绝的工具调用生成修复建议。
 * @param {object} entry 原始审计条目（需要 event/decision/tool/reason/intent_tags 等）
 * @param {{config?: object, registry?: object}} [context]
 * @returns {object|null}
 */
export function buildRemediation(entry, context = {}) {
  const raw = entry && typeof entry === 'object' ? entry : null;
  if (!raw) return null;
  if (raw.event !== 'tool_call' || raw.decision !== 'deny') return null;
  if (typeof raw.tool !== 'string' || !raw.tool) return null;
  const config = normalizeConfig(context.config ?? {});
  const registry = context.registry ?? createRegistry(config.registryOverrides);
  const kind = classify(raw, config, registry);
  if (kind === 'parameter-guard') {
    return {
      code: 'parameter-guard',
      title: '这是参数级安全拦截，不建议靠改策略放行',
      explanation: `这次拒绝来自参数校验（规则 ${raw.param_guard?.rule ?? '未知'}${raw.param_guard?.field ? `，字段 ${raw.param_guard.field}` : ''}），它先于审批与预算执行。请检查或改写要传给工具的参数；把工具加入白名单不会绕过参数校验。`,
      patch: null,
      patchYaml: '',
      verification: null,
    };
  }
  let built;
  if (kind === 'register-tool') built = buildRegisterPatch(raw, config, registry);
  else if (kind === 'raise-budget') built = buildBudgetPatch(raw, config, registry);
  else if (kind === 'enable-approval') built = buildApprovalPatch(raw, config, registry);
  else if (kind === 'grant-capability') built = buildCapabilityPatch(raw, config, registry);
  else built = buildAllowToolPatch(raw, config, registry);
  const remediation = {
    code: kind,
    title: built.title,
    explanation: built.explanation,
    patch: built.patch,
    patchYaml: renderPatchYaml(built.patch),
    scenario: built.scenarioKey ?? null,
    verification: null,
  };
  remediation.verification = verifyRemediation(raw, remediation, { config, registry });
  return remediation;
}

/**
 * 用 dryRun 对比「当前配置」与「应用建议补丁后的配置」，看目标工具是否从拒绝变为放行/待批准。
 * 不修改配置、不写状态。预算类建议用「额度刚好耗尽」的配额快照来验证。
 */
export function verifyRemediation(entry, remediation, context = {}) {
  const raw = entry && typeof entry === 'object' ? entry : {};
  const tool = typeof raw.tool === 'string' ? raw.tool : '';
  if (!tool || !remediation || !remediation.patch) return null;
  const config = normalizeConfig(context.config ?? {});
  const registry = context.registry ?? createRegistry(config.registryOverrides);
  const { tags } = baseInfo(raw);
  const capabilities = uniqStrings(Array.isArray(raw.capability_set) ? raw.capability_set : []);
  const available = uniqStrings([...registry.names(), tool]);
  const candidate = normalizeConfig(mergePatch(config, remediation.patch));
  const baseOptions = {
    registry,
    available,
    ...(tags.length > 0 ? { intentTags: tags } : {}),
    ...(capabilities.length > 0 ? { capabilitySet: capabilities } : {}),
    entry: config.entry,
  };
  const actionOf = (cfg, quota) => {
    try {
      const result = dryRun(cfg, [], { ...baseOptions, quota: quota ?? null });
      const decision = (result.decisions ?? []).find((item) => item.tool === tool);
      return decision?.action === 'allow' || decision?.action === 'ask' || decision?.action === 'deny' ? decision.action : 'deny';
    } catch {
      return 'error';
    }
  };
  if (remediation.code === 'raise-budget') {
    const beforeBudget = effectiveForIntent(config, tags).budget ?? {};
    const afterBudget = effectiveForIntent(candidate, tags).budget ?? {};
    // 只把补丁触及的维度模拟为「刚好耗尽」，避免把只超了调用次数的场景也当成 token 超限。
    const patchKeys = new Set();
    const scenarioKey = remediation.scenario;
    const patchedBudget = scenarioKey ? candidate.scenarios?.[scenarioKey]?.budget : null;
    if (patchedBudget && typeof patchedBudget === 'object') for (const key of Object.keys(patchedBudget)) patchKeys.add(key);
    const callsExhausted = patchKeys.size === 0 || patchKeys.has('maxCalls');
    const tokensExhausted = patchKeys.size === 0 || patchKeys.has('maxTokens');
    const exhaustedBefore = {
      maxCalls: Number(beforeBudget.maxCalls) || 0,
      maxTokens: Number(beforeBudget.maxTokens) || 0,
      usedCalls: callsExhausted ? Number(beforeBudget.maxCalls) || 0 : 0,
      usedTokens: tokensExhausted ? Number(beforeBudget.maxTokens) || 0 : 0,
      warnRatio: 0.8,
      warned: false,
    };
    const exhaustedAfter = {
      ...exhaustedBefore,
      maxCalls: Number(afterBudget.maxCalls) || 0,
      maxTokens: Number(afterBudget.maxTokens) || 0,
    };
    const before = actionOf(config, exhaustedBefore);
    const after = actionOf(candidate, exhaustedAfter);
    return {
      before,
      after,
      improved: after === 'allow' || after === 'ask',
      method: 'dryRun',
      summary: after === 'allow' || after === 'ask'
        ? `验证通过：补齐后的额度允许 ${tool} 的调用（dryRun 模拟刚耗尽旧额度的场景）。`
        : `验证未通过：按此补丁调整后，${tool} 仍会被拒绝，请检查是否还有其他限制。`,
    };
  }
  const before = actionOf(config, null);
  const after = actionOf(candidate, null);
  return {
    before,
    after,
    improved: after === 'allow' || after === 'ask',
    method: 'dryRun',
    summary: after === 'allow' || after === 'ask'
      ? `验证通过：应用这条补丁后，${tool} 在相同意图与能力下会变为「${after === 'ask' ? '需要批准' : '可以直接用'}」。`
      : `验证未通过：应用这条补丁后 ${tool} 仍为拒绝，请检查是否还有其他限制（审批、预算或参数校验）。`,
  };
}
