import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntentDetailed } from '../lib/intent.js';

// ---------------------------------------------------------------- 第四轮审查：性能护栏
// 审查发现：原实现对每次规则命中都做 O(n) 边界扫描，退化为 O(n²)。
// 实测 5600 字符 948ms、10 万字符 7.4 秒 —— 用户粘贴长文本即可拖住 pre-step 钩子。

test('审查4-1：长文本解析必须是线性级（10 万字符 < 1 秒）', () => {
  const cases = [
    ['重复关键词', '修复 bug '.repeat(11000)],
    ['无关键词', '随便写点什么内容 '.repeat(12000)],
    ['纯标点', '，。；！？'.repeat(20000)],
  ];
  for (const [name, text] of cases) {
    const t0 = Date.now();
    parseIntentDetailed(text);
    const dt = Date.now() - t0;
    assert.ok(dt < 1000, `${name}（${text.length} 字符）耗时 ${dt}ms，超过 1 秒阈值`);
  }
});

test('审查4-1：耗时随文本长度近似线性，不是平方', () => {
  const measure = (n) => {
    const text = '修复 bug '.repeat(n);
    // 取多次最小值，降低 JIT/GC 噪声
    let best = Infinity;
    for (let i = 0; i < 5; i += 1) {
      const t0 = Date.now();
      parseIntentDetailed(text);
      best = Math.min(best, Date.now() - t0);
    }
    return best;
  };
  // 预热
  measure(200);
  // 4 倍长度（2800 → 11200 字符）。平方增长会是 16 倍以上，这里只要求
  // "11200 字符仍远快于 1 秒"——用绝对阈值避免小数值比值噪声。
  const large = measure(1600);
  assert.ok(large < 500, `11200 字符耗时 ${large}ms，超过 500ms 阈值（疑似平方级退化）`);
});

test('审查4-1：超长文本截断后仍能识别首尾的意图', () => {
  const filler = '这是一段无关的填充内容。'.repeat(2000); // 约 2.4 万字符
  // 关键词在开头
  const head = parseIntentDetailed(`修复这个 bug 并运行测试\n${filler}`);
  assert.ok(head.tags.includes('coding'), '开头关键词应被识别');
  // 关键词在结尾
  const tail = parseIntentDetailed(`${filler}\n修复这个 bug 并运行测试`);
  assert.ok(tail.tags.includes('coding'), '结尾关键词应被识别');
});

test('审查4-1：超长文本截断点不导致条件失效（fail-open）', () => {
  // 关键场景：条件词与动作紧邻，但恰好跨在截断点（首段末/尾段首）附近。
  // 截断处插入 `。` 后，两段各自独立，条件仍应被识别为「未满足」。
  const boundary = 4000;
  const cases = [
    ['条件在首段末', '填'.repeat(boundary - 5) + '如果测试失败' + '运行 shell 命令' + '填'.repeat(3900)],
    ['条件在尾段首', '填'.repeat(boundary + 5) + '如果测试失败运行 shell 命令'],
  ];
  for (const [name, text] of cases) {
    const parsed = parseIntentDetailed(text);
    const grantedWithoutCondition = parsed.tags.includes('shell') && parsed.conditions.length === 0;
    assert.equal(grantedWithoutCondition, false, `${name}：条件不得因截断而失效（fail-open）`);
  }
});

test('审查4-1：截断点用强句界分隔（不是换行，否则首尾会被拼成同句）', () => {
  // 若用 `\n` 连接，`sentenceBounds` 的 separators 含 `\n` 也会切句——
  // 但为与「句末标点」语义一致、且避免未来 separators 变更导致回归，统一用 `。`。
  const head = '如果测试失败' + '填'.repeat(3994);
  const tail = '填'.repeat(3990) + '运行 shell 命令';
  const parsed = parseIntentDetailed(head + tail);
  // 该用例中条件与动作相距 8000 字符，属两个独立句子，shell 可放行；
  // 但要确认「如果」没有被当成同句条件而误判成「已满足」。
  assert.deepEqual(parsed.conditions, [], '两个独立句子不应产生条件');
  assert.ok(parsed.tags.includes('shell'), '独立句中的 shell 应正常放行');
});

test('审查4-1：截断不导致扩权（超长无关键词文本仍 fail-closed）', () => {
  const long = '今天天气不错我们聊点别的吧。'.repeat(3000);
  const parsed = parseIntentDetailed(long);
  assert.ok(!parsed.tags.includes('shell'), '不应凭空获得 shell');
  assert.ok(!parsed.tags.includes('multi_agent'), '不应凭空获得 multi_agent');
  assert.ok(parsed.tags.includes('general_task') || parsed.tags.includes('simple_qa'), '应回退到泛化标签');
});

test('审查4-1：短文本行为完全不变（截断只影响超长）', () => {
  const cases = [
    ['修复这个 bug 并运行测试', 'coding'],
    ['你好', 'simple_qa'],
    ['用多个 Agent 并行处理这个任务', 'multi_agent'],
    ['创建定时任务并持续执行', 'automation'],
  ];
  for (const [text, expected] of cases) {
    const parsed = parseIntentDetailed(text);
    assert.ok(parsed.tags.includes(expected), `${text} 应含 ${expected}，实际 ${JSON.stringify(parsed.tags)}`);
  }
});
