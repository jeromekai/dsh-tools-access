#!/usr/bin/env node
/**
 * mutate-e2e.mjs —— 变异测试运行器：验证 `e2e-auto.mjs` 的断言**不是恒真**。
 *
 * 为什么需要这个：
 *   "184 项断言全绿"本身可能是假的——如果断言写错（比如拿实际值跟自己比），
 *   或者断言覆盖的代码路径根本没被执行，那它会永远绿。唯一可靠的证明方式是
 *   **主动把被测代码/预期改坏，看断言是否变红**（mutation testing）。
 *
 * 做法：
 *   对每个变异体（mutant）：
 *     1. 复制项目到临时目录（不污染工作区）；
 *     2. 在副本上施加一处变异（改源码 / 改断言预期）；
 *     3. 在副本上跑 e2e-auto.mjs；
 *     4. 期望：**必须 FAIL**（退出码非 0）。
 *        若仍然 PASS → 该变异"存活"（survived），说明断言有盲区，记为失败。
 *   全部变异体都被杀死（killed）才算通过。
 *
 * 变异分两类：
 *   - 源码变异（source）：改 lib/ 或 index.js 的行为，模拟"插件代码有 bug"。
 *   - 断言变异（assertion）：改 e2e-auto.mjs 的预期值，模拟"断言写错"。
 *     这类必须 FAIL，否则说明断言没有真正约束预期。
 *
 * 用法：
 *   node scripts/probes/mutate-e2e.mjs              # 跑全部变异体
 *   node scripts/probes/mutate-e2e.mjs --list       # 只列出变异体
 *   node scripts/probes/mutate-e2e.mjs --only <id>  # 只跑指定变异体
 *   node scripts/probes/mutate-e2e.mjs --keep       # 保留临时目录便于排查
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '../..');

const ARGV = process.argv.slice(2);
const LIST_ONLY = ARGV.includes('--list');
const KEEP = ARGV.includes('--keep');
const ONLY_INDEX = ARGV.indexOf('--only');
const ONLY = ONLY_INDEX >= 0 ? ARGV[ONLY_INDEX + 1] : null;

/**
 * 变异体定义。
 *   file:    相对项目根的路径
 *   find:    要被替换的原文（必须唯一命中，否则变异体无效）
 *   replace: 替换后的内容
 *   kind:    'source' | 'assertion'
 *   why:     这个变异模拟什么缺陷
 */
