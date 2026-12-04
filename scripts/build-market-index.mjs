#!/usr/bin/env node
// Regenerates market/index.json from package.json.
//
//   node scripts/build-market-index.mjs           # timestamp = now
//   node scripts/build-market-index.mjs --npm     # timestamp = npm publish time
//
// Existing versions in market/index.json are preserved, so publishing 0.2.0
// keeps the 0.1.0 entry. Run this after `npm publish`, then republish the
// package (or commit market/index.json) so the index URL serves the new file.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const TITLE = { en: 'Git Branch Indicator', zh: 'Git 分支指示器' }
const DESCRIPTION = {
  en: 'Shows the git branch of the current workspace and of each first-level subdirectory above the composer, and stays hidden when none of them is a repository.',
  zh: '在输入框上方显示当前工作区及每个一级子目录的 Git 分支；都不是仓库时整条隐藏。',
}

function npmPublishTimes(name) {
  try {
    const raw = execFileSync('npm', ['view', name, 'time', '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    })
    const parsed = JSON.parse(raw)
    // npm view --json returns a one-element array; unwrap it before reading.
    const times = Array.isArray(parsed) ? parsed[0] : parsed
    return times !== null && typeof times === 'object' ? times : {}
  } catch {
    return {}
  }
}

const indexPath = join(root, 'market', 'index.json')
let previous
try {
  previous = JSON.parse(readFileSync(indexPath, 'utf8'))
} catch {
  previous = undefined
}

const oldPlugin = previous?.plugins?.find((entry) => entry.name === pkg.name)

// --npm pulls every already-published version from the registry, so the index
// stays complete even when the committed market/index.json lags behind. When
// the registry answers, it is the source of truth: a committed entry for a
// version that was never published must not be offered to users.
const useNpm = process.argv.includes('--npm')
const npmTimes = useNpm ? npmPublishTimes(pkg.name) : {}
const registryAnswered = Object.keys(npmTimes).length > 0

const versions = new Map()
if (!registryAnswered) {
  for (const version of oldPlugin?.versions ?? []) versions.set(version.version, version)
}

if (useNpm) {
  for (const [version, iso] of Object.entries(npmTimes)) {
    // Skip prereleases: `0.0.0-stage` is npm's staged-publishing placeholder,
    // and a `-beta.1` release is not what a stable index should offer.
    if (version.includes('-')) continue
    if (!/^\d+\.\d+\.\d+$/.test(version) || versions.has(version)) continue
    versions.set(version, {
      version,
      publishTimestamp: Math.floor(new Date(iso).getTime() / 1000),
      source: { type: 'npm' },
      ...(pkg.engines?.dsh ? { engines: { dsh: pkg.engines.dsh } } : {}),
    })
  }
}

const explicit = useNpm && npmTimes[pkg.version]
  ? Math.floor(new Date(npmTimes[pkg.version]).getTime() / 1000)
  : undefined
const publishTimestamp = explicit ?? Math.floor(Date.now() / 1000)

const repoUrl = String(pkg.repository?.url ?? '')
  .replace(/^git\+/, '')
  .replace(/\.git$/, '')
const repoDirectory = pkg.repository?.directory

versions.set(pkg.version, {
  version: pkg.version,
  publishTimestamp,
  source: { type: 'npm' },
  ...(pkg.engines?.dsh ? { engines: { dsh: pkg.engines.dsh } } : {}),
})

const plugin = {
  name: pkg.name,
  title: TITLE,
  description: DESCRIPTION,
  icon: 'icons/git-branch.svg',
  author: typeof pkg.author === 'string' ? pkg.author : pkg.author?.name,
  ...(pkg.homepage ? { homepage: pkg.homepage } : {}),
  ...(repoUrl ? { repository: { url: repoUrl, ...(repoDirectory ? { directory: repoDirectory } : {}) } } : {}),
  metadata: {
    keywords: pkg.keywords ?? [],
  },
  versions: [...versions.values()].sort((a, b) => (a.version < b.version ? 1 : -1)),
}

for (const key of Object.keys(plugin)) {
  if (plugin[key] === undefined) delete plugin[key]
}

const index = {
  format: 1,
  title: { en: 'admxj DSH plugins', zh: 'admxj 的 DSH 插件' },
  plugins: [plugin],
}

mkdirSync(join(root, 'market', 'icons'), { recursive: true })
copyFileSync(join(root, 'icon.svg'), join(root, 'market', 'icons', 'git-branch.svg'))
writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`)

console.log(`wrote ${indexPath}`)
console.log(`  ${pkg.name}@${pkg.version} published ${new Date(publishTimestamp * 1000).toISOString()}`)
console.log(`  ${versions.size} version(s) listed`)
console.log('\nindex URL after publishing:')
console.log(`  https://cdn.jsdelivr.net/npm/${pkg.name}@${pkg.version}/market/index.json`)
