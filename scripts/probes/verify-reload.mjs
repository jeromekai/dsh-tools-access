#!/usr/bin/env node
/**
 * verify-reload.mjs —— 改包名后的重载验证（第 3 步）。
 *
 * 背景：把 `@local/dsh-tools-access` 改成 `@kaijerome/dsh-tools-access` 时，
 * profile 的 `dependencies` 与 `bundles` 必须同步改，否则重载后插件会静默消失。
 * 本脚本只做**只读检查**，不重启宿主、不改配置。
 *
 * 用法：
 *   node scripts/probes/verify-reload.mjs          # 检查当前状态
 *   node scripts/probes/verify-reload.mjs --watch  # 每 5 秒轮询，直到检测到重载（最多 3 分钟）
 *
 * 判定：
 *   ① profile 里的包名与 package.json 一致（改名没漏）
 *   ② 插件目录可解析（link 目标存在）
 *   ③ 审计在最近 N 分钟内仍有新记录（说明插件还活着）
 *   ④ 最新审计记录的 ts 晚于"配置文件最后修改时间"（说明重载后确实在跑）
 *
 * 退出码：0 = 全部通过；1 = 有阻塞；2 = 等待重载（--watch 时）
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const PROFILE_DIR = 'D:\\DSHData\\.dsh\\profiles\\desktop';
const AUDIT_DIR = 'D:\\DSHData\\.dsh\\storages\\tools_access_audit\\entries';
const WATCH = process.argv.includes('--watch');

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

function latestAudit() {
  try {
    const files = readdirSync(AUDIT_DIR).filter((n) => /^\d{12}\.json$/.test(n)).sort();
    if (files.length === 0) return null;
    const name = files[files.length - 1];
    const wrapper = JSON.parse(readFileSync(join(AUDIT_DIR, name), 'utf8'));
    const rec = typeof wrapper.record === 'string' ? JSON.parse(wrapper.record) : wrapper;
    return { file: name, rec, mtime: statSync(join(AUDIT_DIR, name)).mtime };
  } catch { return null; }
}

function check() {
  const result = { ok: [], blockers: [], warnings: [] };

  // ---- ① 包名一致性
  const pkg = readJson(join(ROOT, 'package.json'));
  const profile = readJson(join(PROFILE_DIR, 'package.json'));
  if (!pkg) {
    result.blockers.push('package.json 无法解析');
    return result;
  }
  const name = String(pkg.name ?? '');
  if (!profile) {
    result.blockers.push(`profile 无法解析：${PROFILE_DIR}\\package.json`);
    return result;
  }
  const depKey = Object.keys(profile.dependencies ?? {}).find((k) => k.includes('dsh-tools-access'));
  const inBundles = (profile.dsh?.profile?.bundles ?? []).filter((b) => b.includes('dsh-tools-access'));

  if (depKey === name) result.ok.push(`profile dependencies 包名一致：${name}`);
  else result.blockers.push(`包名不一致：package.json="${name}"，profile dependencies="${depKey}"`);

  if (inBundles.includes(name)) result.ok.push(`profile bundles 包名一致：${name}`);
  else result.blockers.push(`bundles 里没有 "${name}"，实际为 ${JSON.stringify(inBundles)}`);

  // ---- ② link 目标存在
  const depValue = String(profile.dependencies?.[depKey] ?? '');
  const linkMatch = /^link:(.+)$/.exec(depValue);
  if (linkMatch) {
    const target = linkMatch[1];
    if (existsSync(target)) result.ok.push(`link 目标存在：${target}`);
    else result.blockers.push(`link 目标不存在：${target}`);
  } else {
    result.warnings.push(`依赖值不是 link:（${depValue}），若已改为 npm 版本可忽略`);
  }

  // ---- ③ 审计新鲜度
  const latest = latestAudit();
  if (!latest) {
    result.blockers.push(`审计目录无记录：${AUDIT_DIR}`);
  } else {
    const ageMin = (Date.now() - latest.rec.ts ? (Date.now() - Date.parse(latest.rec.ts)) / 60000 : NaN);
    result.ok.push(`最新审计：seq=${latest.rec.seq} event=${latest.rec.event} ts=${latest.rec.ts}`);
    if (Number.isFinite(ageMin)) {
      if (ageMin <= 30) result.ok.push(`审计活跃（${ageMin.toFixed(1)} 分钟前）`);
      else result.warnings.push(`审计 ${ageMin.toFixed(0)} 分钟无新记录：插件可能未加载或本机无对话`);
    }
  }

  // ---- ④ 重载证据：审计 ts 是否晚于 profile 修改时间
  const profileMtime = statSync(join(PROFILE_DIR, 'package.json')).mtime;
  result.ok.push(`profile 最后修改：${profileMtime.toISOString()}`);
  if (latest) {
    const auditTs = Date.parse(latest.rec.ts);
    if (Number.isFinite(auditTs)) {
      if (auditTs > profileMtime.getTime()) {
        result.ok.push('✓ 重载证据：审计记录晚于 profile 修改 → 新配置已生效');
        result.reloaded = true;
      } else {
        const gapMin = ((profileMtime.getTime() - auditTs) / 60000).toFixed(1);
        result.warnings.push(
          `尚未重载：最新审计比 profile 修改早 ${gapMin} 分钟 → 需要重启 DSH 才能让新包名生效`,
        );
        result.reloaded = false;
      }
    }
  }

  return result;
}

function render(result) {
  console.log('=== 改包名后的重载验证 ===\n');
  for (const s of result.ok) console.log(`  ✓ ${s}`);
  for (const s of result.warnings) console.log(`  ⚠ ${s}`);
  for (const s of result.blockers) console.log(`  ✗ ${s}`);
  console.log('');

  if (result.blockers.length > 0) {
    console.log('结果：存在阻塞项，重载后插件会加载失败');
    return 1;
  }
  if (result.reloaded === false) {
    console.log('结果：配置正确，但还没重载。请重启 DSH 后再跑本脚本。');
    return 2;
  }
  console.log('结果：改包名已生效，插件正常运行');
  return 0;
}

if (!WATCH) {
  process.exit(render(check()));
}

// --watch：轮询等待重载（最多 3 分钟）
console.log('轮询等待重载（每 5 秒，最多 3 分钟）…');
let attempts = 0;
const timer = setInterval(() => {
  attempts += 1;
  const r = check();
  if (r.reloaded === true || r.blockers.length > 0) {
    clearInterval(timer);
    process.exit(render(r));
  }
  if (attempts >= 36) {
    clearInterval(timer);
    console.log('\n超时：3 分钟内未检测到重载。');
    process.exit(render(r));
  }
  process.stdout.write('.');
}, 5000);
