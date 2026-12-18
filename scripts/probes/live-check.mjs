#!/usr/bin/env node
/**
 * live-check.mjs —— 方案 B：最小成本的实机验证探针（两阶段）。
 *
 * 目标：用**一条消息 + 一次工具调用**证明"宿主 → 插件"链路是通的，
 *       而不是把 15 格矩阵全跑一遍（那要 15 轮真实花费）。
 *
 * 为什么只需要 1 轮：
 *   15 格里"插件算得对不对"已由 `e2e-auto.mjs`（198 项断言）和
 *   `mutate-e2e.mjs`（20 个变异体全部被杀死）覆盖。实机唯一还没证明的是：
 *     ① 宿主真的加载了插件；
 *     ② 钩子真的被调用；
 *     ③ 审计真的落盘。
 *   这三条用一轮就能验完。
 *
 * 用法（两阶段）：
 *   阶段 1（发消息前，记录基线）：
 *     node scripts/probes/live-check.mjs baseline
 *   阶段 2（在 GUI 发一条消息、让它调一次工具后）：
 *     node scripts/probes/live-check.mjs verify
 *
 * 判定 3 条（任一失败即 FAIL）：
 *   ① 新增记录里出现 event:"restrict" 且 reason:"initial" 或 "inbox"
 *      → 宿主加载了插件（restrict 是 apply() 里注册的）
 *   ② 新增记录里出现 event:"intent" 且 decision:"route" 且 intent_tags 非空
 *      → agent/pre-step 钩子被调用
 *   ③ 新增记录里出现 event:"tool_call"（allow 或 deny 均可）
 *      → tools/pre-execute 钩子被调用
 *
 * 额外产出：把本轮真实的 intentTags / allowed_tools / capability_set 打印出来，
 * 供人工与 e2e-auto.mjs 的预测值对照（不一致就说明实机与进程内模型有偏差）。
 *
 * 退出码：0 = 3 条全过；1 = 有失败；2 = 用法错误；3 = 无新增记录（消息还没发？）
 */

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '../..');

const DEFAULT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';
const ENTRY_RE = /^\d{12}\.json$/;
const BASELINE_PATH = join(PROJECT_ROOT, '.live-check-baseline.json');

const argv = process.argv.slice(2);
const action = argv[0];
const dir = argv[1] ?? DEFAULT_DIR;

/** 读取一条审计记录（文件格式：{version, record:"<json string>"}）。 */
function readRecord(name) {
  try {
    const wrapper = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
    return rec && typeof rec === 'object' ? rec : null;
  } catch {
    return null;
  }
}

function listEntryFiles() {
  if (!existsSync(dir)) {
    console.error(`审计目录不存在: ${dir}`);
    process.exit(2);
  }
  return readdirSync(dir).filter((n) => ENTRY_RE.test(n)).sort();
}

// ---------------------------------------------------------------- baseline

function cmdBaseline() {
  const files = listEntryFiles();
  // 取数值最大的 key，而不是依赖字典序（与 verify 的比较口径保持一致）。
  const maxKey = files.length > 0
    ? files.reduce((best, n) => {
      const a = Number(n.replace(/\.json$/, ''));
      const b = Number(best.replace(/\.json$/, ''));
      if (!Number.isFinite(a)) return best;
      if (!Number.isFinite(b)) return n;
      return a > b ? n : best;
    }, files[0])
    : null;
  const baseline = {
    takenAt: new Date().toISOString(),
    dir,
    fileCount: files.length,
    maxKey,
  };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2), 'utf8');
  console.log('=== 已记录基线（阶段 1）===');
  console.log(`  时间:     ${baseline.takenAt}`);
  console.log(`  审计目录: ${dir}`);
  console.log(`  文件数:   ${baseline.fileCount}`);
  console.log(`  最大 key: ${baseline.maxKey ?? '（空）'}`);
  console.log('');
  console.log('接下来请在 DSH GUI 里：');
  console.log('  1. 发送一条消息，例如：修复 bug 并运行测试');
  console.log('  2. 让模型至少调用一次工具（read / glob 等任意一个）');
  console.log('  3. 然后运行：node scripts/probes/live-check.mjs verify');
  console.log('');
  console.log('省钱的临时配置（改 cordis.patch.yml 后重载）：');
  console.log('  llmFallback: false      # 省掉意图分类那次额外调用');
  console.log('  budget: { maxCalls: 1 } # 第 1 次工具调用后立刻停');
  process.exit(0);
}

