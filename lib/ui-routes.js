/**
 * 控制台的 HTTP 只读接口。
 * GET  /api/tools-access/overview  -> 控制台脱敏快照
 * POST /api/tools-access/simulate  -> 纯函数策略推演（不执行工具、不写状态）
 */

import {
  buildDashboardSnapshot,
  simulateForDashboard,
  MAX_SIMULATION_CHARS,
} from './ui-data.js';

export const UI_ROUTE_PREFIX = '/api/tools-access';
export const MAX_BODY_BYTES = 64 * 1024;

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
 *   version?: string,
 *   logger?: { warn?: Function },
 *   clock?: () => number,
 * }} deps
 */
export function createUiHandler({
  config,
  registry,
  states,
  audit,
  archivedSessionIds,
  knownSessionIds,
  version = '0.0.0',
  logger = console,
  clock = () => Date.now(),
} = {}) {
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

    if (pathname === `${UI_ROUTE_PREFIX}/overview`) {
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJson(res, 405, { ok: false, error: '该接口只支持 GET。', code: 'METHOD_NOT_ALLOWED' });
        return;
      }
      try {
        if (typeof audit?.flush === 'function') await audit.flush();
        // 归档/删除的会话不再属于看板：在聚合前传入隐藏集合，
        // 让会话列表、调用记录、最近活动与统计一起按同一可见集合计算。
        let archived = [];
        try {
          archived = typeof archivedSessionIds === 'function' ? archivedSessionIds() : archivedSessionIds;
        } catch { archived = []; }
        // 宿主当前真实存在的会话（实时 + 持久化）。取不到时保持 null，仅按归档集合过滤，
        // 避免服务暂时不可用时把所有会话数据误隐藏；读取失败也不让整个快照失败。
        let known = null;
        try {
          if (knownSessionIds != null) {
            const value = typeof knownSessionIds === 'function' ? await knownSessionIds() : knownSessionIds;
            if (value != null && typeof value !== 'string' && typeof value[Symbol.iterator] === 'function') {
              known = [...value];
            }
          }
        } catch { known = null; }
        const snapshot = buildDashboardSnapshot({
          config,
          registry,
          states,
          auditRecent: audit?.recent,
          archivedSessionIds: Array.isArray(archived) ? archived : [],
          knownSessionIds: known,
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

    sendJson(res, 404, { ok: false, error: '未找到该接口。', code: 'NOT_FOUND' });
  };
}
