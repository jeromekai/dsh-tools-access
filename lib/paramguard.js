/**
 * ⑧ 参数级校验：最小参数黑名单 / 危险参数默认 deny。
 * 独立安全项，不并入意图 P2；只检查必要字段与危险模式。
 * 拒绝理由与审计只记录规则 id 与字段名，不记录任何参数值原文。
 */

export const PARAM_DENIED_CODE = 'PARAM_DENIED';
export const DEFAULT_PARAMETER_GUARD = Object.freeze({
  enabled: true,
  pathTraversal: true,
  dangerousCommands: true,
});

export function normalizeParameterGuard(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: input.enabled !== false,
    pathTraversal: input.pathTraversal !== false,
    dangerousCommands: input.dangerousCommands !== false,
  };
}

const PATH_KEY_RE = /(?:path|file|filename|filepath|dir|directory|folder|target|destination|dest|output|source|src)/i;
const SHELL_TOOL_RE = /^(?:bash|pwsh|powershell|shell|command|exec|run_command)$|terminal|shell/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
// 路径穿越（⑧）：只匹配分隔符包裹的 `..`。空字节由调用处 `decoded.includes('\0')` 单独判定
// ——注意不能写成 `\\u0000`：那是「反斜杠 + u0000」四个字符，不是空字节，属误导性死代码（审查发现）。
const PATH_TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

/**
 * Unicode 同形字归一化（⑧）。
 *
 * 攻击面：`．．／etc`（全角点+全角斜杠）、`‥／etc`（两点引导符）、`．.／etc`（半全角混写）
 * 在视觉上是 `../etc`，但字节层面不含 ASCII 的 `.` 或 `/`，正则完全匹配不到。
 *
 * 做法：先用 NFKC 归一化（把全角/兼容字符折叠成 ASCII），再补几个 NFKC **不处理**的
 * 路径分隔符同形字（`∕` U+2215、`⧸` U+29F8、`⁄` 等）。不调用 decodeURIComponent。
 */
const LOOKALIKE_SEPARATORS = /[\u2215\u2044\u29F8\uFF0F\uFE68\u2571]/g;
function normalizeLookalikes(value) {
  if (typeof value !== 'string') return value;
  let out = value;
  try {
    out = out.normalize('NFKC');
  } catch {
    // 运行环境不支持 normalize 时退化为仅做分隔符替换
  }
  return out.replace(LOOKALIKE_SEPARATORS, '/');
}
// 百分号编码绕过（⑧）：`..%2f`、`%2e%2e%2f`、`..%5c` 在解码后才是越权路径，
// 只靠原文正则会被 `..%2f` 这类混合写法绕过（`..` 是字面量、`%2f` 才是分隔符）。
// 这里只替换与路径分隔/点点相关的转义，不调用 decodeURIComponent（畸形转义会抛异常）。
//
// 多层编码：`%252e` 解一轮是 `%2e`、再解一轮是 `.`；`%255c` 同理。
// 旧实现用固定 token 表 + 只解两轮，`%255c`（反斜杠双重编码）和三层编码都会绕过（审查发现）。
// 现在改为「识别 `%25*N + 目标十六进制`」的通用形式，循环解码直到稳定（带上限防死循环）。
const PERCENT_ESCAPE_RE = /%((?:25)*)(2e|2f|5c)/gi;
function decodePathEscapes(value) {
  if (typeof value !== 'string' || value.indexOf('%') < 0) return value;
  let out = value;
  // 每轮把「%25...%25 + 2e/2f/5c」削掉一层 `25`，最多 8 轮（足够覆盖任意实用层数）。
  for (let round = 0; round < 8; round += 1) {
    const next = out.replace(PERCENT_ESCAPE_RE, (_match, extra, hex) => {
      if (extra && extra.length > 0) {
        // 还有额外一层 25：削掉一层，保留 `%<剩余25><hex>`
        return `%${extra.slice(0, -2)}${hex}`;
      }
      switch (hex.toLowerCase()) {
        case '2e': return '.';
        case '2f': return '/';
        case '5c': return '\\';
        default: return _match;
      }
    });
    if (next === out) break;
    out = next;
  }
  return out;
}
const DANGEROUS_COMMAND_PATTERNS = Object.freeze([
  {
    id: 'recursive-delete-root',
    re: /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(?:\/(?:\s|$)|~(?:\/|\s|$)|[A-Za-z]:[\\/](?:\s|$))/i,
  },
  {
    id: 'remove-item-recursive-force-root',
    re: /\bRemove-Item\b[^\n]*(?:-Recurse\b[^\n]*-Force\b|-Force\b[^\n]*-Recurse\b)[^\n]*(?:[A-Za-z]:[\\/](?:\s|$)|(?:\$env:(?:SystemRoot|USERPROFILE|HOMEDRIVE)|C:\\Windows|C:\\Users)(?:\b|[\\/]))/i,
  },
  {
    id: 'format-filesystem',
    re: /\b(?:format(?:\.com)?|mkfs(?:\.[a-z0-9]+)?)\s+(?:[A-Za-z]:|\/dev\/)/i,
  },
  {
    id: 'shutdown-reboot',
    re: /(?:^|[;&|]\s*|\s)(?:shutdown|reboot|poweroff|halt|Restart-Computer|Stop-Computer)\b/i,
  },
  {
    id: 'fork-bomb',
    re: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  },
  {
    id: 'pipe-download-exec',
    re: /\b(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod)\b[^\n|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|cmd|iex|Invoke-Expression)\b/i,
  },
  {
    id: 'raw-device-write',
    re: />\s*\/dev\/(?:sd|disk|nvme)|>\s*\\\\\.\\(?:PhysicalDrive|C:)/i,
  },
  {
    id: 'dd-device',
    re: /\bdd\s+if=[^\n]*\bof=\/dev\//i,
  },
]);

