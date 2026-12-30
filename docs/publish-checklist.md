# 发布清单（GitHub Actions 自动发布）

> 发布渠道：推送 `v*` tag → GitHub Actions 测试 → npm Trusted Publishing（GitHub Actions OIDC）自动发布。
> `1.0.0` 是稳定正式版，发布到 npm `latest`。实际发布版本以 npm `dist-tags` 为准；预发布走 `next`，稳定版走 `latest`。
> `0.1.0`、`0.1.1`、`0.1.2`、`0.1.3` 是早期版本，`0.1.2` 是首次通过 Trusted Publishing 发布的版本；**不要重复推送已有版本的 tag**。
> 从 OIDC 流程启用起，**不再在本地执行 `npm publish`，也不再使用 `NPM_TOKEN` secret**。

## 1. 工作流

- 文件：`.github/workflows/publish.yml`
- 触发：`push` 名字匹配 `v*` 的 tag，例如 `v1.2.3`。
- Runner：`ubuntu-latest`，`actions/checkout@v6`，`actions/setup-node@v6`，`node-version: '24'`，registry `https://registry.npmjs.org`，`package-manager-cache: false`。
- 发布顺序与门禁：
  1. 校验 `package.json` 的 `version` 是合法 semver（可带 prerelease/build 标识）。
  2. 校验 `GITHUB_REF_NAME` 精确等于 `v` + `package.json` 的 `version`。
  3. 查询公共 npm registry 的 `包名/版本`：`404` 才继续；`200`（已存在）或其他状态码都失败。
  4. `npm ci`（依赖 `package-lock.json`，必须提交且与 `package.json` 同步）。
  5. `npm test`、`npm run test:e2e`、`npm run prepublish:check` 和 `npm pack --dry-run --ignore-scripts` 全部成功。测试使用内存账本和策略历史。元数据检查默认不访问本机 profile，可显式设置 `DSH_TOOLS_ACCESS_CHECK_PROFILE` 为测试 profile 的 `package.json` 路径。
  6. 执行 `npm publish --access public --tag "$NPM_DIST_TAG"`，由 npm CLI 通过 GitHub Actions OIDC 发布。含预发布标识的版本使用 `next`，稳定版本使用 `latest`。
- 工作流权限只有 `contents: read` 与 `id-token: write`；不引用 `secrets.NPM_TOKEN` / `NODE_AUTH_TOKEN`，仓库中不保存任何 npm 发布令牌。
- Trusted Publishing 要求 npm CLI ≥ 11.5.1、Node ≥ 22.14.0，所以使用 Node 24。公开仓库发布公开包时自动生成 provenance，无需手动加 `--provenance`。
- 本地执行 `npm publish` 已废弃；不要为本仓库重新创建长期发布令牌。

## 2. Trusted Publishing 配置（已完成）

1. npm 账号 `kaijerome` 已启用 2FA（恢复码由账号本人保存，不写入仓库）。
2. npm 包页面 **@kaijerome/dsh-tools-access → Settings → Trusted Publisher** 已配置 GitHub Actions：
   - Organization or user：`jeromekai`
   - Repository：`dsh-tools-access`
   - Workflow filename：`publish.yml`（只填文件名，必须位于 `.github/workflows/`）
   - Environment name：留空
   - Allowed actions：允许 **npm publish**（`npm stage publish` 为默认权限）
3. Trusted Publisher 新配置须在限定时间内完成一次成功发布以验证绑定；`v0.1.2` 已成功验证，npm 注册表显示 `gitHead=710e2f8`、发布者 `GitHub Actions`、`dist.attestations.provenance.predicateType=https://slsa.dev/provenance/v1`。
4. GitHub 仓库 **Settings → Secrets and variables → Actions** 中 `NPM_TOKEN` 已删除（仓库 secrets 数量为 0）；npm 账号里用于 CI 的 API token 已撤销。不要再创建或保存 `NPM_TOKEN`。
5. 若配置过期或被删除，按 npm 官方文档在包 Settings 重新添加同一 GitHub Actions 连接，并在约 2 天内推一个新版本 tag 完成首次发布验证。

## 3. 每次发版步骤（本地 PowerShell，仓库根目录）

在推送正式 `v1.0.0` 前，用独立 DSH 测试 profile 验收候选版并记录宿主版本和结果：

- 新装及从旧版升级后，确认看板、工具限制、审批通过和取消、预算预留退还正常。
- 两轮纠正后预览新增权限，手动应用并重载，确认第三轮匹配，否定表达不匹配，恢复原覆盖块后不再匹配。
- 核对健康度与调用记录、冷启动和至少 5 次调用后的预测、归档过滤、桌面和窄屏布局。
- 本地执行 `npm run test:mutate`，检查打包清单与回退路径。实机验收未完成时不要推稳定版 tag。