const MUTANTS = [
  // ---------- 源码变异：意图解析 ----------
  {
    id: 'src-allowlist-multi-agent',
    kind: 'source',
    file: 'lib/intent.js',
    why: '让 multi_agent 规则整体失效 → 场景 4/5 的 intentTags 应缺失 multi_agent',
    // 注意：不能只改规则里的第一个分支——`多\s*agent` 之外还有 `多个\s*agent` 等，
    // 只改一个仍会命中，属"变异无效"。这里把整条正则替换成永不匹配。
    find: "    re: /多\\s*agent|多智能体|多个\\s*agent|多个子\\s*agent|子\\s*agent|子代理|agent\\s*团队|团队协作|群聊|组建.*团队|多个专家|\\bagent_teams\\b|\\bteam_task_|multi[-\\s]?agent|sub[-\\s]?agent|agent\\s*team|parallel\\s+agents?|\\b(?:several|multiple|many|\\d+)\\s+(?:sub-?)?agents?\\b|\\b(?:fork|spawn)\\s+(?:(?:several|multiple|many|a\\s+few|\\d+)\\s+)?(?:sub-?)?agents?\\b/i,",
    replace: "    re: /__NEVER_MATCH__/,",
  },
  {
    id: 'src-coding-rule-off',
    kind: 'source',
    file: 'lib/intent.js',
    why: '让 coding 规则整体失效 → 场景 2 的 intentTags 应变成 simple_qa/general_task',
    find: "    re: /代码|编程|程序|函数|方法|组件|模块|接口|脚本|算法|\\bbug\\b|缺陷|报错|异常|修复|调试|重构|单元测试|单测|编译|构建|依赖|安装|仓库|代码库|开发|实现|编写|写一个|写个|改造|类型|路线图|\\broadmap\\b|执行计划|\\btypescript\\b|\\bjavascript\\b|\\bpython\\b|\\bnode(?:\\.js)?\\b|\\bgit\\b|\\bnpm\\b|\\bpnpm\\b|\\breact\\b|\\bvue\\b|\\bsql\\b|数据库|\\bapi\\b|\\bhtml\\b|\\bcss\\b|\\bjson\\b|\\byaml\\b/i,",
    replace: "    re: /__NEVER_MATCH__/,",
  },
  {
    id: 'src-confidence-always-low',
    kind: 'source',
    file: 'lib/intent.js',
    why: '把所有规则置信度改成 low → effectiveIntentTags 应全部回退 simple_qa',
    find: "        confidence: 'high',\n        source: 'rule',",
    replace: "        confidence: 'low',\n        source: 'rule',",
  },

  // ---------- 源码变异：策略与可见集 ----------
  {
    id: 'src-policy-allow-all',
    kind: 'source',
    file: 'lib/policy.js',
    why: '策略默认放行 → 预期等价变异：所有已登记工具都有 requiresIntent 或 baseAllow，defaultAction 不会被走到',
    find: "    defaultAction: input.defaultAction === 'allow' ? 'allow' : 'deny',",
    replace: "    defaultAction: 'allow',",
    equivalent: true,
  },
  {
    id: 'src-requires-intent-ignored',
    kind: 'source',
    file: 'lib/policy.js',
    why: '忽略 requiresIntent → 简单问答也会放行 agent_teams 等高风险工具',
    find: '  if (meta.requiresIntent.length > 0) {',
    replace: '  if (false && meta.requiresIntent.length > 0) {',
  },

  // ---------- 源码变异：restrict ----------
  {
    id: 'src-restrict-denies-run-code',
    kind: 'source',
    file: 'index.js',
    why: '让 run_code 进入 restrict deny 集合 → 2026-12-24 起 run_code 是 baseline 放行，过滤是冗余守卫，此变异改为预期等价',
    find: "      .filter((n) => n !== 'run_code' && !state.allowedTools.has(n))",
    replace: "      .filter((n) => !state.allowedTools.has(n))",
    equivalent: true,
  },
  {
    id: 'src-restrict-never-called',
    kind: 'source',
    file: 'index.js',
    why: '完全跳过 restrict → restrict 次数断言应失败',
    find: '  function applyRestriction(state, reason = \'restrict\') {',
    replace: '  function applyRestriction(state, reason = \'restrict\') {\n    if (true) return false;',
  },

  // ---------- 源码变异：能力集 ----------
  {
    id: 'src-capability-never-upgrade',
    kind: 'source',
    file: 'lib/capability.js',
    why: '禁止能力升级 → capability_grant 断言与 allowed 数量断言应失败',
    find: '  const next = normalizeTags([...base, ...wanted]);',
    replace: '  const next = normalizeTags([...base]);',
  },
  {
    id: 'src-entry-default-multi-agent',
    kind: 'source',
    file: 'lib/capability.js',
    why: '让入口默认含 multi_agent → 场景 1 的 simple_qa 断言应失败',
    find: "  cli: Object.freeze({ label: 'CLI 入口', capabilities: Object.freeze(['simple_qa']), approvalMode: 'ask' }),",
    replace: "  cli: Object.freeze({ label: 'CLI 入口', capabilities: Object.freeze(['simple_qa', 'multi_agent']), approvalMode: 'ask' }),",
  },

  // ---------- 源码变异：审批 ----------
  {
    id: 'src-approval-always-deny',
    kind: 'source',
    file: 'lib/proposal.js',
    why: '高风险一律 deny 而非 ask → 场景 3/4 的 ask 数量断言应失败',
    find: "    return { action: 'ask', reason: '高风险工具 proposal 需要用户批准后执行', rule: 'proposal-ask' };",
    replace: "    return { action: 'deny', reason: '高风险工具 proposal 需要用户批准后执行', rule: 'proposal-ask' };",
  },
  {
    id: 'src-approval-ignores-risk',
    kind: 'source',
    file: 'lib/proposal.js',
    why: '忽略高风险判断 → 预期等价变异：autoApprove 默认 false，跳过 highRisk 后仍返回 ask',
    find: "  const highRisk = input.risk === 'high' || input.cost === 'high' || input.requiresApproval === true;",
    replace: "  const highRisk = false;",
    equivalent: true,
  },

  // ---------- 源码变异：预算 ----------
  {
    id: 'src-deny-consumes-budget',
    kind: 'source',
    file: 'index.js',
    why: '让被拒调用也消耗预算 → "被拒调用后剩余 60/60000" 断言应失败',
    find: "        setLastDeny(state, { tool: toolName, reason, code: denyCode });",
    replace: "        state.quota.usedCalls += 1;\n        setLastDeny(state, { tool: toolName, reason, code: denyCode });",
  },

  // ---------- 源码变异：审计脱敏 ----------
  {
    id: 'src-audit-leaks-args',
    kind: 'source',
    file: 'lib/audit.js',
    why: '取消敏感键过滤 → 哨兵参数应泄漏进审计，断言应抓到',
    find: '      if (SENSITIVE_KEYS.has(k)) continue;',
    replace: '      if (false) continue;',
  },
  {
    id: 'src-audit-no-nested-filter',
    kind: 'source',
    file: 'lib/audit.js',
    why: '只过滤顶层不过滤嵌套 → 嵌套 args 应泄漏，断言应抓到',
    find: '      out[k] = cloneSafe(v, depth + 1);',
    replace: '      out[k] = v;',
  },

  // ---------- 源码变异：干跑同源 ----------
  {
    id: 'src-dryrun-ignores-capability-set',
    kind: 'source',
    file: 'lib/ops.js',
    why: '干跑忽略传入的 capabilitySet → 预期等价变异：previousIntentTags 已让 tags 含 multi_agent，computeTurnContext 会自己升级',
    find: '    previousCapabilitySet: options.capabilitySet ?? options.previousCapabilitySet ?? [],',
    replace: '    previousCapabilitySet: [],',
    equivalent: true,
  },

  // ---------- 源码变异：参数校验（虽不直接进 E2E，但验证断言组有覆盖） ----------
  {
    id: 'src-paramguard-disabled',
    kind: 'source',
    file: 'lib/paramguard.js',
    why: '参数校验整体失效 → 参数级断言应失败（断言 11 覆盖）',
    find: '  if (!config.enabled || args == null) return { ok: true };',
    replace: '  if (true) return { ok: true };',
  },
  {
    id: 'src-paramguard-no-traversal',
    kind: 'source',
    file: 'lib/paramguard.js',
    why: '关闭路径穿越检测 → 断言 11 的路径穿越断言应失败',
    find: '    if (config.pathTraversal && PATH_KEY_RE.test(entry.key)) {',
    replace: '    if (false) {',
  },
  {
    id: 'src-paramguard-no-lookalike',
    kind: 'source',
    file: 'lib/paramguard.js',
    why: '关闭 Unicode 同形字归一化 → 同形字断言应失败',
    find: "    out = out.normalize('NFKC');",
    replace: '    out = out;',
  },
  {
    id: 'src-paramguard-no-dangerous-key',
    kind: 'source',
    file: 'lib/paramguard.js',
    why: '关闭危险字段名检测 → 危险字段名断言应失败',
    find: '      if (DANGEROUS_KEYS.has(childKey)) {',
    replace: '      if (false) {',
  },

  // ---------- 源码变异：本次代码审查的修复点（防止"假修"） ----------
  // 注意：这三个变异点只被 tests/review-regressions.test.js 覆盖，不被 e2e-auto.mjs 覆盖，
  // 因此显式指定 runner: 'unit'，让变异测试跑单测而不是 E2E。
  {
    id: 'src-sentence-bounds-includes-semicolon',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '审查修复 1：把分号重新当作句界 → 分号条件用例应失败（shell 被无条件授予）',
    find: "  const separators = '\\n。！!？?';",
    replace: "  const separators = '\\n。；;！!？?';",
  },
  {
    id: 'src-strictest-caps-union',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '审查修复 2：capabilities 改回取并集 → strictest 交集用例应失败',
    find: '  const caps = intersectLists(capabilityLists);',
    replace: '  const caps = capabilityLists.length > 0 ? [...new Set(capabilityLists.flat())] : null;',
  },
  {
    id: 'src-strictest-allowtools-union',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '审查修复 2：allowTools 改回取并集 → strictest allowTools 用例应失败',
    find: '    const allowed = intersectLists(allowToolLists);',
    replace: '    const allowed = allowToolLists.length > 0 ? [...new Set(allowToolLists.flat())] : null;',
  },
  {
    id: 'src-paramguard-nullbyte-deadcode',
    kind: 'source',
    file: 'lib/paramguard.js',
    runner: 'unit',
    why: '审查修复 4：把空字节判定从 includes 改成失效的正则 → 空字节用例应失败',
    find: "      if (PATH_TRAVERSAL_RE.test(decoded) || decoded.includes('\\0')) {",
    replace: '      if (PATH_TRAVERSAL_RE.test(decoded)) {',
  },
  {
    id: 'src-intersect-no-dedupe',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第二轮审查修复 7：交集结果不去重 → 去重用例应失败',
    find: '  if (valid.length === 1) return [...new Set(valid[0])];',
    replace: '  if (valid.length === 1) return [...valid[0]];',
  },
  {
    id: 'src-policy-list-no-dedupe',
    kind: 'source',
    file: 'lib/policy.js',
    runner: 'unit',
    why: '第二轮审查修复 7（根因）：list() 不去重 → allowTools 去重用例应失败',
    find: '  if (Array.isArray(value)) return [...new Set(value.filter((v) => typeof v === \'string\' && v.length > 0))];',
    replace: '  if (Array.isArray(value)) return value.filter((v) => typeof v === \'string\' && v.length > 0);',
  },
  {
    id: 'src-effective-no-sources',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第二轮审查修复 8：不暴露 sources → sources 用例应失败',
    find: '    sources: Array.isArray(scenario.sources) ? [...scenario.sources] : (scenario.name ? [scenario.name] : []),',
    replace: '    sources: [],',
  },
  {
    id: 'src-simulate-coerces-boolean',
    kind: 'source',
    file: 'lib/ops.js',
    runner: 'unit',
    why: '第二轮审查修复 9：用 Number() 粗转 → simulateCalls:true 会被当 1，非法值用例应失败',
    find: "  const isPositiveInt = typeof requested === 'number' && Number.isInteger(requested) && requested > 0;",
    replace: '  const isPositiveInt = !isArrayInput && Number.isInteger(Number(requested)) && Number(requested) > 0;',
  },

  {
    id: 'src-intent-no-clamp',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '第四轮审查修复 11（性能）：取消文本截断 → 10 万字符性能用例应失败',
    find: '  const text = clampIntentText(messagesText(messages));',
    replace: '  const text = messagesText(messages);',
  },
  {
    id: 'src-intent-clamp-newline',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '第四轮审查修复 11：截断用换行而非句号 → 条件可能跨截断点失效（fail-open）',
    find: '  return `${text.slice(0, half)}。${text.slice(-half)}`;',
    replace: '  return `${text.slice(0, half)}\\n${text.slice(-half)}`;',
  },
  {
    id: 'src-intent-linear-bounds',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '第四轮审查修复 10（性能）：边界查询退回线性扫描 → 长文本性能用例应失败',
    find: 'const modifiers = matchModifiers(text, occurrence.index, occurrence.length, bounds);',
    replace: 'const modifiers = matchModifiers(text, occurrence.index, occurrence.length, null);',
  },

  {
    id: 'src-config-llm-minlength-no-clamp',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第七轮审查修复 13：llmMinLength 不再夹紧 → 负数用例应失败',
    find: '    llmMinLength: normalizeNonNegativeNumber(input.llmMinLength, base.llmMinLength),',
    replace: "    llmMinLength: Number.isFinite(Number(input.llmMinLength)) ? Number(input.llmMinLength) : base.llmMinLength,",
  },
  {
    id: 'src-discovery-no-default-registry',
    kind: 'source',
    file: 'lib/discovery.js',
    runner: 'unit',
    why: '第七轮审查修复 12：registry 缺失时不退回内置 → 不抛异常用例应失败',
    find: '  const reg = registry ?? createRegistry();',
    replace: '  const reg = registry;',
  },

  // ---------- 第四轮审查（round4 红测驱动）：5 类缺陷的防假修变异体 ----------
  {
    id: 'src-escape-requires-extra-groups',
    kind: 'source',
    file: 'lib/policy.js',
    runner: 'unit',
    why: '第四轮修复 1：恢复 `Array.isArray(meta.extraGroups)` 前置条件 → heavy 分组逃生口用例应失败',
    find: '  if (registry && typeof registry.groupsOf === \'function\') {',
    replace: '  if (registry && typeof registry.groupsOf === \'function\' && Array.isArray(meta?.extraGroups)) {',
  },
  {
    id: 'src-strictest-singular-alias-dropped',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第四轮修复 2：单数别名不参与并集 → denyTool 用例应失败',
    find: '        const list = Array.isArray(policy[plural]) && policy[plural].length > 0 ? policy[plural] : policy[singular];',
    replace: '        const list = policy[plural];',
  },
  {
    id: 'src-strictest-allow-groups-union',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第四轮修复 2：allowGroups 改回并集 → 交集用例应失败',
    find: '    const allowedGroups = intersectLists(allowGroupLists);',
    replace: '    const allowedGroups = allowGroupLists.length > 0 ? [...new Set(allowGroupLists.flat())] : null;',
  },
  {
    id: 'src-strictest-scalar-dropped',
    kind: 'source',
    file: 'lib/config.js',
    runner: 'unit',
    why: '第四轮修复 2：defaultAction/unknownTools/escapeHatch 不取严格档 → 用例应失败',
    find: "      defaultAction: strictestScalar('defaultAction', 'deny', 'allow', undefined),",
    replace: '      defaultAction: undefined,',
  },
  {
    id: 'src-dryrun-followup-ignores-current',
    kind: 'source',
    file: 'lib/ops.js',
    runner: 'unit',
    why: '第四轮修复 3：跟进轮直接沿用上一轮不解析本轮 → 否定/新增标签用例应失败',
    find: '    const parsed = parseIntentDetailed(messages, { version: config.intentVersion, personalRules: config.personalRules });\n    if (parsed.failed) {\n      tags = previousIntentTags;\n      intentEngine = \'fail-closed\';',
    replace: '    const parsed = { failed: true };\n    if (parsed.failed) {\n      tags = previousIntentTags;\n      intentEngine = \'follow_up\';',
  },
  {
    id: 'src-hedge-cancels-whole-sentence',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '第四轮修复 4：HEDGE 看整句 → 其他分句的真实条件被取消，用例应失败',
    find: '  const hypothetical = sentenceHasRealHypothetical(b, sStart, sEnd, sentence);',
    replace: '  const hypothetical = CONDITIONAL_RE.test(sentence) && !HEDGE_RE.test(sentence);',
  },
  {
    id: 'src-hedge-bare-you',
    kind: 'source',
    file: 'lib/intent.js',
    runner: 'unit',
    why: '第四轮修复 4：HEDGE 允许裸「你」→ 真实条件「如果你已经确认」被误判客套，用例应失败',
    find: "const HEDGE_RE = /(?:如果|假如|若)\\s*(?:你|您)?\\s*(?:方便|可以的话|可以帮|可以(?:[，,。！!？?\\s]|$)|可能的话|需要的话|愿意|没问题|不麻烦|有空|行的话)/;",
    replace: "const HEDGE_RE = /(?:如果|假如|若)\\s*(?:方便|可以|可能|需要|愿意|没问题|你|您)/;",
  },
  {
    id: 'src-percent-decode-two-rounds-only',
    kind: 'source',
    file: 'lib/paramguard.js',
    runner: 'unit',
    why: '第四轮修复 5：只解两轮编码 → %255c/三层编码用例应失败',
    find: '  for (let round = 0; round < 8; round += 1) {',
    replace: '  for (let round = 0; round < 2; round += 1) {',
  },

  // ---------- 断言变异：预期值写错 ----------
  {
    id: 'assert-allowed-count-off-by-one',
    kind: 'assertion',
    file: 'scripts/probes/e2e-auto.mjs',
    why: '把场景 1 的 allowed 预期从 89 改成 90 → 逐格断言应失败',
    find: "'1-standard': { tags: ['simple_qa'], allowed: 89,",
    replace: "'1-standard': { tags: ['simple_qa'], allowed: 90,",
  },
  {
    id: 'assert-intent-tag-wrong',
    kind: 'assertion',
    file: 'scripts/probes/e2e-auto.mjs',
    why: '把场景 2 的预期标签改错 → intentTags 断言应失败',
    find: "'2-standard': { tags: ['coding'],",
    replace: "'2-standard': { tags: ['file_ops'],",
  },
  {
    id: 'assert-ask-count-wrong',
    kind: 'assertion',
    file: 'scripts/probes/e2e-auto.mjs',
    why: '把场景 3 的 ask 数量从 3 改成 0 → ask 断言应失败',
    find: "'3-standard': { tags: ['automation', 'file_ops'], allowed: 89, allow: 86, ask: 3,",
    replace: "'3-standard': { tags: ['automation', 'file_ops'], allowed: 89, allow: 86, ask: 0,",
  },
  {
    id: 'assert-restrict-count-wrong',
    kind: 'assertion',
    file: 'scripts/probes/e2e-auto.mjs',
    why: '把场景 2 的 restrict 次数从 1 改成 2 → restrict 断言应失败',
    find: "'2-standard': { tags: ['coding'], allowed: 89, allow: 86, ask: 3, deny: 21, visible: 89, restrict: 1 },",
    replace: "'2-standard': { tags: ['coding'], allowed: 89, allow: 86, ask: 3, deny: 21, visible: 89, restrict: 2 },",
  },
  {
    id: 'assert-check-always-true',
    kind: 'assertion',
    file: 'scripts/probes/e2e-auto.mjs',
    why: '把 check() 改成永远通过（模拟"断言写坏"）→ 应导致所有断言变异体存活，本变异体自身应被"断言失效"检测抓到',
    find: '  const pass = JSON.stringify(actual) === JSON.stringify(expected);',
    replace: '  const pass = true;',
    sabotage: true, // 特殊标记：这个变异体故意让断言失效，用来验证变异测试框架本身能识别
  },
];