function collectEntries(value, key, out, seen, depth, state) {
  if (depth > 12) {
    state.uninspectable = true;
    return;
  }
  if (value == null) return;
  if (typeof value === 'string') {
    if (DANGEROUS_KEYS.has(key)) {
      out.push({ key, kind: 'dangerous-key' });
      return;
    }
    out.push({ key, kind: 'string', value });
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return;
  if (typeof value === 'function' || typeof value === 'symbol') {
    state.uninspectable = true;
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectEntries(item, key, out, seen, depth + 1, state);
  } else {
    for (const [childKey, childValue] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(childKey)) {
        out.push({ key: childKey, kind: 'dangerous-key' });
        continue;
      }
      collectEntries(childValue, childKey, out, seen, depth + 1, state);
    }
  }
}

/**
 * 校验一次工具调用的参数。
 * @param {string} tool 工具名
 * @param {*} args 参数对象 / JSON 字符串 / 原始输入
 * @param {object} [rawConfig] parameterGuard 配置
 * @returns {{ok:boolean, code?:string, rule?:string, field?:string, reason?:string}}
 */
export function checkToolParameters(tool, args, rawConfig) {
  const config = normalizeParameterGuard(rawConfig);
  if (!config.enabled || args == null) return { ok: true };
  const toolName = typeof tool === 'string' ? tool : 'unknown';
  let inspectable = args;
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        inspectable = JSON.parse(trimmed);
      } catch {
        // ⑧ 形似 JSON 却解析失败 = 结构无法校验：必须 fail-closed，
        // 不能退回"按普通字符串处理"（那样 `{"path":"../../etc/passwd"` 截断串会直接放行）。
        return {
          ok: false,
          code: PARAM_DENIED_CODE,
          rule: 'uninspectable-arguments',
          field: null,
          reason: `工具 ${toolName} 参数结构无法校验，默认拒绝`,
        };
      }
    }
  }
  const entries = [];
  const state = { uninspectable: false };
  collectEntries(inspectable, 'args', entries, new Set(), 0, state);
  if (state.uninspectable) {
    return {
      ok: false,
      code: PARAM_DENIED_CODE,
      rule: 'uninspectable-arguments',
      field: null,
      reason: `工具 ${toolName} 参数结构无法校验，默认拒绝`,
    };
  }
  for (const entry of entries) {
    if (entry.kind === 'dangerous-key') {
      return {
        ok: false,
        code: PARAM_DENIED_CODE,
        rule: 'dangerous-key',
        field: entry.key,
        reason: `工具 ${toolName} 参数包含危险字段名，默认拒绝`,
      };
    }
    if (config.pathTraversal && PATH_KEY_RE.test(entry.key)) {
      // 先做 Unicode 同形字归一化，再解百分号编码：两者可叠加（`．．%2fetc`）。
      const decoded = decodePathEscapes(normalizeLookalikes(entry.value));
      if (PATH_TRAVERSAL_RE.test(decoded) || decoded.includes('\0')) {
        return {
          ok: false,
          code: PARAM_DENIED_CODE,
          rule: 'path-traversal',
          field: entry.key,
          reason: `工具 ${toolName} 路径参数被判定为越权路径，默认拒绝（字段：${entry.key}）`,
        };
      }
    }
    if (config.dangerousCommands && SHELL_TOOL_RE.test(toolName)) {
      // 命令同样做同形字归一化：`ｒｍ -ｒｆ /`（全角）在 NFKC 后就是 `rm -rf /`，必须命中。
      const command = normalizeLookalikes(entry.value);
      for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
        if (pattern.re.test(command)) {
          return {
            ok: false,
            code: PARAM_DENIED_CODE,
            rule: pattern.id,
            field: entry.key,
            reason: `工具 ${toolName} 参数命中危险命令黑名单：${pattern.id}，默认拒绝`,
          };
        }
      }
    }
  }
  return { ok: true };
}
