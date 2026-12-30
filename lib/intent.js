/**
 * 意图解析：规则优先，LLM 仅作兜底。
 * 输出能力标签（不绑定具体工具），供 policy 映射为工具白名单。
 */

/** 能力标签的规范顺序（也用于稳定输出与审计）。 */
export const INTENT_TAGS = [
  'coding',
  'file_ops',
  'shell',
  'web_search',
  'browser',
  'research',
  'memory',
  'multi_agent',
  'parallel',
  'automation',
  'skill',
  'present',
  'image',
  'document',
  'goal',
  'plan',
  'session',
  'mcp',
  'dsh',
  'simple_qa',
  'general_task',
];

/** 规则标签说明（同时用于 LLM 提示词）。 */
export const TAG_DESCRIPTIONS = {
  coding: '写代码、改代码、修 bug、重构、测试、构建、实现程序',
  file_ops: '读取、写入、修改、创建、删除文件或目录，搜索文件',
  shell: '执行命令行、shell、终端命令、启动进程',
  web_search: '联网搜索、抓取网页、查询最新信息',
  browser: '用 Chrome/浏览器操作页面、点击、填写、登录、发布等桌面浏览器任务',
  research: '调研、分析报告、方案对比、架构设计',
  memory: '保存/检索/更新长期记忆',
  multi_agent: '多 Agent、子 Agent、Agent 团队协作',
  parallel: '并行、并发、同时执行多个任务',
  automation: '工作流、自动化、编排、定时任务',
  skill: '加载或使用技能',
  present: '展示文件、生成幻灯片/演示/汇报',
  image: '查看或处理图片、截图',
  document: '处理 Word/Excel/PPT/PDF 等办公文档',
  goal: '创建或管理长期目标',
  plan: '规划步骤、拆解任务、维护待办清单',
  session: '查询或管理其他会话',
  mcp: '调用 MCP 工具',
  dsh: '了解或调试 DeepSeek Harness 自身、插件开发',
  simple_qa: '可直接回答的简单问答、闲聊、解释、翻译、总结',
  general_task: '无法归入上述类别的通用任务',
};

const SPECIFIC_TAGS = INTENT_TAGS.filter((t) => t !== 'simple_qa' && t !== 'general_task');

/** 规则表：仅输出能力标签；simple_qa/general_task 在无具体标签时兜底决定。 */
const BASE_RULES = [
  {
    tag: 'coding',
    re: /代码|编程|程序|函数|方法|组件|模块|接口|脚本|算法|\bbug\b|缺陷|报错|异常|修复|调试|重构|单元测试|单测|编译|构建|依赖|安装|仓库|代码库|开发|实现|编写|写一个|写个|改造|类型|路线图|\broadmap\b|执行计划|\btypescript\b|\bjavascript\b|\bpython\b|\bnode(?:\.js)?\b|\bgit\b|\bnpm\b|\bpnpm\b|\breact\b|\bvue\b|\bsql\b|数据库|\bapi\b|\bhtml\b|\bcss\b|\bjson\b|\byaml\b/i,
  },
  {
    tag: 'file_ops',
    // 补充常见口语表达（审查发现：「读一下 package.json」此前只命中 coding 的 \bjson\b，
    // 完全没识别出文件操作意图）：
    //   - 单字动词 + 文件对象：读/看/打开/改/删 + 文件/目录/配置
    //   - 常见文件名/路径形态：package.json、src/、*.ts、config.yaml 等
    re: /文件|目录|文件夹|读取|写入|修改|编辑|新建|创建|删除|查看.*(?:文件|目录|内容)|列出|搜索.*文件|查找.*文件|落盘|存档|保存到|保存至|写到|\bread\b|\bwrite\b|\bglob\b|\bgrep\b|apply_patch|图片|图像|截图|(?:读|看|打开|改|删|移除|重命名|复制|移动)\s*(?:一下|下|一眼)?\s*(?:这个|那个|该|此)?\s*(?:文件|目录|文件夹|配置|代码|脚本|日志)|(?:package\.json|tsconfig|\.gitignore|[\w./-]+\.(?:json|ya?ml|toml|ini|conf|md|txt|log|ts|js|tsx|jsx|py|go|rs|java|c|cpp|h|css|html|sh|ps1))\b|(?:读|看|打开|列|查|搜|进|到)\s*(?:一下|下|一眼)?\s*[\w.-]+\/\s*(?:下|里|中|目录|有什么|有什么文件)?/i,
  },
  {
    tag: 'shell',
    re: /命令|命令行|终端|\bshell\b|\bbash\b|powershell|\bpwsh\b|执行脚本|运行脚本|运行.*命令|执行.*命令|\bgit\s|\bnpm\s|\bpnpm\s|\byarn\s|\bnode\s|\bpython\s|\bpip\s|\bcurl\s|启动服务|进程|端口/i,
  },
  {
    tag: 'web_search',
    re: /搜索(?!文件)|联网|上网|查资料|查询.*(?:信息|资料|新闻|版本)|最新.*(?:消息|新闻|版本)|新闻|网页|网址|链接|下载.*(?:文件|网页)|浏览器|搜索引擎|查一下|web_search|web_fetch|https?:\/\//i,
  },
  {
    tag: 'browser',
    // 仅匹配「操作浏览器」的表述，不因单纯提到 Chrome/浏览器就放开桌面控制：
    // 「用 Chrome 操作 npm 设置」「操作 Chrome 浏览器」「用浏览器打开页面」命中；
    // 「聊聊 Chrome 的架构」「浏览器缓存原理」不命中。
    re: /(?:用|使用|通过|操作|控制|驱动|打开|启动|在)\s*(?:Google\s+)?(?:Chrome|Chromium|Firefox|Edge|Safari|Playwright|Puppeteer|Selenium|浏览器|无头浏览器)(?:\s|浏览器|操作|打开|发布|创建|完成|填写|登录|输入|点击|访问|导航|里|中|上|$|[，,。；;])|(?:Chrome|Chromium|Firefox|Playwright|Puppeteer|Selenium)\s*(?:浏览器)?\s*(?:里|中|上)\s*(?:操作|打开|点击|填写|登录|输入|访问|导航|发布|创建|设置)|浏览器\s*(?:自动化|操作|控制|驱动)|(?:网页|页面)\s*(?:自动化|操作|控制)|\b(?:open|use|control|drive|automate|via|in)\b[^\n.]{0,30}\b(?:chrome|chromium|firefox|browser|edge)\b/i,
  },
  {
    tag: 'research',
    re: /调研|研究|分析报告|深入研究|对比分析|比较.*方案|综述|文献|调研报告|深入分析|方案设计|架构设计|可行性|竞品/i,
  },
  {
    tag: 'memory',
    re: /记忆|记住|回忆|保存.*记忆|检索.*记忆|更新.*记忆|\bengram\b|记忆库/i,
  },
  {
    tag: 'multi_agent',
    re: /多\s*agent|多智能体|多个\s*agent|多个子\s*agent|子\s*agent|子代理|agent\s*团队|团队协作|群聊|组建.*团队|多个专家|\bagent_teams\b|\bteam_task_|multi[-\s]?agent|sub[-\s]?agent|agent\s*team|parallel\s+agents?|\b(?:several|multiple|many|\d+)\s+(?:sub-?)?agents?\b|\b(?:fork|spawn)\s+(?:(?:several|multiple|many|a\s+few|\d+)\s+)?(?:sub-?)?agents?\b/i,
  },
  {
    tag: 'parallel',
    re: /并行|并发|同时执行|同时处理|\bparallel\b|\bconcurrent\b|批量执行/i,
  },
  {
    tag: 'automation',
    re: /工作流|\bworkflow\b|自动化|编排|流水线|定时任务|批处理|\bschedule\b|循环执行|持续运行/i,
  },
  {
    tag: 'skill',
    re: /\bskill\b|技能|skill\s*库/i,
  },
  {
    tag: 'present',
    re: /演示|幻灯片|\bppt\b|powerpoint|\bpresent\b|生成.*(?:报告|文档|页面)|汇报/i,
  },
  {
    tag: 'image',
    re: /图片|图像|截图|看图|识图|\bimage\b|\bpng\b|\bjpg\b|\bjpeg\b|\bwebp\b|\bgif\b|照片/i,
  },
  {
    tag: 'document',
    re: /\bword\b|\bexcel\b|\bppt\b|powerpoint|\bpdf\b|办公文档|表格|文档转换|渲染.*文档|电子表格|markdown\s*文档|幻灯片/i,
  },
  {
    tag: 'goal',
    re: /长期目标|持续目标|目标管理|持续任务|长期任务|\bgoal\b|create_goal|get_goal|update_goal/i,
  },
  {
    tag: 'plan',
    re: /计划|规划|待办|\btodo\b|分步|步骤|拆解|里程碑|路线图/i,
  },
  {
    tag: 'session',
    re: /会话|历史记录|历史消息|session_\w+|session\s*(?:搜索|查询|读取|追踪)|其他会话|之前对话/i,
  },
  {
    tag: 'mcp',
    re: /\bmcp\b|mcp_\w+|MCP\s*工具/i,
  },
  {
    tag: 'dsh',
    re: /\bdsh\b|deepseek\s*harness|\bcordis\b|插件|\bplugin\b|技能配置/i,
  },
];

