import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAuditEntry, createAudit } from '../lib/audit.js';

test('审计条目去除敏感参数并截断长文本', () => {
  const entry = sanitizeAuditEntry({
    tool: 'read',
    args: { path: 'secret.txt' },
    content: 'secret',
    reasoning: 'x'.repeat(5000),
    ok: true,
  });
  assert.equal(entry.tool, 'read');
  assert.equal('args' in entry, false);
  assert.equal('content' in entry, false);
  assert.equal(entry.leak, undefined);
  assert.ok(entry.ts);
  assert.ok(entry.reasoning.length <= 4001);
  assert.equal(entry.ok, true);
});

test('无 storageDomain 时降级为内存记录并支持 JSONL 导出', async () => {
  const audit = createAudit({ logger: { warn() {} } });
  await audit.record({ event: 'intent', intent_tags: ['simple_qa'] });
  await audit.record({ event: 'tool_call', tool: 'read', decision: 'allow' });
  await audit.flush();
  const lines = audit.toJsonl().split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).seq, 1);
  assert.equal(JSON.parse(lines[1]).tool, 'read');
  await audit.close();
});

test('经 storageDomain 持久化并续写序号', async () => {
  const tables = new Map();
  const domain = {
    name: 'x',
    table(name) {
      if (!tables.has(name)) tables.set(name, new Map());
      const data = tables.get(name);
      const table = {
        get: (k) => data.get(k),
        keys: () => [...data.keys()],
        entries: () => [...data.entries()],
        put: async (k, v) => { data.set(k, v); },
      };
      return table;
    },
    close: async () => {},
  };
  const openedSpecs = [];
  const storageDomain = {
    async open(spec) {
      openedSpecs.push(spec);
      return domain;
    },
  };
  const audit = createAudit({ storageDomain, logger: { warn() {} } });
  await audit.open();
  assert.equal(openedSpecs[0].name, 'tools_access_audit');
  const schema = openedSpecs[0].tables.entries.valueSchema;
  assert.equal(schema.parse('{"a":1}'), '{"a":1}');
  assert.throws(() => schema.parse('{bad'));
  await audit.record({ event: 'intent', intent_tags: ['coding'] });
  await audit.flush();
  const rows = tables.get('entries');
  assert.equal(rows.size, 1);
  const [key, value] = [...rows.entries()][0];
  assert.equal(key, '000000000001');
  assert.equal(JSON.parse(value).event, 'intent');
  assert.match(audit.toJsonl(), /"coding"/);
  await audit.close();

  const audit2 = createAudit({ storageDomain, logger: { warn() {} } });
  await audit2.open();
  await audit2.record({ event: 'tool_result' });
  await audit2.flush();
  const keys = [...tables.get('entries').keys()];
  assert.ok(keys.includes('000000000002'));
  await audit2.close();
});

test('storageDomain 打开失败时降级不抛错', async () => {
  const warnings = [];
  const audit = createAudit({
    storageDomain: { async open() { throw new Error('open failed'); } },
    logger: { warn: (m) => warnings.push(m) },
  });
  assert.equal(await audit.open(), null);
  const ok = await audit.record({ event: 'intent' });
  assert.equal(ok, false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /审计存储域打开失败|审计写入失败/);
  await audit.close();
});
