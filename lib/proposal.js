/**
 * Phase 10D：proposal 审批层。
 * 高风险工具生成 proposal（tool/reason/estimatedCost/requestedCapability），
 * 按预算 + 规则自动批 / ask / deny；proposal 不替代 guard，也不能绕过 guard。
 */

let proposalSeq = 0;

/**
 * 创建 proposal 对象。
 * @param {{tool:string, reason?:string, estimatedCost?:number, requestedCapability?:string|null, meta?:object, callId?:string}} input
 */
export function createProposal(input = {}) {
  const meta = input.meta ?? {};
  const requiredCapabilities = Array.isArray(input.requiredCapabilities)
    ? input.requiredCapabilities.filter((tag) => typeof tag === 'string' && tag)
    : Array.isArray(meta.requiresIntent)
      ? [...meta.requiresIntent]
      : [];
  proposalSeq += 1;
  return {
    id: `proposal-${proposalSeq}`,
    tool: input.tool ?? null,
    reason: input.reason ?? '高风险工具请求执行',
    estimatedCost: Number.isFinite(Number(input.estimatedCost))
      ? Number(input.estimatedCost)
      : (Number.isFinite(Number(meta.estimatedTokens)) ? Number(meta.estimatedTokens) : 0),
    requestedCapability: input.requestedCapability
      ?? (requiredCapabilities.length > 0 ? requiredCapabilities[0] : null),
    requiredCapabilities: [...new Set(requiredCapabilities)],
    risk: meta.risk ?? 'high',
    cost: meta.cost ?? 'high',
    requiresApproval: Boolean(meta.requiresApproval),
    callId: input.callId ?? null,
    createdAt: new Date().toISOString(),
  };
}

function remainingOf(options) {
  const { quota, budget } = options;
  if (quota && typeof quota === 'object') {
    return {
      calls: Math.max(0, Number(quota.maxCalls ?? 0) - Number(quota.usedCalls ?? 0)),
      tokens: Math.max(0, Number(quota.maxTokens ?? 0) - Number(quota.usedTokens ?? 0)),
    };
  }
  if (budget && typeof budget === 'object') {
    return {
      calls: Math.max(0, Number(budget.maxCalls ?? 0) - Number(budget.usedCalls ?? 0)),
      tokens: Math.max(0, Number(budget.maxTokens ?? 0) - Number(budget.usedTokens ?? 0)),
    };
  }
  return null;
}

/**
 * 评估 proposal。autoApprove 默认关闭；高风险始终走 ask/deny。
 * @returns {{action:'allow'|'ask'|'deny', reason:string, rule:string}}
 */
export function evaluateProposal(proposal, options = {}) {
  const input = proposal && typeof proposal === 'object' ? proposal : {};
  const config = options.config && typeof options.config === 'object' ? options.config : {};
  const proposalConfig = config.proposal && typeof config.proposal === 'object' ? config.proposal : {};
  const approvalMode = options.approvalMode ?? config.approvalMode ?? 'ask';
  const onBudgetExceeded = options.onBudgetExceeded ?? config.onBudgetExceeded ?? 'deny';

  const requiredCapabilities = Array.isArray(input.requiredCapabilities) && input.requiredCapabilities.length > 0
    ? input.requiredCapabilities
    : input.requestedCapability
      ? [input.requestedCapability]
      : [];
  if (Array.isArray(options.capabilitySet) && requiredCapabilities.length > 0) {
    if (!requiredCapabilities.some((tag) => options.capabilitySet.includes(tag))) {
      return {
        action: 'deny',
        reason: `proposal 请求的能力 [${requiredCapabilities.join(', ')}] 未在当前会话能力集中授予`,
        rule: 'proposal-capability-denied',
      };
    }
  }

  const remaining = remainingOf(options);
  const estimatedCost = Number.isFinite(Number(input.estimatedCost)) ? Number(input.estimatedCost) : 0;
  const budgetExceeded = remaining
    ? remaining.calls <= 0 || remaining.tokens < estimatedCost
    : false;
  if (budgetExceeded) {
    if (onBudgetExceeded === 'ask' && approvalMode !== 'deny') {
      return { action: 'ask', reason: '预算不足，需用户确认是否继续执行该高风险工具', rule: 'proposal-budget-ask' };
    }
    return { action: 'deny', reason: '预算不足，proposal 被拒绝', rule: 'proposal-budget-deny' };
  }

  const highRisk = input.risk === 'high' || input.cost === 'high' || input.requiresApproval === true;
  if (highRisk) {
    if (approvalMode === 'deny') {
      return { action: 'deny', reason: '高风险 proposal 需要用户审批，但当前审批已禁用', rule: 'proposal-approval-disabled' };
    }
    return { action: 'ask', reason: '高风险工具 proposal 需要用户批准后执行', rule: 'proposal-ask' };
  }

  if (proposalConfig.autoApprove === true && proposalConfig.allowLowRisk !== false) {
    return { action: 'allow', reason: '低风险 proposal 在预算内自动批准', rule: 'proposal-auto-approve' };
  }
  if (approvalMode === 'deny') {
    return { action: 'deny', reason: 'proposal 需要用户审批，但当前审批已禁用', rule: 'proposal-approval-disabled' };
  }
  return { action: 'ask', reason: 'proposal 需要用户批准后执行', rule: 'proposal-ask' };
}
