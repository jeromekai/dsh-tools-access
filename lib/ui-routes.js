/**
 * 控制台的 HTTP 只读接口。
 * GET  /api/tools-access/overview                       -> 控制台脱敏快照
 * GET  /api/tools-access/monitor                        -> 轻量运行状态和异常提醒
 * POST /api/tools-access/template-plan                  -> 内置模板配置预览和回放
 * POST /api/tools-access/intent-plan                    -> 按可见轮次核验个人意图规则建议
 * POST /api/tools-access/simulate                       -> 纯函数策略推演（不执行工具、不写状态）
 * POST /api/tools-access/apply-plan                     -> 按审计序号生成「配置 diff + 完整覆盖块」（只读，不写配置）
 * GET  /api/tools-access/policy-versions                -> 策略版本历史（元数据，不含完整配置）
 * POST /api/tools-access/policy-versions/rollback-plan  -> 生成回滚到指定版本的 diff + 完整覆盖块（只读）
 */

import {
  buildDashboardSnapshot,
  buildRemediations,
  hiddenSessionFilter,
  safeAuditEntry,
  simulateForDashboard,
  MAX_SIMULATION_CHARS,
} from './ui-data.js';
import { buildApplyPlan, buildRollbackPlan, buildTemplatePlan, buildIntentPlan, POLICY_TEMPLATES } from './apply-plan.js';
import { activitySnapshot } from './activity.js';

export const UI_ROUTE_PREFIX = '/api/tools-access';
export const MAX_BODY_BYTES = 64 * 1024;
export const AUDIT_PAGE_SIZE_DEFAULT = 50;
export const AUDIT_PAGE_SIZE_MAX = 200;

function positiveInt(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/** 审计检索的查询参数白名单：event / decision / tool / sessionId / q / order。 */
function filterAudit(entries, url) {
  const param = (name) => String(url.searchParams.get(name) ?? '').trim();
  const event = param('event');
  const decision = param('decision');
  const tool = param('tool');
  const sessionId = param('sessionId');
  const q = param('q').toLowerCase();
  const matches = (entry) => {
    if (event && entry.event !== event) return false;
    if (decision && entry.decision !== decision) return false;
    if (tool && entry.tool !== tool) return false;
    if (sessionId && entry.session_id !== sessionId) return false;
    if (q) {
      const haystack = [entry.tool, entry.plugin, entry.session_id, entry.reason, entry.visible_reason]
        .filter((value) => typeof value === 'string')
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  };
  const order = param('order') === 'asc' ? 'asc' : 'desc';
  const filtered = entries.filter(matches);
  filtered.sort((a, b) => {
    const bySeq = (Number(b.seq) || 0) - (Number(a.seq) || 0);
    if (bySeq !== 0) return order === 'asc' ? -bySeq : bySeq;
    return order === 'asc'
      ? String(a.ts || '').localeCompare(String(b.ts || ''))
      : String(b.ts || '').localeCompare(String(a.ts || ''));
  });
  return filtered;
}

function sendJson(res, status, payload, { head = false } = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (head) res.end();
  else res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求体超过大小限制');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) return { ok: false, status: 400, error: '请求体不能为空。', code: 'EMPTY_BODY' };
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: '请求体必须是 JSON 对象。', code: 'INVALID_BODY' };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, status: 400, error: '请求体不是有效的 JSON。', code: 'INVALID_JSON' };
  }
}

/**
 * @param {{
 *   config: object,
 *   registry: object,
 *   states: Map<string, any>,
 *   audit: { recent: any[], flush: () => Promise<void> },
 *   archivedSessionIds?: string[] | (() => string[]),
 *   knownSessionIds?: string[] | Set<string> | (() => Promise<Iterable<string> | null>),
 *   periodBudget?: object | null | (() => object | null | Promise<object | null>),
 *   usageSamples?: () => object[] | null,
 *   version?: string,
 *   logger?: { warn?: Function },
 *   clock?: () => number,
 * }} deps
 */
