/**
 * DSH Start-Up — guarded maintenance run after the plugin loader settles.
 *
 * 1. Apply every pending Purge patch through Purge's own non-interactive CLI.
 * 2. Upgrade updatable third-party plugins through DSH Plugin Manager's native API.
 *    GitHub-hosted bundles use configurable mirrors in priority order; neither
 *    GitHub direct requests nor unlisted fallback mirrors are attempted.
 * 3. Compare the installed DSH version with the official stable feed. Opening
 *    the official updater remains a user decision; this code never installs it
 *    behind that confirmation.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { localDayKey, scheduleDecision } from './settings.js'
import { USER_AGENT } from './version.js'

export const DEFAULT_GITHUB_MIRRORS = Object.freeze([
  'https://edgeone.gh-proxy.org/',
  'https://cdn.gh-proxy.org/',
  'https://hk.gh-proxy.org/',
  'https://gh-proxy.com/',
])
// Official stable feed is only known for Windows hosts; other platforms skip
// the Harness check instead of comparing against the wrong channel.
const OFFICIAL_FEEDS = Object.freeze({
  win32: 'https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml',
})
const FEED_URL = OFFICIAL_FEEDS[process.platform] || null
const SELF_NAMES = new Set(['dsh-start-up', 'dsh-start-up-plugin', '@aaayeaaa-p1ws/dsh-plugin-auto-update'])

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const short = (value, max = 220) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}
const stripAnsi = (text) => String(text).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')

function parseVersion(raw) {
  const text = String(raw ?? '').trim().replace(/^v/i, '').split('+')[0]
  const dash = text.indexOf('-')
  const core = dash === -1 ? text : text.slice(0, dash)
  const pre = dash === -1 ? '' : text.slice(dash + 1)
  if (!/^\d+(?:\.\d+){0,3}$/.test(core)) return null
  return { core: core.split('.').map(Number), pre: pre ? pre.split('.') : [] }
}

function compareVersion(a, b) {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length, 3); i++) {
    const d = (pa.core[i] || 0) - (pb.core[i] || 0)
    if (d) return d < 0 ? -1 : 1
  }
  if (!pa.pre.length && !pb.pre.length) return 0
  if (!pa.pre.length) return 1
  if (!pb.pre.length) return -1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    if (pa.pre[i] === undefined) return -1
    if (pb.pre[i] === undefined) return 1
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

export class RoundBudgetError extends Error {
  constructor(message = 'GitHub 检查已达到本轮总时限') {
    super(message)
    this.name = 'RoundBudgetError'
    this.code = 'round-budget'
  }
}

function httpText(url, options = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let target
    try { target = new URL(url) } catch (error) { reject(error); return }
    const headers = { 'user-agent': USER_AGENT, accept: 'application/json,text/plain,*/*', ...(options.headers || {}) }
    if (options.signal?.aborted) { reject(options.signal.reason || new Error('aborted')); return }
    const req = https.get(target, { headers, timeout: options.timeoutMs || 15000, signal: options.signal }, (res) => {
      const status = res.statusCode || 0
      if (status >= 300 && status < 400 && res.headers.location && redirects < 4) {
        res.resume()
        const next = new URL(res.headers.location, target).href
        httpText(next, options, redirects + 1).then(resolve, reject)
        return
      }
      const chunks = []
      let bytes = 0
      res.on('data', chunk => {
        bytes += chunk.length
        if (bytes > 2 * 1024 * 1024) { req.destroy(new Error('response too large')); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        if (status < 200 || status >= 300) reject(new Error(`HTTP ${status} ${short(text, 120)}`))
        else resolve(text)
      })
    })
    req.on('timeout', () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
  })
}

function spawnCapture(command, args, options = {}) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options }) } catch (error) {
      resolve({ code: -1, out: '', err: String(error?.message || error) }); return
    }
    let out = ''
    let err = ''
    let done = false
    let timer = null
    const finish = (code) => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      if (options.signal && onAbort) options.signal.removeEventListener('abort', onAbort)
      resolve({ code, out, err })
    }
    const limit = (s, add) => (s + add).slice(-65536)
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', d => { out = limit(out, d) })
    child.stderr?.on('data', d => { err = limit(err, d) })
    child.on('error', error => { err += '\n' + String(error?.message || error); finish(-1) })
    child.on('close', code => finish(code))
    let onAbort = null
    if (options.signal) {
      onAbort = () => { try { child.kill() } catch {} ; err += '\n请求已取消'; finish(-3) }
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
    if (options.timeoutMs) timer = setTimeout(() => { try { child.kill() } catch {} ; err += '\n请求超时'; finish(-2) }, options.timeoutMs)
  })
}

async function gitLsRemote(repoUrl, timeoutMs = 3500, signal = undefined) {
  const r = await spawnCapture('git', ['-c', 'credential.helper=', 'ls-remote', '--', repoUrl, 'HEAD'], { timeoutMs, signal, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (r.code !== 0) {
    // A missing git binary is a setup problem, not a network problem; give the
    // user the actual prerequisite instead of a bare ENOENT.
    if (r.code === -1 && /enoent|not found|no such file|not recognized/i.test(r.err)) {
      return { ok: false, error: '未找到 git 命令：GitHub 源插件的检查与更新需要本机安装 Git 并加入 PATH' }
    }
    return { ok: false, error: short(r.err || r.out || `git exit ${r.code}`) }
  }
  const m = /^([0-9a-f]{40})\s+HEAD/m.exec(r.out)
  return m ? { ok: true, sha: m[1] } : { ok: false, error: 'git ls-remote 未返回 HEAD 提交' }
}

function parseGithubSpec(recorded) {
  let spec = String(recorded ?? '').trim()
  if (!spec) return null
  const hash = spec.indexOf('#')
  const frag = hash === -1 ? '' : spec.slice(hash + 1)
  const base = hash === -1 ? spec : spec.slice(0, hash)
  if (base.startsWith('github:')) spec = base.slice('github:'.length)
  else if (/^https?:\/\/github\.com\//i.test(base)) spec = base.replace(/^https?:\/\/github\.com\//i, '')
  else return null
  spec = spec.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
  const parts = spec.split('/').filter(Boolean)
  if (parts.length < 2) return null
  let subdir = ''
  for (const part of frag.split('&')) if (part.startsWith('path:')) subdir = part.slice(5).replace(/^\/+|\/+$/g, '')
  return { owner: parts[0], repo: parts[1], subdir, pinned: /^[0-9a-f]{40}$/i.test(frag.split('&').find(x => !x.startsWith('path:')) || '') }
}

/** Validate the remote manifest before it can become an install target. */
function validateRemoteManifest(pkg, expectedName) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return { ok: false, reason: '远端 package.json 根节点不是对象' }
  if (String(pkg.name || '') !== expectedName) return { ok: false, reason: `远端包名为 ${String(pkg.name || '空')}，与已安装包不一致` }
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : ''
  if (!parseVersion(version)) return { ok: false, reason: '远端 package.json 版本号无效' }
  return { ok: true, name: expectedName, version }
}

function mirrorBase(mirror) {
  return String(mirror).trim().replace(/\/*$/, '/')
}

function newGithubRoute(config = {}, signal = null) {
  const budget = config.githubRoundBudgetMs || 15000
  const route = {
    // The GitHub clock starts with the first GitHub operation, not when the
    // whole maintenance round starts. Registry checks and plugin discovery can
    // legitimately take many seconds and must not consume the GitHub budget.
    startedAt: null,
    deadline: Infinity,
    deadlineMs: Math.max(1000, Number(budget) || 15000),
    requestTimeoutMs: Math.max(200, Number(config.githubRequestTimeoutMs) || 3500),
    probes: 0,
    mirrorWins: 0,
  }
  if (signal) route.signal = signal
  return route
}

function startGithubClock(route) {
  if (!route.startedAt) {
    route.startedAt = Date.now()
    route.deadline = route.startedAt + route.deadlineMs
  }
  return route
}

function remainingMs(route) {
  if (!route.startedAt) return route.deadlineMs
  return Math.max(0, route.deadline - Date.now())
}

/**
 * Ask GitHub mirrors strictly in the configured priority order. A mirror is
 * contacted only after every preferred candidate has failed or timed out.
 * There is no canonical GitHub direct attempt. The first validated answer is
 * returned and later candidates remain untouched. Every attempt is bounded by
 * both its request deadline and the shared round budget.
 */
async function firstGithubAnswer({ mirrors, route, kind, repo, log }) {
  startGithubClock(route)
  if (route.signal?.aborted) throw new RoundBudgetError()
  if (remainingMs(route) < 50) throw new RoundBudgetError()
  const candidates = mirrors || []
  if (!candidates.length) return { ok: false, error: '没有可用的 GitHub 镜像路径' }
  const failures = []
  for (const spec of candidates) {
    if (route.signal?.aborted) throw new RoundBudgetError()
    const left = remainingMs(route)
    if (left < 50) throw new RoundBudgetError()
    const requestTimeoutMs = Math.min(route.requestTimeoutMs || 3500, Math.max(100, left))
    const controller = new AbortController()
    const base = mirrorBase(spec.base)
    const abortFromRoute = () => { try { controller.abort(route.signal.reason || new Error('aborted')) } catch { controller.abort() } }
    if (route.signal) route.signal.addEventListener('abort', abortFromRoute, { once: true })
    let timer
    route.probes++
    // The transport timeout alone cannot bound a trickling response or a
    // transport that ignores AbortSignal, so race it with a hard deadline.
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`GitHub 请求超过单次时限 ${requestTimeoutMs}ms`)
        try { controller.abort(error) } catch { controller.abort() }
        reject(error)
      }, requestTimeoutMs)
    })
    const operation = Promise.resolve().then(() => spec.run(base, { signal: controller.signal, timeoutMs: requestTimeoutMs }))
      .then(value => {
        if (value && value.ok === false) throw new Error(value.error || 'probe failed')
        if (value === undefined) throw new Error('empty response')
        return value
      })
    try {
      const value = await Promise.race([operation, deadline])
      route.mirrorWins++
      log('info', 'GitHub mirror answered', { kind, repo, mirror: base, rank: failures.length + 1 })
      return { ...value, via: 'mirror', mirror: base }
    } catch (error) {
      if (route.signal?.aborted) throw new RoundBudgetError()
      const message = short(error?.message || error, 110)
      failures.push(`${base}: ${message}`)
      log('warn', 'GitHub mirror failed, trying next candidate', { kind, repo, mirror: base, error: short(message, 160) })
    } finally {
      clearTimeout(timer)
      if (route.signal) route.signal.removeEventListener('abort', abortFromRoute)
      try { controller.abort() } catch {}
    }
  }
  if (remainingMs(route) < 50) throw new RoundBudgetError()
  return { ok: false, error: short(failures.join('；'), 320) }
}

