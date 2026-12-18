# 发布清单（GitHub Actions 自动发布）

> 发布渠道：推送 `v*` tag → GitHub Actions 测试 → 自动发布到 npm。
> 当前已发布：`@kaijerome/dsh-tools-access@0.1.1`（公开，npm `latest`）。
> `0.1.0`、`0.1.1` 是切换到自动流程前的历史手动发布版本，**不要再次推送 `v0.1.0` / `v0.1.1`**。
> 从本流程启用起，**不再在本地执行 `npm publish`**。

## 1. 工作流

- 文件：`.github/workflows/publish.yml`
- 触发：`push` 名字匹配 `v*` 的 tag，例如 `v1.2.3`。
- Runner：`ubuntu-latest`，`actions/setup-node@v4`，`node-version: '20'`，registry `https://registry.npmjs.org`。
- 发布顺序与门禁：
  1. 校验 `package.json` 的 `version` 是合法 semver（可带 prerelease/build 标识）。
  2. 校验 `GITHUB_REF_NAME` 精确等于 `v` + `package.json` 的 `version`。
  3. 查询公共 npm registry 的 `包名/版本`：`404` 才继续；`200`（已存在）或其他状态码都失败。
  4. `npm ci`（依赖 `package-lock.json`，必须提交且与 `package.json` 同步）。
  5. `npm test`；测试失败时后续步骤不会运行，因此不会发布。
  6. 使用 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` 执行 `npm publish --access public`。
     本包是 scoped 包（`@kaijerome/...`），必须带 `--access public`。
- 工作流只申请 `contents: read`，token 只在发布步骤通过环境变量注入；不写入仓库、日志或构建产物。
- 手动在本地执行 `npm publish` 已废弃，本地 npm token 不参与 CI 发布。

## 2. GitHub secret 配置与轮换

`NPM_TOKEN` 已在仓库 **Settings → Secrets and variables → Actions** 中配置；GitHub 仅保存加密后的值，不能回读。

1. 打开 GitHub 仓库 `jeromekai/dsh-tools-access` → **Settings → Secrets and variables → Actions** → **Secrets**。
2. 在 npm 账号 `kaijerome` 创建 **Granular Access Token**：
   - 权限选 **Read and write (publish and stage)**；
   - 只选择 `@kaijerome` 作用域，不要给全账号写权限；
   - CI 无交互式 OTP，需勾选 **Bypass 2FA**；
   - npm 对写权限令牌上限为 **90 天**（默认 7 天），不能设置到 2036 年之类的长期有效期；
   - npm 页面警告：可直接发布的 bypass 2FA 令牌将在 **2027 年 1 月被强制撤销**，因此应在此之前迁移到 npm Trusted Publishing（GitHub Actions OIDC）或轮换新令牌。
3. 在仓库点 **New repository secret**（已有则更新）：Name 必须为 `NPM_TOKEN`，Secret 填上述令牌明文。
4. 当前（2026-12-19 轮换）令牌名 `dsh-tools-access-ci-20261219`，到期时间 `2027-03-18T17:21:24.864Z`；旧的本机发布令牌已撤销，本机 `~/.npmrc` 中的旧凭据已移除。轮换后以 npm 令牌列表的实际到期时间为准。
5. 确认仓库 **Actions** 已启用；首次运行需要允许使用 `actions/checkout@v4` 与 `actions/setup-node@v4`。
6. 不要在本仓库任何文件、提交、issue、聊天记录或 workflow 中写入 token；只保存到上述 GitHub encrypted secret。不要在本机 `~/.npmrc` 保存长期发布令牌。

## 3. 每次发版步骤（本地 PowerShell，仓库根目录）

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
npm view '@kaijerome/dsh-tools-access' dist-tags.latest --json
```

期望版本与 tag 对应，`dist-tags.latest` 指向新版本；公共安装复查可另建空目录执行 `npm install '@kaijerome/dsh-tools-access@<version>'`。

也可用 GitHub CLI（若已安装并登录）：

```powershell
gh run list --workflow publish.yml --limit 5
gh run watch
```

## 5. 常见问题

- **`403 Forbidden` / `401 Unauthorized`**：`NPM_TOKEN` 未配置、过期、没有 `@kaijerome` 写权限，或 granular token 未允许绕过 2FA。更新 GitHub secret，不要改 workflow 里的 token 处理方式。
- **tag 与 version 不一致**：workflow 在安装依赖前就失败。修正 `package.json`（必要时 `package-lock.json`）并重新提交后再创建正确 tag；已推送的错误 tag 需删除后重推。
- **版本已存在**：workflow 在测试前就失败。npm 版本不可覆盖，升级到新的 semver 再发。
- **`npm ci` 失败**：确认 `package-lock.json` 已提交且和 `package.json` 同步。改动依赖或版本后用 npm 10 重新生成锁文件并一并提交。
- **测试失败**：`Install dependencies` 通过后仍会停在 `Run tests`，不会进入 `Publish to npm`。
- **撤回**：npm 已发布版本不可覆盖；72 小时内可在 npm 网页手动 unpublish，之后只能 deprecate。优先发新补丁版本。

## 6. 本地 DSH 开发插件重载验证（与 npm 发版独立）

本地 profile 通过 link 指向工作区源码，验证改包名或本地代码重载后仍正常：

```powershell
cd E:\OwnSpace\dsh-tools-access
node scripts/probes/verify-reload.mjs
```

退出码 `0` = 重载生效且插件运行，`2` = 尚未重载，`1` = 配置有误。该验证不调用 npm publish，也不替代上面的 tag 发布流程。