/**
 * 规则健康度 schema（Phase 11A）：priority、正/反例与 owner。
 * 配置校验要求每条规则都带可执行的正例与反例样例。
 */
export const RULE_HEALTH_META = {
  coding: { priority: 70, positive: ['写一个函数修复这个 bug', '实现一个 Node.js 接口'], negative: ['今天天气怎么样'] },
  file_ops: { priority: 65, positive: ['读取 package.json 文件', '把内容写入文件'], negative: ['打个招呼'] },
  shell: { priority: 68, positive: ['执行命令 node -v', '在终端里运行脚本'], negative: ['写一首诗'] },
  web_search: { priority: 60, positive: ['联网搜索最新版本', '抓取这个网页'], negative: ['读取本地文件'] },
  browser: { priority: 69, positive: ['请继续用 Chrome 操作 npm 设置', '用浏览器打开页面并填写表单'], negative: ['今天天气怎么样', '聊聊 Chrome 缓存原理'] },
  research: { priority: 62, positive: ['做一份竞品调研报告', '对比分析两个方案'], negative: ['运行测试'] },
  memory: { priority: 55, positive: ['记住这个偏好', '检索记忆库'], negative: ['打开文件'] },
  multi_agent: { priority: 75, positive: ['派多个子 agent 并行处理', '组建 agent 团队'], negative: ['读取配置文件'] },
  parallel: { priority: 58, positive: ['并行执行三个任务', '并发处理请求'], negative: ['串行执行'] },
  automation: { priority: 64, positive: ['创建工作流定时任务', '配置自动化编排'], negative: ['查看报错'] },
  skill: { priority: 40, positive: ['加载 skill 技能', '查看技能库'], negative: ['写代码'] },
  present: { priority: 50, positive: ['生成一份幻灯片', '做一个汇报演示'], negative: ['读取文件'] },
  image: { priority: 48, positive: ['查看这张截图', '处理 png 图片'], negative: ['写文档'] },
  document: { priority: 52, positive: ['处理 pdf 办公文档', '生成 markdown 文档'], negative: ['搜索新闻'] },
  goal: { priority: 45, positive: ['创建长期目标', '管理 goal'], negative: ['读取文件'] },
  plan: { priority: 30, positive: ['规划步骤', '维护待办清单'], negative: ['你好'] },
  session: { priority: 35, positive: ['查询其他会话的历史记录', '查询 session 搜索记录'], negative: ['写代码'] },
  mcp: { priority: 66, positive: ['调用 mcp 工具', '使用 mcp_fetch'], negative: ['打开文件'] },
  dsh: { priority: 42, positive: ['了解 dsh 插件机制', '配置 deepseek harness'], negative: ['打开文件'] },
};

/** 带 schema 字段的意图规则表（按 priority 从高到低排序）。 */
export const INTENT_RULES = BASE_RULES.map((rule) => {
  const meta = RULE_HEALTH_META[rule.tag] ?? { priority: 50, positive: [rule.tag], negative: ['无关内容'] };
  return {
    tag: rule.tag,
    re: rule.re,
    priority: meta.priority,
    owner: 'tools-access',
    examples: { positive: [...meta.positive], negative: [...meta.negative] },
  };
}).sort((a, b) => b.priority - a.priority);

/** 标签 → 规则优先级（③）。场景选择与冲突裁决按此排序，而不是 `INTENT_TAGS` 的字典顺序。 */
export const TAG_PRIORITY = Object.freeze(
  Object.fromEntries(INTENT_RULES.map((rule) => [rule.tag, rule.priority])),
);

/** 取一组标签中的最高优先级；无已知标签时返回 -1。 */
export function highestPriority(tags) {
  let best = -1;
  for (const tag of Array.isArray(tags) ? tags : []) {
    const p = TAG_PRIORITY[tag];
    if (typeof p === 'number' && p > best) best = p;
  }
  return best;
}

