/**
 * 意图处理辅助（从 index.js 抽出，2026-12-18）。
 *
 * 这些函数只依赖参数与 `config`，不碰会话状态（states/agent/quota），
 * 因此可以独立测试与复用。抽出的目的：让 index.js 只剩"接线"职责。
 */

import {
  parseIntentDetailed,
  effectiveIntentTags,
  normalizeTags,
  isUserMessage,
  messageText,
  INTENT_VERSION,
} from './intent.js';

/** 判断 agent 是否为子 Agent（子会话独立解析意图，不继承父高风险能力）。 */
export function isSubagentAgent(agent) {
  return agent?.session?.header?.origin === 'subagent';
}

/**
 * 只有真实用户输入（含子 Agent 收到的任务提示、定时任务指令）参与意图解析；
 * 插件/运行时通知不计入（⑤ 提示注入隔离）。
 */
export function isIntentMessage(agent, message) {
  if (message?.source && typeof message.source === 'object') {
    const kind = message.source.kind;
    if (kind === 'agent-message') return isSubagentAgent(agent);
    if (kind && kind !== 'user' && kind !== 'schedule') return false;
  }
  return isUserMessage(message);
}

/** 从 messages（数组/字符串/单条）中提取所有真实用户输入的文本。 */
export function intentMessagesText(agent, messages) {
  if (typeof messages === 'string') return messages;
  if (!Array.isArray(messages)) {
    return messages && isIntentMessage(agent, messages) ? messageText(messages) : '';
  }
  return messages
    .filter((message) => isIntentMessage(agent, message))
    .map(messageText)
    .filter((text) => text.trim().length > 0)
    .join('\n');
}

/**
 * fail-closed 解析：解析失败/非法结果时返回 `tags: null`，调用方据此保留当前状态、不扩权。
 *
 * ④ 低置信度也在这里收口：`tags` 只取 `effectiveIntentTags`（排除低置信度/被否定/条件未满足），
 * 与 `dryRun` 同源，避免干跑与真实路径授予不同能力集。
 *
 * @param {string} text 用户文本
 * @param {string} intentVersion 词表版本（来自 config.intentVersion）
 * @param {object[]} personalRules 用户已确认的短语规则
 * @returns {object} 解析结果；失败时 `failed: true` 且 `tags: null`
 */
export function safeParseIntent(text, intentVersion, personalRules = []) {
  const version = intentVersion ?? INTENT_VERSION;
  try {
    const parsed = parseIntentDetailed(text, { version, personalRules });
    if (!parsed || !Array.isArray(parsed.tags) || parsed.failed) {
      return {
        ...(parsed ?? {}),
        version,
        tags: null,
        matched: parsed?.matched ?? [],
        negated: parsed?.negated ?? [],
        conditions: parsed?.conditions ?? [],
        failed: true,
      };
    }
    return {
      ...parsed,
      version: parsed.version ?? version,
      tags: normalizeTags(effectiveIntentTags(parsed) ?? []),
      matched: parsed.matched ?? [],
      failed: false,
    };
  } catch {
    return {
      version,
      tags: null,
      matched: [],
      negated: [],
      conditions: [],
      failed: true,
    };
  }
}

/**
 * ⑥ 为指代轮挑选要继承的标签。
 *
 * 问题：旧实现无条件继承 `state.intentTags`（= 紧邻的上一轮）。实测「coding → 闲聊 → 把刚才的结果整理一下」
 * 会让指代轮继承 `simple_qa`，丢掉 `coding`，于是为 `coding` 配置的场景预算/审批全部失效。
 *
 * 规则：从最近几轮里挑**最近一轮含具体标签**（非 `simple_qa`/`general_task`）的标签；
 * 若最近几轮都只有泛化标签，则退回紧邻上一轮（保持旧行为，不猜测）。
 * 仍然不解析"那个"具体指向哪个对象——那需要语义理解，超出正则能力；这里只解决
 * "继承了错误轮次"这一确定性缺陷。
 *
 * @param {string[]} currentTags 当前轮标签（退路）
 * @param {Array<string[]>} history 最近若干轮的标签历史
 */
export function pickReferentTags(currentTags, history) {
  const current = normalizeTags(currentTags ?? []);
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const tags = normalizeTags(list[i] ?? []);
    if (tags.some((tag) => tag !== 'simple_qa' && tag !== 'general_task')) return tags;
  }
  return current;
}

/**
 * 记录本轮标签到历史（供 ⑥ 指代轮挑选继承目标）。
 * 同轮重复记录只保留一条（按内容去重），历史上限 8 条。
 *
 * @returns {string[][]} 新的历史数组（不修改入参）
 */
export function pushTurnTags(history, tags) {
  const list = Array.isArray(history) ? [...history] : [];
  const normalized = normalizeTags(Array.isArray(tags) ? tags : []);
  const last = list[list.length - 1];
  if (last && Array.isArray(last) && last.join(',') === normalized.join(',')) return list;
  list.push([...normalized]);
  while (list.length > 8) list.shift();
  return list;
}
