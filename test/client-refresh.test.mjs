import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT_SOURCE = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const SESSION = 'session-test'
const VALUE = {
  cwd: '/tmp/workspace',
  repo: { name: 'workspace', branch: 'main', detached: false },
  children: [],
}

/** Let every Promise continuation in the VM finish before asserting. */
async function flushPromises() {
  await new Promise(resolve => setImmediate(resolve))
}

/** Small deterministic clock: only the refresh/background timers are used. */
function createClock() {
  let now = 0
  let nextId = 1
  const tasks = new Map()

  function schedule(fn, delay, interval) {
    const id = nextId++
    tasks.set(id, { at: now + Math.max(0, Number(delay) || 0), fn, interval })
    return id
  }

  return {
    setTimeout(fn, delay) {
      return schedule(fn, delay, 0)
    },
    clearTimeout(id) {
      tasks.delete(id)
    },
    setInterval(fn, delay) {
      return schedule(fn, delay, Math.max(1, Number(delay) || 0))
    },
    clearInterval(id) {
      tasks.delete(id)
    },
    async advance(ms) {
      const target = now + ms
      for (;;) {
        let dueId = null
        let dueTask = null
        for (const [id, task] of tasks) {
          if (task.at <= target && (dueTask === null || task.at < dueTask.at)) {
            dueId = id
            dueTask = task
          }
        }
        if (dueTask === null) break
        tasks.delete(dueId)
        now = dueTask.at
        dueTask.fn()
        if (dueTask.interval > 0) {
          tasks.set(dueId, { ...dueTask, at: now + dueTask.interval })
        }
        await flushPromises()
      }
      now = target
      await flushPromises()
    },
  }
}

/**
 * Evaluate client.js with just enough React/DOM runtime to render BranchBar.
 * The real component and its timing/state logic are under test; only React
 * rendering and the Host RPC load function are replaced.
 */
function mountBranchBar({ load }) {
  const clock = createClock()
  const styles = []
  let definition = null

  const window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
    addEventListener() {},
    removeEventListener() {},
  }
  const document = {
    visibilityState: 'visible',
    createElement() {
      return {
        setAttribute() {},
        remove() {},
      }
    },
    head: {
      append(style) {
        styles.push(style)
      },
    },
  }

  const context = vm.createContext({
    window,
    document,
    console,
    setTimeout: (...args) => clock.setTimeout(...args),
    clearTimeout: (...args) => clock.clearTimeout(...args),
    setInterval: (...args) => clock.setInterval(...args),
    clearInterval: (...args) => clock.clearInterval(...args),
  })
  vm.runInContext(CLIENT_SOURCE, context, { filename: 'client.js' })
  assert.ok(definition, 'client.js did not register a module')

  const hooks = []
  let hookIndex = 0

  function useState(initial) {
    const index = hookIndex++
    if (!(index in hooks)) {
      hooks[index] = typeof initial === 'function' ? initial() : initial
    }
    const setState = next => {
      hooks[index] = typeof next === 'function' ? next(hooks[index]) : next
    }
    return [hooks[index], setState]
  }

  function useRef(initial) {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = { current: initial }
    return hooks[index]
  }

  function useEffect(effect, deps) {
    const index = hookIndex++
    const previous = hooks[index]
    const changed = previous === undefined
      || !Array.isArray(deps)
      || deps.some((dep, i) => !Object.is(dep, previous.deps[i]))
    if (!changed) return
    if (previous && typeof previous.cleanup === 'function') previous.cleanup()
    const cleanup = effect()
    hooks[index] = { deps, cleanup }
  }

  function createElement(type, config, ...children) {
    const props = { ...(config || {}) }
    if (children.length === 1) props.children = children[0]
    if (children.length > 1) props.children = children
    return { type, props }
  }

  const React = {
    createElement,
    useState,
    useRef,
    useEffect,
  }

  const plugin = definition.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })

  let registered = null
  plugin.apply({
    locale: { register() {} },
    effect(fn) {
      return fn()
    },
    slots: {
      inject(_name, initialize) {
        initialize()
      },
      register(_meta, component) {
        registered = component
        return () => {}
      },
    },
    connection: { rpc: { call: load } },
  })
  assert.equal(typeof registered, 'function', 'BranchBar was not registered')

  function render() {
    hookIndex = 0
    const tree = registered({
      sessionId: SESSION,
      t: key => key,
      load,
    })
    assert.equal(hookIndex, hooks.length, 'render changed the number of hooks')
    return tree
  }

  function unmount() {
    for (const hook of hooks) {
      if (hook && typeof hook.cleanup === 'function') hook.cleanup()
    }
  }

  return { clock, render, unmount, styles }
}

function findByClass(node, className) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByClass(child, className)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  const classes = node.props && node.props.className
  if (typeof classes === 'string' && classes.split(/\s+/).includes(className)) {
    return node
  }
  return findByClass(node.props && node.props.children, className)
}

function refreshButton(tree) {
  const button = findByClass(tree, 'dgb-refresh')
  assert.ok(button, 'refresh button is not rendered')
  return button
}

test('a quick manual refresh remains visible for the minimum spin window', async t => {
  const harness = mountBranchBar({ load: async () => VALUE })
  t.after(() => harness.unmount())

  let tree = harness.render()
  await flushPromises()
  await harness.clock.advance(550)
  tree = harness.render()
  assert.equal(refreshButton(tree).props['data-busy'], '0')

  refreshButton(tree).props.onClick()
  tree = harness.render()
  assert.equal(refreshButton(tree).props['data-busy'], '1')

  // The RPC has already resolved, but the click feedback must not vanish
  // before the user can perceive it.
  await flushPromises()
  tree = harness.render()
  assert.equal(refreshButton(tree).props['data-busy'], '1')

  await harness.clock.advance(549)
  tree = harness.render()
  assert.equal(refreshButton(tree).props['data-busy'], '1')

  await harness.clock.advance(1)
  tree = harness.render()
  assert.equal(refreshButton(tree).props['data-busy'], '0')
})

test('the refresh icon makes one full turn during the minimum spin window', async t => {
  const harness = mountBranchBar({ load: async () => VALUE })
  t.after(() => harness.unmount())
  harness.render()

  const css = harness.styles.map(style => style.textContent).join('\n')
  assert.match(css, /\.dgb-refresh\[data-busy='1'\] svg\{animation:dgb-spin \.55s linear infinite;\}/)
})

test('the refresh animation respects reduced-motion preferences', async t => {
  const harness = mountBranchBar({ load: async () => VALUE })
  t.after(() => harness.unmount())
  harness.render()

  const css = harness.styles.map(style => style.textContent).join('\n')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(css, /\.dgb-refresh\[data-busy='1'\] svg\{animation:none;\}/)
})
