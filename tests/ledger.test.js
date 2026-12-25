import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openLedger, bucketKeyFor } from '../lib/ledger.js';

function tempLedgerPath(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-ledger-'));
  return path.join(dir, name || 'ledger.sqlite');
}

test('ledger：reserve→commit 落盘，重启后用量仍在（审计无关）', () => {
  const file = tempLedgerPath();
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  let ledger = openLedger({ path: file });
  const root = ledger.ensureSession({ sessionId: 's1', now });
  assert.equal(root, 's1');
  const r1 = ledger.reserve({ callId: 'c1', sessionId: 's1', rootSessionId: root, tool: 'read', estimatedTokens: 100, now, limits: null });
  assert.equal(r1.ok, true);
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, root)).reservedCalls, 1);
  assert.equal(ledger.commit('c1', { now: now + 1, actualTokens: 120 }).state, 'committed');
  ledger.close();

  ledger = openLedger({ path: file });
  const daily = ledger.getBucket(bucketKeyFor('daily', now, 's1'));
  assert.equal(daily.usedCalls, 1);
  assert.equal(daily.usedTokens, 100, '估算账保留 estimated');
  assert.equal(daily.usedTokensActual, 120, '实际账记 actual');
  assert.equal(daily.reservedCalls, 0);
  ledger.close();
});

test('ledger：日/月/会话树硬限在 reserve 时检查，超限返回结构化 denied', () => {
  const ledger = openLedger({ path: ':memory:' });
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  ledger.ensureSession({ sessionId: 'root', now });
  ledger.ensureSession({ sessionId: 'child', parentSessionId: 'root', now });
  const limits = {
    daily: { maxCalls: 2, maxTokens: 1000 },
    monthly: { maxCalls: 100, maxTokens: 100000 },
    sessionTree: { maxCalls: 1, maxTokens: 100000 },
  };
  assert.equal(ledger.reserve({ callId: 'c1', sessionId: 'root', rootSessionId: 'root', estimatedTokens: 100, now, limits }).ok, true);
  const denied = ledger.reserve({ callId: 'c2', sessionId: 'child', rootSessionId: 'root', estimatedTokens: 100, now, limits });
  assert.equal(denied.ok, false);
  assert.equal(denied.denied.scope, 'session_tree');
  assert.equal(denied.denied.limit.calls, 1);
  assert.equal(denied.denied.current.calls, 1);
  ledger.commit('c1', { now });

  // 子会话的调用同样计入父树 bucket（不同 sessionId，同一 root）。
  const childAfter = ledger.reserve({ callId: 'c3', sessionId: 'child', rootSessionId: 'root', estimatedTokens: 100, now, limits: null });
  assert.equal(childAfter.ok, true);
  assert.equal(ledger.getBucket(bucketKeyFor('session_tree', now, 'root')).reservedCalls, 1);
  ledger.rollback('c3', { now });
  ledger.close();
});

test('ledger：commit/rollback 幂等；失败回滚后不占账', () => {
  const ledger = openLedger({ path: ':memory:' });
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const limits = { daily: { maxCalls: 10, maxTokens: 10000 } };
  ledger.reserve({ callId: 'a', sessionId: 's', estimatedTokens: 50, now, limits });
  ledger.rollback('a', { now: now + 1 });
  ledger.rollback('a', { now: now + 2 });
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).usedCalls, 0);
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).reservedCalls, 0);

  ledger.reserve({ callId: 'b', sessionId: 's', estimatedTokens: 50, now, limits });
  ledger.commit('b', { now });
  assert.equal(ledger.commit('b', { now }).state, 'committed');
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).usedCalls, 1, '重复 commit 不重复计数');
  assert.equal(ledger.rollback('b', { now }).ok, false, '已提交的不能回滚');
  ledger.close();
});

test('ledger：过期预留按 TTL 回收；两个连接并发竞争不超扣', () => {
  const file = tempLedgerPath();
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const a = openLedger({ path: file, reservationTtlMs: 1000 });
  const b = openLedger({ path: file, reservationTtlMs: 1000 });
  const limits = { daily: { maxCalls: 1, maxTokens: 10000 } };
  assert.equal(a.reserve({ callId: 'first', sessionId: 's', estimatedTokens: 100, now, limits }).ok, true);
  const second = b.reserve({ callId: 'second', sessionId: 's', estimatedTokens: 100, now, limits });
  assert.equal(second.ok, false, '另一个进程/连接看到的 reserved 也要计入硬限');
  assert.equal(second.denied.scope, 'daily');
  assert.equal(a.recoverExpired(now + 2000), 1);
  assert.equal(a.getReservation('first').state, 'expired');
  assert.equal(b.reserve({ callId: 'third', sessionId: 's', estimatedTokens: 100, now: now + 2000, limits }).ok, true);
  a.close();
  b.close();
});

