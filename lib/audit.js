/**
 * 审计：追加 JSONL 记录，经 storageDomain 持久化（不裸写文件），不记录工具参数内容。
 * 记录字段：时间、会话、轮次、输入摘要、意图、暴露集合、调用、决定、理由、费用。
 */

import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE_KEYS = new Set([
  'args',
  'arguments',
  'params',
  'parameters',
  'toolArgs',
  'rawArgs',
  'input',
  'content',
  'inputText',
]);

const MAX_STRING = 4000;
const MAX_ARRAY = 500;
const MAX_OBJECT_KEYS = 100;

function cloneSafe(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string') return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + '…' : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 6) return String(value).slice(0, MAX_STRING);
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((item) => cloneSafe(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      if (count >= MAX_OBJECT_KEYS) break;
      out[k] = cloneSafe(v, depth + 1);
      count += 1;
    }
    return out;
  }
  return undefined;
}

/** 清理一条审计记录：补时间戳、去除参数类字段、限制字符串长度。 */
export function sanitizeAuditEntry(entry) {
  const input = entry && typeof entry === 'object' ? entry : {};
  const safe = cloneSafe(input);
  if (!safe.ts) safe.ts = new Date().toISOString();
  return safe;
}

const stringSchema = {
  parse(value) {
    if (typeof value !== 'string') throw new TypeError('audit record must be a JSONL string');
    JSON.parse(value);
    return value;
  },
};

function padSeq(seq) {
  return String(seq).padStart(12, '0');
}