/** 按优先级降序排序标签（同优先级保持词表顺序，便于稳定输出与审计）。 */
export function sortTagsByPriority(tags) {
  return [...(Array.isArray(tags) ? tags : [])].sort((a, b) => {
    const pa = TAG_PRIORITY[a] ?? -1;
    const pb = TAG_PRIORITY[b] ?? -1;
    if (pa !== pb) return pb - pa;
    return INTENT_TAGS.indexOf(a) - INTENT_TAGS.indexOf(b);
  });
}

const RULES = INTENT_RULES;

/** 意图词表版本（⑪）：未知版本 fail-closed。 */
export const INTENT_VERSION = 'intent-v2';

/** 旧版本标签迁移映射：intent-v1 → intent-v2（未知标签仍被丢弃）。 */
export const INTENT_VERSION_MAP = Object.freeze({
  'intent-v1': Object.freeze({
    version: 'intent-v2',
    aliases: Object.freeze({ qa: 'simple_qa', terminal: 'shell', files: 'file_ops', team: 'multi_agent', general: 'general_task' }),
  }),
  'intent-v2': Object.freeze({ version: 'intent-v2', aliases: Object.freeze({}) }),
});

/** 解析版本；未知版本返回 null（调用方 fail-closed）。 */
export function normalizeIntentVersion(version) {
  if (typeof version !== 'string' || !Object.prototype.hasOwnProperty.call(INTENT_VERSION_MAP, version)) return null;
  return INTENT_VERSION_MAP[version].version;
}

/** 高风险能力：要求高置信度；未显式请求时需连续信号累积（⑨）。 */
export const HIGH_RISK_TAGS = Object.freeze(['multi_agent', 'shell', 'automation']);
// 个性化短语只能补充泛化结果，不替换已经识别的任务，也不接受正则表达式。
export const PERSONAL_TAGS = Object.freeze(['coding', 'research', 'document', 'image', 'plan', 'present']);
export function validPersonalRule(rule) {
  return PERSONAL_TAGS.includes(rule?.tag) && typeof rule.phrase === 'string'
    && rule.phrase === rule.phrase.trim() && /^[\p{L}\p{N} _-]{2,24}$/u.test(rule.phrase)
    && /\p{L}/u.test(rule.phrase) && !NEGATION_RE.test(rule.phrase) && !CONDITIONAL_RE.test(rule.phrase);
}
export const DEFAULT_UPGRADE_SIGNAL_THRESHOLD = 2;

