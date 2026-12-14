# Git Branch Indicator

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) bundle that shows the git
branch of the selected workspace above the composer, plus the branch of each first-level
subdirectory that is its own repository. When neither the workspace nor any first-level
subdirectory is a repository, the whole line stays hidden.

![preview](docs/preview.svg)

## What it shows

- **Single repository** (`my-app` is a repo): one chip `my-app  feat/login`.
- **Folder of repositories** (`~/workspace` holds many repos): one chip per first-level repo,
  `repo-a  feat/a`, `repo-b  main`, … with `+N` to expand the rest.
- **Nothing** is rendered when no repository is found.

The line refreshes when the session changes and on window focus, and polls every 15 seconds
while the tab is visible. Detached HEADs are labelled instead of failing silently.

## Install

In DeepSeek Harness, open **Plugins → Discover**, add this index source once:

```
https://cdn.jsdelivr.net/npm/dsh-plugin-git-branch@latest/market/index.json
```

then search for "Git 分支" and install. Updating the plugin only requires bumping the npm
version — the index URL stays the same.

Alternatively install it through **Plugins → Install** with the spec
`dsh-plugin-git-branch` (or `npm install dsh-plugin-git-branch`).

The bundle requires DeepSeek Harness 0.2.1 or newer (`engines.dsh`).

## Development

```sh
git clone git@github.com:admxj/git-branch-indicator.git
cd git-branch-indicator
npm install   # no dependencies; only for npm metadata
```

Plain JavaScript, no build step. The Host half talks to git through the `subprocess` service and
answers one authenticated RPC endpoint on the `/local-git-branch` channel; the browser half renders into the
`conversation.input.dock` slot.

```sh
node --check index.js
node --check client.js
node scripts/build-market-index.mjs
```

## License

MIT
