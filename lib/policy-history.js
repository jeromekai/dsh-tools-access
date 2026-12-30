/**
 * 策略版本历史：每次插件应用（启动 / 重载）登记当前配置快照。
 *
 * 设计要点：
 * - 只追加 + 去重：配置哈希相同（稳定序列化）时只刷新 lastSeenAt，不产生新版本；
 *   哈希不同才追加新版本，并记录相对上一版本的结构化 changes。
 * - 有界：最多保留 maxVersions 个版本（默认 30），超出时裁剪最旧版本。
 * - 自持存储：写到插件自己的数据目录（DSH_HOME/storages/tools_access_history/versions.json，
 *   可用 DSH_TOOLS_ACCESS_HISTORY 覆盖；':memory:' 表示只存在内存中，供测试隔离或存储不可用时降级）。
 * - 不写 profile 配置：回滚由看板生成完整覆盖块，由用户自行粘贴并重载 DSH。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { diffConfigObjects } from './apply-plan.js';

export const HISTORY_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_VERSIONS = 30;

/** 默认历史文件路径：DSH_HOME/storages/tools_access_history/versions.json。 */
export function defaultHistoryPath(env = process.env) {
  if (env.DSH_TOOLS_ACCESS_HISTORY) return env.DSH_TOOLS_ACCESS_HISTORY;
  const home = env.DSH_HOME || path.join(env.USERPROFILE || os.homedir(), '.dsh');
  return path.join(home, 'storages', 'tools_access_history', 'versions.json');
}

/** 稳定序列化：对象键排序，数组保持顺序；用于生成与键顺序无关的配置哈希。 */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 配置内容哈希（SHA-256 十六进制）。 */
export function hashConfig(config) {
  return crypto.createHash('sha256').update(stableStringify(config)).digest('hex');
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value === undefined ? {} : value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidEntry(entry) {
  return Boolean(entry)
    && typeof entry === 'object'
    && typeof entry.id === 'string'
    && entry.id.length > 0
    && typeof entry.hash === 'string'
    && isPlainObject(entry.config);
}

/** 对外的版本元数据：不含完整 config，避免列表接口过大。 */
function publicEntry(entry, currentId) {
  return {
    id: entry.id,
    seq: entry.seq,
    hash: entry.hash,
    shortHash: entry.hash.slice(0, 10),
    createdAt: entry.createdAt,
    lastSeenAt: entry.lastSeenAt,
    isCurrent: entry.id === currentId,
    changeCount: Array.isArray(entry.changes) ? entry.changes.length : 0,
    changes: Array.isArray(entry.changes) ? entry.changes : [],
  };
}

/**
 * @param {{path?: string, maxVersions?: number, clock?: () => number, logger?: {warn?: Function}, env?: object}} [options]
 */
export function createPolicyHistory(options = {}) {
  const env = options.env ?? process.env;
  const configuredPath = options.path ?? (env.NODE_TEST_CONTEXT ? ':memory:' : defaultHistoryPath(env));
  const memory = !configuredPath || configuredPath === ':memory:';
  const filePath = memory ? null : String(configuredPath);
  const maxVersions = Number.isInteger(options.maxVersions) && options.maxVersions >= 1
    ? Math.min(options.maxVersions, 500)
    : DEFAULT_MAX_VERSIONS;
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const logger = options.logger ?? console;

  let state = { schema: HISTORY_SCHEMA_VERSION, currentId: null, entries: [] };
  let writeFailed = false;

  function warn(message) {
    try { logger?.warn?.(`[tools-access] ${message}`); } catch { /* 忽略日志异常 */ }
  }

  function load() {
    if (memory || !fs.existsSync(filePath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!data || typeof data !== 'object' || !Array.isArray(data.entries)) return;
      const entries = data.entries.filter(isValidEntry).map((entry) => ({
        ...entry,
        changes: Array.isArray(entry.changes) ? entry.changes : [],
      }));
      const currentId = entries.some((entry) => entry.id === data.currentId) ? data.currentId : (entries[entries.length - 1]?.id ?? null);
      state = { schema: HISTORY_SCHEMA_VERSION, currentId, entries };
    } catch (error) {
      warn('策略版本历史读取失败，按空历史继续：' + (error?.message ?? String(error)));
    }
  }

  function save() {
    if (memory || !filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
      writeFailed = false;
    } catch (error) {
      writeFailed = true;
      warn('策略版本历史写入失败：' + (error?.message ?? String(error)));
    }
  }

  load();

  /** 登记一次当前生效配置；返回本次是否产生了新版本。 */
  function record(rawConfig) {
    if (!isPlainObject(rawConfig)) return { recorded: false, unchanged: false, reason: 'invalid-config' };
    let config;
    try {
      config = cloneJson(rawConfig);
    } catch (error) {
      return { recorded: false, unchanged: false, reason: 'serialize-failed' };
    }
    const hash = hashConfig(config);
    const nowIso = new Date(clock()).toISOString();
    const current = state.entries.find((entry) => entry.id === state.currentId) || null;
    if (current && current.hash === hash) {
      current.lastSeenAt = nowIso;
      save();
      return { recorded: false, unchanged: true, currentId: current.id, version: publicEntry(current, state.currentId) };
    }
    const previous = state.entries[state.entries.length - 1] || null;
    const seq = state.entries.reduce((max, entry) => Math.max(max, Number(entry.seq) || 0), 0) + 1;
    const entry = {
      id: `v${seq}`,
      seq,
      hash,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      config,
      changes: previous ? diffConfigObjects(previous.config, config) : [],
    };
    state.entries.push(entry);
    while (state.entries.length > maxVersions) {
      state.entries.shift();
    }
    state.currentId = entry.id;
    save();
    return { recorded: true, unchanged: false, currentId: entry.id, version: publicEntry(entry, state.currentId) };
  }

  /** 版本列表（新 → 旧），不含完整配置。 */
  function list() {
    return {
      schema: state.schema,
      currentId: state.currentId,
      count: state.entries.length,
      maxVersions,
      storage: memory || writeFailed ? 'memory' : 'file',
      writeFailed,
      versions: [...state.entries].reverse().map((entry) => publicEntry(entry, state.currentId)),
    };
  }

  /** 当前生效版本 ID。 */
  function currentId() {
    return state.currentId;
  }

  /** 取某个历史版本的完整配置副本（不存在或被裁剪时返回 null）。 */
  function configFor(id) {
    const entry = state.entries.find((item) => item.id === id);
    if (!entry) return null;
    try { return cloneJson(entry.config); } catch { return null; }
  }

  /** 测试 / 诊断辅助：历史文件路径（memory 模式为 ':memory:'）。 */
  function storagePath() {
    return memory ? ':memory:' : filePath;
  }

  return { record, list, currentId, configFor, storagePath, maxVersions };
}
