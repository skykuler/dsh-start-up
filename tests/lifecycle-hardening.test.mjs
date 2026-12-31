import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, PLUGIN_VERSION } from '../index.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const cleanups = []
test.after(() => {
  for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
  delete globalThis[Symbol.for('dsh-start-up.process-boot')]
})

function host({ settle = 'hold', gated = true, preloaded = false, sameProcess = false, reuseHome = null } = {}) {
  if (!sameProcess) delete globalThis[Symbol.for('dsh-start-up.process-boot')]
  const home = reuseHome || mkdtempSync(join(tmpdir(), 'dsh-start-up-lifecycle-'))
  if (!reuseHome) cleanups.push(home)
  process.env.DSH_HOME = home
  process.env.DSH_PROFILE_DIR = join(home, 'profiles', 'desktop')
  const stateDir = join(home, 'start-up')
  mkdirSync(stateDir, { recursive: true })
  const statePath = join(stateDir, 'last-run.json')
  writeFileSync(join(stateDir, 'settings.json'), JSON.stringify({ modules: { purge: false, plugins: false, dsh: false }, schedule: { mode: 'manual' }, entryMode: 'wait-all' }), 'utf8')
  const effects = []
  let handler
  let finalHandler
  let resolveLoad
  let scans = 0
  let updateCalls = 0
  const entry = {
    options: { id: 'demo-deferred', name: 'cordis:demo-deferred', disabled: gated ? '!globalThis.__dshBootDefer' : false },
    disabled: gated && !preloaded, fiber: preloaded ? { state: 2 } : undefined,
    update(patch) {
      updateCalls += 1
      this.options = { ...this.options, ...patch }
      if (patch.disabled !== false) return Promise.resolve()
      this.disabled = false
      if (settle === 'active') { this.fiber = { state: 2 }; return Promise.resolve() }
      this.fiber = { state: 1 }
      this._initTask = Promise.resolve()
      return new Promise(resolve => { resolveLoad = () => { delete this._initTask; this.fiber = { state: 2 }; resolve() } })
    },
  }
  const ctx = {
    loader: { entries: () => { scans += 1; return [entry] }, getTasks: () => [] },
    get: service => service === 'tools' ? { get: () => undefined } : undefined,
    root: { get: () => undefined },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effects.push(dispose) },
    inject(names, callback) {
      if (names.includes('webServer')) callback({
        webServer: { register(route) { handler = route.handler; return () => { handler = null } } },
        effect: ctx.effect,
      })
    },
  }
  apply(ctx, { initialPaintMs: 0, paintDelayMs: 0, betweenPluginsMs: 40, pollMs: 60, idlePollMs: 800, persistMs: 30, uiFallbackMs: 5000 })
  finalHandler = handler
  async function request(method, path, body, headers = {}) {
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
    const req = {
      method, url: path, headers, async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk }, resume() {},
    }
    let done
    const finished = new Promise(resolve => { done = resolve })
    const responseHeaders = {}
    const res = {
      statusCode: 0, writableEnded: false, setHeader(k, v) { responseHeaders[k.toLowerCase()] = v },
      end(text) { this.body = text; this.writableEnded = true; done() },
    }
    await (finalHandler || handler)(req, res, { principal: { kind: 'owner' } })
    await finished
    let parsed = null
    if (res.body && res.body.length) { try { parsed = JSON.parse(res.body) } catch { parsed = res.body } }
    return { status: res.statusCode, body: parsed, headers: responseHeaders }
  }
  return { home, statePath, request, entry, scans: () => scans, updateCalls: () => updateCalls, release: () => resolveLoad?.(), dispose() { for (const fn of effects.splice(0).reverse()) { try { fn() } catch { /* best effort */ } } } }
}

test('package and host report the same release version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.version, PLUGIN_VERSION)
})

test('hosts that already loaded every gated plugin, or have no gated entries, are reported as native fallback', async () => {
  for (const options of [{ preloaded: true }, { gated: false, preloaded: true }]) {
    const app = host({ settle: 'active', ...options })
    try {
      const status = await app.request('GET', '/start-up/status')
      assert.equal(status.status, 200)
      assert.equal(status.body.gateMode, 'native-fallback')
      assert.ok(status.body.gateNotice.length > 0)
      assert.equal(status.body.updates.scanId, null, 'fallback must not start or re-enable any plugin')
      assert.equal((await app.request('POST', '/start-up/hello')).status, 200)
      await sleep(900)
      assert.equal(app.updateCalls(), 0, 'native fallback must leave loading and ordering to the host')
      assert.equal(app.entry.disabled, false)
      assert.equal(app.entry.fiber.state, 2)
      assert.equal((await app.request('GET', '/start-up/status')).body.phase, 'complete')
    } finally { app.dispose() }
  }
})

