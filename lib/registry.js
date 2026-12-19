/**
 * 工具注册表 / 元数据覆盖表。
 * ToolDefinition 本身没有成本、风险等字段，这里为已知工具登记默认元数据，
 * 并允许配置覆盖。零外部依赖，便于单测。
 */

const CORE_META = Object.freeze({
  cost: 'low',
  risk: 'low',
  requiresIntent: [],
  requiresApproval: false,
  plugin: 'unknown',
  group: 'other',
  estimatedTokens: 500,
  baseAllow: false,
  proposalExempt: false,
  source: 'unknown',
  baseline: false,
});

/** 来源只描述工具“从哪来”；baseline 才决定是否无需匹配意图即可调用。 */
export const TOOL_SOURCES = Object.freeze({
  builtin: { label: 'DSH 内置', description: '随 DSH 一起提供的模型工具' },
  context: { label: '上下文压缩', description: 'Billion Context 的上下文压缩与检索工具' },
  memory: { label: '上下文记忆', description: 'Engram 的跨会话记忆工具' },
  extension: { label: '第三方插件', description: '额外安装的扩展插件' },
  unknown: { label: '尚未登记', description: '没有可确认的来源元数据' },
});

const SOURCE_KEYS = new Set(Object.keys(TOOL_SOURCES));
const ENGRAM_PLUGIN = '@kenz1117/dsh-engram';
const CONTEXT_PLUGIN = 'billion-context';
const MODSEARCH_PLUGIN = '@liustack/modsearch';
// 只信任已知的 DSH 内置插件 ID。不能按 "dsh-tool-*" 前缀判定：
// registryOverrides 或自动发现的插件也能自称这个前缀，不能让第三方借此拿到默认放行。
const BUILTIN_PLUGINS = new Set([
  'dsh-tool-fs',
  'dsh-tool-fs-search',
  'dsh-tool-str-replace-editor',
  'dsh-tool-pwsh',
  'dsh-tool-bash',
  'dsh-tool-terminal',
  'dsh-tool-web',
  'dsh-tool-ask-user',
  'dsh-tool-present',
  'dsh-tool-skill',
  'dsh-tool-document',
  'dsh-tool-goal',
  'dsh-tool-todo',
  'dsh-tool-jobs',
  'dsh-tool-schedule',
  'dsh-tool-session-control',
  'dsh-tool-session-query',
  'dsh-tool-subagent',
  'dsh-tool-subagent-control',
  'dsh-tool-agent-team',
  'dsh-tool-workflow',
  'dsh-tool-registry-ptc',
  'dsh-tool-workspace-dependencies',
  'dsh-tool-exec-host',
  'dsh-tool-cordis',
  'dsh-tool-ralph',
  'include:plugin-manager',
]);

export function inferToolSource(plugin) {
  if (typeof plugin !== 'string' || !plugin || plugin === 'unknown') return 'unknown';
  if (BUILTIN_PLUGINS.has(plugin)) return 'builtin';
  if (plugin === ENGRAM_PLUGIN) return 'memory';
  if (plugin === CONTEXT_PLUGIN) return 'context';
  return 'extension';
}

export function sourceInfo(source) {
  return TOOL_SOURCES[source] ?? TOOL_SOURCES.unknown;
}

export function isToolSource(source) {
  return typeof source === 'string' && SOURCE_KEYS.has(source);
}

function normMeta(input = {}) {
  const cost = ['low', 'medium', 'high'].includes(input.cost) ? input.cost : CORE_META.cost;
  const risk = ['low', 'medium', 'high'].includes(input.risk) ? input.risk : CORE_META.risk;
  const requiresIntent = Array.isArray(input.requiresIntent)
    ? input.requiresIntent.filter((t) => typeof t === 'string' && t.length > 0)
    : [];
  const estimatedTokens = Number.isFinite(input.estimatedTokens) && input.estimatedTokens >= 0
    ? Math.floor(input.estimatedTokens)
    : CORE_META.estimatedTokens;
  const plugin = typeof input.plugin === 'string' && input.plugin ? input.plugin : CORE_META.plugin;
  const inferredSource = inferToolSource(plugin);
  const source = isToolSource(input.source)
    ? input.source
    : inferredSource;
  const baseline = typeof input.baseline === 'boolean'
    ? input.baseline
    : ['builtin', 'context', 'memory'].includes(source);
  return {
    cost,
    risk,
    requiresIntent: [...new Set(requiresIntent)],
    requiresApproval: input.requiresApproval === true,
    plugin,
    source,
    baseline,
    group: typeof input.group === 'string' && input.group ? input.group : CORE_META.group,
    estimatedTokens,
    baseAllow: input.baseAllow === true,
    proposalExempt: input.proposalExempt === true,
  };
}