function scanDirectoryMaxSeq(directory) {
  if (!directory) return 0;
  try {
    let max = 0;
    for (const name of fs.readdirSync(directory)) {
      const match = /^(\d+)\.json$/.exec(name);
      if (!match) continue;
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max;
  } catch {
    return 0;
  }
}

/**
 * 创建审计器。
 * @param {{storageDomain?: object, logger?: object, domainName?: string, memoryLimit?: number}} [options]
 */
export function createAudit(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const storageDomain = input.storageDomain ?? null;
  const logger = input.logger ?? console;
  const domainName = typeof input.domainName === 'string' && /^[a-z][a-z0-9_]*$/.test(input.domainName)
    ? input.domainName
    : 'tools_access_audit';
  const memoryLimit = Number.isFinite(input.memoryLimit) && input.memoryLimit > 0 ? Math.floor(input.memoryLimit) : 1000;
  // 磁盘审计保留条数上限（2026-12-24 新增）。默认 50000 条（约 160MB），
  // 设为 0 或负数关闭轮转，保持旧的无限增长行为。
  const retentionLimit = input.retentionLimit === 0
    ? 0
    : Number.isFinite(input.retentionLimit) && input.retentionLimit > 0
      ? Math.floor(input.retentionLimit)
      : 50000;
  // 2026-12-24 实机发现：插件热重载后 storageDomain 返回的 table.keys() 可能落后于
  // 磁盘实际的 entries 目录（历史最大 9112，keys 只看到 8197），以 table.keys 计算
  // max+1 会回退序号并覆盖旧审计文件。index.js 传入实际 entries 目录做双重取最大。
  const auditDirectory = typeof input.auditDirectory === 'string' && input.auditDirectory
    ? input.auditDirectory
    : null;

  let domain = null;
  let table = null;
  let nextSeq = 1;
  let opening = null;
  let closed = false;
  let warnedUnavailable = false;
  const recent = [];
  let chain = Promise.resolve();

  async function open() {
    if (domain) return domain;
    if (opening) return opening;
    if (!storageDomain || typeof storageDomain.open !== 'function') return null;
    opening = (async () => {
      try {
        const opened = await storageDomain.open({
          name: domainName,
          version: 1,
          layout: 'per-record',
          tables: {
            entries: { valueSchema: stringSchema },
          },
        });
        domain = opened;
        table = opened.table('entries');
        let max = scanDirectoryMaxSeq(auditDirectory);
        for (const key of table.keys()) {
          const n = Number(key);
          if (Number.isFinite(n) && n > max) max = n;
        }
        nextSeq = max + 1;
        // 轮转（2026-12-24）：审计按 per-record 布局无限增长，实测 10 天 8,324 条
        // （约 27MB），一年可达 30 万条 / 1GB。打开时按最旧优先裁剪到 retentionLimit
        // 以内；只删整条记录，不改号段，nextSeq 仍从既有最大 key 继续递增，
        // 因此历史引用不会错位。
        if (Number.isFinite(retentionLimit) && retentionLimit > 0) {
          try {
            const keys = [...table.keys()].sort();
            const excess = keys.length - retentionLimit;
            if (excess > 0) {
              for (const key of keys.slice(0, excess)) {
                if (typeof table.delete === 'function') await table.delete(key);
                else if (typeof table.del === 'function') await table.del(key);
                else if (typeof table.remove === 'function') await table.remove(key);
                else break;
              }
              if (logger && typeof logger.info === 'function') {
                logger.info(`[tools-access] 审计轮转：已裁剪最旧 ${excess} 条（保留上限 ${retentionLimit}）`);
              }
            }
          } catch (error) {
            // 轮转失败不影响审计本身，只记一条警告。
            if (logger && typeof logger.warn === 'function') {
              logger.warn('[tools-access] 审计轮转失败：' + (error?.message ?? String(error)));
            }
          }
        }
        return opened;
      } catch (error) {
        if (!warnedUnavailable) {
          warnedUnavailable = true;
          if (logger && typeof logger.warn === 'function') {
            logger.warn('[tools-access] 审计存储域打开失败，降级为内存记录：' + (error?.message ?? String(error)));
          }
        }
        return null;
      } finally {
        opening = null;
      }
    })();
    return opening;
  }

  /**
   * 记录一条审计条目。写入失败只降级记录日志，不阻塞主流程。
   *
   * R1 修复（2026-12-16）：`seq` **必须**在 `open()` 解析完既有 key 之后再分配。
   * 旧实现在同步阶段就写死 `safe.seq = nextSeq`，而 `nextSeq` 要等 `open()` 完成才被
   * 修正为 `max+1`；插件激活路径是 `void audit.open()`（不 await）后立即 `record()`，
   * 首条记录便从 `nextSeq = 1` 起算，`put('000000000001', …)` 直接覆盖历史记录。
   * 现在 seq 分配、序列化、入内存与落盘全部收敛到串行链内部，保证：
   *   1) 先 open()（拿到既有最大 key）再取号；
   *   2) 并发 record() 由链串行化，号段不重号、不乱序；
   *   3) 落盘 put 与取号在同一链环节内，不会出现"取号成功但被后来者抢先写入"。
   * @returns {Promise<boolean>} 是否已持久化成功；无存储域/打开失败时为 false（仍计入内存）
   */
  function record(entry) {
    if (closed) return Promise.resolve(false);
    let safe;
    try {
      safe = sanitizeAuditEntry(entry);
    } catch (error) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn('[tools-access] 审计条目序列化失败：' + (error?.message ?? String(error)));
      }
      return Promise.resolve(false);
    }
    const job = chain
      .then(() => open())
      .then(async () => {
        // 取号必须在 open() 之后：此时 nextSeq 已被修正为既有最大 key + 1。
        safe.seq = nextSeq;
        nextSeq += 1;
        const line = JSON.stringify(safe);
        recent.push(safe);
        if (recent.length > memoryLimit) recent.shift();
        if (!table) return false;
        await table.put(padSeq(safe.seq), line);
        return true;
      })
      .catch((error) => {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[tools-access] 审计写入失败：' + (error?.message ?? String(error)));
        }
        return false;
      });
    chain = job.then(() => undefined);
    return job;
  }

  /** 导出现有记录为 JSONL 文本（内存 + 已持久化条目）。 */
  function toJsonl() {
    if (table) {
      const lines = [];
      for (const [, line] of table.entries()) lines.push(line);
      return lines.join('\n');
    }
    return recent.map((item) => JSON.stringify(item)).join('\n');
  }

  /**
   * 返回全部原始审计条目（按 seq 升序）；无持久化表时退回内存中的最近记录。
   * 供看板的全量检索、导出与修复建议使用；解析失败的行跳过，不抛异常。
   */
  function listEntries() {
    if (table) {
      const out = [];
      for (const [, line] of table.entries()) {
        try {
          const value = typeof line === 'string' ? JSON.parse(line) : line;
          if (value && typeof value === 'object') out.push(value);
        } catch { /* 跳过损坏行 */ }
      }
      out.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
      return out;
    }
    return recent.map((item) => ({ ...item }));
  }

  /** 等待队列中的写入完成。 */
  async function flush() {
    await chain;
  }

  async function close() {
    closed = true;
    await chain;
    if (domain) {
      try {
        await domain.close();
      } catch (error) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[tools-access] 审计存储域关闭失败：' + (error?.message ?? String(error)));
        }
      }
    }
    domain = null;
    table = null;
  }

  return {
    open,
    record,
    toJsonl,
    listEntries,
    flush,
    close,
    get domain() { return domain; },
    get table() { return table; },
    get recent() { return recent; },
    get name() { return domainName; },
  };
}
