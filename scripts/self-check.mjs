#!/usr/bin/env node
/**
 * 配置/部署自检（P3，2026-12-24）。
 *
 * 检查三类容易让预算“看起来生效、实际失效”的问题：
 * 1) profile 安装副本与当前源码不一致（旧副本 / 漏同步 lib）；
 * 2) profile 补丁或插件自身补丁里把 tools-access 标成 disabled: true；
 * 3) 开启自动续期但 dailyBudget / monthlyBudget 都为空（没有全局硬限兜底）。
 *
 * 用法：node scripts/self-check.mjs [--json]
 * 默认读取 $DSH_HOME/profiles/$DSH_PROFILE/node_modules/@kaijerome/dsh-tools-access。
 * 可用 DSH_TOOLS_ACCESS_WORKSPACE 指定源码目录（默认本脚本上一级）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_DIR = path.resolve(process.env.DSH_TOOLS_ACCESS_WORKSPACE || path.join(HERE, '..'));
const PLUGIN_NAME = '@kaijerome/dsh-tools-access';

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replaceAll('\\', '/');
    if (entry.isDirectory()) walk(full, base, out);
    else if (/\.(js|mjs|cjs|json|yml|yaml)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

export function compareCopies(sourceDir, installedDir) {
  const errors = [];
  const missing = [];
  const drift = [];
  if (!fs.existsSync(installedDir)) {
    return { ok: false, errors: [`profile 安装副本不存在：${installedDir}`], missing, drift };
  }
  const sourceFiles = walk(sourceDir).filter((rel) => /^(index\.js|package\.json|cordis\.patch\.yml|client\.js|lib\/)/.test(rel));
  for (const rel of sourceFiles) {
    const a = path.join(sourceDir, rel);
    const b = path.join(installedDir, rel);
    if (!fs.existsSync(b)) {
      missing.push(rel);
      continue;
    }
    if (hashFile(a) !== hashFile(b)) drift.push(rel);
  }
  if (missing.length > 0) errors.push(`profile 副本缺少文件：${missing.join(', ')}`);
  if (drift.length > 0) errors.push(`profile 副本与源码不一致（旧副本）：${drift.join(', ')}。请把仓库 index.js / lib / package.json / cordis.patch.yml / client.js 同步到 profile。`);
  return { ok: errors.length === 0, errors, missing, drift };
}

/** 在补丁文本中检测 tools-access 是否被禁用。 */
export function disabledToolsAccessPatches(text) {
  const hits = [];
  if (typeof text !== 'string' || !text) return hits;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*(-\s*)?(id:\s*tools-access\b|name:\s*['"]?@kaijerome\/dsh-tools-access\b)/.test(lines[i])) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 25); j += 1) {
      if (/^\s*-\s+/.test(lines[j]) && j > i + 1) break;
      if (/^\s*disabled:\s*(true|!js\s+.*)\s*$/.test(lines[j])) {
        hits.push(`${j + 1}: ${lines[j].trim()}`);
        break;
      }
    }
  }
  return hits;
}

function hasPositiveNumberBlock(text, blockName) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^\\s*${blockName}:\\s*$`).test(line));
  if (start < 0) return false;
  const baseIndent = lines[start].match(/^\s*/)[0].length;
  for (let i = start + 1; i < Math.min(lines.length, start + 20); i += 1) {
    const line = lines[i];
    if (line.trim() && !line.trim().startsWith('#')) {
      const indent = line.match(/^\s*/)[0].length;
      if (indent <= baseIndent) break;
      const m = line.match(/^\s*(maxCalls|maxTokens):\s*(.+?)\s*$/);
      if (m) {
        const n = Number(m[2]);
        if (Number.isFinite(n) && n > 0) return true;
      }
    }
  }
  return false;
}

/** 从 patch YAML 文本检测“续期开启但全局预算为空”。 */
export function checkRenewalRequiresGlobalBudget(text) {
  if (typeof text !== 'string') return { ok: true };
  const enabled = /budgetRenewal:\s*\n(?:\s*#.*\n)*\s+enabled:\s*true\b/.test(text);
  if (!enabled) return { ok: true };
  const hasDaily = hasPositiveNumberBlock(text, 'dailyBudget');
  const hasMonthly = hasPositiveNumberBlock(text, 'monthlyBudget');
  if (hasDaily || hasMonthly) return { ok: true };
  return {
    ok: false,
    error: 'budgetRenewal.enabled=true，但 dailyBudget / monthlyBudget 均为空或限额全为 0：自动续期没有全局硬限兜底。',
  };
}

function readIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

export function runSelfCheck({
  sourceDir = SOURCE_DIR,
  dshHome = process.env.DSH_HOME || path.join(process.env.USERPROFILE || os.homedir(), '.dsh'),
  profileName = process.env.DSH_PROFILE || 'desktop',
} = {}) {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const installedDir = path.join(profileDir, 'node_modules', '@kaijerome', 'dsh-tools-access');
  const errors = [];
  const warnings = [];
  const info = { sourceDir, profileDir, installedDir };

  const copy = compareCopies(sourceDir, installedDir);
  errors.push(...copy.errors);
  info.missing = copy.missing;
  info.drift = copy.drift;

  // profile 补丁可能是 cordis.patch.yml，也可能把禁用项写进 cordis.yml。
  for (const core of ['cordis.patch.yml', 'cordis.yml']) {
    const text = readIfExists(path.join(profileDir, core));
    const hits = disabledToolsAccessPatches(text);
    if (hits.length > 0) errors.push(`${core} 中 tools-access 被 disabled 禁用（${hits.join('; ')}）`);
  }
  for (const rel of ['cordis.patch.yml']) {
    const text = readIfExists(path.join(sourceDir, rel));
    const hits = disabledToolsAccessPatches(text);
    if (hits.length > 0) errors.push(`${rel} 中 tools-access 被 disabled 禁用（${hits.join('; ')}）`);
    const renewal = checkRenewalRequiresGlobalBudget(text);
    if (!renewal.ok) errors.push(renewal.error);
  }
  if (!fs.existsSync(path.join(installedDir, 'package.json'))) {
    errors.push('profile 中找不到安装的 @kaijerome/dsh-tools-access（插件可能未启用或安装路径不同）');
  }

  return { ok: errors.length === 0, errors, warnings, info };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runSelfCheck();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    if (result.ok) console.log(`[self-check] PASS\n源码：${result.info.sourceDir}\n副本：${result.info.installedDir}`);
    else {
      console.error('[self-check] FAIL');
      for (const error of result.errors) console.error('- ' + error);
      if (result.info.drift?.length) console.error('漂移文件：' + result.info.drift.join(', '));
      if (result.info.missing?.length) console.error('缺失文件：' + result.info.missing.join(', '));
    }
  }
  process.exit(result.ok ? 0 : 1);
}
