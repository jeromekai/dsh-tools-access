/**
 * Phase 9：同类门禁插件冲突检测与共存说明。
 *
 * 检测基于插件包名特征与只读 config 服务，不依赖 Loader entry id；
 * 本插件永不自动停用或接管其他插件。多门禁并存时 deny 取并集。
 */

export const COMPAT_MODES = Object.freeze(['off', 'warn', 'merge']);
export const DEFAULT_COMPAT_MODE = 'warn';

/** 已知同类门禁插件包名（用于读取同步配置判断是否存在）。 */
export const KNOWN_GATE_PACKAGES = Object.freeze([
  'dsh-tool-gate',
  '@suntion/dsh-tool-gate',
  'dsh-toolgate',
  'dsh-tool-visibility',
  'dsh-claw-gate',
  'dsh-gov',
]);

const GATE_PATTERNS = [
  /(?:^|[/@])dsh-tool-?gate(?:$|[/@])/i,
  /(?:^|[/@])tool-?gate(?:$|[/@])/i,
  /(?:^|[/@])dsh-tool-?visibility(?:$|[/@])/i,
  /(?:^|[/@])tool-?visibility(?:$|[/@])/i,
  /(?:^|[/@])dsh-claw-?gate(?:$|[/@])/i,
  /(?:^|[/@])claw-?gate(?:$|[/@])/i,
  /(?:^|[/@])dsh-gov(?:$|[/@])/i,
];

/** 判断包名是否具有同类门禁插件特征。 */
export function isGatePackage(name) {
  return typeof name === 'string' && GATE_PATTERNS.some((re) => re.test(name));
}

/**
 * 规范化 compat 配置：支持字符串 `off|warn|merge` 或对象 `{ mode, packages }`。
 * 默认 mode 为 `warn`；非法值回退到默认值，避免静默关闭检测。
 *
 * packages 语义（2026-12-16 修正）：自定义 packages 与内置 `KNOWN_GATE_PACKAGES`
 * **取并集**，不是替换。原实现是"传了 packages 就完全丢掉内置名单"，导致只写一个
 * 自定义包名时 `dsh-tool-gate` 等真实门禁被静默漏检——越自定义配置越容易把真实
 * 冲突看成"无冲突"，属 fail-open。并集后重复项去重。
 */
export function normalizeCompatConfig(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const modeRaw = typeof raw === 'string' ? raw : obj.mode;
  const mode = COMPAT_MODES.includes(modeRaw) ? modeRaw : DEFAULT_COMPAT_MODE;
  const custom = Array.isArray(obj.packages)
    ? obj.packages.filter((p) => typeof p === 'string' && p.length > 0)
    : [];
  // 内置门禁名单始终参与检测；自定义项在其后追加并整体去重。
  const packages = [...new Set([...KNOWN_GATE_PACKAGES, ...custom])];
  return { mode, packages };
}

/**
 * 通过 config 服务的 resolveConfigByPackage 检测已存在的同类门禁插件。
 *
 * 已知代码事实（2026-12-16 实测，headless 宿主）：
 *   探针在真实 headless DSH 宿主的 `apply()` 里读取 `ctx.get('config')`，结果为
 *   `undefined`（`serviceType: "undefined"`，无 `resolveConfigByPackage`）。
 *   此时本函数在下面的守卫处**直接返回空数组**——即检测**静默不执行**。
 *   因此"启动无 compat 告警"**不能**证明"无同类门禁共存"。
 *   desktop profile 未做同类实测，不据此推断。
 *   详见 docs/development.md §6.3 R3、docs/compat-matrix.md §1.1。
 *
 * @param {object|undefined} configService 只读 config 服务
 * @param {string|object} compatConfig compat 配置
 * @returns {string[]} 命中的包名
 */
export function detectConflictingPlugins(configService, compatConfig) {
  const { mode, packages } = normalizeCompatConfig(compatConfig);
  if (mode === 'off') return [];
  if (!configService || typeof configService.resolveConfigByPackage !== 'function') return [];
  const found = [];
  for (const pkg of packages) {
    try {
      if (configService.resolveConfigByPackage(pkg) !== undefined) found.push(pkg);
    } catch {
      /* 某些包配置不可读时忽略，继续检测其余包 */
    }
  }
  return found;
}

