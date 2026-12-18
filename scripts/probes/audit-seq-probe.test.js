/**
 * 历史缺陷探针（**不是**回归测试，**不要**加入 CI）。
 *
 * 用途：留存 R1 缺陷（审计 seq 竞态覆盖历史）在修复**前**的可复现证据。
 * 文件内断言的是**缺陷行为**（seq 从 1 起算并覆盖历史），因此在
 * 2026-12-16 P0-B 修复后，本探针**预期失败**——这正是修复生效的反向佐证。
 *
 * 修复前的输出见 docs/evidence/2026-12-16/audit-seq-probe.output.log。
 * 正式回归请用 tests/audit-seq-race.test.js（断言修复后的正确行为）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudit } from '../../lib/audit.js';

// 模拟一个已有历史记录的 storageDomain（最大 seq = 5）
function makeExistingStorage() {
  const store = new Map();
  for (let i = 1; i <= 5; i += 1) store.set(String(i).padStart(12, '0'), JSON.stringify({ seq: i, event: 'history' }));
  const specs = [];
  const storageDomain = {
    async open(spec) {
      specs.push(spec);
      // 故意延迟，模拟真实 storageDomain 的异步打开
      await new Promise((r) => setTimeout(r, 30));
      return {
        table() {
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
  return { storageDomain, store, specs };
}

test('探针：open() 未完成即 record() 时 seq 是否从 1 起算并覆盖历史', async () => {
  const { storageDomain, store } = makeExistingStorage();
  const audit = createAudit({ storageDomain, logger: { warn() {} } });

  // 关键：模拟插件激活路径——先 void open()（不等待），立刻同步 record()
  void audit.open();
  const p1 = audit.record({ event: 'restrict', reason: 'initial' });
  const p2 = audit.record({ event: 'discovery' });
  await Promise.all([p1, p2]);
  await audit.flush();

  const seqs = audit.recent.map((r) => r.seq);
  console.log('入队记录的 seq =', JSON.stringify(seqs));
  console.log('存储中现存 key 数 =', store.size, '最大 key =', [...store.keys()].sort().slice(-1)[0]);
  const overwritten = [...store.keys()].filter((k) => k === '000000000001' || k === '000000000002');
  console.log('历史 key 1/2 是否仍在:', overwritten.join(','), '→ 值为:', overwritten.map((k) => store.get(k)).join(' | '));

  // 断言当前行为（若通过，说明确实从 1 起算，历史被覆盖）
  assert.deepEqual(seqs, [1, 2], '当前实现下 seq 从 1 起算');
  assert.equal(store.size, 5, '总 key 数不变（说明是覆盖而非新增）');
  const rec1 = JSON.parse(store.get('000000000001'));
  assert.equal(rec1.event, 'restrict', '历史 seq1 已被新记录覆盖');
});
