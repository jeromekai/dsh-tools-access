/**
 * 持久化预算账本（P2，2026-12-24）。
 *
 * 设计目标：
 * - 任何放行过的工具调用先 reserve（预留），执行完 commit，失败/拒绝 rollback；
 * - 账本落在 SQLite（WAL + BEGIN IMMEDIATE 事务）里，跨进程、重启后仍在，审计关闭也不影响；
 * - 日 / 月 / 会话树 bucket 三套聚合；其中 daily/monthly 是跨会话的全局硬预算；
 * - 进程崩溃留下的 reserved 预留按 TTL 过期回收，不会永久占账。
 *
 * 这个模块只做账，不管策略；调用方（index.js）负责按决定 reserve/commit/rollback。
 * 估算账：buckets.used_tokens / used_calls（用于硬限判断）。
 * 实际账：buckets.used_tokens_actual（有实际用量时 commit 累加，供 p90 校准等后续使用）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { periodKeys } from './period-budget.js';

export const LEDGER_SCHEMA_VERSION = 1;
export const DEFAULT_RESERVATION_TTL_MS = 10 * 60 * 1000;

/** 默认账本路径：$DSH_HOME/storages/tools_access_ledger/ledger.sqlite（可用 DSH_TOOLS_ACCESS_LEDGER 覆盖）。 */
export function defaultLedgerPath(env = process.env) {
  if (env.DSH_TOOLS_ACCESS_LEDGER) return env.DSH_TOOLS_ACCESS_LEDGER;
  const home = env.DSH_HOME || path.join(env.USERPROFILE || os.homedir(), '.dsh');
  return path.join(home, 'storages', 'tools_access_ledger', 'ledger.sqlite');
}

function nonNegInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function bucketKeysFor(now, rootSessionId) {
  const { day, month } = periodKeys(now);
  return [`daily:${day}`, `monthly:${month}`, `tree:${rootSessionId}`];
}

function scopeOfBucket(key) {
  if (key.startsWith('daily:')) return 'daily';
  if (key.startsWith('monthly:')) return 'monthly';
  if (key.startsWith('tree:')) return 'session_tree';
  return null;
}

function limitForBucket(key, limits) {
  if (!limits || typeof limits !== 'object') return null;
  if (key.startsWith('daily:')) return limits.daily ?? null;
  if (key.startsWith('monthly:')) return limits.monthly ?? null;
  if (key.startsWith('tree:')) return limits.sessionTree ?? null;
  return null;
}

/**
 * 打开账本。`path` 可传 `:memory:`（测试用）。
 * @param {{ path?: string, reservationTtlMs?: number, busyTimeoutMs?: number }} [options]
 */
