import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateConfig,
  normalizeConfig,
  effectiveForIntent,
  mergePolicyConfig,
} from '../lib/config.js';
import { setQuotaBudget } from '../lib/quota.js';

test('validateConfig 接受默认配置并给出可操作错误', () => {
  assert.equal(validateConfig({}).ok, true);
  assert.equal(validateConfig({ budget: { maxCalls: 60, maxTokens: 60000, warnRatio: 0.8 }, approvalMode: 'ask', compat: 'warn' }).ok, true);
  const bad = validateConfig({
    budget: { maxCalls: 'abc', maxTokens: -1, warnRatio: 2 },
    approvalMode: 'maybe',
    compat: 'takeover',
    policy: { allowTools: ['read', ''] },
    scenarios: { coding: { budget: { maxCalls: 1.5 }, approvalMode: 'x', policy: { denyTool: 'read' } } },
  });
  assert.equal(bad.ok, false);
  const text = bad.errors.join('\n');
  assert.ok(text.includes('budget.maxCalls'));
  assert.ok(text.includes('budget.maxTokens'));
  assert.ok(text.includes('budget.warnRatio'));
  assert.ok(text.includes('approvalMode'));
  assert.ok(text.includes('compat'));
  assert.ok(text.includes('policy.allowTools'));
  assert.ok(text.includes('scenarios.coding.budget.maxCalls'));
  assert.ok(text.includes('scenarios.coding.approvalMode'));
  assert.ok(text.includes('scenarios.coding.policy.denyTool'));
});

test('validateConfig 对未知配置项只发警告', () => {
  const result = validateConfig({ unknownTop: true, budget: { maxCalls: 1, maxTokens: 2, warnRatio: 0.5 }, scenarios: { coding: { extra: 1 } } });
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((w) => w.includes('unknownTop')));
  assert.ok(result.warnings.some((w) => w.includes('scenarios.coding.extra')));
});

test('场景解析：按标签优先、default 兜底，并合并策略覆盖', () => {
  const cfg = normalizeConfig({
    policy: { denyGroups: ['heavy'], allowTools: ['read'] },
    budget: { maxCalls: 60, maxTokens: 60000, warnRatio: 0.8 },
    scenarios: {
      coding: {
        budget: { maxCalls: 10 },
        approvalMode: 'deny',
        policy: { denyTools: ['write'] },
      },
      default: { budget: { maxCalls: 3 } },
    },
  });
  const coding = effectiveForIntent(cfg, ['coding', 'file_ops']);
  assert.equal(coding.scenario, 'coding');
  assert.equal(coding.budget.maxCalls, 10);
  assert.equal(coding.budget.maxTokens, 60000);
  assert.equal(coding.approvalMode, 'deny');
  assert.deepEqual(coding.policy.denyTools, ['write']);
  assert.deepEqual(coding.policy.denyGroups, ['heavy']);
  assert.deepEqual(coding.policy.allowTools, ['read']);
  const fallback = effectiveForIntent(cfg, ['simple_qa']);
  assert.equal(fallback.scenario, 'default');
  assert.equal(fallback.budget.maxCalls, 3);
  assert.equal(fallback.approvalMode, 'ask');
  assert.deepEqual(mergePolicyConfig(cfg.policy, { denyTools: ['glob'] }).denyTools, ['glob']);
});

test('capabilityGuard：默认 enforce，仅接受 warn/enforce，其余回退 enforce', () => {
  assert.equal(normalizeConfig({}).capabilityGuard, 'enforce');
  assert.equal(normalizeConfig({ capabilityGuard: 'warn' }).capabilityGuard, 'warn');
  assert.equal(normalizeConfig({ capabilityGuard: 'enforce' }).capabilityGuard, 'enforce');
  assert.equal(normalizeConfig({ capabilityGuard: 'foo' }).capabilityGuard, 'enforce', '非法值回退 enforce');

  assert.equal(validateConfig({ capabilityGuard: 'warn' }).ok, true);
  assert.equal(validateConfig({ capabilityGuard: 'enforce' }).ok, true);
  const bad = validateConfig({ capabilityGuard: 'foo' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('capabilityGuard')), '非法值应报错');
});

test('setQuotaBudget 更新限额并保留已用用量', () => {
  const quota = { maxCalls: 60, maxTokens: 60000, warnRatio: 0.8, usedCalls: 2, usedTokens: 1200, warned: false };
  setQuotaBudget(quota, { maxCalls: 5, maxTokens: 9000, warnRatio: 0.5 });
  assert.equal(quota.maxCalls, 5);
  assert.equal(quota.maxTokens, 9000);
  assert.equal(quota.warnRatio, 0.5);
  assert.equal(quota.usedCalls, 2);
  assert.equal(quota.usedTokens, 1200);
});

test('budgetRenewal 配置：默认关闭，可开启并校验续期次数', () => {
  assert.deepEqual(normalizeConfig({}).budgetRenewal, { enabled: false, maxRenewals: 3, allowUnlimitedRenewals: false });
  assert.deepEqual(normalizeConfig({ budgetRenewal: { enabled: true, maxRenewals: 5 } }).budgetRenewal, { enabled: true, maxRenewals: 5, allowUnlimitedRenewals: false });
  assert.equal(validateConfig({ budgetRenewal: { enabled: true, maxRenewals: 5 } }).ok, true);
  assert.equal(validateConfig({ budgetRenewal: { enabled: 'yes' } }).ok, false);
  assert.equal(validateConfig({ budgetRenewal: { enabled: true, maxRenewals: -1 } }).ok, false);
  assert.equal(validateConfig({ budgetRenewal: 'x' }).ok, false);
});

test('budgetRenewal 无限续期：必须显式 allowUnlimitedRenewals 且有全局硬预算', () => {
  assert.equal(validateConfig({ budgetRenewal: { enabled: true, maxRenewals: null } }).ok, false);
  assert.equal(validateConfig({ budgetRenewal: { enabled: true, maxRenewals: null, allowUnlimitedRenewals: true } }).ok, false, '没有全局硬预算时不能无限续期');
  const ok = validateConfig({ budgetRenewal: { enabled: true, maxRenewals: null, allowUnlimitedRenewals: true }, dailyBudget: { maxCalls: 1000, maxTokens: 1000000, warnRatio: 0.8 } });
  assert.equal(ok.ok, true);
  assert.equal(normalizeConfig({ budgetRenewal: { enabled: true, maxRenewals: null, allowUnlimitedRenewals: true } }).budgetRenewal.maxRenewals, null);
});

test('taskLeaseTtlMs 字符串 0 也按关闭处理，不会回退到默认 30 分钟', () => {
  assert.equal(normalizeConfig({ taskLeaseTtlMs: '0' }).taskLeaseTtlMs, 0);
  assert.equal(normalizeConfig({ taskLeaseTtlMs: 0 }).taskLeaseTtlMs, 0);
  assert.equal(normalizeConfig({}).taskLeaseTtlMs, 30 * 60 * 1000);
});