/**
 * 从 profileContext.startedBundles 中检测同类门禁（降级数据源）。
 *
 * 为什么需要降级：2026-12-16 实机探针证明 desktop 宿主 `ctx.get('config')` 为
 * `undefined`（见 docs/compat-matrix.md §1.2），原检测路径直接短路。而
 * `ctx.get('profileContext').startedBundles` 可用，其内容等于 profile
 * `package.json` 的 `dsh.profile.bundles` 列表。
 *
 * **已知局限（必须与结果一起读）**：
 *   1. 只覆盖 `bundles` 列表，**不含** patch `- insert:` 插入的条目；
 *   2. 只反映"列表里有"，**不反映**运行时启停（disabled 条目也会列出）；
 *   3. 不提供 graph row id，只能做包名级匹配。
 * 因此它比 config 服务弱，属能力降级，不能宣称等价。
 *
 * @param {string[]|undefined} startedBundles
 * @param {string[]} packages
 * @returns {string[]} 命中的包名
 */
export function detectFromStartedBundles(startedBundles, packages) {
  if (!Array.isArray(startedBundles) || startedBundles.length === 0) return [];
  const set = new Set(startedBundles.filter((x) => typeof x === 'string'));
  return packages.filter((pkg) => set.has(pkg));
}

/**
 * 带数据源标注的诊断（2026-12-16 新增）。
 *
 * 与 `diagnoseCompat` 的区别：显式返回 `source`，让"未检测"与"无冲突"可区分——
 * 这是本次 Phase 9 正面测试暴露的核心问题。
 *
 * @param {{configService?:object, profileContext?:object}} sources
 * @param {string|object} compatConfig
 * @returns {{mode:string, source:'config-service'|'started-bundles'|'none',
 *   conflicts:string[], level:'warn'|'info'|'none'|null, message:string|null}}
 */
export function diagnoseCompatDetailed(sources, compatConfig) {
  const input = sources && typeof sources === 'object' ? sources : {};
  const { mode, packages } = normalizeCompatConfig(compatConfig);
  if (mode === 'off') {
    return { mode, source: 'none', conflicts: [], level: null, message: null };
  }

  const configService = input.configService;
  const hasConfigService = Boolean(configService && typeof configService.resolveConfigByPackage === 'function');

  let conflicts;
  let source;
  if (hasConfigService) {
    source = 'config-service';
    conflicts = detectConflictingPlugins(configService, compatConfig);
  } else {
    const startedBundles = input.profileContext?.startedBundles;
    const hits = detectFromStartedBundles(startedBundles, packages);
    if (Array.isArray(startedBundles) && startedBundles.length > 0) {
      source = 'started-bundles';
      conflicts = hits;
    } else {
      // 两种源都不可用：必须显式表达"未检测"，不得伪装成"无冲突"。
      return {
        mode,
        source: 'none',
        conflicts: [],
        level: 'none',
        message: '[tools-access] compat 无法检测：宿主既未提供 config 服务（ctx.get(\'config\')），也未提供 profileContext.startedBundles。'
          + '因此无法判断是否存在同类门禁插件；请勿把"无 compat 告警"理解为"无冲突"。'
          + '可手动核对 profile 的 dsh.profile.bundles 与 cordis.patch.yml。',
      };
    }
  }

  if (conflicts.length === 0) {
    return { mode, source, conflicts, level: null, message: null };
  }
  const list = conflicts.join(', ');
  const suffix = source === 'started-bundles'
    ? '（数据源为 profileContext.startedBundles，仅覆盖 bundles 列表，不含 patch insert 条目，也不反映运行时启停）'
    : '';
  if (mode === 'warn') {
    return {
      mode,
      source,
      conflicts,
      level: 'warn',
      message: `[tools-access] 检测到同类门禁插件：${list}。当前 compat=warn：不会自动停用它们，多门禁 deny 将取并集；确认共存请显式设置 compat=merge，或停用其中一个插件。${suffix}`,
    };
  }
  return {
    mode,
    source,
    conflicts,
    level: 'info',
    message: `[tools-access] compat=merge：已显式接受与同类门禁插件共存（${list}）；两者 deny 取并集，本插件不会停用或接管其他插件。${suffix}`,
  };
}

/**
 * 生成启动诊断信息（warn 告警 / merge 声明）。
 * 保留此签名以兼容既有调用与测试；内部委托给 diagnoseCompatDetailed。
 * @returns {{mode:string, conflicts:string[], level:string|null, message:string|null}}
 */
export function diagnoseCompat(configService, compatConfig) {
  const detailed = diagnoseCompatDetailed({ configService }, compatConfig);
  const { mode, conflicts, level, message } = detailed;
  // 兼容旧契约：未检测（level='none'）在旧签名下表现为"无告警"，
  // 但调用方应改用 diagnoseCompatDetailed 才能区分。
  return { mode, conflicts, level: level === 'none' ? null : level, message };
}