export function openLedger(options = {}) {
  const file = options.path || defaultLedgerPath();
  const reservationTtlMs = nonNegInt(options.reservationTtlMs) || DEFAULT_RESERVATION_TTL_MS;
  const busyTimeoutMs = nonNegInt(options.busyTimeoutMs) || 5000;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      root_session_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS buckets (
      bucket TEXT PRIMARY KEY,
      used_calls INTEGER NOT NULL DEFAULT 0,
      used_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_calls INTEGER NOT NULL DEFAULT 0,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      used_tokens_actual INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reservations (
      call_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      root_session_id TEXT NOT NULL,
      tool TEXT,
      estimated_tokens INTEGER NOT NULL DEFAULT 0,
      actual_tokens INTEGER,
      state TEXT NOT NULL,
      buckets TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      settled_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_reservations_state ON reservations(state, expires_at);
    CREATE TABLE IF NOT EXISTS usage_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      root_session_id TEXT NOT NULL,
      turn TEXT,
      model TEXT,
      effort TEXT,
      task_type TEXT,
      actual_tokens INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      tool_calls INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_usage_samples_route
      ON usage_samples(model, effort, task_type, created_at);
    CREATE TABLE IF NOT EXISTS ledger_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      call_id TEXT,
      session_id TEXT,
      root_session_id TEXT,
      data TEXT
    );
  `);
  const versionRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version');
  if (!versionRow) {
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(LEDGER_SCHEMA_VERSION));
  }

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 回滚失败留给后续事务 */ }
      throw error;
    }
  }

  function event(type, { callId = null, sessionId = null, rootSessionId = null, data = null } = {}, ts = Date.now()) {
    db.prepare('INSERT INTO ledger_events (ts, type, call_id, session_id, root_session_id, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ts, type, callId, sessionId, rootSessionId, data == null ? null : JSON.stringify(data));
  }

  function ensureSessionInTx({ sessionId, parentSessionId = null, rootSessionId = null, now = Date.now() }) {
    if (!sessionId) throw new Error('ledger.ensureSession 需要 sessionId');
    const existing = db.prepare('SELECT session_id, parent_session_id, root_session_id FROM sessions WHERE session_id = ?').get(sessionId);
    let root = rootSessionId;
    if (!root) {
      if (existing) root = existing.root_session_id;
      else if (parentSessionId) {
        const parent = db.prepare('SELECT root_session_id FROM sessions WHERE session_id = ?').get(parentSessionId);
        root = parent ? parent.root_session_id : parentSessionId;
      } else root = sessionId;
    }
    if (existing) {
      // 父/根后面补上时以更新后的为准；已经建立过就不重复插。
      db.prepare('UPDATE sessions SET parent_session_id = COALESCE(?, parent_session_id), root_session_id = ?, updated_at = ? WHERE session_id = ?')
        .run(parentSessionId ?? null, root, now, sessionId);
    } else {
      db.prepare('INSERT INTO sessions (session_id, parent_session_id, root_session_id, updated_at) VALUES (?, ?, ?, ?)')
        .run(sessionId, parentSessionId ?? null, root, now);
    }
    return root;
  }

  /** 注册会话及父子关系（子 Agent 的 parentSession 指向父会话），返回 rootSessionId。 */
  function ensureSession(params = {}) {
    const now = params.now ?? Date.now();
    return transaction(() => ensureSessionInTx({ ...params, now }));
  }

  function ensureBucketsInTx(keys, ts) {
    const insert = db.prepare('INSERT OR IGNORE INTO buckets (bucket, updated_at) VALUES (?, ?)');
    for (const key of keys) insert.run(key, ts);
  }

  function bucketRow(key) {
    return db.prepare('SELECT bucket, used_calls, used_tokens, reserved_calls, reserved_tokens, used_tokens_actual FROM buckets WHERE bucket = ?').get(key) || null;
  }

  function releaseInTx(row, now) {
    const keys = JSON.parse(row.buckets || '[]');
    for (const key of keys) {
      db.prepare(`UPDATE buckets SET reserved_calls = MAX(0, reserved_calls - 1),
        reserved_tokens = MAX(0, reserved_tokens - ?), updated_at = ? WHERE bucket = ?`).run(row.estimated_tokens, now, key);
    }
    db.prepare('UPDATE reservations SET state = ?, settled_at = ? WHERE call_id = ?').run('expired', now, row.call_id);
    event('expire', { callId: row.call_id, sessionId: row.session_id, rootSessionId: row.root_session_id, data: { estimatedTokens: row.estimated_tokens } }, now);
  }

  function recoverExpiredInTx(now) {
    const rows = db.prepare("SELECT * FROM reservations WHERE state = 'reserved' AND expires_at <= ?").all(now);
    for (const row of rows) releaseInTx(row, now);
    return rows.length;
  }

  /** 回收过期未提交的预留（进程崩溃后留下的）。返回回收条数。 */
  function recoverExpired(now = Date.now()) {
    return transaction(() => recoverExpiredInTx(now));
  }

  /**
   * 预占一次调用。幂等：同一 callId 已 reserved/committed 直接返回 ok。
   * @returns {{ok:boolean, duplicate?:boolean, state?:string, denied?:{scope:string,bucket:string,limit:object,current:object}, reservation?:object}}
   */
  function reserve(params = {}) {
    const callId = typeof params.callId === 'string' ? params.callId : '';
    if (!callId) throw new Error('ledger.reserve 需要 callId');
    const sessionId = typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : 'unknown';
    const now = params.now ?? Date.now();
    const estimatedTokens = nonNegInt(params.estimatedTokens);
    const tool = typeof params.tool === 'string' ? params.tool : null;
    const limits = params.limits ?? null;
    return transaction(() => {
      recoverExpiredInTx(now);
      const previous = db.prepare('SELECT state, session_id, root_session_id, estimated_tokens, actual_tokens, expires_at FROM reservations WHERE call_id = ?').get(callId);
      if (previous) {
        if (previous.state === 'committed') return { ok: true, duplicate: true, state: 'committed' };
        if (previous.state === 'reserved') return { ok: true, duplicate: true, state: 'reserved' };
        // rolled_back / expired 的 callId 允许重试：先释放旧记录（历史事件保留），
        // 再按本次调用重新 reserve；否则调用方会误以为已在账本计费而漏记。
        db.prepare('DELETE FROM reservations WHERE call_id = ?').run(callId);
      }
      const rootSessionId = ensureSessionInTx({
        sessionId,
        parentSessionId: params.parentSessionId ?? null,
        rootSessionId: params.rootSessionId ?? null,
        now,
      });
      const keys = bucketKeysFor(now, rootSessionId);
      ensureBucketsInTx(keys, now);
      for (const key of keys) {
        const limit = limitForBucket(key, limits);
        if (!limit) continue;
        const row = bucketRow(key);
        const maxCalls = limit.maxCalls == null ? null : Number(limit.maxCalls);
        const maxTokens = limit.maxTokens == null ? null : Number(limit.maxTokens);
        const currentCalls = Number(row.used_calls) + Number(row.reserved_calls);
        const currentTokens = Number(row.used_tokens) + Number(row.reserved_tokens);
        const callsExceeded = Number.isFinite(maxCalls) && currentCalls + 1 > maxCalls;
        const tokensExceeded = Number.isFinite(maxTokens) && currentTokens + estimatedTokens > maxTokens;
        if (callsExceeded || tokensExceeded) {
          return {
            ok: false,
            denied: {
              scope: scopeOfBucket(key),
              bucket: key,
              limit: { calls: Number.isFinite(maxCalls) ? maxCalls : null, tokens: Number.isFinite(maxTokens) ? maxTokens : null },
              current: { calls: currentCalls, tokens: currentTokens },
              estimated: estimatedTokens,
            },
          };
        }
      }
      const expiresAt = now + (Number.isFinite(Number(params.ttlMs)) && Number(params.ttlMs) > 0 ? Number(params.ttlMs) : reservationTtlMs);
      db.prepare('INSERT INTO reservations (call_id, session_id, root_session_id, tool, estimated_tokens, actual_tokens, state, buckets, created_at, expires_at, settled_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)')
        .run(callId, sessionId, rootSessionId, tool, estimatedTokens, 'reserved', JSON.stringify(keys), now, expiresAt);
      for (const key of keys) {
        db.prepare('UPDATE buckets SET reserved_calls = reserved_calls + 1, reserved_tokens = reserved_tokens + ?, updated_at = ? WHERE bucket = ?').run(estimatedTokens, now, key);
      }
      event('reserve', { callId, sessionId, rootSessionId, data: { tool, estimatedTokens, buckets: keys, expiresAt } }, now);
      return {
        ok: true,
        state: 'reserved',
        reservation: { callId, sessionId, rootSessionId, tool, estimatedTokens, createdAt: now, expiresAt, buckets: keys },
      };
    });
  }

  /**
   * 提交一次已执行的调用。幂等。
   * @returns {{ok:boolean, state:string}}
   */
  function commit(callId, params = {}) {
    const now = params.now ?? Date.now();
    return transaction(() => {
      const row = db.prepare('SELECT * FROM reservations WHERE call_id = ?').get(callId);
      if (!row) return { ok: false, state: 'missing' };
      if (row.state === 'committed') return { ok: true, state: 'committed', duplicate: true };
      if (row.state !== 'reserved') return { ok: false, state: row.state };
      const actualTokens = Number.isFinite(Number(params.actualTokens)) && Number(params.actualTokens) >= 0
        ? Math.floor(Number(params.actualTokens))
        : null;
      for (const key of JSON.parse(row.buckets || '[]')) {
        db.prepare(`UPDATE buckets SET reserved_calls = MAX(0, reserved_calls - 1),
          reserved_tokens = MAX(0, reserved_tokens - ?), used_calls = used_calls + 1, used_tokens = used_tokens + ?,
          used_tokens_actual = used_tokens_actual + ?, updated_at = ? WHERE bucket = ?`)
          .run(row.estimated_tokens, row.estimated_tokens, actualTokens ?? 0, now, key);
      }
      db.prepare('UPDATE reservations SET state = ?, actual_tokens = ?, settled_at = ? WHERE call_id = ?')
        .run('committed', actualTokens, now, callId);
      event('commit', { callId, sessionId: row.session_id, rootSessionId: row.root_session_id, data: { estimatedTokens: row.estimated_tokens, actualTokens } }, now);
      return { ok: true, state: 'committed' };
    });
  }

  /**
   * 真实用量入账：来自 provider 报告的 assistant/message.usage（不是输出字符估算）。
   * 每次 turn/end 调用一次：同时更新日/月/树三个 bucket 的 used_tokens_actual，
   * 并保存一份按模型×思考强度×任务类型可检索的历史样本（供 p90 初始租约校准）。
   */
  function recordTurnUsage(params = {}) {
    const sessionId = typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : 'unknown';
    const now = params.now ?? Date.now();
    const actualTokens = nonNegInt(params.actualTokens);
    const inputTokens = nonNegInt(params.inputTokens);
    const outputTokens = nonNegInt(params.outputTokens);
    const cacheReadTokens = nonNegInt(params.cacheReadTokens);
    const cacheWriteTokens = nonNegInt(params.cacheWriteTokens);
    const toolCalls = nonNegInt(params.toolCalls);
    const turn = params.turn == null ? null : String(params.turn);
    const model = typeof params.model === 'string' ? params.model : null;
    const effort = typeof params.effort === 'string' ? params.effort : null;
    const taskType = typeof params.taskType === 'string' && params.taskType ? params.taskType : 'general_task';
    return transaction(() => {
      const rootSessionId = ensureSessionInTx({
        sessionId,
        parentSessionId: params.parentSessionId ?? null,
        rootSessionId: params.rootSessionId ?? null,
        now,
      });
      const keys = bucketKeysFor(now, rootSessionId);
      ensureBucketsInTx(keys, now);
      // 幂等：同一个 session+turn 的 turn/end 重放/重复通知不能二次记入实际账与 p90 样本。
      if (turn != null) {
        const existing = db.prepare('SELECT id, actual_tokens FROM usage_samples WHERE session_id = ? AND turn = ? LIMIT 1')
          .get(sessionId, turn);
        if (existing) {
          return { ok: true, duplicate: true, state: 'recorded', rootSessionId, buckets: keys, sampleId: Number(existing.id), actualTokens: Number(existing.actual_tokens) };
        }
      }
      for (const key of keys) {
        db.prepare('UPDATE buckets SET used_tokens_actual = used_tokens_actual + ?, updated_at = ? WHERE bucket = ?')
          .run(actualTokens, now, key);
      }
      const info = db.prepare(`INSERT INTO usage_samples
        (session_id, root_session_id, turn, model, effort, task_type, actual_tokens,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, tool_calls, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(sessionId, rootSessionId, turn, model, effort, taskType, actualTokens,
          inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, toolCalls, now);
      event('provider_usage', {
        sessionId,
        rootSessionId,
        data: { actualTokens, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, toolCalls, model, effort, taskType, turn },
      }, now);
      return { ok: true, rootSessionId, buckets: keys, sampleId: Number(info.lastInsertRowid), actualTokens };
    });
  }

  /** 取最近 N 条真实轮用量样本，供预算校准（按创建时间倒序取回后再正序返回）。 */
  function listUsageSamples(limit = 500) {
    const n = Math.max(1, Math.min(5000, nonNegInt(limit) || 500));
    const rows = db.prepare('SELECT * FROM usage_samples ORDER BY id DESC LIMIT ?').all(n);
    return rows.reverse().map((row) => ({
      id: Number(row.id),
      sessionId: row.session_id,
      rootSessionId: row.root_session_id,
      turn: row.turn,
      model: row.model,
      effort: row.effort,
      taskType: row.task_type,
      actualTokens: Number(row.actual_tokens),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheWriteTokens: Number(row.cache_write_tokens),
      toolCalls: Number(row.tool_calls),
      createdAt: Number(row.created_at),
    }));
  }

  /** 回滚一次未完成的预留（审批拒绝/调用失败/主动取消）。已 committed 的不回滚。 */
  function rollback(callId, params = {}) {
    const now = params.now ?? Date.now();
    return transaction(() => {
      const row = db.prepare('SELECT * FROM reservations WHERE call_id = ?').get(callId);
      if (!row) return { ok: false, state: 'missing' };
      if (row.state === 'rolled_back') return { ok: true, state: 'rolled_back', duplicate: true };
      if (row.state !== 'reserved') return { ok: false, state: row.state };
      for (const key of JSON.parse(row.buckets || '[]')) {
        db.prepare(`UPDATE buckets SET reserved_calls = MAX(0, reserved_calls - 1),
          reserved_tokens = MAX(0, reserved_tokens - ?), updated_at = ? WHERE bucket = ?`)
          .run(row.estimated_tokens, now, key);
      }
      db.prepare('UPDATE reservations SET state = ?, settled_at = ? WHERE call_id = ?').run('rolled_back', now, callId);
      event('rollback', { callId, sessionId: row.session_id, rootSessionId: row.root_session_id, data: { estimatedTokens: row.estimated_tokens } }, now);
      return { ok: true, state: 'rolled_back' };
    });
  }

  /** 读取 bucket 只读快照（测试/看板用）。 */
  function getBucket(key) {
    const row = bucketRow(key);
    if (!row) return null;
    return {
      bucket: row.bucket,
      usedCalls: Number(row.used_calls),
      usedTokens: Number(row.used_tokens),
      reservedCalls: Number(row.reserved_calls),
      reservedTokens: Number(row.reserved_tokens),
      usedTokensActual: Number(row.used_tokens_actual),
    };
  }

  function getReservation(callId) {
    const row = db.prepare('SELECT * FROM reservations WHERE call_id = ?').get(callId);
    return row || null;
  }

  function listEvents(limit = 50) {
    return db.prepare('SELECT id, ts, type, call_id, session_id, root_session_id, data FROM ledger_events ORDER BY id DESC LIMIT ?').all(limit);
  }

  function close() {
    try { db.close(); } catch { /* 忽略重复关闭 */ }
  }

  return {
    path: file,
    reservationTtlMs,
    ensureSession,
    recoverExpired,
    reserve,
    commit,
    rollback,
    recordTurnUsage,
    listUsageSamples,
    getBucket,
    getReservation,
    listEvents,
    close,
    get db() { return db; },
  };
}

export function bucketKeyFor(scope, now, rootSessionId) {
  const { day, month } = periodKeys(now);
  if (scope === 'daily') return `daily:${day}`;
  if (scope === 'monthly') return `monthly:${month}`;
  if (scope === 'session_tree') return `tree:${rootSessionId}`;
  return null;
}