```powershell
cd E:\OwnSpace\dsh-tools-access

# 1) 确保在最新 main 上工作
git switch main
git pull --ff-only

# 2) 修改代码/文档并补测试，然后运行测试
npm test

# 3) 用 semver 升级版本（三选一；--no-git-tag-version 只更新 package.json 与 package-lock.json，不创建本地提交或 tag）
#    patch: 0.1.1 -> 0.1.2；minor: 0.1.1 -> 0.2.0；major: 0.1.1 -> 1.0.0
npm version patch --no-git-tag-version
# npm version minor --no-git-tag-version
# npm version major --no-git-tag-version

# 4) 读取版本并检查 npm 上尚不存在（应返回 404 / E404）
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
Write-Output "待发布版本: $version，待推 tag: $tag"
npm view "@kaijerome/dsh-tools-access@$version" version

# 5) 检查版本/tag 一致且本地尚无同名 tag
if ($tag -ne "v$version") { throw "tag 与 package.json version 不一致" }
git rev-parse -q --verify "refs/tags/$tag" | Out-Null
if ($LASTEXITCODE -eq 0) { throw "本地已存在 tag $tag，请选新的 semver" }

# 6) 提交并先推送 main
git add package.json package-lock.json
git add <本次改动的文件>
git commit -m "chore(release): $version"
git push origin main

# 7) 推送对应 tag，触发自动发布
git tag -a $tag -m "Release $tag"
git push origin $tag
```

说明：若第 4 步返回版本号和元数据而不是 404，说明 npm 上已有该版本；停止并升到新的 semver。若查询报网络错误，先解决网络再发布，不要跳过校验。只推送 `main` 不会触发发布，只有推送 `v*` tag 才会。

## 4. 观察与验收

- 打开 GitHub 仓库 **Actions → Publish to npm**，确认 tag 对应的运行成功（绿色）。
- 失败时查看对应步骤：`Validate tag and unpublished version`、`Install dependencies`、`Run tests`、`Publish to npm` 任一失败，后续发布步骤都不会执行。
- 发布成功后核对 npm：

```powershell
npm view "@kaijerome/dsh-tools-access@$version" name version dist.tarball dist.shasum dist.integrity --json
npm view '@kaijerome/dsh-tools-access' dist-tags --json
```

期望版本与 tag 对应，候选版只更新 `next` 且 `latest` 不变，稳定版更新 `latest`；公共安装复查可另建空目录执行 `npm install '@kaijerome/dsh-tools-access@<version>'`。

也可用 GitHub CLI（若已安装并登录）：

```powershell
gh run list --workflow publish.yml --limit 5
gh run watch
```

## 5. 常见问题

- **`403 Forbidden` / `401 Unauthorized` / `ENEEDAUTH`**：确认 workflow 有 `permissions: id-token: write`、使用 GitHub-hosted runner、Node/npm 版本满足要求，并核对 npm Trusted Publisher 的 owner/repository/workflow filename 与仓库完全一致（大小写敏感）。不要改回 `NPM_TOKEN`。
- **tag 与 version 不一致**：workflow 在安装依赖前就失败。修正 `package.json`（必要时 `package-lock.json`）并重新提交后再创建正确 tag；已推送的错误 tag 需删除后重推。
- **版本已存在**：workflow 在测试前就失败。npm 版本不可覆盖，升级到新的 semver 再发。
- **`npm ci` 失败**：确认 `package-lock.json` 已提交且和 `package.json` 同步。改动依赖或版本后用 Node 24 自带 npm 重新生成锁文件并一并提交。
- **`npm test` 在 Node 24 找不到 `tests` 模块**：Node 24 不接受把目录直接作为 `node --test tests` 的参数；本仓库已改为 `node --test tests/*.test.js`（本地 Windows 与 GitHub Linux runner 均验证通过）。
- **测试失败**：`Install dependencies` 通过后仍会停在 `Run tests`，不会进入 `Publish to npm`。
- **撤回**：npm 已发布版本不可覆盖；72 小时内可在 npm 网页手动 unpublish，之后只能 deprecate。优先发新补丁版本。

## 6. 本地 DSH 开发插件重载验证（与 npm 发版独立）

本地 profile 通过 link 指向工作区源码，验证改包名或本地代码重载后仍正常：

```powershell
cd E:\OwnSpace\dsh-tools-access
node scripts/probes/verify-reload.mjs
```

退出码 `0` = 重载生效且插件运行，`2` = 尚未重载，`1` = 配置有误。该验证不调用 npm publish，也不替代上面的 tag 发布流程。