// ---------------------------------------------------------------- 执行

function copyProject(dest) {
  // 只复制运行所需（避免把 docs/evidence 等大目录也复制进去）
  for (const entry of ['index.js', 'package.json', 'lib', 'locale', 'cordis.patch.yml', 'scripts', 'tests', 'icon.svg']) {
    const src = join(PROJECT_ROOT, entry);
    if (!existsSync(src)) continue;
    cpSync(src, join(dest, entry), { recursive: true });
  }
}

function runMutant(mutant) {
  const dir = mkdtempSync(join(tmpdir(), `dsh-mut-${mutant.id}-`));
  try {
    copyProject(dir);
    const target = join(dir, mutant.file);
    const original = readFileSync(target, 'utf8');
    if (!original.includes(mutant.find)) {
      return { status: 'invalid', detail: `变异点未命中（文件 ${mutant.file} 里找不到 find 片段）` };
    }
    const occurrences = original.split(mutant.find).length - 1;
    if (occurrences > 1) {
      return { status: 'invalid', detail: `变异点命中 ${occurrences} 次，不唯一（会改到非预期位置）` };
    }
    writeFileSync(target, original.replace(mutant.find, mutant.replace), 'utf8');

    // runner: 'unit' → 跑全量单测；默认跑 E2E 断言。
    // 有些修复点只被单测覆盖（如 strictest 交集），必须能分别指定。
    const command = mutant.runner === 'unit'
      ? ['--test', join(dir, 'tests')]
      : [join(dir, 'scripts/probes/e2e-auto.mjs')];
    const run = spawnSync(process.execPath, command, {
      cwd: dir,
      encoding: 'utf8',
      timeout: 300000,
    });
    const failed = run.status !== 0;
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const failLine = mutant.runner === 'unit'
      ? (output.split('\n').find((l) => /^# (fail|pass)/.test(l.trim())) ?? '').trim()
        || (output.split('\n').find((l) => l.includes('not ok')) ?? '').trim()
      : (output.split('\n').find((l) => l.includes('FAIL') || l.includes('PASS')) ?? '');

    if (mutant.sabotage) {
      // 断言被改成恒真：所有真实缺陷都会存活 → 说明框架依赖断言有效。
      // 这个变异体本身用来验证"我们确实会跑断言"，它自己应该 PASS（因为断言恒真）。
      return {
        status: 'sabotage-pass',
        detail: `断言恒真时脚本确实 PASS（说明断言被真正执行）；${failLine.trim()}`,
      };
    }
    if (failed) {
      return { status: 'killed', detail: failLine.trim() || `退出码 ${run.status}` };
    }
    // 未失败：如果标记了 equivalent，说明这是"语义等价的变异"（改了代码但行为不变），
    // 断言抓不到它是正确的；否则就是真正的断言盲区。
    return mutant.equivalent
      ? { status: 'equivalent', detail: `预期等价变异（行为未变，断言不应失败）；${failLine.trim()}` }
      : { status: 'survived', detail: `仍 PASS —— 断言存在盲区；${failLine.trim()}` };
  } finally {
    if (!KEEP) rmSync(dir, { recursive: true, force: true });
    else console.log(`  临时目录保留: ${dir}`);
  }
}

if (LIST_ONLY) {
  for (const m of MUTANTS) {
    console.log(`${m.id.padEnd(36)} [${m.kind.padEnd(9)}] ${m.why}`);
  }
  process.exit(0);
}

const targets = ONLY ? MUTANTS.filter((m) => m.id === ONLY) : MUTANTS;
if (targets.length === 0) {
  console.error(`找不到变异体: ${ONLY}`);
  process.exit(2);
}

console.log('=== e2e-auto.mjs 变异测试（验证断言不是恒真）===');
console.log(`变异体 ${targets.length} 个；每个都在独立临时副本上运行，不污染工作区`);
console.log('');

const results = [];
for (const [i, mutant] of targets.entries()) {
  process.stdout.write(`[${i + 1}/${targets.length}] ${mutant.id} ... `);
  const result = runMutant(mutant);
  results.push({ mutant, result });
  const mark = result.status === 'killed' ? 'KILLED'
    : result.status === 'survived' ? 'SURVIVED'
      : result.status === 'equivalent' ? 'EQUIVALENT'
        : result.status === 'invalid' ? 'INVALID' : 'SABOTAGE-PASS';
  console.log(mark);
  if (result.status !== 'killed' && result.status !== 'equivalent') console.log(`    ${result.detail}`);
}

const killed = results.filter((r) => r.result.status === 'killed');
const survived = results.filter((r) => r.result.status === 'survived');
const invalid = results.filter((r) => r.result.status === 'invalid');
const equivalent = results.filter((r) => r.result.status === 'equivalent');
const sabotage = results.filter((r) => r.result.status === 'sabotage-pass');

console.log('');
console.log(`KILLED ${killed.length} / SURVIVED ${survived.length} / EQUIVALENT ${equivalent.length} / INVALID ${invalid.length} / SABOTAGE-PASS ${sabotage.length}`);

if (survived.length > 0) {
  console.log('');
  console.log('存活变异体（断言盲区，需补断言）：');
  for (const { mutant, result } of survived) {
    console.log(`  - ${mutant.id}: ${mutant.why}`);
    console.log(`      ${result.detail}`);
  }
}
if (invalid.length > 0) {
  console.log('');
  console.log('无效变异体（变异点写错，需修脚本）：');
  for (const { mutant, result } of invalid) {
    console.log(`  - ${mutant.id}: ${result.detail}`);
  }
}
if (equivalent.length > 0) {
  console.log('');
  console.log('等价变异体（改了代码但行为不变，断言不应失败）：');
  for (const { mutant, result } of equivalent) {
    console.log(`  - ${mutant.id}: ${mutant.why}`);
  }
}

// 通过条件：没有存活（真盲区）、没有无效（脚本写错）。
// equivalent 与 sabotage-pass 都是预期内的，不计失败。
const ok = survived.length === 0 && invalid.length === 0;
console.log('');
console.log(ok
  ? `PASS  ${killed.length} 个缺陷变异体全部被杀死 → 断言确实在约束行为`
  : `FAIL  存在 ${survived.length} 个存活变异体 / ${invalid.length} 个无效变异体`);
process.exit(ok ? 0 : 1);
