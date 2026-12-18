# 发布清单（发布前逐项确认）

> 目标：把 `@kaijerome/dsh-tools-access` 发布到 npm + GitHub。
> 当前状态：**已发布** `@kaijerome/dsh-tools-access@0.1.1`（npm `latest`，公开包，2026-12-19 00:49:48 CST）。
> 进度：GitHub 已建仓并推送；本地包名与 profile 已切换到 `@kaijerome/dsh-tools-access`，重载验证通过；npm 已由账号 `kaijerome` 发布 `0.1.0`（历史版本）和 `0.1.1`（当前 latest）。
> 版本说明：`0.1.1` 基于 `e230562`，包含 `2a33c52` 的 browser/CUA 与重载会话连续性修复；tarball SHA-1 `18849afa47e4c2b635833d4513379e21dd625f08`。

---

## 第 1 步：GitHub 建仓并推送

### 1.1 建仓（二选一）

**方式 A：网页**

1. 打开 https://github.com/new
2. Repository name: `dsh-tools-access`
3. Owner: `jeromekai`
4. 可见性：**建议 Public**
   - 理由：这是**安全门禁**插件，用户必须能审计代码才敢用。私有会直接劝退。
   - 若坚持私有：`npm publish` 后源码仍会公开（npm tarball 含全部源码），私有只剩"自己管理"的作用。
5. **不要**勾选 "Add README / .gitignore / license"（本地已有）
6. 点 Create repository

**方式 B：装 gh CLI 后用命令**

```powershell
winget install GitHub.cli
gh auth login
gh repo create jeromekai/dsh-tools-access --public --source=. --remote=origin --push
```

### 1.2 推送

```powershell
cd E:\OwnSpace\dsh-tools-access
git remote add origin https://github.com/jeromekai/dsh-tools-access.git
git branch -M main
git push -u origin main
```

### 1.3 推送后确认

```powershell
git remote -v
git log --oneline -1
```

**注意**：`package.json` 里的 `repository.url` 我填的是 `https://github.com/jeromekai/dsh-tools-access.git`。若实际仓库名不同，需同步改。

---

## 第 2 步：发布到 npm

### 2.1 前置

```powershell
# 1. 注册/登录 npm（首次需要网页注册 https://www.npmjs.com/signup）
npm login
# 会要求：username / password / email / OTP（若开了 2FA）

# 2. 确认登录
npm whoami    # 应输出 kaijerome
```

本次发布使用 npm 网页 **Access Tokens → Granular Access Token**：勾选 **Bypass 2FA**，
权限为 **Read and write**，范围仅选择包作用域 `@kaijerome`，有效期 7 天
（本次令牌到期时间 `2026-12-25T16:25:33.901Z`）。页面只显示一次令牌明文，
写入本机用户级 npm 配置即可，**不要把令牌提交到仓库或贴进文档**。

### 2.2 发布前自检（必跑）

```powershell
cd E:\OwnSpace\dsh-tools-access
npm run prepublish:check
```

期望输出：`结果：全部就绪，可以发布`（退出码 0）。

若有阻塞项，按提示修复后重跑。

### 2.3 本地验证包内容（强烈建议）

```powershell
npm pack --dry-run
```

`0.1.1` 应看到 26 个文件、包大小 91,998 字节（约 92.0 KB，解包 300,247 字节）。**确认包含**：`index.js`、`lib/`、`cordis.patch.yml`、`icon.svg`、`README.md`、`LICENSE`。

**不该包含**：`tests/`、`scripts/`、`docs/evidence/`、`.live-check-baseline.json`。

### 2.4 发布

```powershell
npm publish --access public
```

**为什么必须 `--access public`**：scoped 包（`@kaijerome/...`）默认是私有的，不加这个参数会发布失败或变成私有包（私有包需要付费账号）。

npm 可能先返回 `202` 和“being processed”。首次发布 `0.1.0` 时注册表暂时只有公开占位版本
`0.0.0-stage`，约 2 分半后 `0.1.0` 才出现；更新发布 `0.1.1` 时 `16:44:39 UTC` 返回 `202`，
`16:49:48 UTC` 才成为 `latest`。`202` 不等于发布失败，应轮询确认 `latest` 与新版本号，
不要对占位版本执行 `unpublish`。

