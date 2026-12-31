import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMaintenance, __test } from '../tasks.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const cleanups = []
test.after(() => { for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch {} } })

function fixture(names, pm, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-start-up-optimization-'))
  cleanups.push(dir)
  const profileDir = join(dir, 'profile')
  const dependencies = {}
  for (const name of names) {
    dependencies[name] = '^1.0.0'
    const packageDir = join(profileDir, 'node_modules', name)
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
  }
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'optimization-fixture', private: true, dependencies }))
  const state = {
    ok: true, phase: 'tasks', maintenanceMode: 'blocking', maintenancePhase: 'running',
    tasks: ['purge', 'plugins', 'dsh'].map(id => ({ id, status: 'pending', pct: 0 })),
  }
  let terminals = 0
  let changes = 0
  const maintenance = createMaintenance({
    ctx: {}, config: { currentDshVersion: '9.9.9-optimization-test', githubMirrors: [], ...config },
    state, profileDir, homeDir: dir, getPluginManager: () => pm,
    getSettings: () => ({ modules: { purge: false, plugins: true, dsh: false }, schedule: { mode: 'daily', weekday: 1 }, entryMode: 'wait-all' }),
    log: () => {}, onChange: () => { changes++ }, onTerminal: () => { terminals++ },
  })
  return { maintenance, state, get terminals() { return terminals }, get changes() { return changes } }
}

test('read-only plugin discovery overlaps independent registry requests but bounds concurrency and preserves order', async () => {
  const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']
  let active = 0
  let peak = 0
  const requested = []
  const pm = {
    async listBundles() { return names.map(name => ({ name, version: '1.0.0', update: 'registry', enabled: true })) },
    async listVersions(name) {
      requested.push(name)
      active++
      peak = Math.max(peak, active)
      await sleep(90)
      active--
      return { status: 'listed', versions: [{ version: '1.1.0', bundle: true }] }
    },
    async updateBundle() { throw new Error('scan must not install') },
    async installBundle() { throw new Error('scan must not install') },
    async removeBundle() { throw new Error('scan must not install') },
  }
  const f = fixture(names, pm, { pluginCheckConcurrency: 3 })
  const started = Date.now()
  await f.maintenance.start({ mode: 'blocking' })
  const elapsed = Date.now() - started
  assert.equal(f.state.phase, 'choice')
  assert.equal(peak, 3, 'at most the configured number of read-only queries may be in flight')
  assert.ok(elapsed < 90 * names.length * 0.8, `parallel scan took ${elapsed}ms, expected well below sequential time`)
  assert.deepEqual(f.state.tasks.find(task => task.id === 'plugins').items.map(item => item.name), names)
  assert.deepEqual(f.state.updates.options.map(item => item.name), names)
})

test('abort signal cancels in-flight GitHub probes with the bounded round error', async () => {
  const controller = new AbortController()
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 5000, githubRequestTimeoutMs: 3000 }, controller.signal)
  let probes = 0
  const pending = __test.firstGithubAnswer({
    route, kind: 'git', repo: 'example/demo', log: () => {},
    mirrors: [{ base: 'https://one.example/', run: (_base, { signal }) => new Promise((resolve, reject) => {
      probes++
      signal.addEventListener('abort', () => reject(new Error('cancelled by test')), { once: true })
    }) }],
  })
  await sleep(10)
  controller.abort()
  await assert.rejects(pending, error => error?.code === 'round-budget')
  assert.equal(probes, 1)
  await assert.rejects(__test.firstGithubAnswer({ route, kind: 'raw', repo: 'example/demo', log: () => {}, mirrors: [] }), error => error?.code === 'round-budget')
})

test('stopping maintenance prevents late discovery replies from publishing progress or terminal work', async () => {
  let release
  const pm = {
    async listBundles() { return [{ name: 'slow', version: '1.0.0', update: 'registry', enabled: true }] },
    async listVersions() { return new Promise(resolve => { release = resolve }) },
    async updateBundle() { throw new Error('must not install after stop') },
    async installBundle() { throw new Error('must not install after stop') },
    async removeBundle() { throw new Error('must not install after stop') },
  }
  const f = fixture(['slow'], pm)
  const job = f.maintenance.start({ mode: 'blocking' })
  for (let i = 0; i < 100 && !release; i++) await sleep(5)
  assert.equal(typeof release, 'function')
  f.maintenance.stop()
  const changesAtStop = f.changes
  release({ status: 'listed', versions: [{ version: '1.1.0', bundle: true }] })
  await job
  assert.equal(f.terminals, 0, 'a stopped generation must not publish terminal state')
  assert.equal(f.changes, changesAtStop, 'late replies must not emit state changes')
  assert.equal(f.maintenance.isRunning(), false)
  assert.equal(f.maintenance.runManual().code === 'stopping' || f.maintenance.runManual().reason?.includes('停用'), true)
})