const AGENT_TEAMS_PLUGIN = '@nanmicoder/dsh-agent-teams';

// 这些是普通会话里高频使用的能力：不再要求先命中“memory / 上下文工具”意图。
// 是否可调用仍由会话可见集、预算与高风险审批决定。
export const ENGRAM_TOOL_NAMES = Object.freeze([
  'engram_assess',
  'engram_audit_forgotten',
  'engram_distill',
  'engram_episode_timeline',
  'engram_examine',
  'engram_export',
  'engram_facts',
  'engram_forget',
  'engram_import',
  'engram_ingest_history',
  'engram_language_guide',
  'engram_memory',
  'engram_neighbors',
  'engram_profile_edit',
  'engram_reflect',
  'engram_report',
  'engram_review',
  'engram_review_queue',
  'engram_save',
  'engram_search',
  'engram_stats',
  'engram_timeline',
  'engram_tour',
  'engram_update',
]);

const ENGRAM_ENTRIES = Object.fromEntries(
  ENGRAM_TOOL_NAMES.map((name) => [name, {
    plugin: ENGRAM_PLUGIN,
    group: 'memory',
    estimatedTokens: 500,
  }]),
);

const CONTEXT_TOOLS = Object.freeze({
  compress: { estimatedTokens: 500 },
  decompress: { estimatedTokens: 500 },
  search_context: { estimatedTokens: 600 },
  acp_status: { estimatedTokens: 300 },
  acp_cache: { estimatedTokens: 600 },
  acp_rule: { estimatedTokens: 300 },
  acp_read_original_image: { estimatedTokens: 1000 },
});

const CONTEXT_ENTRIES = Object.fromEntries(
  Object.entries(CONTEXT_TOOLS).map(([name, meta]) => [name, {
    plugin: CONTEXT_PLUGIN,
    group: 'context',
    estimatedTokens: meta.estimatedTokens,
  }]),
);

const DELEGATE_ENTRIES = Object.fromEntries(
  ['acp_delegate', 'acp_delegate_wait', 'acp_delegate_cancel'].map((name) => [name, {
    plugin: CONTEXT_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    baseline: false,
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 4000,
  }]),
);

