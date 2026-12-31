import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, timeoutMs = 4500) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(25)
  }
  throw new Error('timed out waiting for the start-up host transition')
}

// Minimal owner-authenticated Cordis host. The deferred entry intentionally
// completes only when the test releases it, so ordering is observed rather
// than inferred from timestamps returned by a synthetic maintenance stub.
function host(home, entryMode = 'wait-all', { tools = {}, modules = { purge: false, plugins: false, dsh: false } } = {}) {
  const stateDir = join(home, 'start-up')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, 'settings.json'), JSON.stringify({
    modules,
    schedule: { mode: 'manual' }, entryMode,
  }), 'utf8')
  const effects = []
  let handler
  let resolveLoad
  let updatedAt = 0
  const entry = {
    options: { id: 'demo-deferred', name: 'cordis:demo-deferred', disabled: '!globalThis.__dshBootDefer' },
    disabled: true, fiber: undefined,
    update(patch) {
      this.options = { ...this.options, ...patch }
      if (patch.disabled !== false) return Promise.resolve()
      updatedAt = Date.now()
      this.disabled = false
      this.fiber = { state: 1 }
      this._initTask = Promise.resolve()
      return new Promise(resolve => {
        resolveLoad = () => { delete this._initTask; this.fiber = { state: 2 }; resolve() }
      })
    },
  }
  const ctx = {
    loader: { entries: () => [entry], getTasks: () => [] },
    get: service => service === 'tools' ? { get: name => tools[name] } : undefined,
    root: { get: () => undefined },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose) },
    inject(names, callback) {
      if (names.includes('webServer')) callback({
        webServer: { register(route) { handler = route.handler; return () => { handler = null } } },
        effect: ctx.effect,
      })
    },
  }
  apply(ctx, { initialPaintMs: 0, paintDelayMs: 0, betweenPluginsMs: 40, pollMs: 30, uiFallbackMs: 5000 })
  async function request(method, path, body) {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
    const req = {
      method, url: path, async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk }, resume() {},
    }
    let done
    const finished = new Promise(resolve => { done = resolve })
    const res = {
      statusCode: 0, writableEnded: false, setHeader() {},
      end(text) { this.body = text; this.writableEnded = true; done() },
    }
    await handler(req, res, { principal: { kind: 'owner' } })
    await finished
    return { status: res.statusCode, body: JSON.parse(res.body) }
  }
  return {
    request, get updatedAt() { return updatedAt }, release: () => resolveLoad?.(),
    dispose() { for (const fn of effects.splice(0).reverse()) { try { fn() } catch { /* best effort */ } } },
  }
}

const cleanups = []
test.after(() => {
  for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
  delete globalThis[Symbol.for('dsh-start-up.process-boot')]
})
function freshHome() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-start-up-flow-'))
  cleanups.push(dir)
  return dir
}

test('wait-all holds the foreground until plugins and maintenance finish, then freezes and persists timing', async () => {
  delete globalThis[Symbol.for('dsh-start-up.process-boot')]
  const home = freshHome()
  const oldHome = process.env.DSH_HOME
  const oldProfile = process.env.DSH_PROFILE_DIR
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  const app = host(home)
  try {
    const initial = await app.request('GET', '/start-up/settings')
    assert.equal(initial.status, 200)
    assert.equal(initial.body.settings.entryMode, 'wait-all')
    assert.deepEqual(initial.body.entryModes, ['wait-all', 'background'])
    const hello = await app.request('POST', '/start-up/hello')
    assert.equal(hello.status, 200)
    await until(() => app.updatedAt)
    await sleep(100)
    const blocked = await app.request('GET', '/start-up/status')
    assert.ok(!['complete', 'ready', 'dismissed'].includes(blocked.body.phase), 'a loading deferred plugin must hold the foreground')
    assert.ok(!blocked.body.timing.foregroundReadyAtMs, 'foreground timing must remain open while the plugin is loading')
    app.release()
    await until(async () => (await app.request('POST', '/start-up/dismiss')).status === 200, 6000)
    const terminal = (await app.request('GET', '/start-up/status')).body
    const timing = terminal.timing
    assert.equal(timing.mode, 'wait-all')
    assert.equal(terminal.maintenanceMode, 'blocking')
    assert.ok(timing.foregroundReadyAtMs >= Date.parse(terminal.maintenanceFinishedAt))
    assert.ok(Date.parse(terminal.maintenanceFinishedAt) >= timing.pluginsReadyAtMs)
    assert.ok(timing.durations.totalMs >= timing.durations.pluginsMs)
    assert.ok(timing.durations.checksMs >= 0)
    const saved = JSON.parse(readFileSync(join(home, 'start-up', 'last-run.json'), 'utf8'))
    assert.equal(saved.timing.runId, terminal.runId)
    assert.equal(saved.timingHistory.length, 1)
    assert.equal(saved.timingHistory[0].outcome, 'ok')
    assert.equal(saved.timingHistory[0].mode, 'wait-all')
    assert.equal(terminal.timingHistory[0].checksIncluded, true)
  } finally {
    app.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR; else process.env.DSH_PROFILE_DIR = oldProfile
  }
})

