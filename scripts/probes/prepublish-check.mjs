#!/usr/bin/env node
/**
 * prepublish-check.mjs —— 发布前检查清单（可执行版）。
 *
 * 为什么需要：发布 npm / 上市场涉及**多处必须同步修改**，漏一处就会：
 *   - 包名与 profile 的 link/bundles 不一致 → 插件加载失败
 *   - 忘了改 private → npm publish 直接报错
 *   - README 没有差异化说明 → 上市场后没人点
 * 把这些检查写成脚本，避免靠记忆。
 *
 * 用法：
 *   node scripts/probes/prepublish-check.mjs           # 检查当前状态
 *   node scripts/probes/prepublish-check.mjs --fix-hint # 额外打印修复建议
 *
 * 退出码：0 = 全部就绪；1 = 有阻塞项；2 = 有警告（可发布但建议处理）
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const HINT = process.argv.includes('--fix-hint');

const blockers = [];
const warnings = [];
const ok = [];

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}
function readText(p) {
  try { return readFileSync(p, 'utf8'); } catch { return null; }
}

// ---------------------------------------------------------------- 1. package.json 基础字段

const pkg = readJson(join(ROOT, 'package.json'));
if (!pkg) {
  blockers.push('package.json 不存在或无法解析');
} else {
  const name = String(pkg.name ?? '');
  const isLocal = name.startsWith('@local/');
  const isScoped = /^@[a-z0-9-~][a-z0-9-._~]*\/[a-z0-9-~][a-z0-9-._~]*$/.test(name);

  if (isLocal) {
    blockers.push(`包名仍是占位 "${name}"：发布前必须改成真实 scope（如 @yourname/dsh-tools-access）`);
  } else if (!isScoped) {
    blockers.push(`包名 "${name}" 不是合法的 scoped npm 名：同名冲突严重（市场有 897 组同名），必须带 scope`);
  } else {
    ok.push(`包名合法：${name}`);
  }

  if (pkg.private === true) {
    blockers.push('package.json 的 private=true：npm publish 会直接拒绝');
  } else {
    ok.push('private 未阻止发布');
  }

  if (!pkg.license) blockers.push('缺少 license 字段（npm 会警告，市场也可能要求）');
  else ok.push(`license: ${pkg.license}`);

  if (!Array.isArray(pkg.keywords) || pkg.keywords.length < 3) {
    warnings.push('keywords 少于 3 个：市场搜索靠它，建议补充');
  } else ok.push(`keywords: ${pkg.keywords.length} 个`);

  if (!pkg.description || pkg.description.length < 40) {
    warnings.push('description 太短：市场列表页只显示它，建议写清差异化');
  } else ok.push('description 长度充足');

  // files 字段必须包含运行必需项
  const files = Array.isArray(pkg.files) ? pkg.files : [];
  for (const need of ['index.js', 'client.js', 'lib', 'locale/*.json', 'cordis.patch.yml', 'icon.svg', 'README.md']) {
    if (!files.some((f) => f === need || f.startsWith(`${need}/`))) {
      blockers.push(`package.json 的 files 缺少 "${need}"：发布出去的包会跑不起来`);
    }
  }
  if (files.length > 0) ok.push(`files 字段声明了 ${files.length} 项`);

  // 版本号
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\w-]+(?:\.[\w-]+)*)?(?:\+[\w-]+(?:\.[\w-]+)*)?$/.test(String(pkg.version ?? ''))) {
    blockers.push(`version "${pkg.version}" 不是合法的 semver`);
  } else ok.push(`version: ${pkg.version}`);
  const lock = readJson(join(ROOT, 'package-lock.json'));
  if (![lock, lock?.packages?.['']].every((entry) => entry?.name === name && entry?.version === pkg.version)) {
    blockers.push('package-lock.json 顶层和根包的名称、版本必须与 package.json 一致');
  } else ok.push('锁文件与发行包名称、版本一致');
  if (pkg.exports?.['.'] !== './index.js' || pkg.exports?.['./client'] !== './client.js') {
    blockers.push('服务端或客户端导出入口与发行文件不一致');
  } else ok.push('服务端与客户端导出入口正确');
}

// ---------------------------------------------------------------- 2. 必填文件

for (const f of ['index.js', 'client.js', 'locale/zh.json', 'locale/en.json', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE']) {
  if (!existsSync(join(ROOT, f))) {
    if (f === 'LICENSE') warnings.push('缺少 LICENSE 文件（npm/市场可能要求）');
    else blockers.push(`缺少必需文件：${f}`);
  } else ok.push(`存在：${f}`);
}

// ---------------------------------------------------------------- 3. README 差异化

const readme = readText(join(ROOT, 'README.md'));
if (!readme) {
  blockers.push('README.md 不存在');
} else {
  if (readme.length < 1500) {
    warnings.push(`README 只有 ${readme.length} 字符：市场详情页靠它，建议写清"解决什么问题/与同类差异"`);
  } else ok.push(`README 长度 ${readme.length} 字符`);

  if (!/差异|不同|对比|vs|unique|difference/i.test(readme)) {
    warnings.push('README 没有"与同类插件的差异"章节：市场有 1000+ 同类插件，不写清差异没人点');
  } else ok.push('README 含差异化说明');
}

// ---------------------------------------------------------------- 4. profile 一致性（本地开发时）

const PROFILE = process.env.DSH_TOOLS_ACCESS_CHECK_PROFILE;
const profile = PROFILE ? readJson(PROFILE) : null;
if (PROFILE && !profile) blockers.push('无法解析 DSH_TOOLS_ACCESS_CHECK_PROFILE 指定的 package.json');
if (profile && pkg) {
  const deps = profile.dependencies ?? {};
  const bundles = profile.dsh?.profile?.bundles ?? [];
  const name = String(pkg.name ?? '');
  const linked = Object.keys(deps).some((d) => d === name || String(deps[d]).includes('dsh-tools-access'));
  const inBundles = bundles.includes(name) || bundles.some((b) => b.includes('dsh-tools-access'));

  if (!linked) {
    warnings.push(`profile 的 dependencies 里找不到本插件（本地开发时 link 会失效）`);
  } else ok.push('profile dependencies 已 link 本插件');

  if (!inBundles) {
    if (linked) ok.push('profile 已安装本插件（DSH 0.4+ 会自动发现 profile bundle，无需写入 dsh.profile.bundles）');
    else blockers.push('profile 的 dsh.profile.bundles 未包含本插件，且 profile dependencies 里也没有安装它：重载后不会被加载');
  } else ok.push('profile bundles 已包含本插件');

  // 关键：包名改了但 profile 没改 → 加载失败
  const profileName = Object.keys(deps).find((d) => String(deps[d]).includes('dsh-tools-access'));
  if (profileName && profileName !== name) {
    blockers.push(`包名不一致：package.json 是 "${name}"，profile 里是 "${profileName}" → 改包名必须同步改 profile`);
  }
}

// ---------------------------------------------------------------- 5. 测试与文档一致性

const testCountMatch = readText(join(ROOT, 'README.md'))?.match(/(\d+) 个文件 \/ (\d+) 项/);
if (testCountMatch) ok.push(`README 声明测试数：${testCountMatch[1]} 文件 / ${testCountMatch[2]} 项`);

// ---------------------------------------------------------------- 输出

console.log('=== 发布前检查 ===\n');

if (ok.length > 0) {
  console.log(`✓ 通过 ${ok.length} 项`);
  for (const s of ok) console.log(`    ${s}`);
}
if (warnings.length > 0) {
  console.log(`\n⚠ 警告 ${warnings.length} 项（可发布，但建议处理）`);
  for (const s of warnings) console.log(`    ${s}`);
}
if (blockers.length > 0) {
  console.log(`\n✗ 阻塞 ${blockers.length} 项（必须修复才能发布）`);
  for (const s of blockers) console.log(`    ${s}`);
}

if (HINT && (blockers.length > 0 || warnings.length > 0)) {
  console.log('\n=== 修复建议 ===');
  console.log('1. 改 package.json：');
  console.log('   "name": "@yourname/dsh-tools-access",');
  console.log('   "private": false,');
  console.log('   "license": "MIT"');
  console.log('2. 如需检查本地 profile，请将 DSH_TOOLS_ACCESS_CHECK_PROFILE 指向其 package.json：');
  console.log('   dependencies 与 dsh.profile.bundles 里的包名必须与 package.json 一致');
  console.log('3. 补 LICENSE 文件（MIT 全文）');
  console.log('4. npm 发布前先本地验证：pnpm pack && 解压检查内容是否完整');
  console.log('5. 上市场前确认 README 首屏回答了"与 1000+ 同类插件的差异"');
}

console.log('');
if (blockers.length > 0) {
  console.log(`结果：${blockers.length} 个阻塞项，暂不可发布`);
  process.exit(1);
}
if (warnings.length > 0) {
  console.log(`结果：无阻塞，${warnings.length} 个警告`);
  process.exit(2);
}
console.log('结果：包元数据和必需文件检查通过，仍需完成测试与宿主验收');
process.exit(0);
