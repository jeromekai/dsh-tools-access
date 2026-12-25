/**
 * R1 回归测试：审计 seq 竞态覆盖。
 *
 * 背景（docs/development.md §6.2.2）：旧实现 record() 在 open() 完成前就写死
 * safe.seq = nextSeq，插件激活路径 void audit.open() 后立即 record() 抢跑，
 * 首条记录从 seq=1 起算，put('000000000001', …) 直接覆盖历史记录。
 *
 * 本文件锁定修复后的不变量：
 *   1) 预置历史记录 + void open() + record()×2 → 不覆盖历史，seq 从 max+1 连续；
 *   2) 并发 record() → 不重号、序号连续；
 *   3) 新实例（模拟重启）→ seq 在既有最大 key 之上单调续写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAudit } from '../lib/audit.js';

/** 构造一个带既有历史记录的 storageDomain；open() 可延迟以制造竞态窗口。 */
function makeStorage(existingMax = 0, openDelayMs = 0) {
  const store = new Map();
  for (let i = 1; i <= existingMax; i += 1) {
    store.set(String(i).padStart(12, '0'), JSON.stringify({ seq: i, event: 'history' }));
  }
  const specs = [];
  const storageDomain = {
    async open(spec) {
      specs.push(spec);
      if (openDelayMs > 0) await new Promise((r) => setTimeout(r, openDelayMs));
      return {
        table(name) {
          assert.equal(name, 'entries');
          return {
            keys() { return [...store.keys()]; },
            entries() { return [...store.entries()]; },
            async put(k, v) { store.set(k, v); },
          };
        },
        async close() {},
      };
    },
  };
  const rows = () => [...store.entries()]
    .map(([k, v]) => ({ key: k, ...JSON.parse(v) }))
    .sort((a, b) => a.seq - b.seq);
  return { storageDomain, store, specs, rows };
}

test('R1：void open() 后立即 record() 不覆盖历史，seq 从既有最大 +1 连续', async () => {
  const { storageDomain, store, rows } = makeStorage(5, 30);
  const audit = createAudit({ storageDomain, logger: { warn() {} } });

  // 关键复现姿势：不 await open()，立刻连续写两条（模拟插件激活路径）
  void audit.open();
  await Promise.all([
    audit.record({ event: 'restrict', reason: 'initial' }),
    audit.record({ event: 'discovery' }),
  ]);
  await audit.flush();

  const all = rows();
  // 历史 5 条必须原样保留
  for (let i = 1; i <= 5; i += 1) {
    const rec = JSON.parse(store.get(String(i).padStart(12, '0')));
    assert.equal(rec.event, 'history', `历史 seq=${i} 不得被覆盖`);
  }
  // 新记录从 6 起连续
  assert.deepEqual(audit.recent.map((r) => r.seq), [6, 7]);
  assert.equal(all.length, 7);
  assert.deepEqual(all.map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(all.find((r) => r.seq === 6).event, 'restrict');
  assert.equal(all.find((r) => r.seq === 7).event, 'discovery');
});

test('R1：并发 record() 不重号、不乱序', async () => {
  const { storageDomain, rows } = makeStorage(0, 10);
  const audit = createAudit({ storageDomain, logger: { warn() {} } });

  // 20 条并发写入，不预先 await open()
  void audit.open();
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => audit.record({ event: 'tool_call', i })),
  );
  await audit.flush();

  assert.ok(results.every((ok) => ok === true), '全部应持久化成功');
  const seqs = audit.recent.map((r) => r.seq);
  assert.deepEqual(seqs, Array.from({ length: 20 }, (_, i) => i + 1), 'seq 必须连续无空洞');
  assert.equal(new Set(seqs).size, 20, '不得重号');
  // 落盘 key 与 seq 一一对应，且写入顺序与调用顺序一致
  const persisted = rows();
  assert.deepEqual(persisted.map((r) => r.seq), seqs);
  assert.deepEqual(persisted.map((r) => r.i), Array.from({ length: 20 }, (_, i) => i));
});

test('审计热重载：table.keys 落后于磁盘目录时以目录最大序号为准，不回退覆盖', async () => {
  const { storageDomain, store } = makeStorage(2, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-audit-dir-'));
  try {
    fs.writeFileSync(path.join(dir, '000000000009.json'), JSON.stringify({ seq: 9, event: 'history-on-disk' }));
    const audit = createAudit({ storageDomain, logger: { warn() {} }, auditDirectory: dir });
    await audit.open();
    await audit.record({ event: 'after_reload' });
    assert.equal(audit.recent[0].seq, 10, '应接在磁盘历史最大序号之后，而不是 table.keys 里的 3');
    assert.equal(JSON.parse(store.get('000000000010')).event, 'after_reload');
    assert.equal(JSON.parse(store.get('000000000001')).event, 'history', '旧条目不得被覆盖');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R1：模拟重启后 seq 在既有最大之上单调续写', async () => {
  const { storageDomain, rows } = makeStorage(3, 5);

  const a1 = createAudit({ storageDomain, logger: { warn() {} } });
  await a1.record({ event: 'intent' });
  await a1.flush();
  await a1.close();
  assert.deepEqual(rows().map((r) => r.seq), [1, 2, 3, 4]);

  // 新实例 = 重启；open() 解析既有 key 后应从 5 继续
  const a2 = createAudit({ storageDomain, logger: { warn() {} } });
  void a2.open();
  await a2.record({ event: 'tool_result' });
  await a2.flush();
  await a2.close();

  const all = rows();
  assert.deepEqual(all.map((r) => r.seq), [1, 2, 3, 4, 5], 'seq 必须单调续写');
  assert.equal(all.find((r) => r.seq === 5).event, 'tool_result');
});

test('R1：无 storageDomain 时内存模式仍从 1 起连续编号', async () => {
  const audit = createAudit({ logger: { warn() {} } });
  await audit.record({ event: 'intent' });
  await audit.record({ event: 'tool_call' });
  await audit.flush();
  assert.deepEqual(audit.recent.map((r) => r.seq), [1, 2]);
  await audit.close();
});