test('settled boot stops rewriting the snapshot while idle and scans at the low idle cadence', async () => {
  const app = host({ settle: 'active' })
  try {
    await app.request('POST', '/start-up/hello')
    let terminal
    const end = Date.now() + 4000
    while (Date.now() < end) {
      terminal = (await app.request('GET', '/start-up/status')).body
      if (terminal?.phase === 'complete') break
      await sleep(30)
    }
    assert.equal(terminal?.phase, 'complete')
    const path = app.statePath
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).gateMode, 'deferred')
    const idleHead = await app.request('GET', '/start-up/status')
    assert.equal(idleHead.status, 200)
    const before = statSync(path, { bigint: true })
    const scansBefore = app.scans()
    let requests = 0
    for (let i = 0; i < 7; i += 1) {
      await sleep(150)
      requests += 1
      const unchanged = await app.request('GET', '/start-up/status', undefined, { 'if-none-match': idleHead.headers.etag })
      assert.equal(unchanged.status, 304)
      assert.equal(unchanged.headers.etag, idleHead.headers.etag)
      assert.equal(unchanged.headers['cache-control'], 'no-store')
    }
    const after = statSync(path, { bigint: true })
    assert.equal(after.mtimeNs, before.mtimeNs, 'idle ticks and conditional GET status must not rewrite last-run.json')
    assert.equal(after.ino, before.ino, 'no atomic replacement should happen while idle')
    const backgroundScans = app.scans() - scansBefore - requests
    assert.ok(backgroundScans <= 2, `expected idle cadence, observed ${backgroundScans} background scans in 1.05s`)
  } finally { app.dispose() }
})

test('an obsolete generation cannot overwrite a hot-reloaded snapshot or reuse its ETag', async () => {
  const first = host({ settle: 'active', gated: false, preloaded: true })
  try {
    await first.request('POST', '/start-up/hello')
    let snapshot
    const until = Date.now() + 2500
    while (Date.now() < until) {
      snapshot = await first.request('GET', '/start-up/status')
      if (snapshot.body.phase === 'complete') break
      await sleep(50)
    }
    assert.equal(snapshot.body.phase, 'complete')
    const oldEtag = snapshot.headers.etag
    first.dispose()
    const second = host({ settle: 'active', gated: false, preloaded: true, sameProcess: true, reuseHome: first.home })
    try {
      const fresh = await second.request('GET', '/start-up/status')
      assert.equal(fresh.status, 200)
      assert.notEqual(fresh.headers.etag, oldEtag, 'a new evaluation needs a fresh ETag namespace')
      const staleConditional = await second.request('GET', '/start-up/status', undefined, { 'if-none-match': oldEtag })
      assert.equal(staleConditional.status, 200)
      // Calling the disposed generation's handler simulates a late callback:
      // it may mutate its own obsolete state object but must not write it.
      const late = await first.request('POST', '/start-up/dismiss')
      assert.equal(late.status, 200)
      await sleep(180)
      const persisted = JSON.parse(readFileSync(second.statePath, 'utf8'))
      assert.equal(persisted.runId, fresh.body.runId)
      assert.equal(persisted.phase, fresh.body.phase)
      assert.notEqual(persisted.phase, 'dismissed')
    } finally { second.dispose() }
  } finally { first.dispose() }
})

test('status GET supports a bodyless 304 and settings use optimistic revisions', async () => {
  const app = host({ settle: 'active' })
  try {
    const first = await app.request('GET', '/start-up/status')
    assert.equal(first.status, 200)
    assert.match(first.headers.etag, /^"startup-/)
    const second = await app.request('GET', '/start-up/status', undefined, { 'if-none-match': first.headers.etag })
    assert.equal(second.status, 304)
    assert.equal(second.body, null)
    assert.equal(second.headers['cache-control'], 'no-store')
    assert.equal((await app.request('POST', '/start-up/hello')).status, 200)
    const changed = await app.request('GET', '/start-up/status', undefined, { 'if-none-match': first.headers.etag })
    assert.equal(changed.status, 200)
    assert.notEqual(changed.headers.etag, first.headers.etag)
    assert.equal(changed.body.uiConnected, true)

    const settings = await app.request('GET', '/start-up/settings')
    assert.equal(settings.status, 200)
    assert.match(settings.headers.etag, /^"startup-settings-/)
    const settingsUnchanged = await app.request('GET', '/start-up/settings', undefined, { 'if-none-match': settings.headers.etag })
    assert.equal(settingsUnchanged.status, 304)
    assert.equal(settingsUnchanged.body, null)
    assert.equal(settingsUnchanged.headers['cache-control'], 'no-store')
    const revision = settings.body.settingsRevision
    assert.match(revision, /^[a-f0-9]{16}$/)
    const saved = await app.request('POST', '/start-up/settings', { entryMode: 'background', expectedRevision: revision })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.settings.entryMode, 'background')
    assert.notEqual(saved.body.settingsRevision, revision)
    const settingsChanged = await app.request('GET', '/start-up/settings', undefined, { 'if-none-match': settings.headers.etag })
    assert.equal(settingsChanged.status, 200, 'a conditional settings GET must refresh after another save')
    assert.notEqual(settingsChanged.headers.etag, settings.headers.etag)
    const stale = await app.request('POST', '/start-up/settings', { entryMode: 'wait-all', expectedRevision: revision })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.settings.entryMode, 'background')
    assert.equal((await app.request('POST', '/start-up/settings', { expectedRevision: 1 })).status, 400)
    assert.equal((await app.request('POST', '/start-up/settings', { modules: { purge: 'yes' } })).status, 400)
    // The legacy body without expectedRevision remains accepted by the API.
    assert.equal((await app.request('POST', '/start-up/settings', { modules: { purge: false } })).status, 200)
    const malformed = await app.request('POST', '/start-up/settings', '{bad')
    assert.equal(malformed.status, 400)
    const huge = await app.request('POST', '/start-up/settings', 'x'.repeat(33 * 1024))
    assert.equal(huge.status, 413, 'the size guard must not be remapped to a JSON syntax error')
  } finally { app.dispose() }
})