async function resolveGithubHead(owner, repo, mirrors, log, route = null) {
  const r = route || newGithubRoute()
  const canonical = `https://github.com/${owner}/${repo}.git`
  const result = await firstGithubAnswer({
    route: r, kind: 'git', repo: `${owner}/${repo}`, log,
    mirrors: (mirrors || []).map(base => ({ base, run: (mirror, { timeoutMs, signal }) => gitLsRemote(`${mirror}https://github.com/${owner}/${repo}.git`, timeoutMs, signal) })),
  })
  if (result.ok) return result
  return { ok: false, error: `GitHub 镜像均不可用或超出本轮时限（${result.error}）` }
}

async function resolveRawPackage(owner, repo, sha, subdir, mirrors, log, route = null) {
  const r = route || newGithubRoute()
  const rel = `${subdir ? subdir.replace(/\/+$/, '') + '/' : ''}package.json`
  const parse = text => { const value = JSON.parse(text); if (!value || typeof value !== 'object') throw new Error('无效的 package.json'); return value }
  const result = await firstGithubAnswer({
    route: r, kind: 'raw', repo: `${owner}/${repo}`, log,
    mirrors: (mirrors || []).map(base => ({ base, run: async (mirror, { timeoutMs, signal }) => parse(await httpText(`${mirror}https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${rel}`, { timeoutMs, signal })) })),
  })
  if (result.ok !== false && result && typeof result === 'object') return result
  throw new Error(`无法读取远端 package.json（${short(result.error, 260)}）`)
}

function gitConfigQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"'
}