// 否定词表（①）：
//   - `别` 需排除「别人/别的/别处/别样/别种」等非否定用法，否则「别人写的代码有 bug」会把 coding 误判为被否定；
//   - `没有` 只保留「没有必要/没有需要」这类固定否定搭配。其余「没有…」绝大多数是**叙述**而非否定指令
//     （「没有报错，帮我改代码」「没有发现问题的代码不要改」），靠前瞻枚举感知动词（发现/看到/遇到…）永远列不全，
//     且误判成否定会让正常编码意图塌回 simple_qa，因此从否定词表中移除，交给条件判定与强否定词处理。
const NEGATION_RE = /(?:不要|(?<![特区别分性识])别(?:用|做|创建|运行|执行|开|使用|再|去|要)?(?!人|的|处|样|种)|禁止|无需|不用|不需要|不能|不可|不得|避免|切勿|请勿|不准|不许|不必|没有必要|没有需要|don't|do not|never|without|avoid)/i;
// 条件词表（①）：分句级（`clauseBounds`）与整句级（`sentenceBounds`）共用同一套词。
const CONDITIONAL_RE = /(?:如果|假如|假设|若|当(?!前|然|天|日|晚|下)|只有在|只有|除非|\bif\b|\bwhen\b|\bunless\b|\bin\s+case\b)/i;
// 礼貌性假设：`如果方便/如果可以/需要的话` 只是客套，不构成执行条件，否则正常请求会被误判为条件未满足。
// 礼貌性假设（①）：只有**明确的客套搭配**才算，不能只凭「如果 + 你」——
// 否则「如果你已经确认，查看状态报告」这类真实条件会被误判成客套（审查发现，fail-open）。
// 允许中间出现「你/您」（`如果你愿意`），但后面的词必须是客套语，不能是「已经/确认/发现」等实义动词。
const HEDGE_RE = /(?:如果|假如|若)\s*(?:你|您)?\s*(?:方便|可以的话|可以帮|可以(?:[，,。！!？?\s]|$)|可能的话|需要的话|愿意|没问题|不麻烦|有空|行的话)/;
const CONDITION_MET_RE = /(?:已经?|已)(?:失败|通过|满足|确认|就绪|触发|发生|完成)|(?:确实|真的)(?:失败|通过|满足)/;
const EXPLICIT_HIGH_RISK = Object.freeze({
  multi_agent: [
    /(?:用|使用|调用|启用|开(?:启|始)?|启动|派|派发|创建|组建|安排|让|请|fork|spawn|use|create|run|start|invoke)[^\n，,。；;]{0,16}(?:多\s*agent|多智能体|多个\s*(?:子\s*)?agent|多个\s*子代理|子\s*agent|子代理|agent\s*团队|团队协作|多个专家|agent_teams|team_task_|multi[-\s]?agent|sub[-\s]?agent|parallel\s+agents?|(?:several|multiple|many|\d+)\s+(?:sub-?)?agents?)/i,
  ],
  shell: [
    /(?:运行|执行|调用|启动|在终端|终端|用\s*(?:shell|bash|pwsh|powershell)|shell|bash|pwsh|powershell)[^\n，,。；;]{0,16}(?:命令|命令行|终端|shell|bash|pwsh|powershell|脚本|进程|服务|端口)/i,
    /(?:运行|执行)[^\n，,。；;]{0,16}(?:脚本|命令)/i,
  ],
  automation: [
    /(?:创建|配置|设置|开启|启动|建立|做|加|安排|启用|管理|用|使用|执行|运行)[^\n，,。；;]{0,16}(?:定时任务|自动化|工作流|编排|流水线|schedule|workflow)/i,
    /(?:定时任务|自动化|工作流|编排|流水线|schedule|workflow)[^\n，,。；;]{0,10}(?:创建|配置|设置|执行|运行|开启|启用)/i,
  ],
});

/** 判断高风险标签是否被显式请求（显式请求可绕过连续信号阈值）。 */
export function isExplicitHighRiskRequest(tag, text) {
  const patterns = EXPLICIT_HIGH_RISK[tag];
  if (!patterns || typeof text !== 'string' || !text) return false;
  return patterns.some((re) => re.test(text));
}

/**
 * 校验意图规则 schema：priority / owner / 正反例，并验证样例可执行。
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateIntentRules(rules = INTENT_RULES) {
  const errors = [];
  if (!Array.isArray(rules) || rules.length === 0) {
    return { ok: false, errors: ['意图规则必须是非空数组'] };
  }
  rules.forEach((rule, index) => {
    const label = rule && typeof rule.tag === 'string' ? `规则 ${rule.tag}` : `规则[${index}]`;
    if (!rule || typeof rule !== 'object') {
      errors.push(`${label} 必须是对象`);
      return;
    }
    if (typeof rule.tag !== 'string' || !INTENT_TAGS.includes(rule.tag)) {
      errors.push(`${label}.tag 必须是已知能力标签`);
    }
    if (!(rule.re instanceof RegExp)) errors.push(`${label}.re 必须是 RegExp`);
    if (!Number.isFinite(rule.priority)) errors.push(`${label}.priority 必须是数字`);
    if (typeof rule.owner !== 'string' || !rule.owner) errors.push(`${label}.owner 必须是非空字符串`);
    const examples = rule.examples;
    if (!examples || !Array.isArray(examples.positive) || examples.positive.length === 0) {
      errors.push(`${label}.examples.positive 至少需要 1 个正例`);
    }
    if (!examples || !Array.isArray(examples.negative) || examples.negative.length === 0) {
      errors.push(`${label}.examples.negative 至少需要 1 个反例`);
    }
    if (rule.re instanceof RegExp && examples) {
      for (const positive of Array.isArray(examples.positive) ? examples.positive : []) {
        if (typeof positive === 'string' && !rule.re.test(positive)) {
          errors.push(`${label} 正例未命中：${positive}`);
        }
      }
      for (const negative of Array.isArray(examples.negative) ? examples.negative : []) {
        if (typeof negative === 'string' && rule.re.test(negative)) {
          errors.push(`${label} 反例被误命中：${negative}`);
        }
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

/** 创建规则健康度统计对象。 */
export function createRuleStats() {
  return { turns: 0, hits: {}, engines: {}, fallback: 0, userOverride: 0, lastHit: {} };
}

/** 记录一次路由统计（命中规则、兜底、用户逃生口覆盖）。 */
export function recordRuleStats(stats, options = {}) {
  const target = stats && typeof stats === 'object' ? stats : createRuleStats();
  const { engine = 'rule', matched = [], userOverride = false } = options;
  target.turns += 1;
  target.engines[engine] = (target.engines[engine] ?? 0) + 1;
  if (engine === 'llm' || engine === 'fail-closed') target.fallback += 1;
  if (userOverride) target.userOverride += 1;
  if (engine === 'rule') {
    for (const tag of Array.isArray(matched) ? matched : []) {
      target.hits[tag] = (target.hits[tag] ?? 0) + 1;
      target.lastHit[tag] = target.turns;
    }
  }
  return target;
}

/**
 * 汇总规则健康度并产生告警：兜底比例过高、规则长期未命中。
 * @param {object} stats
 * @param {{minTurns?:number, fallbackWarnRatio?:number, staleTurns?:number, tags?:string[]}} [options]
 */
export function summarizeRuleHealth(stats, options = {}) {
  const { minTurns = 5, fallbackWarnRatio = 0.5, staleTurns = 50, tags } = options;
  const target = stats && typeof stats === 'object' ? stats : createRuleStats();
  const turns = target.turns ?? 0;
  const warnings = [];
  if (turns >= minTurns && turns > 0 && (target.fallback ?? 0) / turns >= fallbackWarnRatio) {
    warnings.push(`规则兜底比例过高（${target.fallback}/${turns}）`);
  }
  const watched = Array.isArray(tags) ? tags : INTENT_RULES.map((rule) => rule.tag);
  for (const tag of watched) {
    const last = target.lastHit?.[tag];
    if (typeof last === 'number') {
      if (turns - last >= staleTurns) warnings.push(`规则 ${tag} 已连续 ${turns - last} 轮未命中`);
    } else if (turns >= staleTurns) {
      warnings.push(`规则 ${tag} 已连续 ${turns} 轮未命中`);
    }
  }
  return {
    turns,
    hits: { ...(target.hits ?? {}) },
    engines: { ...(target.engines ?? {}) },
    fallback: target.fallback ?? 0,
    userOverride: target.userOverride ?? 0,
    warnings,
  };
}

/**
 * 去掉 Harness 附加的 system-reminder、工具结果与引用/粘贴数据块（⑤）。
 * 这些数据不执行指令，不能参与意图关键词命中或逃生口检测。
 *
 * 2026-12-18 补：代码围栏与 `<blockquote>` 此前未剥离，粘贴一段含「强制启用 agent_teams」
 * 的代码/引用就会**触发逃生口**（实测 escape=true），属真实的提示注入面。
 *
 * **不剥离行内代码**（`` `npm test` ``）：用户常用行内代码表达要执行的命令，
 * 剥离会让「运行 `npm test`」丢失 shell/coding 意图，属于过度防御。
 */
function stripSystemReminders(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<system[-_]reminder>[\s\S]*?<\/system[-_]reminder>/gi, '')
    // 围栏代码块：``` 或 ~~~ 开头/结尾，内容视为数据
    .replace(/(?:^|\n)[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:\n[ \t]*(?:```|~~~)[ \t]*(?=\n|$)|$)/g, '\n')
    .replace(/<(tool[_-]?result|tool[_-]?output|quote|quoted|blockquote|data|attachment|pasted[_-]?(?:content|text)?)>[\s\S]*?<\/\1>/gi, '')
    .split('\n')
    .filter((line) => !/^\s*>\s?/.test(line))
    .join('\n');
}

/**
 * 意图解析的文本长度上限（性能护栏）。
 *
 * 为什么需要：意图解析对每个规则命中都要做一次边界查询 + 正则判定，
 * 命中次数随文本长度线性增长。实测 10 万字符（重复"修复 bug"）需 7.4 秒——
 * 用户粘贴长文档/日志即可触发，会拖住 agent/pre-step 钩子（审查发现的 DoS 面）。
 *
 * 为什么取 8000：正常用户指令极少超过 8000 字符；超过时**保留首尾**各 4000 字符，
 * 因为请求通常在开头（"帮我...")或结尾（"请修复..."），中间多是粘贴的正文。
 * 截断只影响关键词召回，不会导致扩权（拿不到标签就 fail-closed）。
 */
const MAX_INTENT_TEXT_LENGTH = 8000;

/**
 * 超长文本截断：保留首尾各一半。
 *
 * **关键**：中间必须用强句末标点（`。`）连接，不能用 `\n` 或空串——
 * 否则「如果测试失败」在开头、「运行 shell 命令」在结尾时，两段会被拼成同一句，
 * 条件判定失效 → shell 被无条件授予（fail-open，审查实测确认）。
 * 用 `。` 分隔后，首尾两段各自独立，开头的条件不会错误地"满足"结尾的动作。
 */
function clampIntentText(text) {
  if (typeof text !== 'string' || text.length <= MAX_INTENT_TEXT_LENGTH) return text;
  const half = Math.floor(MAX_INTENT_TEXT_LENGTH / 2);
  return `${text.slice(0, half)}。${text.slice(-half)}`;
}

/** 判断消息是否是真正的用户输入（排除插件注入与通知）。 */
export function isUserMessage(message) {
  if (message == null) return false;
  if (typeof message === 'string') return message.trim().length > 0;
  if (typeof message !== 'object') return false;
  if (typeof message.role === 'string' && message.role !== 'user') return false;
  if (message.source && typeof message.source === 'object') {
    if (message.source.kind === 'tools-access') return false;
    if (message.source.kind === 'plugin') return false;
    if (message.source.form === 'notice') return false;
  }
  return messageText(message).trim().length > 0;
}

/** 从单条消息中提取用户文本（忽略非用户与插件通知）。 */
export function messageText(message) {
  if (message == null) return '';
  if (typeof message === 'string') return stripSystemReminders(message);
  if (typeof message !== 'object') return '';
  if (typeof message.role === 'string' && message.role !== 'user') return '';
  if (message.source && typeof message.source === 'object') {
    if (message.source.kind === 'tools-access') return '';
    if (message.source.kind === 'plugin') return '';
    if (message.source.form === 'notice') return '';
  }
  const content = message.content;
  if (typeof content === 'string') return stripSystemReminders(content);
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') parts.push(block);
      else if (block && typeof block.text === 'string' && (block.type === 'text' || block.type === 'input_text' || block.type == null)) {
        parts.push(block.text);
      }
    }
    return stripSystemReminders(parts.join('\n'));
  }
  if (typeof message.text === 'string') return stripSystemReminders(message.text);
  return '';
}

/** 把 messages（数组或字符串）提取为纯用户文本。 */
export function messagesText(messages) {
  if (typeof messages === 'string') return stripSystemReminders(messages);
  if (!Array.isArray(messages)) {
    if (messages && typeof messages === 'object') return messageText(messages);
    return '';
  }
  return messages.map(messageText).filter((t) => t.trim().length > 0).join('\n');
}

/** 规范化标签：去重、去矛盾、稳定排序；带版本时按迁移映射并拒绝未知版本。 */
export function normalizeTags(input, version) {
  let migrate = null;
  if (version !== undefined) {
    if (!normalizeIntentVersion(version)) return [];
    migrate = INTENT_VERSION_MAP[version].aliases;
  }
  const set = new Set();
  for (const tag of Array.isArray(input) ? input : []) {
    if (typeof tag !== 'string') continue;
    const mapped = migrate && Object.prototype.hasOwnProperty.call(migrate, tag) ? migrate[tag] : tag;
    if (INTENT_TAGS.includes(mapped)) set.add(mapped);
  }
  const hasSpecific = SPECIFIC_TAGS.some((t) => set.has(t));
  if (hasSpecific) {
    set.delete('simple_qa');
    set.delete('general_task');
  } else if (set.has('simple_qa') && set.has('general_task')) {
    set.delete('general_task');
  }
  return [...set].sort((a, b) => INTENT_TAGS.indexOf(a) - INTENT_TAGS.indexOf(b));
}

/** 判断是否为依赖上文的简短跟进消息（“继续”“按文档执行”等）。 */
export function isFollowUp(messages) {
  const text = messagesText(messages).trim();
  if (!text || text.length > 40) return false;
  return /^(?:继续|接着|继续执行|按.*执行|开始吧?|好的?|可以|执行吧?|go\s+on|continue|proceed|ok(?:ay)?)[。.!！\s]*$/i.test(text)
    || /^(?:继续|接着|go\s+on|continue|proceed)[，,。.!\s]/i.test(text);
}

/**
 * 跨轮指代识别（⑥）：仅识别短句中的“那个/刚才/上面/之前”等指代。
 * 有指代时只继承上一轮保守标签，不按本轮模糊指代新增能力。
 */
export function isReferentialFollowUp(messages) {
  const text = messagesText(messages).trim();
  if (!text || text.length > 30) return false;
  // 除「那个/刚才/上面」外，还识别「你来操作这2步」「这步交给你」这类承接上文的短指令；
  // 只用于继承已授予的上一轮标签，不解析具体对象，也不会凭空新增能力。
  return /(?:那个|刚才|上面(?:的)?|之前(?:的)?|前述|上述|(?:这|那)(?:[0-9一二两三四五六七八九十]+)?(?:步|项|件事|几个)|(?:这|那)些(?:步骤|事项)|你来(?:操作|做|执行|完成|处理|继续)|交给你|接下来你)/.test(text);
}

/** 需要继承上一轮标签的语境跟进（明确继续 + 指代）。 */
export function isContextFollowUp(messages) {
  return isFollowUp(messages) || isReferentialFollowUp(messages);
}

/**
 * 同步规则解析意图。
 * @returns {string[]} 能力标签数组
 */
export function parseIntent(messages) {
  return parseIntentDetailed(messages).tags;
}

function allMatches(re, text) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  let globalRe;
  try {
    globalRe = new RegExp(re.source, flags.replace(/y/g, ''));
  } catch {
    return [];
  }
  const out = [];
  let match;
  while ((match = globalRe.exec(text)) !== null) {
    out.push({ index: match.index, length: match[0].length });
    if (match[0].length === 0) globalRe.lastIndex += 1;
  }
  return out;
}

/**
 * 边界表（性能修复）：预计算所有分隔符位置，查询时用二分查找代替线性扫描。
 *
 * 为什么需要：原实现对**每次规则命中**都调用 `clauseBounds` + `sentenceBounds`，
 * 两者都是 O(n) 线性扫描；当文本含大量关键词命中时退化为 O(n²)。
 * 实测 5600 字符需 948ms、8000 字符 1098ms，10 万字符会卡死数分钟——
 * 用户粘贴长文本即可触发，属真实 DoS 面（审查发现）。
 *
 * 现在：一次性扫描构建"每个分句/句子的起止索引"，查询 O(log n)。
 */
function buildBoundaries(text) {
  const clauseSep = '\n。；;，,！!？?';
  const sentenceSep = '\n。！!？?';
  const clauseStarts = [0];
  const sentenceStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (clauseSep.includes(ch)) clauseStarts.push(i + 1);
    if (sentenceSep.includes(ch)) sentenceStarts.push(i + 1);
  }
  return { text, clauseStarts, sentenceStarts };
}

/** 二分查找：返回 <= index 的最后一个起点的下标。 */
function lastStartAtOrBefore(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= index) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return ans;
}

/** 二分查找：返回 > index 的第一个起点的下标（作为上一段的结束）。 */
function firstStartAfter(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = starts.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] > index) { ans = mid; hi = mid - 1; } else { lo = mid + 1; }
  }
  return ans;
}

/** 用边界表取分句范围（等价于原 clauseBounds，但 O(log n)）。 */
function clauseRangeAt(bounds, index) {
  const { text, clauseStarts } = bounds;
  const start = clauseStarts[lastStartAtOrBefore(clauseStarts, index)];
  const nextIdx = firstStartAfter(clauseStarts, index);
  const end = nextIdx < clauseStarts.length ? clauseStarts[nextIdx] - 1 : text.length;
  return { start, end };
}

/** 用边界表取句子范围（等价于原 sentenceBounds，但 O(log n)）。 */
function sentenceRangeAt(bounds, index) {
  const { text, sentenceStarts } = bounds;
  const start = sentenceStarts[lastStartAtOrBefore(sentenceStarts, index)];
  const nextIdx = firstStartAfter(sentenceStarts, index);
  const end = nextIdx < sentenceStarts.length ? sentenceStarts[nextIdx] - 1 : text.length;
  return { start, end };
}

function clauseBounds(text, index, length) {
  const separators = '\n。；;，,！!？?';
  let start = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (separators.includes(text[i])) {
      start = i + 1;
      break;
    }
  }
  let end = text.length;
  for (let i = index + length; i < text.length; i += 1) {
    if (separators.includes(text[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

/**
 * 句界（①）：只按**强句末标点**切分，不按逗号/分号。
 *
 * 为什么不能用 `；`/`;` 作句界：中文分号常连接同一假设的两个分句
 * （`如果测试失败；运行 shell 命令`），若按分号切句，「如果」会落在上一句，
 * 条件判定失效 → `shell` 被无条件授予（fail-open，实测确认过）。
 *
 * 逗号/分号仍用于 `clauseBounds`（分句级判定），两者职责不同。
 */
function sentenceBounds(text, index) {
  const separators = '\n。！!？?';
  let start = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (separators.includes(text[i])) {
      start = i + 1;
      break;
    }
  }
  let end = text.length;
  for (let i = index; i < text.length; i += 1) {
    if (separators.includes(text[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

/**
 * 否定判定（①）：否定词必须出现在关键词**之前**，且关键词本身并入窗口，
 * 让 `别(?!人|的|…)` 这类前瞻能真正看到紧随其后的字。
 */
function hasNegation(prefix, keywordText) {
  const window = prefix.slice(-16) + keywordText;
  const m = NEGATION_RE.exec(window);
  if (!m) return false;
  // 只接受落在关键词之前的否定词，避免关键词内部片段被误当成否定。
  return m.index < Math.min(prefix.length, 16);
}

function matchModifiers(text, index, length, bounds = null) {
  const b = bounds ?? buildBoundaries(text);
  const { start, end } = clauseRangeAt(b, index);
  const prefix = text.slice(start, index);
  const clause = text.slice(start, end);
  const negated = hasNegation(prefix, text.slice(index, index + 8));
  // ① 条件判定分两层：
  //   1) 同一分句内的条件词（如果/只有/当…时/if）——只看本分句；
  //   2) 整句范围的假设词——`如果 A，就 B` 的条件写在上一分句，B 仍受该假设约束。
  //      若只看分句，`如果文档已经完成，运行 shell 命令` 会把 shell 当作无条件请求放行。
  //   礼貌性假设（如果方便/如果可以…）不构成条件，否则「如果方便的话，帮我修复 bug」会被误拒。
  const { start: sStart, end: sEnd } = sentenceRangeAt(b, index);
  const sentence = text.slice(sStart, sEnd);
  // 礼貌假设判定必须在**条件词所在的那个分句**内做，不能看整句——
  // 否则「如果方便的话请看一下；如果已经确认，查看子 agent 状态」里，
  // 「如果方便」会把后半句的真实条件一起取消（审查发现，属 fail-open）。
  const hypothetical = sentenceHasRealHypothetical(b, sStart, sEnd, sentence);
  // 客套分句（含条件词但是礼貌假设）不产生条件：
  // 「如果方便的话帮我修复这个 bug」里，coding 应正常命中且不被条件排除。
  const clauseIsHedge = CONDITIONAL_RE.test(clause) && HEDGE_RE.test(clause);
  const conditional = (CONDITIONAL_RE.test(clause) && !clauseIsHedge) || hypothetical;
  // `satisfied` 的语义：只有在「**没有**真实假设」时才允许用「已…」判定条件满足。
  // 注意这里必须用 hypothetical（真实假设），不能用 conditional——
  // 否则「如果测试已经通过就运行 shell」会因为 clause 含条件词但非客套，
  // 而 hypothetical 为 false 时被误判成「条件已满足」（审查发现）。
  const satisfied = conditional ? (!hypothetical && !CONDITIONAL_RE.test(clause) && CONDITION_MET_RE.test(clause)) : null;
  return { negated, conditional, satisfied };
}

/**
 * 句子内是否存在**真实假设条件**（① 修正）。
 *
 * 逐分句检查：只有「条件词 + 不是礼貌假设」的分句才算真实条件。
 * 这样「如果方便…；如果已经确认…」里，前半句是客套（不算条件），
 * 后半句是真实条件（算），两者互不干扰。
 *
 * 同时处理「无逗号」场景：「如果方便的话帮我修复这个 bug」整句是一个分句，
 * 该分句既含条件词又含 HEDGE → 判为客套，不产生条件。
 */
function sentenceHasRealHypothetical(bounds, sStart, sEnd, sentence) {
  if (!CONDITIONAL_RE.test(sentence)) return false;
  // 按分句切分整句，逐个检查
  const clauseSeps = '\n。；;，,！!？?';
  let cursor = sStart;
  const parts = [];
  for (let i = sStart; i <= sEnd && i < bounds.text.length; i += 1) {
    if (i === sEnd || clauseSeps.includes(bounds.text[i])) {
      parts.push(bounds.text.slice(cursor, i));
      cursor = i + 1;
    }
  }
  for (const part of parts) {
    if (!CONDITIONAL_RE.test(part)) continue;
    // 该分句含条件词：只有不是客套时才算真实条件
    if (!HEDGE_RE.test(part)) return true;
  }
  return false;
}

/**
 * 与 parseIntent 相同，额外返回结构化解析结果（version/details/negated/conditions/confidence 等）。
 * `tags` 已排除被否定与条件未满足的标签；`matched` 仍保留全部规则命中，便于审计。
 */
export function parseIntentDetailed(messages, options = {}) {
  const versionInput = options.version ?? INTENT_VERSION;
  const normalizedVersion = normalizeIntentVersion(versionInput);
  if (!normalizedVersion) {
    return {
      version: typeof versionInput === 'string' ? versionInput : null,
      tags: [],
      matched: [],
      details: [],
      negated: [],
      conditions: [],
      confidence: 'low',
      engine: 'fail-closed',
      failed: true,
      fallback: false,
    };
  }
  const text = clampIntentText(messagesText(messages));
  const details = [];
  const matched = [];
  const negatedTags = new Set();
  // 内置规则与个人规则共用边界表，避免每次命中都重算。
  const bounds = text.trim() ? buildBoundaries(text) : null;
  if (bounds) {
    for (const rule of RULES) {
      const occurrences = allMatches(rule.re, text);
      if (occurrences.length === 0) continue;
      matched.push(rule.tag);
      let anyNegated = false;
      let anyConditional = false;
      let anySatisfiedOrUnconditional = false;
      for (const occurrence of occurrences) {
        const modifiers = matchModifiers(text, occurrence.index, occurrence.length, bounds);
        if (modifiers.negated) anyNegated = true;
        if (modifiers.conditional) anyConditional = true;
        if (!modifiers.conditional || modifiers.satisfied === true) anySatisfiedOrUnconditional = true;
      }
      // 冲突取更严格档（②）：同一标签既被否定又有无条件的正命中时，仍按"被否定"处理，
      // 不做"正命中覆盖否定"的放宽。
      if (anyNegated) negatedTags.add(rule.tag);
      details.push({
        tag: rule.tag,
        priority: rule.priority,
        confidence: 'high',
        source: 'rule',
        ruleId: rule.tag,
        version: normalizedVersion,
        negated: anyNegated,
        conditional: anyConditional,
        satisfied: anyConditional ? anySatisfiedOrUnconditional : null,
      });
    }
  }
  // 只对无内置命中的输入补充标签；不让自定义规则覆盖否定、条件或具体任务。
  if (!matched.length && bounds && Array.isArray(options.personalRules) && options.personalRules.length) {
    const hits = new Set();
    let blocked = false;
    for (const rule of options.personalRules.slice(0, 32)) {
      if (!validPersonalRule(rule)) continue;
      const { phrase, tag } = rule;
      // 短语白名单不包含正则元字符；英文词需匹配完整单词。
      const start = /^\w/.test(phrase) ? '(?<![a-z0-9_])' : '';
      const end = /\w$/.test(phrase) ? '(?![a-z0-9_])' : '';
      const occurrences = allMatches(new RegExp(start + phrase + end, 'i'), text);
      for (const { index, length } of occurrences) {
        const modifiers = matchModifiers(text, index, length, bounds);
        if (modifiers.negated || (modifiers.conditional && !modifiers.satisfied)) {
          blocked = true;
          break;
        }
        hits.add(tag);
      }
      if (blocked || hits.size > 1) break;
    }
    if (!blocked && hits.size === 1) {
      const [tag] = hits;
      matched.push(tag);
      details.push({ tag, priority: 0, confidence: 'medium', source: 'personal', ruleId: 'personal',
        version: normalizedVersion, negated: false, conditional: false, satisfied: null });
    }
  }
  const excluded = new Set(negatedTags);
  const conditions = [];
  for (const detail of details) {
    if (detail.negated) continue;
    if (detail.conditional && detail.satisfied !== true) {
      excluded.add(detail.tag);
      conditions.push({ tag: detail.tag, condition: 'conditional', satisfied: null });
    }
  }
  let positive = details.filter((detail) => !excluded.has(detail.tag)).map((detail) => detail.tag);
  let fallback = false;
  if (!SPECIFIC_TAGS.some((tag) => positive.includes(tag))) {
    const compact = text.replace(/\s+/g, ' ').trim();
    const fallbackTag = !compact || compact.length <= 120 ? 'simple_qa' : 'general_task';
    fallback = true;
    details.push({
      tag: fallbackTag,
      priority: 0,
      confidence: fallbackTag === 'general_task' ? 'low' : 'high',
      source: 'fallback',
      ruleId: 'fallback',
      version: normalizedVersion,
      negated: false,
      conditional: false,
      satisfied: null,
    });
    positive = [...positive, fallbackTag];
  }
  const confidence = details.some((detail) => detail.confidence === 'low')
    ? 'low'
    : details.some((detail) => detail.confidence === 'medium')
      ? 'medium'
      : 'high';
  return {
    version: normalizedVersion,
    tags: normalizeTags(positive, versionInput),
    matched,
    details,
    negated: INTENT_TAGS.filter((tag) => negatedTags.has(tag)),
    conditions,
    confidence,
    engine: 'rule',
    failed: false,
    fallback,
  };
}

/** 可请求能力升级的标签：排除低置信度、被否定与条件未满足的标签。 */
export function upgradeEligibleTags(parsed) {
  if (!parsed || !Array.isArray(parsed.tags) || parsed.failed) return [];
  const low = new Set((parsed.details ?? []).filter((detail) => detail && detail.confidence === 'low').map((detail) => detail.tag));
  const negated = new Set(Array.isArray(parsed.negated) ? parsed.negated : []);
  const conditions = new Set((parsed.conditions ?? []).filter((condition) => condition && condition.satisfied !== true).map((condition) => condition.tag));
  return normalizeTags(parsed.tags.filter((tag) => !low.has(tag) && !negated.has(tag) && !conditions.has(tag)));
}

/** 本轮生效标签：无可用标签时 fail-closed 回退到入口默认（不扩权）。 */
export function effectiveIntentTags(parsed, fallback = ['simple_qa']) {
  if (!parsed || parsed.failed) return null;
  const eligible = upgradeEligibleTags(parsed);
  if (eligible.length > 0) return eligible;
  return normalizeTags(fallback);
}

/**
 * 连续信号累积（⑨，纯函数）。
 * - 显式高风险请求立即放行并清空该标签计数；
 * - 非显式高风险请求每轮累计一次，达到 threshold 才放行；
 * - 未请求的标签清空计数（信号中断不保留）；
 * - 已授予能力（alreadyGranted）不受影响，保持单向升级。
 */
export function applyUpgradeSignals(tags, text, options = {}) {
  const thresholdRaw = Number(options.threshold);
  const threshold = Number.isInteger(thresholdRaw) && thresholdRaw >= 1
    ? thresholdRaw
    : DEFAULT_UPGRADE_SIGNAL_THRESHOLD;
  const tracked = (Array.isArray(options.tags) ? options.tags : HIGH_RISK_TAGS).filter((tag) => HIGH_RISK_TAGS.includes(tag));
  const alreadyGranted = new Set(Array.isArray(options.alreadyGranted) ? options.alreadyGranted : []);
  const streak = { ...(options.streak && typeof options.streak === 'object' ? options.streak : {}) };
  const requested = normalizeTags(Array.isArray(tags) ? tags : []);
  for (const tag of Object.keys(streak)) {
    if (!requested.includes(tag)) delete streak[tag];
  }
  const kept = [];
  const pending = {};
  const count = options.count !== false;
  for (const tag of requested) {
    if (!tracked.includes(tag) || alreadyGranted.has(tag) || threshold <= 1) {
      kept.push(tag);
      continue;
    }
    if (isExplicitHighRiskRequest(tag, text)) {
      delete streak[tag];
      kept.push(tag);
      continue;
    }
    const next = (Number(streak[tag]) || 0) + (count ? 1 : 0);
    if (next >= threshold) {
      delete streak[tag];
      kept.push(tag);
    } else {
      streak[tag] = next;
      pending[tag] = next;
    }
  }
  return { tags: normalizeTags(kept), streak, pending };
}

/** 解析 LLM 返回的标签数组（容忍代码块与对象包裹；未知版本 fail-closed）。 */
export function parseLlmTags(text, options = {}) {
  if (typeof text !== 'string' || !text.trim()) return [];
  let cleaned = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const arrStart = cleaned.indexOf('[');
  const objStart = cleaned.indexOf('{');
  if (arrStart >= 0 && (objStart < 0 || arrStart < objStart)) {
    const end = cleaned.lastIndexOf(']');
    if (end > arrStart) cleaned = cleaned.slice(arrStart, end + 1);
  } else if (objStart >= 0) {
    const end = cleaned.lastIndexOf('}');
    if (end > objStart) cleaned = cleaned.slice(objStart, end + 1);
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return [];
  }
  const raw = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.tags) ? parsed.tags : [];
  const declaredVersion = parsed && !Array.isArray(parsed) && parsed.version != null ? parsed.version : options.version;
  if (declaredVersion != null && !normalizeIntentVersion(declaredVersion)) return [];
  return normalizeTags(raw.filter((t) => typeof t === 'string'), declaredVersion ?? undefined);
}

/**
 * LLM 兜底分类。
 * 只在规则结果过于模糊时由接线层调用；调用次数与 token 由调用方计入预算。
 * @returns {Promise<{tags: string[], usageTokens: number, usage: object|null, error: string|null}>}
 */
export async function classifyIntentWithLlm(messages, options = {}) {
  const {
    llm,
    provider,
    model,
    maxTokens = 200,
    timeoutMs = 15000,
    signal,
    sessionId,
    userText,
  } = options;
  const empty = { tags: [], confidence: 'medium', usageTokens: 0, usage: null, error: null };
  const text = (typeof userText === 'string' ? userText : messagesText(messages)).trim();
  if (!text) return { ...empty, error: 'empty user text' };
  if (!llm || typeof llm.stream !== 'function') return { ...empty, error: 'llm service unavailable' };
  if (!provider || !model) return { ...empty, error: 'missing provider/model' };

  const countUsageTokens = (usage, systemText, userText, outputText = '') => {
    if (usage) {
      const input = Number(usage.inputTokens ?? 0);
      const outputTokens = Number(usage.outputTokens ?? 0);
      const total = Number(usage.totalTokens);
      if (Number.isFinite(total) && total > 0) return total;
      const sum = (Number.isFinite(input) ? input : 0) + (Number.isFinite(outputTokens) ? outputTokens : 0);
      if (sum > 0) return sum;
    }
    return Math.ceil((systemText.length + userText.length + outputText.length) / 4);
  };

  const labels = INTENT_TAGS.map((tag) => `${tag}=${TAG_DESCRIPTIONS[tag]}`).join('；');
  const system = `你是工具访问策略的意图分类器。根据用户消息从下列能力标签中选出最匹配的标签（可多选，只输出 JSON 数组，不要解释）：${labels}`;
  const requestMessages = [{
    role: 'user',
    content: [{ type: 'text', text: text.slice(0, 4000) }],
  }];

  let combinedSignal = signal;
  try {
    if (timeoutMs > 0) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      combinedSignal = signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
    }
  } catch {
    combinedSignal = signal;
  }
  if (combinedSignal && combinedSignal.aborted) {
    return { ...empty, error: 'aborted' };
  }

  let output = '';
  let fallbackOutput = '';
  let usage = null;
  try {
    const stream = llm.stream({
      provider,
      model,
      messages: requestMessages,
      system,
      maxTokens,
      temperature: 0,
      ...(combinedSignal ? { signal: combinedSignal } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        output += chunk.text;
      } else if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        fallbackOutput += chunk.block.text;
      }
      if (chunk.type === 'usage' && chunk.usage && typeof chunk.usage === 'object') {
        usage = chunk.usage;
      }
    }
  } catch (error) {
    const partial = output || fallbackOutput;
    return {
      ...empty,
      usageTokens: countUsageTokens(usage, system, text, partial),
      usage,
      error: error && error.message ? error.message : String(error),
    };
  }

  const rawText = output || fallbackOutput;
  const usageTokens = countUsageTokens(usage, system, text, rawText);
  return { tags: parseLlmTags(rawText, { version: INTENT_VERSION }), confidence: 'medium', usageTokens, usage, error: null };
}

/** 开发文档约定的兜底入口：返回能力标签数组。 */
export async function parseIntentLlm(messages, options = {}) {
  const result = await classifyIntentWithLlm(messages, options);
  return result.tags;
}
