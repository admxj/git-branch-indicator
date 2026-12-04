# 发布流程

这个包是一个 DSH bundle（组合包）。发布它需要两样东西：

1. 一个公开的 npm 包（DSH 用 pnpm 安装它）；
2. 一份插件索引 `market/index.json`，让「插件 → 发现」能搜到它。

DSH 没有内置官方市场，从 0.2.1 起「发现」页默认为空，靠用户添加索引源。索引源就是一个
HTTPS 可访问的 JSON 文件。

## 前置条件

- GitHub 仓库：`git-branch-indicator`。仓库 About 里加 topic `dsh-plugin`
  和 `deepseek-harness`，社区索引站会按 topic 抓取。
- npm 账号（已开启 2FA）。
- 首次发布需要一次 npm 写权限凭证（本机 `npm login` 或临时 token）；发布成功后配置
  Trusted Publishing，之后 CI 不再需要任何长期 token。
- Node.js 18+（仅本地跑校验脚本时需要）。

## 打 tag 自动发布

发布流程由 [`.github/workflows/publish.yml`](.github/workflows/publish.yml) 负责，触发条件是
推送 `v*` 标签：

```sh
npm version patch          # 或 minor / major，会改 package.json 并打 v0.1.1 标签
git push --follow-tags     # 推送提交和标签，Actions 开始发布
```

也可以直接在 GitHub 上 **Draft a new release**，新建 `v0.1.1` 标签发布——同样是推送标签，
会触发同一个 workflow。

workflow 依次做这些事：

1. 校验标签 `v0.1.1` 与 `package.json` 的 `version` 一致，不一致直接失败；
2. `node --check` 三个 JS 文件；
3. 运行 `scripts/build-market-index.mjs --npm` 重新生成 `market/index.json`：合并仓库里已有的记录，
   并从 npm registry 补齐所有已发布版本（这样仓库里的索引文件滞后也不会丢版本）；
4. 升级 npm 到 ≥ 11.5.1（Trusted Publishing 的要求），并准备 Node 22；
5. `npm publish --access public --provenance`：workflow 已有 `id-token: write`，
   npm 会拿 GitHub 的 OIDC 令牌换取短期发布凭证，并自动生成供应链证明。

> `--provenance` 要求仓库是**公开**的。私有仓库请去掉 `--provenance`，并注意私有仓库的
> Trusted Publishing 同样可用。

## 首次发布

包第一次发布时在 npm 上还不存在，无法绑定 Trusted Publishing，所以首版需要一次凭证。二选一：

**A. 本地发布（最简单）**

```sh
npm login --registry=https://registry.npmjs.org
npm publish --access public --registry=https://registry.npmjs.org
```

注意两点：

- `--registry` 不能省：本机默认 registry 是 npmmirror，`npm publish` 会发到镜像并报 ENEEDAUTH；
- 本地不要加 `--provenance`：npm 只在 CI（GitHub Actions 等）里生成证明，本地会报
  `Automatic provenance generation not supported for provider: null`。
- 账号开了 2FA 时，publish 会要求一次性密码（EOTP）。在终端里直接跑会打开浏览器授权；
  脚本里非交互执行会失败。

**B. 走 CI（临时 token）**

1. 建一个 Granular Access Token：Read and write + Bypass 2FA + All packages（首版还没有具体包可选）；
2. 存成仓库 secret `NPM_TOKEN`；
3. `git tag v0.1.0 && git push origin v0.1.0`；
4. 发布成功后按下一节配置 Trusted Publishing，然后**删除 `NPM_TOKEN` secret**——之后
   workflow 的 `env` 为空，npm 自动走 OIDC。

## 配置 Trusted Publishing

首次发布后，在 npm 包页面绑定仓库：

1. 打开 `https://www.npmjs.com/package/dsh-plugin-git-branch/access`（或包页 → Settings →
   **Trusted publishing**）；
2. 点 **Add trusted publisher**，Publisher 选 **GitHub Actions**；
3. 填：Organization/user `admxj`、Repository `git-branch-indicator`、Workflow `publish.yml`，
   Environment 留空；
