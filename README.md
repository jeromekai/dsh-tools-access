# dsh-tools-access

DeepSeek Harness 插件：按用户意图按需开放工具，带每轮预算和审计。

详见 [docs/DETAIL.md](docs/DETAIL.md)、[docs/development.md](docs/development.md) 与 [docs/requirements.md](docs/requirements.md)。

## 安装

在 DSH 的 Plugins 页面选择 Add plugin，指向本目录；或使用 Plugin Manager 安装本地 bundle 目录。

## 测试

```powershell
# 全部单测/集成测试（33 个文件 / 248 项）
$env:ELECTRON_RUN_AS_NODE = '1'
& 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' --test tests/*.test.js

# E2E 矩阵自动化断言（进程内，213 项断言，无需人工）
& 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' scripts/probes/e2e-auto.mjs

# 变异测试：验证上面的断言不是恒真（37 个变异体，约 2 分钟）
& 'D:\soft\DeepSeekHarness\DeepSeek Harness.exe' scripts/probes/mutate-e2e.mjs
```

或任意 Node.js 22+ 环境：`npm test`（单测）、`npm run test:e2e`（E2E 断言）、`npm run test:mutate`（变异测试）、`npm run test:all`（全部）。

## 实机验证（只需 1 轮）

15 格矩阵的判定逻辑已由自动化覆盖，实机只需证明"宿主→插件"链路通：

```powershell
npm run live:baseline    # 1. 发消息前，记录审计基线
# 2. 在 GUI 发一条消息（如「修复 bug 并运行测试」），让它调一次 read
npm run live:verify      # 3. 自动判定，退出码 0=通过 / 1=失败 / 3=还没发消息
```

省钱配置（改 `cordis.patch.yml` 后重载）：`llmFallback: false` + `budget: { maxCalls: 1 }`。

真实成本实测：每轮输入 ~4,200 token、缓存读 ~58,000、输出 ~500（`deepseek-flash` 当前定价 0/0/0，实际花费 ≈ 0）。

> 早期版本此处写的是手工文件清单，已发现会漏文件（曾漏 `capability-proposal.test.js`），故改为通配符。新增测试文件无需再改本文档。
>
> 单独跑某个文件：`--test tests/compat.test.js`。