test('ledger：WAL 与 journal_mode 生效', () => {
  const file = tempLedgerPath();
  const ledger = openLedger({ path: file });
  const mode = ledger.db.prepare('PRAGMA journal_mode').get();
  assert.equal(String(Object.values(mode)[0]).toLowerCase(), 'wal');
  ledger.close();
});

test('ledger：provider 轮用量按 session+turn 幂等，重放不重复记实际账或样本', () => {
  const ledger = openLedger({ path: ':memory:' });
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const first = ledger.recordTurnUsage({
    sessionId: 's', rootSessionId: 's', turn: 1, actualTokens: 100, inputTokens: 30, outputTokens: 20,
    cacheReadTokens: 50, cacheWriteTokens: 0, toolCalls: 2, model: 'm', effort: 'high', taskType: 'coding', now,
  });
  const replay = ledger.recordTurnUsage({
    sessionId: 's', rootSessionId: 's', turn: 1, actualTokens: 100, toolCalls: 2, model: 'm', effort: 'high', taskType: 'coding', now: now + 1,
  });
  assert.equal(first.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(ledger.listUsageSamples(10).length, 1);
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).usedTokensActual, 100);
  ledger.close();
});

test('ledger：rollback/expired 的同一 callId 重试可重新 reserve，不会漏记账', () => {
  const ledger = openLedger({ path: ':memory:', reservationTtlMs: 1000 });
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const limits = { daily: { maxCalls: 10, maxTokens: 10000 } };
  assert.equal(ledger.reserve({ callId: 'retry-a', sessionId: 's', estimatedTokens: 50, now, limits }).ok, true);
  assert.equal(ledger.rollback('retry-a', { now: now + 1 }).ok, true);
  const again = ledger.reserve({ callId: 'retry-a', sessionId: 's', estimatedTokens: 50, now: now + 2, limits });
  assert.equal(again.ok, true, 'rollback 后同 callId 应可重新预占');
  assert.equal(again.state, 'reserved');
  ledger.commit('retry-a', { now: now + 3 });

  assert.equal(ledger.reserve({ callId: 'retry-b', sessionId: 's', estimatedTokens: 50, now: now + 10, limits }).ok, true);
  assert.equal(ledger.recoverExpired(now + 2000), 1);
  assert.equal(ledger.getReservation('retry-b').state, 'expired');
  const afterExpiry = ledger.reserve({ callId: 'retry-b', sessionId: 's', estimatedTokens: 50, now: now + 2001, limits });
  assert.equal(afterExpiry.ok, true, '过期回收后同 callId 应可重新预占');
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).usedCalls, 1);
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 's')).reservedCalls, 1);
  ledger.close();
});

test('ledger：真实子进程崩溃（reserve 后直接 exit）由父进程按 TTL 回收并继续放行', () => {
  const file = tempLedgerPath('crash.sqlite');
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const ledgerUrl = new URL('../lib/ledger.js', import.meta.url).href;
  const childCode = [
    `import { openLedger } from ${JSON.stringify(ledgerUrl)};`,
    'const ledger = openLedger({ path: process.env.LEDGER_PATH, reservationTtlMs: 1000 });',
    "const r = ledger.reserve({ callId: 'crash-1', sessionId: 'crash-session', estimatedTokens: 100, now: Number(process.env.CHILD_NOW), limits: { daily: { maxCalls: 1, maxTokens: 10000 } } });",
    'process.stdout.write(JSON.stringify({ ok: r.ok, state: r.state, expiresAt: r.reservation && r.reservation.expiresAt }));',
    'process.exit(0);', // 故意不 close，模拟宿主进程崩溃
  ].join('\n');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', childCode], {
    encoding: 'utf8',
    env: { ...process.env, LEDGER_PATH: file, CHILD_NOW: String(now) },
    timeout: 15000,
  });
  assert.equal(child.status, 0, `崩溃子进程应正常退出：${child.stderr}`);
  const childOut = JSON.parse(child.stdout);
  assert.equal(childOut.ok, true);
  assert.equal(childOut.state, 'reserved');

  // 子进程已退出，父进程用全新连接读取持久化预留，再按 TTL 回收。
  const ledger = openLedger({ path: file, reservationTtlMs: 1000 });
  assert.equal(ledger.getReservation('crash-1').state, 'reserved', '崩溃后预留仍在账本里');
  assert.equal(ledger.recoverExpired(now + 2000), 1, 'TTL 过期后应回收孤儿预留');
  assert.equal(ledger.getReservation('crash-1').state, 'expired');
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 'crash-session')).reservedCalls, 0);
  const after = ledger.reserve({ callId: 'after-crash', sessionId: 'crash-session', estimatedTokens: 100, now: now + 2001, limits: { daily: { maxCalls: 1, maxTokens: 10000 } } });
  assert.equal(after.ok, true, '回收后名额恢复，可继续放行');
  ledger.commit('after-crash', { now: now + 2002 });
  assert.equal(ledger.getBucket(bucketKeyFor('daily', now, 'crash-session')).usedCalls, 1);
  ledger.close();
  try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* ignore */ }
});