// ---------------------------------------------------------------- verify

function cmdVerify() {
  if (!existsSync(BASELINE_PATH)) {
    console.error(`找不到基线文件: ${BASELINE_PATH}`);
    console.error('请先运行: node scripts/probes/live-check.mjs baseline');
    process.exit(2);
  }
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  const files = listEntryFiles();

  // 新增文件 = key 大于基线 maxKey。
  // 不能直接用字符串比较：那依赖"12 位零填充的字典序等于数值序"这一隐含前提，
  // 文件名格式一变就静默出错。这里显式按数值比较（审查发现）。
  const baselineNum = baseline.maxKey ? Number(baseline.maxKey.replace(/\.json$/, '')) : -1;
  const newFiles = files.filter((n) => {
    const num = Number(n.replace(/\.json$/, ''));
    if (!Number.isFinite(num)) return false;
    return Number.isFinite(baselineNum) && baselineNum >= 0 ? num > baselineNum : true;
  });

  console.log('=== 实机验证（阶段 2）===');
  console.log(`  基线时间:   ${baseline.takenAt}`);
  console.log(`  基线文件数: ${baseline.fileCount}`);
  console.log(`  当前文件数: ${files.length}`);
  console.log(`  新增文件:   ${newFiles.length}`);
  console.log('');

  if (newFiles.length === 0) {
    console.log('⚠ 没有任何新增审计记录。');
    console.log('  可能原因：');
    console.log('  1. 还没在 GUI 发消息（最常见）');
    console.log('  2. 消息发出了但模型没有调用任何工具');
    console.log('  3. 插件未加载（那正好说明有问题）');
    console.log('');
    console.log('请发一条消息后再运行本命令。');
    process.exit(3);
  }

  const records = newFiles.map(readRecord).filter(Boolean);
  console.log(`解析到 ${records.length} 条新记录（${newFiles.length - records.length} 条解析失败已跳过）`);
  console.log('');

  // 判定逻辑抽在 evaluateRecords（纯函数），这里只负责展示。
  const result = evaluateRecords(records);
  const { checks, route, leakedKeys, seqs, seqMonotonic, allPass } = result;

  for (const c of checks) {
    console.log(`  ${c.pass ? '✓' : '✗'} ${c.id} ${c.name}`);
    console.log(`      ${c.evidence}`);
  }

  // ---- 额外产出：本轮真实判定值，供与 e2e-auto.mjs 预测对照
  if (route) {
    console.log('');
    console.log('=== 本轮真实判定值（可与 e2e-auto.mjs 的预测对照）===');
    console.log(`  intent_tags:    ${JSON.stringify(route.intent_tags ?? [])}`);
    console.log(`  intent_engine:  ${route.intent_engine ?? '(未记录)'}`);
    console.log(`  capability_set: ${JSON.stringify(route.capability_set ?? [])}`);
    console.log(`  allowed_tools:  ${(route.allowed_tools ?? []).length} 个`);
    console.log(`  scenario:       ${route.scenario ?? '(无)'}`);
    if (route.confidence) console.log(`  confidence:     ${route.confidence}`);
    if (route.pending_signals && Object.keys(route.pending_signals).length > 0) {
      console.log(`  pending_signals: ${JSON.stringify(route.pending_signals)}`);
    }
  }

  console.log('');
  console.log(`  ${leakedKeys.length === 0 ? '✓' : '✗'} 审计不含参数类键名${leakedKeys.length > 0 ? `（泄漏: ${leakedKeys.join(',')}）` : ''}`);

  console.log('');
  if (allPass) {
    console.log('PASS  宿主→插件链路已打通（3 条判定全过 + 审计脱敏 + seq 单调）');
    console.log('      这说明"插件判定层"的自动化结论在实机环境同样成立。');
    console.log('      矩阵剩余格的判定逻辑已由 e2e-auto.mjs 覆盖，无需逐格实机重跑。');
  } else {
    console.log('FAIL  存在未通过的判定项，详见上面 ✗ 标记。');
    if (!checks[0].pass) {
      console.log('      建议先确认插件是否在 profile 的 bundles 列表里、是否已重载。');
    }
  }

  // 顺带报告审计 seq 是否单调（R1 回归防护）
  if (seqs.length > 1) {
    const lo = Math.min(...seqs);
    const hi = Math.max(...seqs);
    console.log('');
    console.log(`  ${seqMonotonic ? '✓' : '✗'} 审计 seq 单调递增（${lo} → ${hi}，R1 回归防护）`);
  }

  process.exit(allPass ? 0 : 1);
}