/** 内置元数据：工具名 -> 部分元数据，创建注册表时与 CORE_META 合并。 */
export const DEFAULT_TOOLS = {
  // 基础读取类
  read: { plugin: 'dsh-tool-fs', group: 'read', estimatedTokens: 400, baseAllow: true },
  glob: { plugin: 'dsh-tool-fs-search', group: 'read', estimatedTokens: 300, baseAllow: true },
  grep: { plugin: 'dsh-tool-fs-search', group: 'read', estimatedTokens: 300, baseAllow: true },
  read_image: {
    plugin: 'dsh-tool-fs',
    group: 'image',
    requiresIntent: ['image', 'file_ops', 'coding'],
    estimatedTokens: 1000,
  },
  write: {
    plugin: 'dsh-tool-fs',
    group: 'write',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['coding', 'file_ops', 'general_task'],
    estimatedTokens: 800,
  },
  edit: {
    plugin: 'dsh-tool-fs',
    group: 'write',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['coding', 'file_ops', 'general_task'],
    estimatedTokens: 800,
  },
  apply_patch: {
    plugin: 'dsh-tool-fs',
    group: 'write',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['coding', 'file_ops', 'general_task'],
    estimatedTokens: 1200,
  },
  str_replace_editor: {
    plugin: 'dsh-tool-str-replace-editor',
    group: 'write',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['coding', 'file_ops', 'general_task'],
    estimatedTokens: 800,
  },
  // shell / 终端
  pwsh: {
    plugin: 'dsh-tool-pwsh',
    group: 'shell',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 1000,
  },
  bash: {
    plugin: 'dsh-tool-bash',
    group: 'shell',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 1000,
  },
  terminal_list: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 200,
  },
  terminal_open: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 400,
  },
  terminal_send: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 800,
  },
  terminal_read: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 600,
  },
  terminal_signal: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 200,
  },
  terminal_close: {
    plugin: 'dsh-tool-terminal',
    group: 'shell',
    requiresIntent: ['shell', 'coding', 'automation'],
    estimatedTokens: 200,
  },
  // 联网
  web_search: {
    plugin: 'dsh-tool-web',
    group: 'web',
    cost: 'medium',
    requiresIntent: ['web_search', 'research'],
    estimatedTokens: 2000,
  },
  web_fetch: {
    plugin: 'dsh-tool-web',
    group: 'web',
    cost: 'medium',
    requiresIntent: ['web_search', 'research'],
    estimatedTokens: 1500,
  },
  // 交互与呈现
  ask_user_question: {
    plugin: 'dsh-tool-ask-user',
    group: 'interaction',
    estimatedTokens: 200,
    baseAllow: true,
  },
  present: {
    plugin: 'dsh-tool-present',
    group: 'present',
    requiresIntent: ['present'],
    estimatedTokens: 400,
  },
  skill: {
    plugin: 'dsh-tool-skill',
    group: 'skill',
    requiresIntent: ['skill'],
    estimatedTokens: 500,
  },
  // 文档
  document_convert: {
    plugin: 'dsh-tool-document',
    group: 'document',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['document', 'present', 'research', 'file_ops', 'coding'],
    estimatedTokens: 2500,
  },
  document_render: {
    plugin: 'dsh-tool-document',
    group: 'document',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['document', 'present', 'research', 'file_ops', 'coding'],
    estimatedTokens: 2500,
  },
  document_recalculate: {
    plugin: 'dsh-tool-document',
    group: 'document',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['document', 'present', 'research', 'file_ops', 'coding'],
    estimatedTokens: 2500,
  },
  // 目标 / 任务
  create_goal: {
    plugin: 'dsh-tool-goal',
    group: 'goal',
    requiresIntent: ['goal', 'automation'],
    estimatedTokens: 400,
  },
  get_goal: {
    plugin: 'dsh-tool-goal',
    group: 'goal',
    requiresIntent: ['goal', 'automation'],
    estimatedTokens: 200,
  },
  update_goal: {
    plugin: 'dsh-tool-goal',
    group: 'goal',
    requiresIntent: ['goal', 'automation'],
    estimatedTokens: 400,
  },
  todo_write: {
    plugin: 'dsh-tool-todo',
    group: 'todo',
    requiresIntent: ['coding', 'file_ops', 'multi_agent', 'parallel', 'automation', 'plan', 'general_task'],
    estimatedTokens: 400,
  },
  // 后台任务
  job_list: {
    plugin: 'dsh-tool-jobs',
    group: 'jobs',
    requiresIntent: ['automation', 'coding', 'shell'],
    estimatedTokens: 300,
  },
  job_output: {
    plugin: 'dsh-tool-jobs',
    group: 'jobs',
    requiresIntent: ['automation', 'coding', 'shell'],
    estimatedTokens: 500,
  },
  job_kill: {
    plugin: 'dsh-tool-jobs',
    group: 'jobs',
    requiresIntent: ['automation', 'coding', 'shell'],
    estimatedTokens: 200,
  },
  // 定时
  schedule_create: {
    plugin: 'dsh-tool-schedule',
    group: 'schedule',
    cost: 'medium',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['automation'],
    estimatedTokens: 600,
  },
  schedule_edit: {
    plugin: 'dsh-tool-schedule',
    group: 'schedule',
    cost: 'medium',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['automation'],
    estimatedTokens: 600,
  },
  schedule_list: {
    plugin: 'dsh-tool-schedule',
    group: 'schedule',
    requiresIntent: ['automation'],
    estimatedTokens: 300,
  },
  schedule_view: {
    plugin: 'dsh-tool-schedule',
    group: 'schedule',
    requiresIntent: ['automation'],
    estimatedTokens: 300,
  },
  // 会话
  session_send_message: {
    plugin: 'dsh-tool-session-control',
    group: 'session',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel', 'automation', 'session'],
    estimatedTokens: 800,
  },
  session_event_read: {
    plugin: 'dsh-tool-session-query',
    group: 'session',
    requiresIntent: ['session', 'research', 'coding'],
    estimatedTokens: 500,
  },
  session_event_search: {
    plugin: 'dsh-tool-session-query',
    group: 'session',
    requiresIntent: ['session', 'research', 'coding'],
    estimatedTokens: 500,
  },
  session_event_trace: {
    plugin: 'dsh-tool-session-query',
    group: 'session',
    requiresIntent: ['session', 'research', 'coding'],
    estimatedTokens: 600,
  },
  session_search: {
    plugin: 'dsh-tool-session-query',
    group: 'session',
    requiresIntent: ['session', 'research', 'coding'],
    estimatedTokens: 500,
  },
  session_trace: {
    plugin: 'dsh-tool-session-query',
    group: 'session',
    requiresIntent: ['session', 'research', 'coding'],
    estimatedTokens: 600,
  },
  // 多 Agent / 子 Agent（高成本）
  agent_teams: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 6000,
  },
  agent_teams_create: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 4000,
  },
  agent_teams_delete: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'high',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_add_member: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 3000,
  },
  agent_teams_remove_member: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_send_message: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_status: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'medium',
    risk: 'low',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 1000,
  },
  agent_teams_create_task: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_update_task: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_claim_task: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_reassign_task: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_amend_task: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_edit_plan: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_resume: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  agent_teams_approve: {
    plugin: AGENT_TEAMS_PLUGIN,
    group: 'multi-agent',
    cost: 'high',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 2000,
  },
  subagent: {
    plugin: 'dsh-tool-subagent',
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 5000,
  },
  subagent_fork: {
    plugin: 'dsh-tool-subagent',
    group: 'multi-agent',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 5000,
  },
  list_subagent_models: {
    plugin: 'dsh-tool-subagent',
    group: 'multi-agent',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 300,
  },
  interrupt_agent: {
    plugin: 'dsh-tool-subagent-control',
    group: 'multi-agent',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 300,
  },
  list_agents: {
    plugin: 'dsh-tool-subagent-control',
    group: 'multi-agent',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 300,
  },
  send_message: {
    plugin: 'dsh-tool-subagent-control',
    group: 'multi-agent',
    cost: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 600,
  },
  wait_agent: {
    plugin: 'dsh-tool-subagent-control',
    group: 'multi-agent',
    cost: 'medium',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 600,
  },
  team_task_create: {
    plugin: 'dsh-tool-agent-team',
    group: 'team-task',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 500,
  },
  team_task_get: {
    plugin: 'dsh-tool-agent-team',
    group: 'team-task',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 300,
  },
  team_task_list: {
    plugin: 'dsh-tool-agent-team',
    group: 'team-task',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 300,
  },
  team_task_update: {
    plugin: 'dsh-tool-agent-team',
    group: 'team-task',
    requiresIntent: ['multi_agent', 'parallel'],
    estimatedTokens: 500,
  },
  workflow: {
    plugin: 'dsh-tool-workflow',
    group: 'automation',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['automation', 'multi_agent', 'parallel'],
    estimatedTokens: 5000,
  },
  run_code: {
    plugin: 'dsh-tool-registry-ptc',
    group: 'code-mode',
    cost: 'medium',
    risk: 'high',
    requiresIntent: ['coding', 'multi_agent', 'parallel', 'automation'],
    estimatedTokens: 2000,
    // PTC 程序入口本身不做审批；程序内每个工具调用仍逐次过 pre-execute/guard。
    proposalExempt: true,
  },
  // 工作区与运行时自省
  load_workspace_dependencies: {
    plugin: 'dsh-tool-workspace-dependencies',
    group: 'dependencies',
    requiresIntent: ['coding', 'file_ops', 'document', 'skill', 'dsh'],
    estimatedTokens: 300,
  },
  list_host: {
    plugin: 'dsh-tool-exec-host',
    group: 'host',
    requiresIntent: ['shell', 'coding'],
    estimatedTokens: 200,
  },
  cordis_inspect: {
    plugin: 'dsh-tool-cordis',
    group: 'dsh',
    requiresIntent: ['dsh', 'skill', 'coding'],
    estimatedTokens: 600,
  },
  // 插件管理元工具：显式登记，但仅在 dsh 意图下放行，避免任意意图下禁用门禁插件绕过策略。
  plugin_manager: {
    plugin: 'include:plugin-manager',
    group: 'dsh',
    requiresIntent: ['dsh'],
    estimatedTokens: 600,
    baseline: false,
  },
  ralph: {
    plugin: 'dsh-tool-ralph',
    group: 'automation',
    cost: 'high',
    risk: 'high',
    requiresApproval: true,
    requiresIntent: ['automation'],
    estimatedTokens: 10000,
  },
  // 高频上下文工具：来源可信，默认放行；预算、参数校验和审批仍然生效。
  ...CONTEXT_ENTRIES,
  ...DELEGATE_ENTRIES,
  ...ENGRAM_ENTRIES,
  // 联网扩展：登记归属，但仍需命中联网/研究意图，且不默认放行。
  x_search: {
    plugin: MODSEARCH_PLUGIN,
    group: 'web',
    cost: 'medium',
    risk: 'low',
    requiresIntent: ['web_search', 'research'],
    estimatedTokens: 2000,
  },
  read_page: {
    plugin: MODSEARCH_PLUGIN,
    group: 'web',
    cost: 'medium',
    risk: 'low',
    requiresIntent: ['web_search', 'research', 'document'],
    estimatedTokens: 2000,
  },
  // 第三方 / 插件模式
  'mcp_*': {
    plugin: 'mcp',
    group: 'heavy',
    cost: 'high',
    risk: 'medium',
    requiresIntent: ['mcp', 'coding', 'research', 'automation'],
    estimatedTokens: 3000,
  },
  // 桌面/浏览器控制（@deepseek-ai/dsh-cua）：raw 模式注册 `cua`，program 模式注册 `cua_run_code`。
  // 用通配模式登记：registry.names() 不含通配键，所以不会改变既有标准工具面的
  // 计数/E2E 预期；宿主实际提供的 cua* 名称会经 metadataFor 命中本规则。
  // 只允许浏览器/编码/DSH 插件操作/自动化这几类意图，普通 simple_qa 仍默认拒绝。
  'cua*': {
    plugin: '@deepseek-ai/dsh-cua',
    group: 'desktop',
    cost: 'medium',
    risk: 'medium',
    requiresIntent: ['browser', 'coding', 'dsh', 'automation'],
    estimatedTokens: 800,
  },
};

