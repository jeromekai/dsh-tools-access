/**
 * Phase 11：可选增强后端接口（灰度、默认关闭）。
 *
 * 通过 DSH 服务名（默认 toolsAccessBackend）接入外部策略后端；
 * 只允许后端把本地已放行的调用进一步收紧为 deny/ask，不能放宽本地拒绝。
 * 后端缺失或抛错时静默回退到本地策略，保证可回滚。
 */

export const DEFAULT_BACKEND_SERVICE = 'toolsAccessBackend';

export function normalizeEnhancedBackend(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: input.enabled === true,
    service: typeof input.service === 'string' && input.service ? input.service : DEFAULT_BACKEND_SERVICE,
  };
}

/**
 * 调用增强后端 evaluate；仅接受 deny/ask，返回 null 表示不干预或回退。
 * @param {object|undefined} service
 * @param {object} context
 * @returns {Promise<{action:'deny'|'ask', reason:string}|null>}
 */
export async function consultEnhancedBackend(service, context) {
  if (!service || typeof service.evaluate !== 'function') return null;
  try {
    const result = await service.evaluate(context);
    if (!result || typeof result !== 'object') return null;
    const action = result.action ?? result.decision;
    if (action !== 'deny' && action !== 'ask') return null;
    const reason = typeof result.reason === 'string' && result.reason.trim()
      ? result.reason
      : '增强后端要求收紧该工具调用';
    return { action, reason };
  } catch {
    return null;
  }
}