### 2.5 发布后验证

```powershell
npm view @kaijerome/dsh-tools-access
npm view @kaijerome/dsh-tools-access dist.tarball
```

最终结果：`latest` 与 `0.1.1` 均为已发布版本，发布者 `kaijerome`，26 个文件；从公共 npm
重新下载安装后，`index.js`、`lib/intent.js`、`lib/registry.js` 与工作区提交内容逐字节哈希一致。
tarball：https://registry.npmjs.org/@kaijerome/dsh-tools-access/-/dsh-tools-access-0.1.1.tgz

`0.1.0` 仍可安装（不含 `2a33c52` 的修复），新安装应选择 `0.1.1`。

---

## 第 3 步：重载 DSH 并验证

### 3.1 为什么必须重载

把包名从 `@local/dsh-tools-access` 经未发布的 `@jeromek/dsh-tools-access` 最终切换到 `@kaijerome/dsh-tools-access` 后，必须让 profile 的 `dependencies`、`bundles`、`pnpm-lock.yaml` 与 `node_modules` 链接指向同一个新包名，再让运行中的宿主重新加载配置。

**不重载的后果**：插件可能继续用旧名运行，或在新旧包名不一致时无法解析 bundle；改完必须重载并验证。

### 3.2 重载

在 DSH GUI 里重启（或 `Ctrl+Shift+P` → Reload Window，取决于宿主版本）。

### 3.3 验证

```powershell
cd E:\OwnSpace\dsh-tools-access
node scripts/probes/verify-reload.mjs
```

判定 4 条：

| # | 判定 | 期望 |
|---|---|---|
| ① | profile 包名与 package.json 一致 | ✓ |
| ② | link 目标存在 | ✓ |
| ③ | 审计仍有新记录 | ✓ |
| ④ | 审计 ts 晚于 profile 修改时间 | ✓ **这条是重载证据** |

退出码：`0` = 重载成功；`2` = 还没重载；`1` = 配置有错（重载后会加载失败）。

**等待重载时**可以轮询：

```powershell
node scripts/probes/verify-reload.mjs --watch
```

### 3.4 重载后的功能验证（可选，花 1 轮）

```powershell
npm run live:baseline
# 在 GUI 发一条消息，让它调一次工具
npm run live:verify
```

---

## 常见问题

### Q1: npm publish 报 `402 Payment Required`
scoped 包默认私有。加 `--access public`。

### Q2: npm publish 报 `403 Forbidden`
包名已被占用，或 scope 不属于你。检查 `npm whoami` 是否为 `kaijerome`（`@jeromek` scope 属于另一个账号，不能发布）。

### Q3: 重载后插件消失
profile 的 `dependencies` 与 `bundles` 必须与 `package.json` 的 `name` 完全一致。跑 `npm run prepublish:check` 会指出不一致。

### Q4: 想撤回 npm 包
npm 不允许删除已发布版本（72 小时内可 `npm unpublish`，之后只能 `npm deprecate`）。
**发版前务必确认 `npm pack --dry-run` 内容正确。**

### Q5: 要不要同时发 GitHub 和 npm
- **只发 GitHub**：用户 `pnpm add github:jeromekai/dsh-tools-access`，无需 npm 账号
- **只发 npm**：用户 `pnpm add @kaijerome/dsh-tools-access`
- **都发**（推荐）：npm 是主渠道，GitHub 供审计和提 issue

---

## 回滚

```powershell
# 配置回滚（改包名之前的状态已备份）
Copy-Item 'D:\DSHData\.dsh\profiles\desktop\package.json.bak-before-rename-20261218' `
          'D:\DSHData\.dsh\profiles\desktop\package.json' -Force
# 然后重载 DSH

# 代码回滚
cd E:\OwnSpace\dsh-tools-access
git log --oneline          # 找到改包名之前的提交
git reset --hard fca2b3e^  # 回到上一个提交
```
