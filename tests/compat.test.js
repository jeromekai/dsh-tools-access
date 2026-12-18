import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import {
  normalizeCompatConfig,
  isGatePackage,
  detectConflictingPlugins,
  diagnoseCompat,
  diagnoseCompatDetailed,
} from '../lib/compat.js';

test('compat 配置规范化：默认 warn，支持 off/warn/merge', () => {
  assert.equal(normalizeCompatConfig(undefined).mode, 'warn');
  assert.equal(normalizeCompatConfig('merge').mode, 'merge');
  assert.equal(normalizeCompatConfig({ mode: 'off' }).mode, 'off');
  assert.equal(normalizeCompatConfig({ mode: 'bogus' }).mode, 'warn');
  assert.ok(normalizeCompatConfig(undefined).packages.includes('dsh-tool-gate'));
});

test('R9：自定义 compat.packages 不得让内置门禁名单失效（fail-open 修复）', () => {
  // 2026-12-16 复验发现：显式传 packages 原先会**完全替换**默认名单，
  // 于是只写一个自定义包名时，dsh-tool-gate 等真实门禁被静默漏检——
  // 这属于 fail-open：越自定义配置，越容易把真实冲突看成“无冲突”。
  const cfg = normalizeCompatConfig({ mode: 'warn', packages: ['@kaijerome/dsh-tools-access'] });
  assert.ok(cfg.packages.includes('@kaijerome/dsh-tools-access'), '自定义包名必须保留');
  for (const known of ['dsh-tool-gate', 'dsh-toolgate', 'dsh-tool-visibility', 'dsh-claw-gate', 'dsh-gov']) {
    assert.ok(cfg.packages.includes(known), '内置同类门禁不得因自定义 packages 而漏检：' + known);
  }

  // 重复项必须去重，否则同一次检测会被重复计入
  const dup = normalizeCompatConfig({ mode: 'warn', packages: ['dsh-tool-gate', 'dsh-tool-gate'] });
  assert.equal(
    dup.packages.filter((p) => p === 'dsh-tool-gate').length,
    1,
    '不能出现重复包名',
  );

  // 降级源下：自定义包与真实门禁同时存在时，两者都必须被检出
  const d = diagnoseCompatDetailed(
    { profileContext: { startedBundles: ['dsh-tool-gate', '@kaijerome/dsh-tools-access'] } },
    { mode: 'warn', packages: ['@kaijerome/dsh-tools-access'] },
  );
  assert.ok(d.conflicts.includes('dsh-tool-gate'), '真实门禁必须仍被检出');
  assert.ok(d.conflicts.includes('@kaijerome/dsh-tools-access'), '自定义包名也必须被检出');
});

test('同类门禁包名特征识别不依赖 entry id', () => {
  for (const name of ['dsh-tool-gate', '@suntion/dsh-tool-gate', 'dsh-toolgate', 'dsh-tool-visibility', 'dsh-claw-gate', '@scope/dsh-gov']) {
    assert.equal(isGatePackage(name), true, name);
  }
  assert.equal(isGatePackage('@kaijerome/dsh-tools-access'), false);
  assert.equal(isGatePackage('dsh-agent-teams'), false);
});

test('通过 config 服务检测同类门禁插件并生成 warn/merge 诊断', () => {
  const present = new Set(['dsh-tool-gate', 'dsh-gov']);
  const configService = { resolveConfigByPackage: (name) => (present.has(name) ? {} : undefined) };
  const conflicts = detectConflictingPlugins(configService, { mode: 'warn' });
  assert.deepEqual(conflicts.sort(), ['dsh-gov', 'dsh-tool-gate']);
  assert.deepEqual(detectConflictingPlugins(configService, { mode: 'off' }), []);

  const warn = diagnoseCompat(configService, { mode: 'warn' });
  assert.equal(warn.level, 'warn');
  assert.ok(warn.message.includes('dsh-tool-gate'));
  assert.ok(warn.message.includes('取并集'));

  const merge = diagnoseCompat(configService, { mode: 'merge' });
  assert.equal(merge.level, 'info');
  assert.ok(merge.message.includes('已显式接受'));
  assert.equal(diagnoseCompat(configService, { mode: 'off' }).message, null);
});

