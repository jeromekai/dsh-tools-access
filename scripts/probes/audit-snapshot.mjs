/**
 * 审计域快照与"激活后校验"工具（R1 纪律工具，2026-12-16）。
 *
 * 背景：R1 事故（审计 seq 竞态覆盖历史）由"改 profile → 触发重新 apply → 首条
 * restrict 取到 seq=1 → 覆盖历史文件"造成。为避免重犯，规定：
 *   1) 任何会改变 profile 合成结果的操作（改 `dsh.profile.bundles` 等）之前，
 *      先跑 `snapshot` 留下基线；
 *   2) 操作之后跑 `verify`，机械校验"文件数增加、新 key 全部大于既有最大 key、
 *      既有文件内容未变"三条同时成立；
 *   3) 任一条不成立即视为 R1 回归或新问题，不得继续验收。
 *
 * 用法（Node 22+ 或 DSH 自带 Electron-as-Node）：
 *   node scripts/probes/audit-snapshot.mjs snapshot <基线.json>
 *   node scripts/probes/audit-snapshot.mjs verify   <基线.json>
 *
 * PowerShell 示例：
 *   $env:ELECTRON_RUN_AS_NODE = '1'
 *   & 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' scripts\probes\audit-snapshot.mjs snapshot .\baseline.json
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 审计域默认目录（可按需通过第三参数覆盖）。 */
const DEFAULT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';

/** 只认 12 位数字命名的条目文件，避免把基线 json 等杂项算进来。 */
const ENTRY_RE = /^\d{12}\.json$/;

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 从条目内容里取 seq；解析失败返回 NaN。 */
function seqOfContent(buf) {
  try {
    const wrapper = JSON.parse(buf.toString('utf8'));
    // 实际格式是 { version, record: "<json 字符串>" }
    const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
    return Number(rec.seq);
  } catch {
    return Number.NaN;
  }
}

/** 扫描审计目录，返回文件数、最大 key 与逐文件摘要。 */
function scan(dir) {
  const names = readdirSync(dir).filter((n) => ENTRY_RE.test(n)).sort();
  const files = {};
  let maxKey = 0;
  for (const name of names) {
    const full = join(dir, name);
    const st = statSync(full);
    const buf = readFileSync(full);
    files[name] = { size: st.size, sha256: sha256(buf), seq: seqOfContent(buf), mtime: st.mtime.toISOString() };
    const n = keyOf(name);
    if (Number.isFinite(n) && n > maxKey) maxKey = n;
  }
  return { dir, fileCount: names.length, maxKey, scannedAt: new Date().toISOString(), files };
}

/** 取文件名对应的数字序号；非数字返回 NaN。 */
function keyOf(name) {
  return Number(name.replace(/\.json$/, ''));
}

function cmdSnapshot(baselinePath, dir) {
  const snap = scan(dir);
  writeFileSync(baselinePath, JSON.stringify(snap, null, 2), 'utf8');
  console.log(JSON.stringify({
    ok: true,
    action: 'snapshot',
    baseline: baselinePath,
    dir: snap.dir,
    fileCount: snap.fileCount,
    maxKey: snap.maxKey,
    scannedAt: snap.scannedAt,
  }, null, 2));
}

function cmdVerify(baselinePath, dir) {
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const now = scan(dir);

  const baseNames = new Set(Object.keys(baseline.files));
  const nowNames = new Set(Object.keys(now.files));
  const added = [...nowNames].filter((n) => !baseNames.has(n));
  const removed = [...baseNames].filter((n) => !nowNames.has(n));
  const changed = [...baseNames].filter((n) => nowNames.has(n)
    && baseline.files[n].sha256 !== now.files[n].sha256);

  // R1 缺陷签名一：新增文件名落在既有 key 区间内（序号 <= 基线最大 key）
  const regressed = added.filter((n) => {
    const k = keyOf(n);
    return Number.isFinite(k) && k <= baseline.maxKey;
  });
  // R1 缺陷签名二：同名文件内容被换掉（覆盖式写入的典型形态，总数不变）
  const overwritten = changed.filter((n) => keyOf(n) <= baseline.maxKey);

  // 按内容 seq 再核一次（文件命名与内容 seq 可能不一致，两者都要看）
  const baselineSeqMax = Math.max(0, ...Object.values(baseline.files).map((f) => (Number.isFinite(f.seq) ? f.seq : 0)));
  const addedSeqRegression = added.filter((n) => {
    const s = now.files[n].seq;
    return Number.isFinite(s) && s <= baselineSeqMax;
  });

  const checks = {
    // ① 既有文件内容一个字都不能变（历史完整性）——removed/changed 任一即失败
    historyUnchanged: changed.length === 0 && removed.length === 0,
    // ② 目录条目数必须增加（覆盖式写入会让总数不变）
    fileCountIncreased: now.fileCount > baseline.fileCount,
    // ③ 新增 key 不得回退到基线号段
    noKeyRegression: regressed.length === 0 && addedSeqRegression.length === 0,
    // ④ 最大 key 必须前进
    maxKeyAdvanced: now.maxKey > baseline.maxKey,
    // ⑤ 不得有任何既有 key 被同名覆盖
    noOverwriteOfExisting: overwritten.length === 0,
  };
  const pass = Object.values(checks).every(Boolean);

  console.log(JSON.stringify({
    ok: pass,
    action: 'verify',
    baseline: baselinePath,
    baselineFileCount: baseline.fileCount,
    baselineMaxKey: baseline.maxKey,
    baselineSeqMax,
    nowFileCount: now.fileCount,
    nowMaxKey: now.maxKey,
    added,
    removed,
    changed,
    regressed,
    overwritten,
    addedSeqRegression,
    checks,
  }, null, 2));
  if (!pass) {
    console.error('\n[R1 校验失败] 以下判据未通过：'
      + Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(', '));
    process.exitCode = 1;
  }
}

const [, , action, baselineArg, dirArg] = process.argv;
const dir = dirArg ?? DEFAULT_DIR;

if (action === 'snapshot' && baselineArg) {
  cmdSnapshot(baselineArg, dir);
} else if (action === 'verify' && baselineArg) {
  cmdVerify(baselineArg, dir);
} else {
  console.error('用法: audit-snapshot.mjs <snapshot|verify> <基线.json> [审计目录]');
  process.exitCode = 2;
}