4. 在 **Allowed actions / Permissions** 里，除了默认的 `npm stage publish`，**还要勾上
   `npm publish`**；
5. 保存。

> ⚠️ 2026-09-03 之后新建的 Trusted Publisher 默认只授予 `npm stage publish`。只勾这一项时，
> CI 里直接 `npm publish` 会报 `403 ... OIDC permission denied for this action`，而
> provenance 签名看起来是成功的——很容易误判成 workflow 问题。把 `npm publish` 也勾上即可，
> 不需要重新打标签，重跑失败的任务就行。

绑定后，workflow 里不需要 `NODE_AUTH_TOKEN` 也能发布，凭证是每次运行现签的短期令牌。

> 前提：workflow 必须用 Node ≥ 22.14 与 npm ≥ 11.5.1（已在 workflow 里处理），并且运行在
> GitHub Actions 的官方 runner 上。

### 索引什么时候更新

`market/index.json` 随包发布，所以每次发版 jsDelivr 上的索引自动更新，用户添加的是同一个 URL：

```
https://cdn.jsdelivr.net/npm/dsh-plugin-git-branch@latest/market/index.json
```

索引里的 `publishTimestamp` 是 CI 构建时间（早于实际上传几十秒），对展示“发布时间”足够准确。

## 手动兜底

CI 不可用时：

```sh
node scripts/build-market-index.mjs
npm pack --dry-run
npm login --registry=https://registry.npmjs.org
npm publish --access public
```

注意 npm 不允许覆盖同一版本；已发布过的版本只能提升版本号再发。

## 验证索引

推给用户之前，用 DSH 自带的校验器跑一遍：

```sh
DSH_DIR="/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai"
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  -e "const m=require('$DSH_DIR/dsh-plugin-market-index');const fs=require('fs');try{m.parseMarketIndex(JSON.parse(fs.readFileSync('market/index.json','utf8')),'https://example.com/market/index.json');console.log('index valid')}catch(e){console.error(e.name,e.path,e.reason);process.exit(1)}"
```

## 用户怎么安装

1. DSH → **插件** → **实验性插件** → 打开 **自定义插件索引**；
2. 切到 **发现** → **添加索引源**，粘贴：

   ```
   https://cdn.jsdelivr.net/npm/dsh-plugin-git-branch@latest/market/index.json
   ```

3. 搜索 “Git 分支” 并安装。

索引源按 profile 保存，用户也可以直接把这个 URL 分享给同事。

## 扩大曝光

- GitHub 仓库加 topic `dsh-plugin`；
- 提交到社区索引：[dpharness.com/market](https://dpharness.com/market)、
  [dshmarket.com](https://dshmarket.com/zh/)、[dshopen.org](https://dshopen.org/zh/)；
- 官方格式文档：
  [Plugin indexes](https://deepseek-harness.github.io/deepseek-harness/en/guide/plugin-market)。

## 常见拒绝原因

| 现象 | 原因 |
|---|---|
| 索引整份被拒，提示 JSON 路径 | 格式违规，例如 `metadata.category` 引用了未在 `metadata.categories` 声明的 id |
| 安装时提示不兼容 | 包内 `engines.dsh` 与运行版本不符，或索引里的 `engines.dsh` 比包内更宽松 |
| 安装后插件 `failed` | 包缺 `dsh.bundle.patch`、入口文件不在 `files` 里，或 Host 端 `inject` 缺少依赖 |
| 索引源添加不了 | URL 不是 http(s)、带凭据或 `#` 片段，或 Host 不支持保存（没有 profile） |
| CI 报 `403 OIDC permission denied` | Trusted Publisher 只授予了 `npm stage publish`，需在 Edit 里同时勾上 `npm publish` |
| 发现页里出现 `0.0.0-stage` | npm staged publishing 的占位版本；构建脚本已过滤，若仍出现清一次索引缓存 |
| workflow 失败并提示 tag 与 version 不一致 | 用的是 `npm version` 生成的标签，或改了版本号没重新打 tag |