test('R6：config 服务缺失时检测静默跳过，不得当作"无冲突"（2026-12-16）', () => {
  // 已实测：headless DSH 宿主 apply() 中 ctx.get('config') 为 undefined，
  // 此时 detectConflictingPlugins 直接返回 [] —— 这是"没检测"，不是"没冲突"。
  assert.deepEqual(detectConflictingPlugins(undefined, { mode: 'warn' }), []);
  assert.deepEqual(detectConflictingPlugins({}, { mode: 'warn' }), []);
  assert.deepEqual(detectConflictingPlugins({ resolveConfigByPackage: 'not-a-fn' }, { mode: 'warn' }), []);
  // 2026-12-16 更新：旧签名原为"静默返回 null message"，导致"未检测"与"无冲突"
  // 在日志/审计中完全不可区分。现改为给出显式"无法检测"说明（level='none' 归一为 null
  // 仅为兼容旧契约，message 保留可操作信息）。
  const legacy = diagnoseCompat(undefined, { mode: 'warn' });
  assert.equal(legacy.level, null, '旧契约 level 仍为 null');
  assert.ok(legacy.message && legacy.message.includes('无法检测'), '必须给出可操作说明，不得静默');
});

test('apply 启动时在 warn 模式输出冲突告警', () => {
  const warns = [];
  const infos = [];
  const ctx = {
    logger: { warn: (m) => warns.push(m), info: (m) => infos.push(m), debug() {} },
    get(name) {
      if (name === 'config') {
        return { resolveConfigByPackage: (pkg) => (pkg === 'dsh-tool-gate' ? {} : undefined) };
      }
      return undefined;
    },
    tools: {
      guard: () => () => {},
      getAll: () => [],
      names: () => ({ known: new Set(), restrictable: new Set() }),
    },
    on() { return () => {}; },
    effect(fn) {
      const dispose = fn();
      return () => dispose?.();
    },
  };
  apply(ctx, { audit: false, llmFallback: false, compat: 'warn' });
  assert.equal(warns.length, 1);
  assert.ok(warns[0].includes('dsh-tool-gate'));
  assert.equal(infos.length, 0);
});

test('Phase 9 降级源：config 服务缺失时用 profileContext.startedBundles 检测（新）', async () => {
  const { diagnoseCompatDetailed } = await import('../lib/compat.js');
  // 场景一：config 服务缺失（desktop 实测），但 startedBundles 可用
  const sources = {
    configService: undefined,
    profileContext: { startedBundles: ['dsh-tool-gate', 'billion-context'] },
  };
  const d = diagnoseCompatDetailed(sources, { mode: 'warn', packages: ['dsh-tool-gate', 'dsh-gov'] });
  assert.equal(d.source, 'started-bundles', '必须标明用的是降级数据源');
  assert.deepEqual(d.conflicts, ['dsh-tool-gate']);
  assert.equal(d.level, 'warn');
});

test('Phase 9 降级源：两种源都不可用时必须标 source=none，不得谎报"无冲突"（新）', async () => {
  const { diagnoseCompatDetailed } = await import('../lib/compat.js');
  const d = diagnoseCompatDetailed({ configService: undefined, profileContext: undefined }, { mode: 'warn' });
  assert.equal(d.source, 'none', '未检测必须可与"无冲突"区分');
  assert.deepEqual(d.conflicts, []);
  assert.equal(d.level, 'none', 'level 应显式表示未执行检测');
  assert.ok(d.message && d.message.includes('无法检测'), '必须给出可操作性说明');
});

test('Phase 9 降级源：config 服务可用时优先用服务，source=config-service（新）', async () => {
  const { diagnoseCompatDetailed } = await import('../lib/compat.js');
  const d = diagnoseCompatDetailed({
    configService: { resolveConfigByPackage: (k) => (k === 'dsh-gov' ? {} : undefined) },
    profileContext: { startedBundles: ['dsh-tool-gate'] },
  }, { mode: 'warn', packages: ['dsh-tool-gate', 'dsh-gov'] });
  assert.equal(d.source, 'config-service');
  assert.deepEqual(d.conflicts, ['dsh-gov'], '优先源命中即不再看降级源');
});