function usableMirrors(mirrors) {
  // HTTPS only: the transport below is https-only, and advertising an http
  // mirror it can never reach would turn a configuration mistake into a
  // silent all-mirrors failure.
  return mirrors.map(mirrorBase).filter(base => {
    if (!/^https:\/\/[^\s"'`]+$/i.test(base)) return false
    try { return new URL(base).protocol === 'https:' } catch { return false }
  })
}

// While a mirror run is active, map its temporary file back to the user's real
// global config so a nested fallback (for example rollback through another
// mirror) does not include the outer rewrite a second time.
const mirrorBaseGlobals = new Map()

/**
 * Build a self-contained temporary global Git config. DSH scrubs variables
 * whose names look credential-shaped before spawning pnpm or git, which drops
 * the numbered GIT_CONFIG_KEY_i / GIT_CONFIG_VALUE_i pairs. GIT_CONFIG_GLOBAL
 * survives that scrub, so a
 * real config file is the reliable hook. Existing user/system-global values
 * are included so enabling a mirror does not silently discard their config.
 */
async function writeMirrorGitConfig(mirrors, baseGlobal = process.env.GIT_CONFIG_GLOBAL) {
  const sources = baseGlobal
    ? [baseGlobal]
    : [join(homedir(), '.gitconfig'), join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'config')]
  let text = '# Temporary config created by dsh-start-up while a GitHub mirror is in use.\n'
  const seen = new Set()
  for (const source of sources) {
    if (!source || /^(?:nul|\/dev\/null)$/i.test(source)) continue
    const key = source.toLowerCase()
    if (seen.has(key) || !existsSync(source)) continue
    seen.add(key)
    text += `[include]\n\tpath = ${gitConfigQuote(source.replace(/\\/g, '/'))}\n`
  }
  for (const base of usableMirrors(mirrors)) {
    const rewritten = `${base}https://github.com/`
    for (const original of ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/']) {
      text += `[url ${gitConfigQuote(rewritten)}]\n\tinsteadOf = ${gitConfigQuote(original)}\n`
    }
  }
  const dir = await mkdtemp(join(tmpdir(), 'dsh-start-up-git-'))
  const file = join(dir, 'gitconfig')
  await writeFile(file, text, { encoding: 'utf8', mode: 0o600 })
  return { dir, file }
}

/**
 * Temporarily make Git rewrite GitHub URLs to the selected mirror for every
 * child process (pnpm / git) spawned by Plugin Manager. The canonical spec is
 * kept, so the official pinned-origin validation and future updates still see
 * the real GitHub repository. Used for every GitHub install attempt; direct
 * GitHub transport is never a fallback.
 */
async function withGitHubMirror(mirrors, fn) {
  const usable = usableMirrors(mirrors)
  if (!usable.length) throw new Error('没有可用的 GitHub 镜像地址')
  const previous = process.env.GIT_CONFIG_GLOBAL
  const baseGlobal = previous === undefined ? undefined : (mirrorBaseGlobals.get(previous) ?? previous)
  const { dir, file } = await writeMirrorGitConfig(usable, baseGlobal)
  mirrorBaseGlobals.set(file, baseGlobal)
  const previousPrompt = process.env.GIT_TERMINAL_PROMPT
  process.env.GIT_CONFIG_GLOBAL = file
  process.env.GIT_TERMINAL_PROMPT = '0'
  try {
    return await fn()
  } finally {
    mirrorBaseGlobals.delete(file)
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = previous
    if (previousPrompt === undefined) delete process.env.GIT_TERMINAL_PROMPT
    else process.env.GIT_TERMINAL_PROMPT = previousPrompt
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

function updateApplication(result) {
  return result?.result?.application
}
function changeError(change) {
  const error = change?.error
  if (!error) return ''
  const code = error.code ? `${error.code}: ` : ''
  const diagnostic = error.diagnostic || error.message || ''
  return short(code + diagnostic, 240)
}
function updateError(result) {
  return changeError(result?.result)
}
function failedChange(error) {
  return { changed: false, application: 'failed', stage: 'install', error: { code: 'exception', diagnostic: String(error?.message || error) } }
}
const successApplication = (a) => a === 'applied' || a === 'restart-required' || a === 'overridden'

export function createMaintenance({ ctx, config = {}, state, profileDir, homeDir, log, onChange, onTerminal, getPluginManager, getSettings, getSchedule, setSchedule, now = () => new Date() }) {
  let started = false
  let stopped = false
  let running = false
  const stopController = new AbortController()
  const configuredMirrors = usableMirrors(Array.isArray(config.githubMirrors) && config.githubMirrors.length ? config.githubMirrors : DEFAULT_GITHUB_MIRRORS)
  const mirrors = configuredMirrors.length ? configuredMirrors : usableMirrors(DEFAULT_GITHUB_MIRRORS)
  let githubRoute = newGithubRoute(config)
  const currentSettings = () => (typeof getSettings === 'function' ? getSettings() : { modules: { purge: true, plugins: true, dsh: true }, schedule: { mode: 'daily', weekday: 1 } })

  const emit = () => { if (!stopped) { try { onChange() } catch {} } }
  const taskOf = (id) => state.tasks.find(task => task.id === id)
  const patch = (id, values) => {
    if (stopped) return
    const task = taskOf(id)
    if (task) Object.assign(task, values)
    emit()
  }
  function pinnedSpec(parsed, sha) {
    return `github:${parsed.owner}/${parsed.repo}#${sha}${parsed.subdir ? `&path:${parsed.subdir}` : ''}`
  }
  /**
   * An unpinned GitHub dependency has no official updateBundle path. Pin the
   * currently installed commit so a failed new install can roll back to the
   * exact old code, not merely to whatever HEAD the mirror serves at that time.
   */
  function installedGithubCommit(name, parsed) {
    try {
      const pkg = JSON.parse(readFileSync(join(profileDir, 'node_modules', name, 'package.json'), 'utf8'))
      const head = String(pkg.gitHead || '')
      if (/^[0-9a-f]{40}$/i.test(head)) return head.toLowerCase()
    } catch {}
    try {
      const lock = readFileSync(join(profileDir, 'pnpm-lock.yaml'), 'utf8')
      const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const hit = new RegExp(`/${escape(parsed.owner)}/${escape(parsed.repo)}/tar\\.gz/([0-9a-f]{40})`, 'i').exec(lock)
      if (hit) return hit[1].toLowerCase()
    } catch {}
    return ''
  }

  /**
   * Update an unpinned GitHub bundle through the official manager only:
   * remove -> install a commit-pinned spec -> on failure remove a half-enabled
   * target and restore the old commit. The caller supplies the mirror
   * environment when GitHub itself cannot be reached.
   */
  async function runCancellableInstall(pm, requestId, start, deadline) {
    if (stopped || githubRoute.signal?.aborted) {
      return {
        result: { changed: false, application: 'failed', stage: 'check', error: { code: 'stopping', diagnostic: 'Start-Up 插件正在停用，未开始安装' } },
        cancelOutcome: null, notStarted: true,
      }
    }
    if (deadline - Date.now() <= 0) {
      return {
        result: { changed: false, application: 'failed', stage: 'check', error: { code: 'round-budget', diagnostic: '本轮 GitHub 总时限已到，未开始安装' } },
        cancelOutcome: { status: 'not-started' }, notStarted: true,
      }
    }
    let timer = null
    let cancelPromise = null
    let signalCancel
    const cancelSignal = new Promise(resolve => { signalCancel = resolve })
    const graceMs = Math.max(100, Number(config.githubCancelGraceMs) || 3000)
    let targetDone = false
    // updateBundle performs its Git reachability check before the target
    // installation is registered under requestId.  A single cancelInstall()
    // during that window returns not-running while the update can still go on
    // to write the profile.  Keep asking until the request is registered and
    // the manager confirms cancellation, or the bounded settle wait expires.
    const cancelWaitMs = Math.max(100, Number(config.githubCancelWaitMs) || 15000)
    const cancel = () => {
      if (cancelPromise) return
      log('warn', stopped ? 'Start-Up stopping, asking official manager to cancel and settle' : 'GitHub round budget reached, asking official manager to cancel and recover', { requestId })
      if (typeof pm.cancelInstall !== 'function') {
        cancelPromise = Promise.resolve({ status: 'unavailable', diagnostic: '官方管理器不提供 cancelInstall' })
        cancelPromise.then(signalCancel)
        return
      }
      const until = Date.now() + cancelWaitMs
      cancelPromise = (async () => {
        let last = { status: 'not-running' }
        while (!targetDone) {
          try {
            last = await pm.cancelInstall(requestId)
          } catch (error) {
            return { status: 'cancel-error', diagnostic: short(error?.message || error, 200) }
          }
          if (last?.status !== 'not-running') return last
          if (Date.now() >= until) {
            return { ...last, status: 'cancel-wait-timeout', diagnostic: `官方管理器在 ${cancelWaitMs}ms 内未登记或结束该请求` }
          }
          await Promise.race([sleep(Math.min(75, Math.max(1, until - Date.now()))), settled.then(() => undefined)])
        }
        return { status: 'not-needed' }
      })()
      cancelPromise.then(signalCancel)
    }
    timer = setTimeout(cancel, Math.max(0, deadline - Date.now()))
    const onStop = () => cancel()
    if (githubRoute.signal) githubRoute.signal.addEventListener('abort', onStop, { once: true })
    let promise
    try { promise = Promise.resolve(start()) } catch (error) { promise = Promise.resolve(failedChange(error)) }
    const settled = promise.then(value => { targetDone = true; return { ok: true, value } }, error => { targetDone = true; return { ok: false, error } })
    settled.catch(() => {})
    const asResult = s => s.ok ? s.value : failedChange(s.error)
    const first = await Promise.race([
      settled.then(s => ({ kind: 'settled', s })),
      cancelSignal.then(c => ({ kind: 'cancel', c })),
    ])
    let result
    let cancelOutcome = null
    let unsettled = false
    if (first.kind === 'settled') {
      result = asResult(first.s)
      if (cancelPromise) {
        const late = await Promise.race([cancelPromise, sleep(graceMs).then(() => ({ status: 'timeout', diagnostic: '安装已返回，但取消回执超时' }))])
        if (late?.status !== 'not-needed') cancelOutcome = late
      }
    } else {
      cancelOutcome = first.c || { status: 'unknown' }
      const second = await Promise.race([settled.then(s => ({ kind: 'settled', s })), sleep(graceMs).then(() => ({ kind: 'grace' }))])
      if (second.kind === 'settled') {
        result = asResult(second.s)
      } else {
        // Never remove, reinstall or start another plugin while the official
        // manager has not confirmed that this installation has settled.
        const rawStatus = String(cancelOutcome.status || 'unknown')
        const settledStatus = rawStatus.endsWith('-unsettled') ? rawStatus : `${rawStatus}-unsettled`
        result = {
          changed: false, application: 'failed', stage: 'cleanup',
          error: { code: 'round-budget', diagnostic: `本轮 GitHub 总时限已到；官方取消状态 ${settledStatus}，在 ${graceMs}ms 宽限内未确认安装收尾，已停止后续 GitHub 操作` },
        }
        cancelOutcome = { ...cancelOutcome, status: settledStatus }
        unsettled = true
      }
    }
    if (timer) clearTimeout(timer)
    if (githubRoute.signal) githubRoute.signal.removeEventListener('abort', onStop)
    if (cancelOutcome) log(cancelOutcome.status === 'cancelled' ? 'warn' : 'info', 'official cancellation settled', { requestId, cancel: cancelOutcome })
    return { result, cancelOutcome, unsettled }
  }

  async function updateUnpinnedGithub(pm, item, requestId, preferredMirror = null) {
    const parsed = parseGithubSpec(item.recorded)
    if (!parsed) return { from: item.installed, to: item.target, step: 'check', result: failedChange('无法解析已安装 GitHub 来源') }
    const orderedMirrors = preferredMirror ? [preferredMirror, ...mirrors.filter(m => m !== preferredMirror)] : mirrors
    if (!orderedMirrors.length) return { from: item.installed, to: item.target, step: 'check', result: failedChange('没有可用的 GitHub 镜像地址，未移除旧插件') }
    if (stopped || githubRoute.signal?.aborted) {
      return {
        from: item.installed, to: item.target, step: 'check',
        result: { changed: false, application: 'failed', stage: 'check', error: { code: 'stopping', diagnostic: 'Start-Up 插件正在停用，未移除旧插件、未开始更新' } },
      }
    }
    const minStageMs = Math.max(100, Number(config.githubMinStageMs) || 800)
    startGithubClock(githubRoute)
    if (Date.now() + minStageMs > githubRoute.deadline) {
      return {
        from: item.installed, to: item.target, step: 'check', deferred: true,
        result: { changed: false, application: 'deferred', stage: 'check', error: { code: 'round-budget', diagnostic: '本轮 GitHub 总时限已用尽，未移除旧插件、未开始更新' } },
      }
    }
    const oldCommit = installedGithubCommit(item.name, parsed)
    if (!oldCommit) log('warn', 'installed GitHub commit not found for rollback pin', { name: item.name })
    const restoreSpec = oldCommit ? pinnedSpec(parsed, oldCommit) : item.recorded
    const removed = { from: item.installed, to: item.target }
    let removal
    try { removal = await pm.removeBundle(item.name) } catch (error) { removal = failedChange(error) }
    if (removal?.application === 'failed' || removal?.application === 'cancelled') return { ...removed, step: 'remove', result: removal }
    let result
    let cancelOutcome = null
    if (stopped || githubRoute.signal?.aborted) {
      result = { changed: false, application: 'failed', stage: 'install', error: { code: 'stopping', diagnostic: 'Start-Up 插件在移除旧版本后停用，未安装目标版本' } }
      log('warn', 'Start-Up stopping after removal, restoring the old GitHub commit', { name: item.name, oldCommit: oldCommit || null })
    } else try {
      const round = await runCancellableInstall(pm, `${requestId}-target`,
        () => withGitHubMirror([orderedMirrors[0]], () => pm.installBundle(item.spec, { requestId: `${requestId}-target`, saveExact: false, enabled: true, expected: { name: item.name, version: item.target } })),
        githubRoute.deadline)
      result = round.result
      cancelOutcome = round.cancelOutcome
      if (round.unsettled) {
        // The official manager still owns an in-flight target installation.
        // Restoring on top of it could corrupt the profile; wait for a later
        // automatic/manual round to reconcile from the on-disk state instead.
        return { ...removed, step: 'install', unsettled: true, cancelOutcome, result }
      }
    } catch (error) { result = failedChange(error) }
    if (result?.application !== 'failed' && result?.application !== 'cancelled') return { ...removed, step: 'install', result }
    const targetError = changeError(result) || `更新器返回 ${result?.application || '未知状态'}`
    log('warn', 'unpinned GitHub update failed, restoring old commit', { name: item.name, oldCommit: oldCommit || null, error: targetError })
    let restore = failedChange('没有可用的 GitHub 镜像地址')
    let restoreVia = null
    try {
      if (result?.stage === 'enable') {
        const cleanup = await pm.removeBundle(item.name)
        if (cleanup?.application === 'failed' || cleanup?.application === 'cancelled') {
          log('warn', 'failed to remove half-enabled GitHub update before rollback', { name: item.name, error: changeError(cleanup) })
        }
      }
      // Both the target and rollback use an explicit mirror. Restoring the
      // exact old commit is recovery, not an upgrade, so try every remaining
      // candidate in priority order before giving up.
      for (let index = 0; index < orderedMirrors.length; index++) {
        const mirror = orderedMirrors[index]
        try {
          const restoreId = `${requestId}-restore-m${index}`
          const attempt = await withGitHubMirror([mirror], () => pm.installBundle(restoreSpec, { requestId: restoreId, saveExact: false, enabled: true }))
          if (attempt?.application !== 'failed' && attempt?.application !== 'cancelled') {
            restore = attempt
            restoreVia = mirror
            break
          }
          restore = attempt
        } catch (error) { restore = failedChange(error) }
      }
    } catch (error) { restore = failedChange(error) }
    const restored = restore?.application !== 'failed' && restore?.application !== 'cancelled'
    const rollbackNote = restored
      ? `已回滚到 ${item.installed}（经镜像 ${restoreVia} 恢复）`
      : `回滚失败：${changeError(restore) || restore?.application || '未知状态'}`
    return {
      ...removed, step: 'install', restore, cancelOutcome,
      result: {
        ...result, changed: false, application: 'failed', stage: result?.stage || 'install',
        error: { code: restored ? (stopped || cancelOutcome ? (stopped ? 'stopping' : 'round-budget') : 'update-failed') : 'rollback-failed', diagnostic: `${targetError}；${rollbackNote}${cancelOutcome ? `（${stopped ? 'Start-Up 停用' : '本轮总时限已到'}，官方取消结果：${cancelOutcome.status || 'unknown'}）` : ''}` },
      },
    }
  }

  function registeredTool(name) {
    // Ask the host tool registry for Purge's own registered tool.  Its execute
    // closure already owns the authenticated host context; spawning the legacy
    // CLI loses that context and is not equivalent to pressing "应用".
    let tools
    try { tools = ctx.get?.('tools') ?? ctx.root?.get?.('tools') } catch (error) { log('warn', 'tools lookup failed', short(error?.message || error)) }
    if (!tools) return {}
    let entry
    try { entry = tools.get?.(name) } catch (error) { log('warn', 'tool get failed', { name, error: short(error?.message || error) }) }
    if (!entry) {
      try { entry = (tools.getAll?.() ?? []).find(item => (item?.name ?? item?.definition?.name) === name) } catch {}
    }
    const tool = [entry, entry?.definition, entry?.tool, entry?.value].find(item => item && typeof item.execute === 'function')
    return { tools, entry, tool }
  }

  async function callHostTool(name, args = {}, timeoutMs = 240000) {
    const { entry, tool } = registeredTool(name)
    if (!tool) return { ok: false, text: `官方工具 ${name} 尚未注册`, entryKeys: entry ? Object.keys(entry) : [] }
    let timer
    try {
      const value = await Promise.race([
        Promise.resolve().then(() => tool.execute(args)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name} 调用超过 ${timeoutMs}ms`)), timeoutMs) }),
      ])
      const text = typeof value === 'string' ? value : String(value?.text ?? value?.content?.[0]?.text ?? '')
      return { ok: true, text: text || short(JSON.stringify(value), 800) }
    } catch (error) {
      return { ok: false, text: short(error?.message || error, 400) }
    } finally { if (timer) clearTimeout(timer) }
  }

  async function runPurge() {
    patch('purge', { status: 'running', pct: 5, detail: '正在调用 PURGE 官方应用器…' })
    const result = await callHostTool('purge_apply', {})
    const text = String(result.text || '').trim()
    const counts = /applied=(\d+),\s*already=(\d+)/.exec(text)
    const applied = counts ? Number(counts[1]) : undefined
    const already = counts ? Number(counts[2]) : undefined
    log(result.ok && counts ? 'info' : 'warn', 'purge tool finished', { ok: result.ok, text: short(text, 700), applied, already, entryKeys: result.entryKeys })
    if (result.ok && counts && !/未完成|ERROR|失败|Error:/i.test(text)) {
      patch('purge', {
        status: 'done', pct: 100, applied, already, failedCount: 0,
        detail: `PURGE 官方应用器已完成：本次应用 ${applied} 项，已是最新 ${already} 项。官方提示：重启 DSH 后生效。`,
      })
    } else {
      patch('purge', { status: 'failed', pct: 100, failedCount: 1, detail: `PURGE 未确认完成：${short(text || '官方应用器未返回报告', 180)}` })
    }
  }

  const PLUGIN_CACHE_VERSION = 1
  function freshPluginCache(hostVersion, nowMs = Date.now()) {
    const cache = state.pluginFresh
    if (!cache || typeof cache !== 'object' || cache.version !== PLUGIN_CACHE_VERSION) return null
    if (!hostVersion || cache.hostVersion !== hostVersion || !Array.isArray(cache.items)) return null
    if (Number(cache.updated) || Number(cache.failed) || Number(cache.deferred)) return null
    const ttl = config.pluginCheckFreshMs === undefined ? 6 * 60 * 60 * 1000 : Number(config.pluginCheckFreshMs)
    if (!Number.isFinite(ttl) || ttl <= 0) return null
    const at = Date.parse(cache.at)
    const age = nowMs - at
    if (!Number.isFinite(at) || age < 0 || age >= ttl) return null
    if (cache.items.some(item => item?.status !== 'latest' && item?.status !== 'skipped')) return null
    return { cache, ttl, age }
  }

  async function runPlugins(options = {}) {
    const t = taskOf('plugins')
    githubRoute = newGithubRoute(config, stopController.signal)
    if (stopped || stopController.signal.aborted) {
      patch('plugins', { status: 'done', pct: 100, detail: 'Start-Up 插件正在停用，本轮未继续检查或更新', updated: 0, failed: 0, deferred: 0 })
      return { stopped: true }
    }
    const githubMinStageMs = Math.max(100, Number(config.githubMinStageMs) || 800)
    patch('plugins', { status: 'running', pct: 2, detail: '正在向官方插件管理器查询更新…' })
    const hostVersionForCache = currentDshVersion()
    const cacheHit = options?.force ? null : freshPluginCache(hostVersionForCache)
    if (cacheHit) {
      const ageMinutes = Math.max(1, Math.round(cacheHit.age / 60000))
      patch('plugins', {
        status: 'done', pct: 100, items: cacheHit.cache.items.map(item => ({ ...item })),
        checked: cacheHit.cache.checked, updated: 0, failed: 0, deferred: 0, cached: true,
        cacheAt: cacheHit.cache.at, cacheAgeMs: cacheHit.age,
        detail: `最近一次检查（约 ${ageMinutes} 分钟前）确认没有需要更新的插件，本轮在 ${Math.round(cacheHit.ttl / 3600000 * 10) / 10} 小时新鲜期内，未重复联网；可在设置页手动立即检查。`,
      })
      log('info', 'plugin check cache hit', { checked: cacheHit.cache.checked, at: cacheHit.cache.at, ageMs: cacheHit.age, hostVersion: hostVersionForCache })
      return
    }
    // A stale entry must not survive a forced refresh that fails midway: the
    // next automatic run should retry, not fall back to an older success.
    state.pluginFresh = null
    const pm = typeof getPluginManager === 'function' ? getPluginManager() : (() => { try { return ctx.get('pluginManager') } catch { return null } })()
    if (!pm || typeof pm.listBundles !== 'function' || typeof pm.updateBundle !== 'function'
      || typeof pm.installBundle !== 'function' || typeof pm.removeBundle !== 'function') {
      patch('plugins', { status: 'failed', pct: 100, detail: '官方插件管理器尚未就绪，无法自动升级' }); return
    }
    let recorded = {}
    try {
      const manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
      recorded = manifest.dependencies || {}
    } catch (error) { log('warn', 'read profile dependencies failed', String(error?.message || error)) }

    // ---- discovery ---------------------------------------------------------
    let bundles = []
    try { bundles = await pm.listBundles({}) } catch (error) {
      patch('plugins', { status: 'failed', pct: 100, detail: `读取已安装插件失败：${short(error?.message || error, 160)}` }); return
    }
    const third = bundles.filter(b => b && typeof b.name === 'string' && b.official !== true && !b.builtin && !SELF_NAMES.has(b.name) && b.enabled !== false && b.installed !== false)
    const plan = []
    let scanned = 0
    let lastProgressAt = 0
    const inspectBundle = async (bundle) => {
      const name = bundle.name
      const installed = String(bundle.version || bundle.installedVersion || '')
      try {
        if (bundle.update === 'registry') {
          const listed = await pm.listVersions(name)
          if (!listed || listed.status !== 'listed') return { kind: 'error', name, installed, reason: short(listed?.reason || listed?.problem || '版本列表不可用', 140) }
          const installedStable = !parseVersion(installed)?.pre?.length
          const target = (listed.versions || []).find(v => v && v.version && compareVersion(v.version, installed) > 0 && v.bundle === true && !v.deprecated && !v.incompatible
            && !(installedStable && parseVersion(v.version)?.pre?.length))
          if (!target) return { kind: 'latest', name, installed }
          if (installed && parseVersion(installed)?.pre.length === 0 && parseVersion(target.version)?.pre.length) return { kind: 'latest', name, installed }
          return { kind: 'registry', name, installed, target: String(target.version), registry: listed.registry }
        }
        const source = recorded[name]
        const parsed = parseGithubSpec(source)
        // The official manager marks commit-pinned GitHub bundles as update:'git'.
        // Unpinned GitHub bundles have no native updater; handle those explicitly.
        const gitKind = bundle.update === 'git' ? 'git' : (parsed && !parsed.pinned ? 'git-unpinned' : null)
        if (gitKind) {
          if (!parsed) return { kind: 'manual', name, installed, reason: '该 Git 源不是 GitHub，当前未配置其镜像' }
          try {
            const head = await resolveGithubHead(parsed.owner, parsed.repo, mirrors, log, githubRoute)
            if (!head.ok) return { kind: 'error', name, installed, reason: head.error }
            const pkg = await resolveRawPackage(parsed.owner, parsed.repo, head.sha, parsed.subdir, mirrors, log, githubRoute)
            const manifest = validateRemoteManifest(pkg, name)
            if (!manifest.ok) return { kind: 'error', name, installed, reason: manifest.reason }
            const remoteVersion = manifest.version
            const spec = pinnedSpec(parsed, head.sha)
            if (compareVersion(remoteVersion, installed) <= 0) return { kind: 'latest', name, installed, reason: `远端 ${remoteVersion || installed}（${head.sha.slice(0, 7)}）${head.via === 'mirror' ? ' · 经镜像检查' : ''}` }
            return { kind: gitKind, name, installed, target: remoteVersion, spec, recorded: String(source), via: head.via, mirror: head.mirror }
          } catch (error) {
            if (error instanceof RoundBudgetError || error?.code === 'round-budget') return { kind: 'deferred', name, installed, reason: '本轮 GitHub 总时限已用尽，已延后检查，下次将重试' }
            return { kind: 'error', name, installed, reason: short(error?.message || error, 180) }
          }
        }
        if (parsed && parsed.pinned) return { kind: 'manual', name, installed, reason: '官方更新器未将此插件标记为可升级' }
        if (typeof source === 'string' && /^https?:\/\//i.test(source)) return { kind: 'manual', name, installed, reason: 'URL 直装包（官方管理器不提供原生升级）' }
        return null
      } catch (error) {
        return { kind: 'error', name, installed, reason: short(error?.message || error, 180) }
      }
    }
    // Read-only discovery is independent per installed bundle. Bound concurrency
    // so a slow registry or Git request cannot hold up every other plugin, while
    // preserving installed order in the result and keeping pressure modest.
    const checkConcurrency = Math.max(1, Math.min(8, Math.floor(Number(config.pluginCheckConcurrency) || 4)))
    let cursor = 0
    const worker = async () => {
      while (!stopped) {
        const index = cursor++
        if (index >= third.length) return
        const bundle = third[index]
        const installed = String(bundle.version || bundle.installedVersion || '')
        const nowMs = Date.now()
        if (scanned === 0 || nowMs - lastProgressAt >= 100) {
          lastProgressAt = nowMs
          patch('plugins', { pct: Math.min(14, 3 + Math.round(11 * scanned / Math.max(1, third.length))), detail: `正在检查更新 ${bundle.name} ${installed}` })
        }
        const item = await inspectBundle(bundle)
        if (item) plan[index] = item
        scanned++
        if (scanned >= third.length) patch('plugins', { pct: 14, detail: `已完成更新扫描（${scanned} / ${third.length}），正在汇总结果…` })
      }
    }
    await Promise.all(Array.from({ length: Math.min(checkConcurrency, third.length) }, () => worker()))
    if (stopped) return
    for (let i = 0; i < plan.length; i++) if (!plan[i]) plan.splice(i--, 1)

    // ---- explicit selection or legacy automatic upgrade -------------------
    // Production scans stop here and present the plan to the user. The
    // default remains the legacy automatic path for the maintenance tests and
    // for explicit callers of _test.runPlugins; applyNames is only supplied by
    // the authenticated apply route after a scan has been accepted.
    const isUpdatable = item => item.kind === 'registry' || item.kind === 'git' || item.kind === 'git-unpinned'
    const availableItem = item => ({
      name: item.name, from: item.installed, to: item.target, status: 'available', type: 'plugin',
      sourceKind: item.kind, via: item.via, detail: `可更新至 ${item.target}${item.via === 'mirror' ? ' · 经镜像检查' : ''}`,
    })
    if (options.scanOnly === true) {
      const items = plan.map(item => isUpdatable(item) ? availableItem(item) : item.kind === 'latest'
        ? { name: item.name, from: item.installed, to: item.installed, status: 'latest', detail: item.reason || '已是最新' }
        : item.kind === 'deferred'
          ? { name: item.name, from: item.installed, to: item.target || item.installed, status: 'deferred', detail: item.reason }
          : { name: item.name, from: item.installed, status: item.kind === 'manual' ? 'skipped' : 'failed', detail: item.reason })
      const available = items.filter(item => item.status === 'available')
      const errors = items.filter(item => item.status === 'failed')
      const deferred = items.filter(item => item.status === 'deferred')
      const latest = items.filter(item => item.status === 'latest').length
      if (!available.length && !errors.length && !deferred.length && hostVersionForCache) {
        state.pluginFresh = {
          version: PLUGIN_CACHE_VERSION, at: new Date().toISOString(), hostVersion: hostVersionForCache,
          checked: third.length, updated: 0, failed: 0, deferred: 0, items: items.map(item => ({ ...item })),
        }
      }
      const detail = available.length
        ? `发现 ${available.length} 个可选更新，${latest} 个已是最新${errors.length ? `，${errors.length} 个检查未完成` : ''}；等待你选择`
        : errors.length ? `${errors.length} 个插件检查失败；${latest} 个已是最新` : `所有已检查插件均为最新（${latest} 个）`
      patch('plugins', {
        status: available.length ? 'available' : errors.length ? 'failed' : 'done', pct: 100, detail, items,
        checked: third.length, updated: 0, available: available.length, failed: errors.length, deferred: deferred.length, warning: errors.length, cached: false,
      })
      log(errors.length ? 'warn' : 'info', 'plugin update scan finished', { checked: third.length, available: available.map(item => `${item.name}@${item.to}`), latest, errors: errors.length, deferred: deferred.length })
      return { items }
    }

    const applyMode = Array.isArray(options.applyNames)
    const selectedNames = new Set(applyMode ? options.applyNames : [])
    const expectedTargets = options.expectedTargets || {}
    const updaters = plan.filter(item => isUpdatable(item) && (!applyMode || selectedNames.has(item.name)))
    const items = []
    let okCount = 0
    let failCount = 0
    let deferredCount = 0
    let availableCount = 0
    let index = 0
    for (const item of plan) {
      if (applyMode && selectedNames.has(item.name)
        && (!isUpdatable(item) || expectedTargets[item.name] !== item.target)) {
        failCount++
        items.push({
          name: item.name, from: item.installed, to: item.target || item.installed, status: 'failed',
          detail: !isUpdatable(item) ? '所选更新已不可用，未执行变更；请重新检查清单' : `检查结果已变化（选择时目标 ${expectedTargets[item.name] || '未知'}，当前 ${item.target}），未执行更新；请重新检查`,
        })
        continue
      }
      if (item.kind === 'latest') { items.push({ name: item.name, from: item.installed, to: item.installed, status: 'latest', detail: item.reason || '已是最新' }); continue }
      if (item.kind === 'deferred') {
        deferredCount++
        items.push({ name: item.name, from: item.installed, to: item.target || item.installed, status: 'deferred', detail: item.reason })
        continue
      }
      if (item.kind === 'error' || item.kind === 'manual') {
        if (applyMode && !selectedNames.has(item.name) && item.kind === 'error') {
          items.push({ name: item.name, from: item.installed, status: 'failed', detail: `未选择；检查时遇到错误：${item.reason}` })
        } else {
          items.push({ name: item.name, from: item.installed, status: item.kind === 'manual' ? 'skipped' : 'failed', detail: item.reason })
          if (item.kind === 'error') failCount++
        }
        continue
      }
      if (applyMode && !selectedNames.has(item.name)) {
        availableCount++
        items.push({ ...availableItem(item), detail: `未选择，保持 ${item.installed}，未执行更新` })
        continue
      }
      if (applyMode && expectedTargets[item.name] !== item.target) {
        failCount++
        items.push({
          name: item.name, from: item.installed, to: item.target, status: 'failed',
          detail: `检查结果已变化（选择时目标 ${expectedTargets[item.name] || '未知'}，当前 ${item.target}），未执行更新；请重新检查`,
        })
        continue
      }
      index++
      if (stopped || githubRoute.signal?.aborted) {
        deferredCount++
        items.push({ name: item.name, from: item.installed, to: item.target, status: 'deferred', detail: 'Start-Up 插件正在停用，未继续安装此更新；下次启动会按磁盘实际版本重新检查' })
        patch('plugins', { pct: Math.min(96, 20 + Math.round(72 * (index - 1) / Math.max(1, updaters.length))), items: [...items], deferred: deferredCount })
        continue
      }
      const targetPct = 15 + Math.round(78 * (index - 1) / Math.max(1, updaters.length))
      const requestId = `dsh-start-up-${randomUUID()}`
      if (item.kind === 'git' || item.kind === 'git-unpinned') startGithubClock(githubRoute)
      if ((item.kind === 'git' || item.kind === 'git-unpinned') && Date.now() + githubMinStageMs > githubRoute.deadline) {
        deferredCount++
        items.push({
          name: item.name, from: item.installed, to: item.target, status: 'deferred', via: item.via,
          detail: `本轮 GitHub 总时限 ${githubRoute.deadlineMs}ms 已用尽，所选项目未更新；旧版本保留，可下次检查后重新选择`,
        })
        patch('plugins', { pct: Math.min(96, targetPct), items: [...items], deferred: deferredCount })
        continue
      }
      const strategies = []
      if (item.kind === 'registry') strategies.push({ mirror: null })
      if (item.kind === 'git' || item.kind === 'git-unpinned') {
        const ordered = item.mirror ? [item.mirror, ...mirrors.filter(m => m !== item.mirror)] : mirrors
        for (const mirror of [...new Set(ordered)]) strategies.push({ mirror })
      }
      if (!strategies.length) {
        items.push({ name: item.name, from: item.installed, to: item.target, status: 'failed', detail: '没有可用的 GitHub 镜像地址，未执行更新' })
        continue
      }
      let result
      let effectiveVia = item.kind === 'registry' ? 'registry' : 'mirror'
      let effectiveMirror = null
      let roundCancelled = false
      for (let s = 0; s < strategies.length; s++) {
        const strategy = strategies[s]
        const attemptId = `${requestId}-s${s}`
        effectiveVia = strategy.mirror ? 'mirror' : 'registry'
        effectiveMirror = strategy.mirror || null
        const transportNote = effectiveVia === 'mirror'
          ? `（经 GitHub 镜像 ${new URL(strategy.mirror).host}${item.kind === 'git-unpinned' ? '，固定提交' : ''}）`
          : ''
        patch('plugins', {
          pct: targetPct,
          detail: `正在升级 ${item.name} ${item.installed} → ${item.target}${transportNote}${s > 0 ? ` · 备用路径 ${s + 1}` : ''}`,
        })
        const run = () => {
          if (item.kind === 'registry') {
            const options = { requestId: attemptId }
            if (item.registry) options.registry = item.registry
            return pm.updateBundle(item.name, item.target, options)
          }
          // updateBundle registers its target installation under exactly this
          // requestId; the cancellation below must use the same value.
          if (item.kind === 'git') return pm.updateBundle(item.name, item.target, { requestId: attemptId, spec: item.spec })
          return updateUnpinnedGithub(pm, item, attemptId, strategy.mirror)
        }
        try {
          if (item.kind === 'registry') result = await run()
          else if (item.kind === 'git') {
            const round = await runCancellableInstall(pm, attemptId,
              () => (strategy.mirror ? withGitHubMirror([strategy.mirror], run) : run()),
              githubRoute.deadline)
            // updateBundle resolves to PluginUpdateResult ({ result: ChangeResult });
            // a deadline refusal from our wrapper is a bare ChangeResult.
            result = round.notStarted || round.unsettled ? { result: round.result } : round.result
            if (round.cancelOutcome) roundCancelled = true
          } else result = await run()
          if (result?.cancelOutcome) roundCancelled = true
        } catch (error) { result = { result: failedChange(error) } }
        if (successApplication(updateApplication(result))) break
        const code = result?.result?.error?.code
        // These failures are independent of transport; a mirror cannot fix them.
        if (item.kind === 'registry' || ['bundle-in-use', 'stop-profile', 'invalid-spec', 'incompatible-version', 'not-updatable', 'not-removable', 'rollback-failed'].includes(code)) break
        // A cooperative cancellation or an unsettled official cleanup must
        // never launch another install attempt (even via a mirror).
        if (roundCancelled || code === 'round-budget' || updateApplication(result) === 'deferred') break
        if (s < strategies.length - 1) log('warn', 'GitHub plugin update path failed, trying next path', { name: item.name, via: effectiveVia, error: updateError(result) })
      }
      const app = updateApplication(result)
      const code = result?.result?.error?.code || result?.error?.code
      const stopping = stopped || githubRoute.signal?.aborted || code === 'stopping'
      const deferred = stopping || code === 'round-budget' || (roundCancelled && code !== 'rollback-failed')
      if (deferred && !successApplication(app)) {
        deferredCount++
        items.push({
          name: item.name, from: item.installed, to: item.target, status: 'deferred', via: effectiveVia,
          detail: stopping ? `Start-Up 插件在更新期间停用：${updateError(result) || '已请求官方管理器取消并恢复'}；下次启动会按磁盘实际版本重新检查` : `本轮 GitHub 总时限 ${githubRoute.deadlineMs}ms 已到：${updateError(result) || '官方已取消并恢复旧版本'}；所选项目未更新，可下次检查后重新选择`,
        })
        log('warn', stopping ? 'plugin update deferred because Start-Up is stopping' : 'GitHub plugin update deferred at round deadline', { name: item.name, target: item.target, code, cancel: roundCancelled })
      } else if (successApplication(app)) {
        okCount++
        items.push({
          name: item.name, from: item.installed, to: item.target, status: 'updated', application: app, via: effectiveVia, mirror: effectiveMirror || undefined,
          detail: `${effectiveMirror ? `经 GitHub 镜像 ${new URL(effectiveMirror).host} ` : ''}${app === 'restart-required' ? '已安装，重启后生效' : '已安装并生效'}`,
        })
      } else {
        failCount++
        items.push({ name: item.name, from: item.installed, to: item.target, status: 'failed', detail: updateError(result) || `更新器返回 ${app || '未知状态'}`, via: effectiveVia })
      }
      patch('plugins', { pct: Math.min(96, targetPct + Math.round(78 / Math.max(1, updaters.length))), items: [...items], updated: okCount, failed: failCount, deferred: deferredCount })
    }
    if (applyMode) {
      for (const name of selectedNames) {
        if (!plan.some(item => item.name === name)) {
          failCount++
          items.push({ name, from: '', to: expectedTargets[name] || '', status: 'failed', detail: '所选插件已不在当前检查结果中，未执行变更；请重新检查清单' })
        }
      }
    }
    const skipped = items.filter(x => x.status === 'skipped')
    const latestCount = items.filter(x => x.status === 'latest').length
    const status = failCount ? 'failed' : 'done'
    const tail = skipped.length ? `；${skipped.length} 个 URL 直装包需手动更新：${skipped.map(x => x.name).join('、')}` : ''
    const deferredTail = deferredCount ? `；${deferredCount} 个 GitHub 更新超出本轮总时限，已保留旧版并延后重试` : ''
    const detail = applyMode
      ? `${failCount ? `${failCount} 个所选项目未完成` : `已处理所选 ${okCount} 个插件`}${availableCount ? `；${availableCount} 个未选项目保持不变` : ''}${deferredCount ? `；${deferredCount} 个延后` : ''}`
      : failCount
      ? `已升级 ${okCount} 个，${failCount} 个失败，${latestCount} 个已是最新${deferredTail}${tail}`
      : okCount ? `已升级 ${okCount} 个插件，其余 ${latestCount} 个已是最新${deferredTail}${tail}`
        : deferredCount ? `已检查 ${third.length} 个插件：${latestCount} 个已是最新${deferredTail}${tail}`
          : `所有可更新插件均为最新（${latestCount} 个）${tail}`
    const noOpSuccess = failCount === 0 && okCount === 0 && deferredCount === 0 && availableCount === 0
    if (noOpSuccess && hostVersionForCache) {
      state.pluginFresh = {
        version: PLUGIN_CACHE_VERSION, at: new Date().toISOString(), hostVersion: hostVersionForCache,
        checked: third.length, updated: 0, failed: 0, deferred: 0, items: items.map(item => ({ ...item })),
      }
    }
    patch('plugins', { status, pct: 100, detail, items, updated: okCount, available: availableCount, failed: failCount, deferred: deferredCount, checked: third.length, cached: false })
    log(failCount ? 'warn' : 'info', 'plugin upgrades finished', { checked: third.length, updated: okCount, failed: failCount, deferred: deferredCount, latest: latestCount, skipped: skipped.map(x => x.name), cached: false, githubRoundMs: githubRoute.deadlineMs, githubProbes: githubRoute.probes, mirrorWins: githubRoute.mirrorWins })
  }

  function currentDshVersion() {
    const fromEnv = process.env.DSH_DESKTOP_VERSION || process.env.DSH_VERSION || config.currentDshVersion
    if (fromEnv) return String(fromEnv)
    // Desktop 0.4+ uses resources/runtime/primary-runtime/runtime.json and no
    // longer ships resources/package.json.  The host may run under the bundled
    // node.exe (not Electron.exe), so derive candidates both from the process
    // executable hierarchy and the standard installation location.
    const resources = new Set()
    const addResources = (value) => {
      if (!value) return
      const dir = String(value).replace(/[\\/]+$/, '')
      resources.add(dir)
      if (!/[\\/]resources$/i.test(dir)) resources.add(join(dir, 'resources'))
    }
    try { addResources(process.env.DSH_INSTALL_DIR) } catch {}
    try { if (typeof process.resourcesPath === 'string') addResources(process.resourcesPath) } catch {}
    try {
      let cursor = dirname(process.execPath)
      for (let i = 0; i < 6; i++) {
        addResources(cursor)
        const parent = dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
    } catch {}
    try { if (process.env.LOCALAPPDATA) addResources(join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness')) } catch {}

    for (const root of resources) {
      try {
        const runtimeJson = join(root, 'runtime', 'primary-runtime', 'runtime.json')
        if (existsSync(runtimeJson)) {
          const runtime = JSON.parse(readFileSync(runtimeJson, 'utf8'))
          if (runtime?.desktopVersion) return String(runtime.desktopVersion)
        }
      } catch {}
      const unpacked = join(root, 'app', 'package.json')
      try {
        if (existsSync(unpacked)) {
          const pkg = JSON.parse(readFileSync(unpacked, 'utf8'))
          if (pkg.version) return String(pkg.version)
        }
      } catch {}
      try {
        const asarPath = join(root, 'app.asar')
        if (!existsSync(asarPath)) continue
        const fd = openSync(asarPath, 'r')
        try {
          const head = Buffer.alloc(16)
          readSync(fd, head, 0, 16, 0)
          const headerSize = head.readUInt32LE(12)
          const headerBuf = Buffer.alloc(headerSize)
          readSync(fd, headerBuf, 0, headerSize, 16)
          const header = JSON.parse(headerBuf.toString('utf8'))
          const entry = header?.files?.['package.json']
          if (!entry || entry.unpacked || typeof entry.size !== 'number') continue
          const data = Buffer.alloc(entry.size)
          readSync(fd, data, 0, entry.size, 16 + headerSize + Number(entry.offset || 0))
          const pkg = JSON.parse(data.toString('utf8'))
          if (pkg.version) return String(pkg.version)
        } finally { closeSync(fd) }
      } catch {}
    }
    return ''
  }

  async function runDsh() {
    const t = taskOf('dsh')
    if (!FEED_URL) {
      patch('dsh', { status: 'skipped', pct: 100, detail: 'Harness 版本检查当前仅对接 Windows（win-x64）官方更新通道，本平台已跳过' })
      return
    }
    patch('dsh', { status: 'running', pct: 10, detail: '正在连接 DSH 官方更新通道…' })
    try {
      const installed = currentDshVersion()
      if (!installed) throw new Error('无法从宿主环境确定当前 DSH 版本')
      const yaml = await httpText(FEED_URL, { headers: { accept: 'text/yaml,text/plain,*/*' }, timeoutMs: 20000, signal: stopController.signal })
      const match = /^version:\s*['"]?([^\s'"]+)/m.exec(yaml)
      if (!match) throw new Error('官方 stable.yml 未给出可用版本号')
      const latest = match[1].replace(/^v/i, '')
      const cmp = compareVersion(latest, installed)
      if (cmp > 0) {
        patch('dsh', { status: 'available', pct: 100, current: installed, latest, action: 'openOfficialUpdater', detail: `官方已有新版 ${latest}（当前 ${installed}）。安装需你在官方更新界面确认。` })
      } else {
        patch('dsh', { status: 'latest', pct: 100, current: installed, latest, detail: `当前 ${installed}，已是官方最新版` })
      }
    } catch (error) {
      patch('dsh', { status: 'failed', pct: 100, detail: `检查官方新版失败：${short(error?.message || error, 170)}` })
    }
  }

  function resetTasks(settings, skipDetail = null) {
    for (const task of state.tasks) {
      const id = task.id
      const title = task.title
      for (const key of Object.keys(task)) delete task[key]
      const enabled = skipDetail == null && settings.modules[id] !== false
      Object.assign(task, {
        id, title,
        pct: enabled ? 0 : 100,
        status: enabled ? 'pending' : 'skipped',
        detail: skipDetail || '已在 Start-Up 插件设置中关闭，本次不运行',
      })
    }
  }

  const cloneValue = value => value == null ? value : JSON.parse(JSON.stringify(value))
  const ensureUpdates = () => {
    if (!state.updates || typeof state.updates !== 'object') state.updates = {}
    if (!Array.isArray(state.updates.options)) state.updates.options = []
    if (state.updates.apply === undefined) state.updates.apply = null
    return state.updates
  }
  ensureUpdates()

  // The single source of truth for a chooser is the just-finished task list.
  // Nothing here launches an updater; both kinds are only made selectable.
  function buildUpdateOptions() {
    const options = []
    const plugins = taskOf('plugins')
    if (plugins && ['available', 'done', 'failed'].includes(plugins.status)) {
      for (const item of plugins.items || []) {
        if (item?.status !== 'available' || item.type !== 'plugin') continue
        options.push({
          id: `plugin:${item.name}`, type: 'plugin', name: item.name,
          from: item.from, to: item.to, sourceKind: item.sourceKind || '', via: item.via || '',
        })
      }
    }
    const dsh = taskOf('dsh')
    if (dsh?.status === 'available' && dsh.latest && compareVersion(dsh.latest, dsh.current) > 0) {
      options.push({ id: 'harness', type: 'harness', name: 'DeepSeek Harness', from: dsh.current, to: dsh.latest })
    }
    return options
  }

  function writeScanRecord(options) {
    const previous = ensureUpdates()
    const plugins = taskOf('plugins')
    const dsh = taskOf('dsh')
    state.updates = {
      scanId: randomUUID(),
      scannedAt: now().toISOString(),
      options,
      pending: options.length > 0,
      checkedPlugins: Number(plugins?.checked) || 0,
      scanErrors: state.tasks.reduce((sum, task) => sum + Number(task.warning || 0) + (task.status === 'failed' ? 1 : 0), 0),
      harnessChecked: dsh?.status === 'available' || dsh?.status === 'latest',
      apply: null,
      lastApply: previous.lastApply || null,
    }
    return state.updates
  }

  // A failure is an incident, not a transient toast. Keep the unresolved
  // summary in last-run.json until entering the workspace acknowledges it, or
  // until a later real run finishes without any warnings. A schedule-skipped
  // launch deliberately never calls this function.
  function noteOutcome(runtimeError = null, includeApply = true) {
    const items = state.tasks
      .filter(task => task.status === 'failed' || Number(task.warning) > 0)
      .map(task => ({
        id: task.id, title: task.title, status: task.status,
        detail: task.detail || '', warning: Number(task.warning) || 0,
      }))
    const apply = includeApply ? state.updates?.lastApply : null
    if (apply && (apply.state === 'returned' || (apply.ok === false && apply.error))) {
      items.push({
        id: 'updates', title: '所选更新流程', status: 'failed',
        detail: apply.error || '所选更新步骤未全部完成。',
      })
    }
    if (runtimeError) {
      items.push({
        id: 'runtime', title: '启动检查异常', status: 'failed',
        detail: short(runtimeError?.message || runtimeError, 240),
      })
    }
    if (!items.length) {
      state.lastFailure = null
      return null
    }
    state.lastFailure = {
      version: 1,
      id: randomUUID(),
      startedAt: state.maintenanceStartedAt || state.lastFailure?.startedAt || null,
      detectedAt: now().toISOString(),
      reason: state.lastRunReason || 'unknown',
      mode: state.maintenanceMode || null,
      acknowledgedAt: null,
      error: runtimeError ? short(runtimeError?.message || runtimeError, 240) : null,
      items: cloneValue(items),
    }
    return state.lastFailure
  }

  function finishExplicitApply() {
    const apply = state.updates?.apply
    if (!apply) return false
    const plugins = taskOf('plugins')
    const pluginFailed = Number(plugins?.failed) > 0 || (apply.selections || []).some(id => String(id).startsWith('plugin:') && plugins?.status === 'failed')
    const finishedAt = now().toISOString()
    if (!['handed-off', 'skipped'].includes(apply.state)) apply.state = 'complete'
    apply.ok = !pluginFailed && !apply.interrupted
    apply.updated = Number(plugins?.updated) || 0
    apply.runStartedAt = state.maintenanceStartedAt || null
    apply.finishedAt = finishedAt
    const options = buildUpdateOptions()
    state.updates.options = options
    state.updates.pending = options.length > 0
    state.updates.lastApply = cloneValue(apply)
    // Keep a single immutable receipt for the finished attempt; the live
    // action slot must be released so the picker can accept a later selection.
    state.updates.apply = null
    state.ok = !apply.interrupted && state.tasks.every(task => ['done', 'latest', 'available', 'skipped', 'handed-off'].includes(task.status)) && !state.tasks.some(task => Number(task.warning) > 0)
    noteOutcome()
    state.maintenancePhase = 'complete'
    state.maintenanceFinishedAt = finishedAt
    state.finishedAt = finishedAt
    if (['tasks', 'applying', 'handoff', 'choice'].includes(state.phase)) state.phase = 'complete'
    running = false
    log('info', 'explicit update selection finished', { applyId: apply.id, state: apply.state, ok: apply.ok, interrupted: Boolean(apply.interrupted), selections: apply.selections, handoff: apply.handoffAcknowledgedAt || null })
    emit()
    try { onTerminal() } catch {}
    return true
  }

  function finalize() {
    if (stopped) return
    const terminal = new Set(['done', 'failed', 'skipped', 'latest', 'available', 'handed-off'])
    if (!state.tasks.every(task => terminal.has(task.status))) return
    const options = buildUpdateOptions()
    const scan = writeScanRecord(options)
    state.ok = state.tasks.every(task => ['done', 'latest', 'available', 'skipped', 'handed-off'].includes(task.status)) && !state.tasks.some(task => Number(task.warning) > 0)
    noteOutcome(null, false)
    const scanFinishedAt = now().toISOString()
    // A foreground wait-all gate pauses after its read-only scan until the
    // user either applies a selection or explicitly enters the workspace.
    if (state.phase === 'tasks' && options.length > 0) {
      state.maintenancePhase = 'awaiting-selection'
      delete state.maintenanceFinishedAt
      delete state.finishedAt
      state.phase = 'choice'
      running = false
      log('info', 'update scan ready for selection', { options: options.map(item => item.id), scanId: scan.scanId, errors: scan.scanErrors })
      emit()
      return
    }
    state.maintenancePhase = 'complete'
    state.maintenanceFinishedAt = scanFinishedAt
    state.finishedAt = scanFinishedAt
    if (state.phase === 'tasks') state.phase = 'complete'
    running = false
    log('info', 'maintenance finished', { ok: state.ok, reason: state.lastRunReason, tasks: state.tasks.map(task => `${task.id}:${task.status}`), ms: Date.now() - startedAtMs })
    emit()
    try { onTerminal() } catch {}
  }

  let startedAtMs = 0
  async function executeTasks(mode, reason) {
    const settings = currentSettings()
    running = true
    startedAtMs = Date.now()
    state.maintenanceMode = mode
    state.lastRunReason = reason
    state.maintenancePhase = 'running'
    state.maintenanceStartedAt = now().toISOString()
    delete state.maintenanceFinishedAt
    delete state.autoSkippedReason
    resetTasks(settings)
    const previousUpdates = ensureUpdates()
    state.updates = { scanId: null, scannedAt: null, options: [], pending: false, apply: null, lastApply: previousUpdates.lastApply || null }
    log('info', 'maintenance start', { pid: process.pid, reason, mode, modules: settings.modules, githubMirrors: mirrors })
    emit()
    try {
      if (!stopped && settings.modules.purge) {
        try { await runPurge() } catch (error) { patch('purge', { status: 'failed', pct: 100, detail: `PURGE 失败：${short(error?.message || error, 160)}` }) }
      }
      if (!stopped && settings.modules.plugins) {
        try { await runPlugins({ scanOnly: true, force: reason === 'manual' }) } catch (error) { patch('plugins', { status: 'failed', pct: 100, detail: `插件更新检查失败：${short(error?.message || error, 160)}` }) }
      }
      if (!stopped && settings.modules.dsh) {
        try { await runDsh() } catch (error) { patch('dsh', { status: 'failed', pct: 100, detail: `检查官方新版失败：${short(error?.message || error, 160)}` }) }
      }
    } finally {
      if (running) { running = false; finalize() }
    }
  }

  function applySelected(request = {}) {
    if (stopped) return { ok: false, code: 'stopping', error: 'Start-Up 插件正在停用' }
    if (running) return { ok: false, code: 'busy', error: '已有检查或更新正在进行，请等待完成' }
    const updates = ensureUpdates()
    if (!updates.scanId || request.scanId !== updates.scanId) return { ok: false, code: 'stale-scan', error: '更新清单已过期，请重新检查后再选择' }
    if (!Array.isArray(request.selections) || request.selections.length === 0) return { ok: false, code: 'empty-selection', error: '请至少选择一项要更新的内容' }
    if (request.selections.some(id => typeof id !== 'string')) return { ok: false, code: 'invalid-selection', error: '更新选择格式无效' }
    const ids = [...new Set(request.selections)]
    if (ids.some(id => !updates.options.some(option => option.id === id))) return { ok: false, code: 'stale-scan', error: '所选项目不在当前清单中，请重新检查' }
    const chosen = updates.options.filter(option => ids.includes(option.id))
    const settings = currentSettings()
    if (chosen.some(option => option.type === 'plugin') && !settings.modules.plugins) return { ok: false, code: 'module-disabled', error: '插件更新检查已关闭，请先在设置中开启' }
    if (chosen.some(option => option.type === 'harness') && !settings.modules.dsh) return { ok: false, code: 'module-disabled', error: 'Harness 版本检查已关闭，请先在设置中开启' }
    const pluginsChosen = chosen.filter(option => option.type === 'plugin')
    const harnessChosen = chosen.find(option => option.type === 'harness') || null
    const apply = {
      id: randomUUID(), scanId: updates.scanId, selections: ids, state: 'running', acceptedAt: now().toISOString(),
      pluginNames: pluginsChosen.map(option => option.name), harnessSelected: Boolean(harnessChosen), ok: null,
    }
    updates.apply = apply
    running = true
    if (['choice', 'tasks'].includes(state.phase)) state.phase = 'applying'
    state.maintenancePhase = 'applying'
    delete state.maintenanceFinishedAt
    delete state.finishedAt
    log('info', 'explicit update selection accepted', { applyId: apply.id, scanId: apply.scanId, selections: ids })
    emit()

    const work = (async () => {
      try {
        if (pluginsChosen.length) {
          const expectedTargets = Object.fromEntries(pluginsChosen.map(option => [option.name, option.to]))
          await runPlugins({ force: true, applyNames: apply.pluginNames, expectedTargets })
        }
        if (stopped) {
          apply.state = 'complete'; apply.ok = false; apply.error = 'Start-Up 插件已停用，更新过程可能尚未完成'; finishExplicitApply()
          return
        }
        if (harnessChosen) {
          apply.state = 'handoff'
          apply.handoffRequestedAt = now().toISOString()
          const dsh = taskOf('dsh')
          if (dsh) Object.assign(dsh, {
            status: 'available', action: 'awaitingHandoff',
            detail: `已选择更新至 ${harnessChosen.to}（当前 ${harnessChosen.from}）；正在转交官方桌面更新器，安装与重启仍由官方窗口确认。`,
          })
          state.phase = 'handoff'
          state.maintenancePhase = 'handoff'
          state.updates.options = buildUpdateOptions()
          emit()
          return
        }
        finishExplicitApply()
      } catch (error) {
        apply.state = 'complete'; apply.ok = false; apply.error = short(error?.message || error, 220)
        if (pluginsChosen.length) patch('plugins', { status: 'failed', pct: 100, detail: `应用所选插件更新失败：${apply.error}` })
        log('error', 'explicit update selection crashed', String(error?.stack || error))
        finishExplicitApply()
      }
    })()
    work.catch(error => log('error', 'explicit update worker rejection', String(error?.stack || error)))
    return { ok: true, accepted: true, applyId: apply.id, apply: cloneValue(apply) }
  }

  function acknowledgeHandoff(applyId) {
    if (stopped) return { ok: false, code: 'stopping', error: 'Start-Up 插件正在停用' }
    const updates = ensureUpdates()
    const apply = updates.apply
    if (!apply && applyId && updates.lastApply?.id === applyId && updates.lastApply.state === 'handed-off') {
      return { ok: true, idempotent: true, applyId, status: cloneValue(updates.lastApply) }
    }
    if (!apply || !applyId || apply.id !== applyId) return { ok: false, code: 'stale-apply', error: '更新任务已变化，请重新检查' }
    if (apply.state === 'handed-off') return { ok: true, idempotent: true, applyId }
    if (apply.state !== 'handoff') return { ok: false, code: 'not-handoff', error: '当前没有等待转交的 Harness 更新' }
    apply.state = 'handed-off'
    apply.handoffAcknowledgedAt = now().toISOString()
    const dsh = taskOf('dsh')
    if (dsh) Object.assign(dsh, {
      status: 'handed-off', action: null,
      detail: `已转交官方桌面更新器：${dsh.current} → ${dsh.latest}。尚未确认安装结果；安装进度与重启由官方窗口处理，暂缓时可稍后重新检查。`,
    })
    finishExplicitApply()
    return { ok: true, accepted: true, applyId, handedOff: true, status: cloneValue(state.updates.lastApply) }
  }

  function returnHandoff(applyId, reason) {
    if (stopped) return { ok: false, code: 'stopping', error: 'Start-Up 插件正在停用' }
    const updates = ensureUpdates()
    const apply = updates.apply
    if (!apply || !applyId || apply.id !== applyId) return { ok: false, code: 'stale-apply', error: '更新任务已变化，请重新检查' }
    if (apply.state !== 'handoff') return { ok: false, code: 'not-handoff', error: '官方更新窗口已经转交，当前无需返回清单' }
    apply.state = 'returned'
    apply.error = short(reason || '官方桌面更新器未能接管本次更新', 160)
    const plugins = taskOf('plugins')
    apply.ok = Number(plugins?.failed) === 0 && !(apply.selections || []).some(id => String(id).startsWith('plugin:') && plugins?.status === 'failed')
    apply.updated = Number(plugins?.updated) || 0
    apply.runStartedAt = state.maintenanceStartedAt || null
    apply.finishedAt = now().toISOString()
    updates.lastApply = cloneValue(apply)
    updates.apply = null
    updates.options = buildUpdateOptions()
    updates.pending = updates.options.length > 0
    // A returned handoff opens a new decision round, but it was found by the
    // same scan. Keep the original scan timestamp so the chooser does not add
    // the user's thinking / official-dialog time to "scan duration".
    updates.scanId = randomUUID()
    const dsh = taskOf('dsh')
    if (dsh?.status === 'available') Object.assign(dsh, {
      action: 'openOfficialUpdater',
      detail: `官方已有新版 ${dsh.latest}（当前 ${dsh.current}）。安装需你在官方更新界面确认。`,
    })
    noteOutcome()
    running = false
    if (state.maintenanceMode === 'blocking' && updates.options.length) {
      state.phase = 'choice'; state.maintenancePhase = 'awaiting-selection'
      delete state.maintenanceFinishedAt; delete state.finishedAt
    } else {
      state.maintenancePhase = 'complete'; state.maintenanceFinishedAt = now().toISOString()
    }
    log('warn', 'official updater handoff returned to selection', { applyId, pluginStatus: taskOf('plugins')?.status || null })
    emit()
    return { ok: true, returned: true, status: cloneValue(updates) }
  }

  function skipPendingSelection() {
    const updates = ensureUpdates()
    if (state.phase !== 'choice' || updates.apply) return false
    updates.apply = {
      id: randomUUID(), scanId: updates.scanId, selections: [], state: 'skipped',
      acceptedAt: now().toISOString(), pluginNames: [], harnessSelected: false, ok: true,
    }
    log('info', 'update selection skipped; entering workspace', { scanId: updates.scanId, options: updates.options.map(option => option.id) })
    finishExplicitApply()
    return true
  }

  return {
    async start({ mode = 'background' } = {}) {
      if (stopped) return { started: false, reason: 'Start-Up 插件正在停用' }
      if (started) return { started: false, busy: running }
      started = true
      const date = now()
      const settings = currentSettings()
      const decision = scheduleDecision(settings, date, state.lastAutoDay)
      if (!decision.due) {
        resetTasks(settings, `自动检查本次跳过：${decision.reason}`)
        state.maintenanceMode = mode
        state.lastRunReason = 'automatic-skipped'
        state.autoSkippedReason = decision.reason
        state.autoCheckedDay = localDayKey(date)
        state.maintenancePhase = 'complete'
        state.maintenanceFinishedAt = date.toISOString()
        state.finishedAt = state.maintenanceFinishedAt
        state.ok = true
        if (state.phase === 'tasks') state.phase = 'complete'
        log('info', 'maintenance automatic check skipped by schedule', { mode: settings.schedule.mode, reason: decision.reason })
        emit()
        try { onTerminal() } catch {}
        return { started: false, skipped: true, reason: decision.reason }
      }
      state.lastAutoDay = localDayKey(date)
      state.autoCheckedDay = state.lastAutoDay
      return executeTasks(mode, 'automatic')
    },
    runManual() {
      if (stopped) return { started: false, reason: 'Start-Up 插件正在停用' }
      if (running) return { started: false, busy: true, reason: '已有一轮检查正在进行，请等待完成' }
      const settings = currentSettings()
      if (!Object.values(settings.modules).some(Boolean)) return { started: false, disabled: true, reason: '所有更新与检查模块均已关闭，请先启用至少一项' }
      started = true
      const job = executeTasks('manual', 'manual')
      job.catch(error => {
        log('error', 'manual maintenance crashed', String(error?.stack || error))
        state.maintenancePhase = 'complete'
        state.ok = false
        state.error = String(error?.message || error)
        noteOutcome(error)
        emit(); try { onTerminal() } catch {}
      })
      return { started: true, reason: '手动立即检查已启动（不受定时计划限制，仅运行已开启的模块）' }
    },
    applySelected,
    acknowledgeHandoff,
    returnHandoff,
    skipPendingSelection,
    recordRuntimeFailure(error) { return noteOutcome(error || new Error('启动检查异常')) },
    isRunning() { return running },
    getSettings: currentSettings,
    stop() {
      if (stopped) return
      stopped = true
      try { stopController.abort() } catch {}
      // A host reload can dispose Start-Up while an official plugin update is
      // awaiting its result. Persist a terminal, explicitly interrupted
      // receipt before this instance goes away; otherwise the next launch
      // would see an orphaned "applying" state and reject every click.
      const apply = state.updates?.apply
      if (apply) {
        apply.interrupted = true
        apply.state = 'complete'
        apply.ok = false
        apply.error = apply.error || 'Start-Up 在更新期间被宿主停用；安装可能仍在进行。请重新打开 DeepSeek Harness 后按磁盘实际版本复核。'
        finishExplicitApply()
      }
    },
    _test: { runPurge, runPlugins, runDsh, updateUnpinnedGithub, runCancellableInstall },
  }
}

export const __test = {
  DEFAULT_GITHUB_MIRRORS, usableMirrors, mirrorBase, parseGithubSpec, withGitHubMirror, writeMirrorGitConfig,
  resolveGithubHead, resolveRawPackage, updateError, changeError, compareVersion, parseVersion, newGithubRoute, startGithubClock, firstGithubAnswer, validateRemoteManifest,
}