export function createUiHandler({
  config,
  rawConfig,
  policyHistory = null,
  registry,
  states,
  audit,
  archivedSessionIds,
  knownSessionIds,
  periodBudget,
  usageSamples,
  version = '0.0.0',
  logger = console,
  clock = () => Date.now(),
} = {}) {
  // apply-plan 必须基于宿主传入的原始配置合并补丁：覆盖块的 config 是整体替换，
  // 用 normalize 后的全量默认值或局部片段都会让用户丢失/锁定其它字段。
  const planConfig = rawConfig ?? config;
  async function sessionVisibility() {
    let archived = [];
    let known = null;
    try {
      archived = typeof archivedSessionIds === 'function' ? archivedSessionIds() : archivedSessionIds;
    } catch { /* 归档清单暂不可用 */ }
    try {
      const value = typeof knownSessionIds === 'function' ? await knownSessionIds() : knownSessionIds;
      if (value != null && typeof value !== 'string' && typeof value[Symbol.iterator] === 'function') known = [...value];
    } catch { /* 宿主未提供会话清单时仅按归档集合过滤 */ }
    return { archivedSessionIds: Array.isArray(archived) ? archived : [], knownSessionIds: known };
  }
  async function visibleEntries() {
    if (typeof audit?.flush === 'function') await audit.flush();
    const raw = typeof audit?.listEntries === 'function' ? audit.listEntries() : audit?.recent;
    const hidden = hiddenSessionFilter(await sessionVisibility());
    return (Array.isArray(raw) ? raw : []).filter((item) => item && !hidden(item.session_id, item.sessionId));
  }
  return async function handleUiRequest(req, res) {
    const method = String(req?.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      const url = new URL(req?.url || '/', 'http://localhost');
      pathname = url.pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: '无效的请求地址。', code: 'INVALID_URL' });
      return;
    }

    if (pathname === `${UI_ROUTE_PREFIX}/monitor`) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: '该接口只支持 GET、HEAD。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      try {
        const data = activitySnapshot(states, hiddenSessionFilter(await sessionVisibility()), clock());
        sendJson(res, 200, { ok: true, data }, { head: method === 'HEAD' });
      } catch {
        sendJson(res, 500, { ok: false, error: '读取运行监控失败。', code: 'MONITOR_FAILED' });
      }
      return;
    }

    if (pathname === `${UI_ROUTE_PREFIX}/overview`) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: '该接口只支持 GET。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      try {
        if (typeof audit?.flush === 'function') await audit.flush();
        const auditAll = typeof audit?.listEntries === 'function' ? audit.listEntries() : null;
        let periodBudgetValue = null;
        try {
          periodBudgetValue = typeof periodBudget === 'function' ? await periodBudget() : periodBudget;
        } catch { periodBudgetValue = null; }
        let samples = null;
        try {
          samples = usageSamples?.() ?? null;
        } catch { /* 账本不可用时仍展示审计估算 */ }
        const snapshot = buildDashboardSnapshot({
          config,
          registry,
          states,
          auditRecent: audit?.recent,
          auditAll: Array.isArray(auditAll) ? auditAll : null,
          periodBudget: periodBudgetValue,
          usageSamples: samples,
          ...await sessionVisibility(),
          version,
          now: clock(),
        });
        sendJson(res, 200, { ok: true, data: snapshot }, { head: method === 'HEAD' });
      } catch (error) {
        try { logger?.warn?.('[tools-access] 控制台快照失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '读取运行状态失败，请稍后重试。', code: 'SNAPSHOT_FAILED' });
      }
      return;
    }

    // 全量审计检索与 JSONL 导出。只读、无副作用；先 flush 再读，避免漏掉刚写入的记录。
    if (pathname === `${UI_ROUTE_PREFIX}/audit` || pathname === `${UI_ROUTE_PREFIX}/audit/export`) {
      const isExport = pathname.endsWith('/export');
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: '该接口只支持 GET。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      try {
        const entries = (await visibleEntries()).map((entry) => safeAuditEntry(entry));
        const matched = filterAudit(entries, new URL(req?.url || '/', 'http://localhost'));
        if (isExport) {
          const body = matched.length ? matched.map((entry) => JSON.stringify(entry)).join('\n') + '\n' : '';
          const buffer = Buffer.from(body, 'utf8');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Content-Length', buffer.length);
          res.setHeader('Content-Disposition', `attachment; filename="tools-access-audit-${clock()}.jsonl"`);
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Referrer-Policy', 'no-referrer');
          if (method === 'HEAD') res.end();
          else res.end(buffer);
          return;
        }
        const url = new URL(req?.url || '/', 'http://localhost');
        const pageSize = Math.min(AUDIT_PAGE_SIZE_MAX, positiveInt(url.searchParams.get('pageSize'), AUDIT_PAGE_SIZE_DEFAULT));
        const total = matched.length;
        const pageCount = total === 0 ? 0 : Math.ceil(total / pageSize);
        const page = Math.min(positiveInt(url.searchParams.get('page'), 1), Math.max(1, pageCount));
        const slice = matched.slice((page - 1) * pageSize, page * pageSize);
        const remediation = buildRemediations(slice, { config, registry, limit: slice.length });
        sendJson(res, 200, { ok: true, data: { total, page, pageSize, pageCount, order: url.searchParams.get('order') === 'asc' ? 'asc' : 'desc', entries: slice, remediation } }, { head: method === 'HEAD' });
      } catch (error) {
        try { logger?.warn?.('[tools-access] 审计检索失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '读取审计记录失败，请稍后重试。', code: 'AUDIT_READ_FAILED' });
      }
      return;
    }

    if (pathname === `${UI_ROUTE_PREFIX}/simulate`) {
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendJson(res, 405, { ok: false, error: '该接口只支持 POST。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        if (error?.code === 'BODY_TOO_LARGE') {
          sendJson(res, 413, { ok: false, error: '请求体过大。', code: 'BODY_TOO_LARGE' });
        } else {
          sendJson(res, 400, { ok: false, error: '读取请求体失败。', code: 'INVALID_BODY' });
        }
        return;
      }
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error, code: body.code });
        return;
      }
      const value = body.value;
      const message = typeof value.message === 'string' ? value.message : '';
      const sessionId = typeof value.sessionId === 'string' ? value.sessionId.slice(0, 200) : '';
      if (!message.trim()) {
        sendJson(res, 400, { ok: false, error: '请输入要推演的用户请求。', code: 'EMPTY_MESSAGE' });
        return;
      }
      if (message.trim().length > MAX_SIMULATION_CHARS) {
        sendJson(res, 413, {
          ok: false,
          error: `推演文本不能超过 ${MAX_SIMULATION_CHARS} 个字符。`,
          code: 'MESSAGE_TOO_LONG',
        });
        return;
      }
      try {
        const result = simulateForDashboard({
          config,
          registry,
          states,
          sessionId,
          message,
        });
        if (!result.ok) {
          sendJson(res, result.status || 400, { ok: false, error: result.error, code: result.code });
        } else {
          sendJson(res, 200, { ok: true, data: result.data });
        }
      } catch (error) {
        try { logger?.warn?.('[tools-access] 控制台推演失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '策略推演失败，请稍后重试。', code: 'SIMULATION_FAILED' });
      }
      return;
    }

    // 生成纠偏建议对应的「完整配置覆盖块 + diff」。只读接口：不写配置、不写审计、不调用工具。
    // 按审计序号定位记录，避免信任客户端提交的工具名/原因/意图标签。
    const intentRequest = pathname === `${UI_ROUTE_PREFIX}/intent-plan`;
    if (intentRequest || pathname === `${UI_ROUTE_PREFIX}/apply-plan`) {
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendJson(res, 405, { ok: false, error: '该接口只支持 POST。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        if (error?.code === 'BODY_TOO_LARGE') {
          sendJson(res, 413, { ok: false, error: '请求体过大。', code: 'BODY_TOO_LARGE' });
        } else {
          sendJson(res, 400, { ok: false, error: '读取请求体失败。', code: 'INVALID_BODY' });
        }
        return;
      }
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error, code: body.code });
        return;
      }
      if (intentRequest) {
        try {
          const plan = buildIntentPlan(body.value, planConfig, await visibleEntries());
          sendJson(res, 200, { ok: true, data: plan });
        } catch {
          sendJson(res, 500, { ok: false, error: '个人规则预演失败。', code: 'INTENT_PLAN_FAILED' });
        }
        return;
      }
      const seqRaw = body.value.seq;
      const seq = typeof seqRaw === 'number' ? seqRaw : (typeof seqRaw === 'string' && seqRaw.trim() !== '' ? Number(seqRaw) : NaN);
      if (!Number.isInteger(seq) || seq < 1) {
        sendJson(res, 400, { ok: false, error: 'seq 必须是审计记录的正整数序号。', code: 'INVALID_SEQ' });
        return;
      }
      try {
        const entries = await visibleEntries();
        const entry = entries.find((item) => Number(item.seq) === seq);
        if (!entry) {
          sendJson(res, 404, { ok: false, error: `没有找到序号 ${seq} 的调用记录，可能已被审计轮转清理。`, code: 'AUDIT_NOT_FOUND' });
          return;
        }
        const plan = buildApplyPlan(entry, { config: planConfig, registry, entries });
        sendJson(res, 200, { ok: true, data: plan });
      } catch (error) {
        try { logger?.warn?.('[tools-access] 生成纠偏方案失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '生成配置建议失败，请稍后重试。', code: 'APPLY_PLAN_FAILED' });
      }
      return;
    }

    // 策略版本历史：只读列表（元数据，不含完整 config 以控制响应体积）。
    if (pathname === `${UI_ROUTE_PREFIX}/policy-versions`) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: '该接口只支持 GET。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      try {
        if (policyHistory && typeof policyHistory.list === 'function') {
          const listing = policyHistory.list();
          sendJson(res, 200, { ok: true, data: { available: true, ...listing, templates: POLICY_TEMPLATES } }, { head: method === 'HEAD' });
        } else {
          sendJson(res, 200, {
            ok: true,
            data: { available: false, currentId: null, count: 0, maxVersions: 0, versions: [], templates: POLICY_TEMPLATES, reason: '策略版本历史暂不可用。' },
          }, { head: method === 'HEAD' });
        }
      } catch (error) {
        try { logger?.warn?.('[tools-access] 读取策略版本失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '读取策略版本历史失败，请稍后重试。', code: 'POLICY_HISTORY_FAILED' });
      }
      return;
    }

    // 模板与回滚只接受内置标识，复用相同的请求限制、校验和回放。
    // 只读：不写配置、不写历史、不调用工具；应用由用户自行粘贴并重载 DSH。
    const templateRequest = pathname === `${UI_ROUTE_PREFIX}/template-plan`;
    if (templateRequest || pathname === `${UI_ROUTE_PREFIX}/policy-versions/rollback-plan`) {
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendJson(res, 405, { ok: false, error: '该接口只支持 POST。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        if (error?.code === 'BODY_TOO_LARGE') {
          sendJson(res, 413, { ok: false, error: '请求体过大。', code: 'BODY_TOO_LARGE' });
        } else {
          sendJson(res, 400, { ok: false, error: '读取请求体失败。', code: 'INVALID_BODY' });
        }
        return;
      }
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error, code: body.code });
        return;
      }
      const idRaw = body.value.id;
      const id = typeof idRaw === 'string' ? idRaw.trim() : '';
      if (templateRequest && !POLICY_TEMPLATES.some((item) => item.id === id)) {
        sendJson(res, 400, { ok: false, error: '请选择已有的策略模板。', code: 'INVALID_TEMPLATE_ID' });
        return;
      }
      if (!id || id.length > 64) {
        sendJson(res, 400, { ok: false, error: 'id 必须是历史版本的标识（例如 v3）。', code: 'INVALID_VERSION_ID' });
        return;
      }
      try {
        if (templateRequest) {
          const plan = buildTemplatePlan(id, planConfig, await visibleEntries());
          sendJson(res, 200, { ok: true, data: plan });
          return;
        }
        const targetConfig = policyHistory && typeof policyHistory.configFor === 'function'
          ? policyHistory.configFor(id)
          : null;
        if (!targetConfig) {
          sendJson(res, 404, { ok: false, error: `没有找到策略版本 ${id}，可能已被历史裁剪。`, code: 'VERSION_NOT_FOUND' });
          return;
        }
        const currentId = typeof policyHistory.currentId === 'function' ? policyHistory.currentId() : null;
        const plan = buildRollbackPlan({ currentConfig: planConfig, targetConfig, targetId: id, currentId, entries: await visibleEntries() });
        sendJson(res, 200, { ok: true, data: plan });
      } catch (error) {
        if (templateRequest) {
          sendJson(res, 500, { ok: false, error: '生成模板预览失败。', code: 'TEMPLATE_PLAN_FAILED' });
          return;
        }
        try { logger?.warn?.('[tools-access] 生成回滚方案失败：' + (error?.message ?? String(error))); } catch { /* 忽略 */ }
        sendJson(res, 500, { ok: false, error: '生成回滚方案失败，请稍后重试。', code: 'ROLLBACK_PLAN_FAILED' });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: '未找到该接口。', code: 'NOT_FOUND' });
  };
}
