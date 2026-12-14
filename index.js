/**
 * Host half of the git-branch indicator.
 *
 * The browser cannot read the filesystem or run git, so this half resolves the
 * Session working directory from the Session record and probes repositories
 * through the subprocess capability. The client only ever sends a sessionId:
 * the directory is never accepted from the wire, so a compromised page cannot
 * use this channel to inspect arbitrary paths.
 */
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** Logical RPC channel owned by this plugin. */
const CHANNEL = '/local-git-branch'
/** How long one directory inspection stays reusable. */
const CACHE_MS = 5000
/** Upper bound on first-level directories probed per inspection. */
const MAX_CHILDREN = 80
/** Concurrent git probes for child directories. */
const CONCURRENCY = 8
/** Per-command ceiling; a hanging git must not pin the request. */
const GIT_TIMEOUT_MS = 1500
/** Whole-inspection ceiling. */
const TOTAL_TIMEOUT_MS = 5000
/** In-memory stdout cap for one git command. */
const MAX_STDOUT = 8192

export const inject = ['connection', 'webServer', 'sessionQuery', 'subprocess']

/**
 * Register the RPC channel and the git probes behind it.
 * @param ctx - Host context carrying Connection, Session reads, and subprocess.
 */
export function apply(ctx) {
  /** Resolved git executable, memoized; a failure is retried by the next call. */
  let executable
  /** Inspected directories keyed by working directory. */
  const cache = new Map()
  /** In-flight inspections keyed by working directory. */
  const pending = new Map()

  /**
   * Resolve the git executable through the subprocess capability.
   * @param signal - caller lifetime.
   * @returns the absolute executable path.
   */
  async function gitPath(signal) {
    if (executable !== undefined) return executable
    executable = await ctx.subprocess.resolveExecutable('git', undefined, signal)
    return executable
  }

  /**
   * Run one git command with prompts, optional locks, and ambient config disabled.
   *
   * stdout is captured even for a non-zero exit: git writes useful lines before
   * failing (an unborn branch prints the work tree and `HEAD`, then exits 128).
   * @param cwd - directory the command runs in.
   * @param args - git arguments, never shell-interpreted.
   * @param signal - caller lifetime.
   * @returns exit code and trimmed stdout; spawn failures report code -1.
   */
  async function runGit(cwd, args, signal) {
    try {
      const bin = await gitPath(signal)
      const handle = ctx.subprocess.spawn({
        argv: [bin, ...args],
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: MAX_STDOUT },
          stderr: { maxBytes: 1024 },
        },
        graceMs: 200,
        signal: AbortSignal.any([signal, AbortSignal.timeout(GIT_TIMEOUT_MS)]),
        env: {
          GIT_CONFIG_COUNT: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
        },
      })
      const outcome = await handle.done
      const collected = handle.collected.stdout?.readFrom(0)
      const stdout = collected === undefined ? '' : collected.text.trim()
      if (outcome === undefined) return { code: -1, stdout }
      return { code: outcome.exitCode, stdout }
    } catch {
      return { code: -1, stdout: '' }
    }
  }

  /**
   * Ask git whether a directory is inside a work tree and on which branch.
   *
   * One `rev-parse` yields both facts. A detached or unborn HEAD reports `HEAD`
   * here, so the branch is resolved separately: `symbolic-ref` still names the
   * branch of an unborn repository, and a short commit id stands in when the
   * head is genuinely detached.
   * @param cwd - directory to ask git about.
   * @param signal - caller lifetime.
   * @returns repository root plus branch facts, or null outside a work tree.
   */
  async function probe(cwd, signal) {
    const result = await runGit(cwd, ['rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'], signal)
    const lines = result.stdout.split('\n').map(line => line.trim()).filter(line => line !== '')
    const root = lines[0]
    if (root === undefined || root === '') return null

    let branch = lines[1] === undefined || lines[1] === '' ? null : lines[1]
    let detached = false
    if (branch === null || branch === 'HEAD') {
      const symbolic = await runGit(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], signal)
      if (symbolic.code === 0 && symbolic.stdout !== '') {
        branch = symbolic.stdout
      } else {
        const revision = await runGit(cwd, ['rev-parse', '--short', 'HEAD'], signal)
        branch = revision.code === 0 && revision.stdout !== '' ? revision.stdout : null
        detached = branch !== null
      }
    }
    return { root, branch, detached }
  }

  /** Resolve symlinks for a path, tolerating a missing path. */
  async function canonical(path) {
    try {
      return await realpath(path)
    } catch {
      return path
    }
  }

  /**
   * Inspect one working directory: its own repository and the first-level
   * subdirectories that are repository roots in their own right.
   * @param cwd - absolute working directory.
   * @returns the wire value rendered by the client.
   */
  async function inspect(cwd) {
    const stop = AbortSignal.timeout(TOTAL_TIMEOUT_MS)
    const self = await probe(cwd, stop)
    const repo = self === null
      ? null
      : {
          root: self.root,
          name: basename(cwd) === '' ? cwd : basename(cwd),
          branch: self.branch,
          detached: self.detached,
        }

    /** @type {{name: string, branch: string|null, detached: boolean}[]} */
    const children = []
    let truncated = false

    try {
      const entries = await readdir(cwd, { withFileTypes: true })
      /** @type {{name: string, dir: string, real: string}[]} */
      const candidates = []
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const dir = join(cwd, entry.name)
        try {
          await stat(join(dir, '.git'))
        } catch {
          continue
        }
        candidates.push({ name: entry.name, dir, real: await canonical(dir) })
        if (candidates.length > MAX_CHILDREN) break
      }
      truncated = candidates.length > MAX_CHILDREN
      const selected = candidates.slice(0, MAX_CHILDREN)

      for (let start = 0; start < selected.length; start += CONCURRENCY) {
        const chunk = selected.slice(start, start + CONCURRENCY)
        const settled = await Promise.all(chunk.map(async candidate => {
          const found = await probe(candidate.dir, stop)
          // A subdirectory nested in an enclosing repository is not its own
          // repository root; only a matching top level makes it a sibling repo.
          if (found === null || await canonical(found.root) !== candidate.real) return null
          return { name: candidate.name, branch: found.branch, detached: found.detached }
        }))
        for (const item of settled) if (item !== null) children.push(item)
      }
    } catch {
      // A missing or unreadable working directory simply has no children.
    }

    children.sort((left, right) => left.name.localeCompare(right.name))
    return { cwd, repo, children, truncated }
  }

  /**
   * Reuse a recent inspection, or join the one already running.
   * @param cwd - absolute working directory.
   * @returns the wire value for that directory.
   */
  function inspectCached(cwd) {
    const hit = cache.get(cwd)
    if (hit !== undefined && Date.now() - hit.at < CACHE_MS) return Promise.resolve(hit.value)
    const running = pending.get(cwd)
    if (running !== undefined) return running

    const work = inspect(cwd)
      .catch(() => ({ cwd, repo: null, children: [], truncated: false }))
      .then(value => {
        cache.set(cwd, { at: Date.now(), value })
        return value
      })
      .finally(() => pending.delete(cwd))

    pending.set(cwd, work)
    if (cache.size > 100) {
      const oldest = cache.keys().next()
      if (!oldest.done) cache.delete(oldest.value)
    }
    return work
  }

  /**
   * Read the effective working directory of one Session without attaching it.
   * @param sessionId - Session identity.
   * @returns the absolute working directory.
   */
  async function sessionCwd(sessionId) {
    const observation = await ctx.sessionQuery.observeSession(sessionId)
    try {
      const values = observation.projections === undefined ? undefined : observation.projections.values
      const projected = values === undefined ? undefined : values.workingDirectory
      const cwd = projected ?? (observation.header === undefined ? undefined : observation.header.cwd)
      if (typeof cwd !== 'string' || cwd === '') {
        throw new Error('this Session has no working directory')
      }
      return cwd
    } finally {
      const release = observation[Symbol.asyncDispose] ?? observation[Symbol.dispose]
      if (typeof release === 'function') {
        try {
          await release.call(observation)
        } catch {
          // Releasing a read lease is best-effort.
        }
      }
    }
  }

  /**
   * Answer one endpoint on the plugin channel.
   * @param endpoint - channel-relative endpoint name.
   * @param payload - decoded request payload.
   * @param signal - caller lifetime.
   * @returns an endpoint result envelope.
   */
  async function handle(endpoint, payload, signal) {
    if (endpoint !== 'info') {
      return {
        ok: false,
        error: { code: 'git-branch/unknown-endpoint', message: `unknown endpoint "${String(endpoint)}"`, details: {} },
      }
    }
    const sessionId = payload !== null && payload !== undefined && typeof payload === 'object'
      && typeof payload.sessionId === 'string'
      ? payload.sessionId
      : ''
    if (sessionId === '' || sessionId.length > 200) {
      return {
        ok: false,
        error: { code: 'git-branch/invalid-session', message: 'a sessionId is required', details: {} },
      }
    }
    try {
      const cwd = await sessionCwd(sessionId)
      return { ok: true, value: await inspectCached(cwd) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, error: { code: 'git-branch/failed', message, details: {} } }
    }
  }

  // Register on the Connection RPC registry rather than as a bare HTTP prefix:
  // the RPC bridge carries the browser's own credentials and origin handling, so
  // the client works both on the plain Web origin and on the desktop `dsh-app:`
  // shell. `webServer` stays in the inject list because the channel needs it.
  ctx.effect(() => ctx.connection.rpc.handle(CHANNEL, (endpoint, payload, signal, peer) => {
    if (peer.principal.kind !== 'owner') {
      return Promise.resolve({
        ok: false,
        error: { code: 'git-branch/forbidden', message: 'owner access is required', details: {} },
      })
    }
    return handle(endpoint, payload, AbortSignal.any([signal, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]))
  }), 'git-branch: rpc channel')

  ctx.effect(() => () => {
    cache.clear()
    pending.clear()
  }, 'git-branch: probe cache')
}