test('background mode releases the foreground when plugins settle and records a separate background sample', async () => {
  delete globalThis[Symbol.for('dsh-start-up.process-boot')]
  const home = freshHome()
  const oldHome = process.env.DSH_HOME
  const oldProfile = process.env.DSH_PROFILE_DIR
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  const app = host(home, 'background')
  try {
    await app.request('POST', '/start-up/hello')
    await until(() => app.updatedAt)
    await sleep(100)
    const stillLoading = (await app.request('GET', '/start-up/status')).body
    assert.notEqual(stillLoading.phase, 'ready', 'background entry still waits for core plugins to settle')
    app.release()
    await until(async () => (await app.request('GET', '/start-up/status')).body.timing?.foregroundReadyAtMs, 6000)
    const terminal = (await app.request('GET', '/start-up/status')).body
    assert.ok(['ready', 'complete'].includes(terminal.phase))
    assert.equal(terminal.timing.mode, 'background')
    assert.equal(terminal.maintenanceMode, 'background')
    assert.ok(Number.isFinite(terminal.timing.durations.totalMs))
    assert.equal(terminal.timing.durations.checksMs, 0, 'the foreground sample must exclude maintenance')
    assert.ok(terminal.timingHistory.some(row => row.mode === 'background' && row.outcome === 'background'))
    assert.equal(terminal.timingHistory.find(row => row.runId === terminal.runId).checksIncluded, false)
    const save = await app.request('POST', '/start-up/settings', { entryMode: 'wait-all' })
    assert.equal(save.status, 200)
    assert.match(save.body.note, /下一次冷启动生效/)
    assert.equal(save.body.timing.mode, 'background', 'saving must not retag the current boot')
  } finally {
    app.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR; else process.env.DSH_PROFILE_DIR = oldProfile
  }
})

test('an ordinary check failure remains visible until the user enters the workspace and is persisted as acknowledged', async () => {
  delete globalThis[Symbol.for('dsh-start-up.process-boot')]
  const home = freshHome()
  const oldHome = process.env.DSH_HOME
  const oldProfile = process.env.DSH_PROFILE_DIR
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  let toolResult = 'ERROR: 已找到 DeepSeek Harness.exe，官方宿主在 app.asar 里，请在对应客户端点「应用」。'
  const tools = { purge_apply: { execute: async () => toolResult } }
  const app = host(home, 'wait-all', { tools, modules: { purge: true, plugins: false, dsh: false } })
  try {
    await app.request('POST', '/start-up/hello')
    await until(() => app.updatedAt)
    app.release()
    await until(async () => {
      const status = (await app.request('GET', '/start-up/status')).body
      return status.timing?.foregroundReadyAtMs && !status.maintenanceRunning
    }, 6000)
    const before = (await app.request('GET', '/start-up/status')).body
    assert.ok(!before.lastFailure, 'a manual-schedule foreground launch runs no checks and shows no warning')
    assert.ok(!before.attention)

    const requested = await app.request('POST', '/start-up/check')
    assert.equal(requested.status, 202)
    let failed
    await until(async () => {
      failed = (await app.request('GET', '/start-up/status')).body
      return !failed.maintenanceRunning && failed.lastFailure?.reason === 'manual'
    }, 6000)
    assert.equal(failed.ok, false)
    assert.equal(failed.attention.id, failed.lastFailure.id)
    assert.equal(failed.attention.acknowledgedAt, null)
    assert.deepEqual(failed.attention.items.map(item => item.id), ['purge'])
    assert.match(failed.attention.items[0].detail, /app\.asar/)
    const onDisk = JSON.parse(readFileSync(join(home, 'start-up', 'last-run.json'), 'utf8'))
    assert.equal(onDisk.lastFailure.id, failed.lastFailure.id)
    assert.equal(onDisk.lastFailure.acknowledgedAt, null)

    const dismissed = await app.request('POST', '/start-up/dismiss')
    assert.equal(dismissed.status, 200)
    const after = (await app.request('GET', '/start-up/status')).body
    assert.equal(after.phase, 'dismissed')
    assert.equal(after.attention, null, 'entering the workspace acknowledges the visible warning')
    assert.equal(after.lastFailure.id, failed.lastFailure.id)
    assert.ok(after.lastFailure.acknowledgedAt)
    assert.equal(after.updates.lastApply, null, 'the ordinary check did not create an update-choice receipt')
    const acknowledged = JSON.parse(readFileSync(join(home, 'start-up', 'last-run.json'), 'utf8'))
    assert.equal(acknowledged.lastFailure.acknowledgedAt, after.lastFailure.acknowledgedAt)
  } finally {
    app.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR; else process.env.DSH_PROFILE_DIR = oldProfile
  }
})
