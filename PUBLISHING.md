# 发布流程

这个包是一个 DSH bundle（组合包）。发布它需要两样东西：

1. 一个公开的 npm 包（DSH 用 pnpm 安装它）；
2. 一份插件索引 `market/index.json`，让「插件 → 发现」能搜到它。

DSH 没有内置官方市场，从 0.2.1 起「发现」页默认为空，靠用户添加索引源。索引源就是一个
HTTPS 可访问的 JSON 文件。

## 前置条件

- GitHub 仓库：`git-branch-indicator`。仓库 About 里加 topic `dsh-plugin`
  和 `deepseek-harness`，社区索引站会按 topic 抓取。
- npm 账号，并且仓库 Settings → Secrets and variables → Actions 里有 `NPM_TOKEN`。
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
4. `npm publish --access public --provenance`，用 `NPM_TOKEN` 认证，并附带 npm 供应链证明。

> `--provenance` 要求仓库是**公开**的，并且 workflow 里有 `id-token: write`（已配置）。私有仓库
> 请把这一步改成 `npm publish --access public`。

### 一次性配置 NPM_TOKEN

1. npm → Access Tokens → Generate New Token → **Automation**（发布用，可绕过 2FA）；
2. 复制 token，GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret，
   名称 `NPM_TOKEN`；
3. 不需要在本机 `npm login`，CI 会用这个 token 发布。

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
| workflow 失败并提示 tag 与 version 不一致 | 用的是 `npm version` 生成的标签，或改了版本号没重新打 tag |