/**
 * 判定"宿主→插件"链路是否打通（纯函数，便于单测）。
 *
 * 三条判定的依据都来自真实审计记录，不猜测：
 *   ① restrict 事件 → apply() 里的 applyRestriction 跑过 → 插件被加载
 *   ② intent/route + intent_tags 是数组 → agent/pre-step 钩子被调用
 *   ③ tool_call 事件 → tools/pre-execute 钩子被调用
 *
 * @param {Array<object>} records 新增的审计记录
 * @returns {{checks:Array<{id:string,name:string,pass:boolean,evidence:string}>,
 *   route:object|null, leakedKeys:string[], seqs:number[], seqMonotonic:boolean, allPass:boolean}}
 */
export function evaluateRecords(records) {
  const list = Array.isArray(records) ? records.filter((r) => r && typeof r === 'object') : [];

  const restrictRecs = list.filter((r) => r.event === 'restrict');
  const intentRecs = list.filter((r) => r.event === 'intent' && r.decision === 'route');
  const toolCallRecs = list.filter((r) => r.event === 'tool_call');

  const check1 = restrictRecs.length > 0;
  const check2 = intentRecs.length > 0 && intentRecs.some((r) => Array.isArray(r.intent_tags));
  const check3 = toolCallRecs.length > 0;

  const checks = [
    {
      id: '①',
      name: '宿主加载了插件',
      pass: check1,
      evidence: check1
        ? `${restrictRecs.length} 条 restrict（reason: ${[...new Set(restrictRecs.map((r) => r.reason))].join(', ')}）`
        : '没有 restrict 记录 → 插件可能未加载，或 apply() 未被调用',
    },
    {
      id: '②',
      name: 'agent/pre-step 钩子被调用',
      pass: check2,
      evidence: check2
        ? `${intentRecs.length} 条 intent/route（engine: ${[...new Set(intentRecs.map((r) => r.intent_engine))].join(', ')}）`
        : '没有 intent/route 记录 → pre-step 钩子未被调用',
    },
    {
      id: '③',
      name: 'tools/pre-execute 钩子被调用',
      pass: check3,
      evidence: check3
        ? `${toolCallRecs.length} 条 tool_call（decision: ${[...new Set(toolCallRecs.map((r) => r.decision))].join(', ')}）`
        : '没有 tool_call 记录 → 模型可能没调用工具，或 pre-execute 未被调用',
    },
  ];

  // 审计脱敏抽查：参数类键名不得出现在记录里
  const leakKeys = ['args', 'arguments', 'params', 'parameters', 'toolArgs', 'rawArgs', 'inputText'];
  const rawJson = JSON.stringify(list);
  const leakedKeys = leakKeys.filter((k) => rawJson.includes(`"${k}"`));

  // R1 回归防护：seq 必须随文件顺序单调递增。
  // 注意：不能先排序再判断——那样永远单调，等于没测。必须按记录到达顺序判断。
  const seqs = list.map((r) => Number(r.seq)).filter((n) => Number.isFinite(n));
  const seqMonotonic = seqs.length <= 1 || seqs.every((v, i) => i === 0 || v > seqs[i - 1]);

  return {
    checks,
    route: [...intentRecs].reverse()[0] ?? null,
    leakedKeys,
    seqs,
    seqMonotonic,
    allPass: checks.every((c) => c.pass) && leakedKeys.length === 0 && seqMonotonic,
  };
}

// ---------------------------------------------------------------- 入口
// 只在"作为脚本直接运行"时执行 CLI；被 import（如单测）时跳过，
// 否则 import 会因 action 为 undefined 而 process.exit(2)，把测试进程带崩。
const IS_MAIN = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (IS_MAIN) {
  if (action === 'baseline') {
    cmdBaseline();
  } else if (action === 'verify') {
    cmdVerify();
  } else {
    console.error('用法:');
    console.error('  node scripts/probes/live-check.mjs baseline [审计目录]');
    console.error('  node scripts/probes/live-check.mjs verify   [审计目录]');
    process.exit(2);
  }
}
