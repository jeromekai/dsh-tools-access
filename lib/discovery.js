/**
 * Phase 11：动态/MCP/第三方工具发现与登记辅助。
 * 只给出元数据建议与操作指引，不自动放行；未登记工具仍按 unknownTools 保守拒绝。
 */

import { createRegistry } from './registry.js';

export function inferToolPrefix(name) {
  if (typeof name !== 'string' || !name) return 'dynamic';
  if (/^mcp_/i.test(name)) return 'mcp';
  const index = name.indexOf('_');
  return index > 0 ? name.slice(0, index) : 'dynamic';
}

/** 为未登记工具生成可复制的 registryOverrides 建议与登记指引。 */
export function suggestRegistration(name, options = {}) {
  const isMcp = /^mcp_/i.test(name);
  const prefix = inferToolPrefix(name);
  const suggestedOverride = isMcp
    ? {
        plugin: 'mcp',
        group: 'heavy',
        cost: 'high',
        risk: 'medium',
        requiresIntent: ['mcp', 'coding', 'research', 'automation'],
        requiresApproval: false,
        estimatedTokens: 3000,
      }
    : {
        plugin: prefix,
        group: 'dynamic',
        cost: 'medium',
        risk: 'medium',
        requiresIntent: [],
        requiresApproval: false,
        estimatedTokens: 500,
      };
  const unknownMode = options.unknownTools ?? 'deny';
  return {
    name,
    inferredPlugin: suggestedOverride.plugin,
    suggestedOverride,
    guidance: `发现未登记工具 ${name}（unknownTools=${unknownMode}）：当前默认拒绝。请将其加入 registryOverrides（键为 ${name}）或 policy.allowTools 后重新校验；建议元数据见 suggestedOverride。`,
  };
}

/**
 * 从当前工具名集合中找出未登记工具并去重。
 * @param {Iterable<string>|string[]} availableNames
 * @param {object} registry createRegistry 返回值
 */
export function discoverUnknownTools(availableNames, registry, options = {}) {
  // registry 缺失时退回内置注册表，避免调用方漏传导致抛异常（审查发现）。
  const reg = registry ?? createRegistry();
  const names = Array.isArray(availableNames) ? availableNames : [];
  const unknown = [];
  const seen = new Set();
  const list = availableNames && typeof availableNames[Symbol.iterator] === 'function' ? availableNames : [];
  for (const name of list) {
    if (typeof name !== 'string' || !name || seen.has(name)) continue;
    seen.add(name);
    if (reg.metadataFor(name).registered) continue;
    unknown.push(suggestRegistration(name, options));
  }
  return unknown;
}