/**
 * 创建工具注册表。
 * @param {Record<string, object>} [overrides] 形如 { agent_teams: { cost: 'high' } } 的覆盖表
 */
export function createRegistry(overrides = {}) {
  const table = new Map();
  for (const [name, meta] of Object.entries(DEFAULT_TOOLS)) {
    table.set(name, normMeta(meta));
  }
  for (const [name, override] of Object.entries(overrides || {})) {
    if (!override || typeof override !== 'object') continue;
    const base = table.get(name) ?? {};
    const merged = { ...base, ...override };
    // 覆盖了所属插件又没有显式指定来源时，不能沿用旧工具的受信任来源。
    if (Object.prototype.hasOwnProperty.call(override, 'plugin')) {
      if (!Object.prototype.hasOwnProperty.call(override, 'source')) delete merged.source;
      if (!Object.prototype.hasOwnProperty.call(override, 'baseline')) delete merged.baseline;
    }
    table.set(name, normMeta(merged));
  }

  /** 精确匹配优先；否则查找通配模式（如 mcp_*），最后默认低风险元数据。 */
  function metadataFor(name) {
    if (typeof name !== 'string' || !name) {
      return { ...normMeta(CORE_META), registered: false, name: '' };
    }
    const exact = table.get(name);
    if (exact) return { ...exact, requiresIntent: [...exact.requiresIntent], registered: true, name };
    for (const [key, meta] of table) {
      if (!key.includes('*')) continue;
      const pattern = new RegExp('^' + key.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      if (pattern.test(name)) return { ...meta, requiresIntent: [...meta.requiresIntent], registered: true, name };
    }
    return { ...normMeta(CORE_META), registered: false, name };
  }

  /** 工具所属的所有分组（主分组 + 隐式 heavy 聚合分组）。 */
  function groupsOf(meta) {
    const groups = new Set();
    if (meta?.group) groups.add(meta.group);
    if (Array.isArray(meta?.extraGroups)) for (const g of meta.extraGroups) groups.add(g);
    if (meta?.cost === 'high' || meta?.risk === 'high' || meta?.group === 'heavy') {
      groups.add('heavy');
    }
    return [...groups];
  }

  function names() {
    return [...table.keys()].filter((k) => !k.includes('*'));
  }

  function patternNames() {
    return [...table.keys()].filter((k) => k.includes('*'));
  }

  function toolsByPlugin(plugin) {
    const out = [];
    for (const [key, meta] of table) {
      if (!key.includes('*') && meta.plugin === plugin) out.push(key);
    }
    return out;
  }

  function toolsByGroup(group) {
    const out = [];
    for (const [key, meta] of table) {
      if (key.includes('*')) continue;
      if (groupsOf(meta).includes(group)) out.push(key);
    }
    return out;
  }

  function entries() {
    return [...table.entries()].map(([name, meta]) => [name, { ...meta, requiresIntent: [...meta.requiresIntent] }]);
  }

  return {
    metadataFor,
    groupsOf,
    names,
    patternNames,
    toolsByPlugin,
    toolsByGroup,
    entries,
  };
}
