// Guards the one mistake that only shows up on a fresh install: the bundle
// patch naming a package other than this one.
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const patch = readFileSync(new URL('cordis.patch.yml', root), 'utf8')

const names = [...patch.matchAll(/^\s*name:\s*['"]?([^'"\s#]+)['"]?/gmu)].map((m) => m[1])
if (names.length === 0) throw new Error('cordis.patch.yml declares no entry name')
for (const name of names) {
  if (name !== pkg.name) {
    throw new Error(`cordis.patch.yml entry "name: ${name}" must equal package name "${pkg.name}"`)
  }
}

// The client bundle is shipped as-is (no build step), so its registration id
// must match the package name the page shell derives from the bundle.
const client = readFileSync(new URL('client.js', root), 'utf8')
const registered = /__ModuleLoader__\.load\(\{\s*id:\s*['"]([^'"]+)['"]/u.exec(client)?.[1]
if (registered !== pkg.name) {
  throw new Error(`client.js registers "${registered}" but the package name is "${pkg.name}"`)
}

for (const locale of ['locale/en.json', 'locale/zh.json']) {
  try {
    const text = readFileSync(new URL(locale, root), 'utf8')
    JSON.parse(text)
  } catch (error) {
    throw new Error(`${locale} is missing or not valid JSON: ${error.message}`)
  }
}

console.log(`bundle patch ok: ${pkg.name}@${pkg.version}`)
