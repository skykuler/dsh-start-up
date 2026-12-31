import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMaintenance, __test } from '../tasks.js'

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)
const ITEM = {
  name: 'demo-git', installed: '1.0.0', target: '1.1.0',
  spec: `github:acme/demo#${NEW}`, recorded: 'github:acme/demo',
}
const cleanups = []
test.after(() => { for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch {} } })

function fixture({ pm, config = {}, item = ITEM } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-start-up-p0-'))
  cleanups.push(dir)
  const profileDir = join(dir, 'profile')
  const pkgDir = join(profileDir, 'node_modules', item.name)
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: { [item.name]: item.recorded } }))
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: item.name, version: item.installed, gitHead: OLD }))
  const state = { ok: true, tasks: ['purge', 'plugins', 'dsh'].map(id => ({ id, status: 'pending', pct: 0 })) }
  const logs = []
  const options = {
    githubMirrors: ['https://mirror-one.example/', 'https://mirror-two.example/'],
    githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 3500, githubHedgeDelayMs: 20,
    githubMinStageMs: 100, githubCancelGraceMs: 250,
    currentDshVersion: '9.9.9-startup-test', ...config,
  }
  const maintenance = createMaintenance({
    ctx: {}, config: options, state, profileDir, homeDir: dir,
    log: (level, message, detail) => logs.push({ level, message, detail }),
    onChange: () => {}, onTerminal: () => {}, getPluginManager: () => pm,
  })
  return { maintenance, state, logs, profileDir, config: options }
}

const paused = (label, timeoutState) => ({ signal, timeoutMs }) => new Promise((_, reject) => {
  let timer
  const stop = reason => { clearTimeout(timer); reject(new Error(reason)) }
  timer = setTimeout(() => stop(`${label}: request timeout ${timeoutMs}`), timeoutMs)
  signal.addEventListener('abort', () => { timeoutState.aborted.push(label); stop(`${label}: aborted`) }, { once: true })
})

test('the only built-in GitHub transports are the four approved mirrors in order', () => {
  assert.deepEqual(__test.DEFAULT_GITHUB_MIRRORS, [
    'https://edgeone.gh-proxy.org/',
    'https://cdn.gh-proxy.org/',
    'https://hk.gh-proxy.org/',
    'https://gh-proxy.com/',
  ])
  assert.ok(Object.isFrozen(__test.DEFAULT_GITHUB_MIRRORS))
})

test('P0 GitHub mirrors are strictly serial: the first fast success prevents all later attempts', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 250 })
  const events = []
  const result = await __test.firstGithubAnswer({
    route, kind: 'raw', repo: 'acme/demo', log: () => {},
    mirrors: [
      { base: 'https://first.example/', run: async () => { events.push('start:first'); throw new Error('HTTP 502') } },
      { base: 'https://second.example/', run: async () => { events.push('start:second'); await new Promise(resolve => setTimeout(resolve, 10)); events.push('end:second'); return { name: 'demo-git', version: '1.1.0' } } },
      { base: 'https://third.example/', run: async () => { events.push('start:third'); return { version: '9.9.9' } } },
    ],
  })
  assert.equal(result.via, 'mirror')
  assert.equal(result.mirror, 'https://second.example/')
  assert.equal(result.version, '1.1.0')
  assert.deepEqual(events, ['start:first', 'start:second', 'end:second'])
  assert.equal(route.probes, 2)
  assert.equal(route.mirrorWins, 1)
  assert.equal('hedgeDelayMs' in route, false)
  assert.equal('rawDownUntil' in route, false)
})

test('P0 a stalled preferred mirror is bounded and the next mirror is contacted only afterwards', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 200 })
  const timeoutState = { aborted: [] }
  const events = []
  const started = Date.now()
  const result = await __test.firstGithubAnswer({
    route, kind: 'raw', repo: 'acme/demo', log: () => {},
    mirrors: [
      { base: 'https://first.example/', run: (base, params) => { events.push('start:first'); return paused('first', timeoutState)(params) } },
      { base: 'https://second.example/', run: async () => { events.push('start:second'); return { name: 'demo-git', version: '1.1.0' } } },
      { base: 'https://third.example/', run: async () => { events.push('start:third'); return { version: '9.9.9' } } },
    ],
  })
  const elapsed = Date.now() - started
  assert.equal(result.via, 'mirror')
  assert.equal(result.mirror, 'https://second.example/')
  assert.deepEqual(events, ['start:first', 'start:second'])
  assert.equal(route.probes, 2)
  assert.equal(route.mirrorWins, 1)
  assert.ok(timeoutState.aborted.includes('first'))
  assert.ok(elapsed >= 180 && elapsed < 650, `preferred timeout + failover took ${elapsed}ms`)
})

test('P0 stalled mirrors are bounded by the whole GitHub round budget', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 5000 })
  const timeoutState = { aborted: [] }
  const started = Date.now()
  await assert.rejects(
    __test.firstGithubAnswer({
      route, kind: 'git', repo: 'acme/demo', log: () => {},
      mirrors: [
        { base: 'https://one.example/', run: (base, params) => paused('one', timeoutState)(params) },
        { base: 'https://two.example/', run: (base, params) => paused('two', timeoutState)(params) },
      ],
    }),
    error => error.code === 'round-budget',
  )
  const elapsed = Date.now() - started
  assert.equal(route.probes, 1, 'the first attempt consumes the remaining round, so no later mirror starts')
  assert.deepEqual(timeoutState.aborted, ['one'])
  assert.ok(elapsed >= 950 && elapsed < 1400, `whole-round bound took ${elapsed}ms`)
})

test('P0 round already out of budget performs no probes', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 250 })
  route.startedAt = Date.now() - 1000
  route.deadline = Date.now() - 1
  let probes = 0
  await assert.rejects(
    __test.firstGithubAnswer({ route, kind: 'raw', repo: 'acme/demo', log: () => {}, mirrors: [{ base: 'https://one.example/', run: async () => { probes++; return {} } }] }),
    error => error.code === 'round-budget',
  )
  assert.equal(probes, 0)
  assert.equal(route.probes, 0)
})

test('P0 GitHub budget starts at the first GitHub operation, after registry discovery delay', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 300 })
  const before = Date.now()
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(route.startedAt, null, 'creating a route must not consume its budget')
  assert.equal(route.probes, 0)
  const result = await __test.firstGithubAnswer({
    route, kind: 'raw', repo: 'acme/demo', log: () => {},
    mirrors: [{ base: 'https://one.example/', run: async () => ({ name: 'demo-git', version: '1.1.0' }) }],
  })
  assert.equal(result.via, 'mirror')
  assert.equal(route.probes, 1)
  assert.ok(route.startedAt >= before + 1050, 'first GitHub operation starts the clock')
  assert.equal(route.deadline - route.startedAt, 1000)
})

test('P0 a fast preferred-mirror failure falls through immediately without a hedging delay', async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 1000, githubRequestTimeoutMs: 250 })
  const logs = []
  const started = Date.now()
  const result = await __test.firstGithubAnswer({
    route, kind: 'raw', repo: 'acme/demo', log: (level, message, detail) => logs.push({ level, message, detail }),
    mirrors: [
      { base: 'https://one.example/', run: async () => { throw new Error('HTTP 502') } },
      { base: 'https://two.example/', run: async () => { await new Promise(resolve => setTimeout(resolve, 10)); return { name: 'demo-git', version: '1.1.0' } } },
    ],
  })
  assert.equal(result.via, 'mirror')
  assert.equal(result.mirror, 'https://two.example/')
  assert.ok(Date.now() - started < 300)
  assert.equal(route.probes, 2)
  assert.equal(logs.some(entry => entry.message === 'GitHub mirror failed, trying next candidate' && entry.detail.mirror === 'https://one.example/'), true)
})

test('P0 per-mirror hard deadlines still bound a transport that ignores AbortSignal', { timeout: 2000 }, async () => {
  const route = __test.newGithubRoute({ githubRoundBudgetMs: 900, githubRequestTimeoutMs: 200 })
  const stubborn = () => new Promise(() => {})
  const started = Date.now()
  const result = await __test.firstGithubAnswer({
    route, kind: 'git', repo: 'acme/demo', log: () => {},
    mirrors: [{ base: 'https://one.example/', run: stubborn }, { base: 'https://two.example/', run: stubborn }, { base: 'https://three.example/', run: stubborn }],
  })
  const elapsed = Date.now() - started
  assert.equal(result.ok, false)
  assert.match(result.error, /超过单次时限/)
  for (const host of ['one.example', 'two.example', 'three.example']) assert.match(result.error, new RegExp(host.replace('.', '\\.')))
  assert.equal(route.probes, 3)
  assert.ok(elapsed >= 580 && elapsed < 800, `attempts should be cut off at their own deadline: ${elapsed}ms`)
})

test('P0 remote manifest validation rejects wrong package names and invalid versions', () => {
  assert.deepEqual(__test.validateRemoteManifest({ name: 'demo-git', version: ' 1.2.3 ' }, 'demo-git'), { ok: true, name: 'demo-git', version: '1.2.3' })
  for (const bad of [null, [], 'text', {}, { name: 'someone-else', version: '1.0.0' }, { name: 'demo-git', version: '1.0.0; rm -rf .' }, { name: 'demo-git', version: 12 }]) {
    const checked = __test.validateRemoteManifest(bad, 'demo-git')
    assert.equal(checked.ok, false, JSON.stringify(bad))
    assert.ok(checked.reason)
  }
})

test('P0 unpinned GitHub update cooperatively cancels at deadline and restores the exact old commit', async () => {
  const calls = []
  let finishTarget
  let targetRequestId = ''
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    installBundle(spec, options) {
      calls.push(['install', spec, options])
      if (spec === ITEM.spec) {
        targetRequestId = options.requestId
        return new Promise(resolve => { finishTarget = resolve })
      }
      return Promise.resolve({ changed: true, application: 'restart-required' })
    },
    async cancelInstall(requestId) {
      assert.equal(requestId, targetRequestId)
      await new Promise(resolve => setTimeout(resolve, 25))
      finishTarget({ changed: false, application: 'failed', stage: 'install', error: { code: 'cancelled', diagnostic: 'cancelled by host budget' } })
      return { status: 'cancelled' }
    },
  }
  const f = fixture({ pm })
  const started = Date.now()
  const answer = await f.maintenance._test.updateUnpinnedGithub(pm, ITEM, 'req-cancel')
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 900 && elapsed < 1800, `cancel and recovery took ${elapsed}ms`)
  assert.deepEqual(calls.map(call => call[0]), ['remove', 'install', 'install'])
  assert.equal(calls[1][1], ITEM.spec)
  assert.equal(calls[2][1], `github:acme/demo#${OLD}`)
  assert.equal(calls[1][2].requestId, 'req-cancel-target')
  assert.equal(answer.result.application, 'failed')
  assert.equal(answer.result.error.code, 'round-budget')
  assert.match(answer.result.error.diagnostic, /已回滚到 1\.0\.0/)
  assert.equal(answer.restore.application, 'restart-required')
})

test('P0 a too-late cancellation never starts a concurrent restore while the official target is unsettled', async () => {
  const calls = []
  let finishTarget
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    installBundle(spec, options) {
      calls.push(['install', spec, options])
      return new Promise(resolve => { finishTarget = resolve })
    },
    async cancelInstall(requestId) {
      assert.equal(requestId, 'req-late-target')
      await new Promise(resolve => setTimeout(resolve, 20))
      return { status: 'too-late' }
    },
  }
  const f = fixture({ pm })
  const started = Date.now()
  const answer = await f.maintenance._test.updateUnpinnedGithub(pm, ITEM, 'req-late')
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 1150 && elapsed < 1900, `bounded wait took ${elapsed}ms`)
  assert.deepEqual(calls.map(call => call[0]), ['remove', 'install'])
  assert.equal(answer.unsettled, true)
  assert.equal(answer.result.application, 'failed')
  assert.equal(answer.result.error.code, 'round-budget')
  assert.match(answer.result.error.diagnostic, /too-late-unsettled/)
  // The fake operation never settles; clean up its promise value without
  // invoking any plugin-manager mutation or restore path.
  finishTarget({ changed: false, application: 'failed', error: { code: 'late', diagnostic: 'test teardown' } })
})

test('P0 pinned update cancellation retries during the pre-install window and uses the same requestId', async () => {
  const f = fixture({ config: { githubCancelWaitMs: 1500, githubCancelGraceMs: 600 } })
  const ids = []
  let registered = false
  let finishUpdate
  let acknowledgeCancel
  const register = setTimeout(() => { registered = true }, 100)
  const pm = {
    cancelInstall(requestId) {
      ids.push(requestId)
      if (!registered) return Promise.resolve({ status: 'not-running' })
      // The real cancelInstall waits for the official target install to roll
      // back, after which updateBundle still restores the previous Git copy.
      return new Promise(resolve => { acknowledgeCancel = resolve })
    },
  }
  const started = Date.now()
  const pending = f.maintenance._test.runCancellableInstall(pm, 'req-pinned', () => new Promise(resolve => {
    finishUpdate = resolve
  }), Date.now() + 80)
  while (acknowledgeCancel === undefined) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(ids.length >= 2, 'the first cancel must have observed not-running and retried')
  assert.ok(ids.every(id => id === 'req-pinned'))
  acknowledgeCancel({ status: 'cancelled' })
  await new Promise(resolve => setTimeout(resolve, 20))
  finishUpdate({ from: '1.0.0', to: '1.1.0', step: 'install', result: { application: 'failed', error: { code: 'cancelled' } } })
  const answer = await pending
  const elapsed = Date.now() - started
  assert.equal(answer.cancelOutcome.status, 'cancelled')
  assert.equal(answer.unsettled, false)
  assert.equal(answer.result.result.application, 'failed')
  assert.ok(elapsed >= 80 && elapsed < 900, `bounded cancellation took ${elapsed}ms`)
  clearTimeout(register)
})

function registryPM(target = '1.0.0') {
  const calls = []
  return {
    calls,
    async listBundles() { calls.push(['listBundles']); return [{ name: 'registry-demo', version: '1.0.0', update: 'registry', enabled: true }] },
    async listVersions(name) {
      calls.push(['listVersions', name])
      return { status: 'listed', registry: 'https://registry.example/', versions: [{ version: target, bundle: true, deprecated: false, incompatible: false }] }
    },
    async updateBundle(name, version, options) { calls.push(['updateBundle', name, version, options]); return { result: { application: 'restart-required' } } },
    async installBundle() { throw new Error('unexpected installBundle') },
    async removeBundle() { throw new Error('unexpected removeBundle') },
  }
}

for (const key of ['DSH_DESKTOP_VERSION', 'DSH_VERSION']) {
  if (process.env[key] !== undefined) delete process.env[key]
}
test.after(() => { delete process.env.DSH_DESKTOP_VERSION; delete process.env.DSH_VERSION })

test('P1 only an all-latest plugin scan reuses a short-lived same-host cache; manual check bypasses it', async () => {
  const pm = registryPM()
  const item = { name: 'registry-demo', installed: '1.0.0', target: '1.1.0', spec: '', recorded: '^1.0.0' }
  const f = fixture({ pm, item, config: { currentDshVersion: 'runtime-A' } })
  const run = () => f.maintenance._test.runPlugins()
  await run()
  let task = f.state.tasks.find(x => x.id === 'plugins')
  assert.equal(task.status, 'done')
  assert.equal(task.cached, false)
  assert.equal(f.state.pluginFresh.hostVersion, 'runtime-A')
  assert.equal(f.state.pluginFresh.checked, 1)
  assert.equal(pm.calls.filter(x => x[0] === 'listVersions').length, 1)

  await run()
  task = f.state.tasks.find(x => x.id === 'plugins')
  assert.equal(task.cached, true)
  assert.equal(task.status, 'done')
  assert.equal(pm.calls.filter(x => x[0] === 'listVersions').length, 1, 'cached scan must not hit registry')
  assert.match(task.detail, /未重复联网/)

  await f.maintenance._test.runPlugins({ force: true })
  task = f.state.tasks.find(x => x.id === 'plugins')
  assert.equal(task.cached, false)
  assert.equal(pm.calls.filter(x => x[0] === 'listVersions').length, 2, 'manual check must bypass fresh cache')
})

test('P1 cache is invalidated after a host version change, a non-clean result, or TTL expiry', async () => {
  const pm = registryPM()
  const item = { name: 'registry-demo', installed: '1.0.0', target: '1.1.0', spec: '', recorded: '^1.0.0' }
  const f = fixture({ pm, item, config: { currentDshVersion: 'runtime-A', pluginCheckFreshMs: 80 } })
  await f.maintenance._test.runPlugins()
  const checks = () => pm.calls.filter(x => x[0] === 'listVersions').length
  assert.equal(checks(), 1)

  f.state.pluginFresh.hostVersion = 'runtime-OLD'
  await f.maintenance._test.runPlugins()
  assert.equal(checks(), 2, 'different DSH version must rescan')

  f.state.pluginFresh.updated = 1
  await f.maintenance._test.runPlugins()
  assert.equal(checks(), 3, 'non-zero change count must not be cached')

  await new Promise(resolve => setTimeout(resolve, 100))
  await f.maintenance._test.runPlugins()
  assert.equal(checks(), 4, 'expired entry must rescan')
})

test('P1 a round that installed an update or failed does not seed the fresh-check cache', async () => {
  for (const target of ['1.1.0', '1.0.0']) {
    const pm = registryPM(target)
    if (target === '1.0.0') pm.listVersions = async name => { throw new Error('registry unavailable') }
    const item = { name: 'registry-demo', installed: '1.0.0', target: '1.1.0', spec: '', recorded: '^1.0.0' }
    const f = fixture({ pm, item, config: { currentDshVersion: 'runtime-B' } })
    await f.maintenance._test.runPlugins()
    assert.equal(f.state.pluginFresh, null, `target ${target} must not leave a fresh cache`)
  }
})

test('P1 stopping before an unpinned GitHub update never removes the installed plugin', async () => {
  const calls = []
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    async installBundle(spec) { calls.push(['install', spec]); return { application: 'applied' } },
  }
  const f = fixture({ pm })
  f.maintenance.stop()
  const answer = await f.maintenance._test.updateUnpinnedGithub(pm, ITEM, 'req-stopping-before')
  assert.deepEqual(calls, [])
  assert.equal(answer.result.application, 'failed')
  assert.equal(answer.result.error.code, 'stopping')
  assert.match(answer.result.error.diagnostic, /未移除旧插件/)
})

test('P1 stopping after removal restores the old commit and never installs the target', async () => {
  const calls = []
  let releaseRemoval
  let removalStarted
  const started = new Promise(resolve => { removalStarted = resolve })
  const pm = {
    removeBundle(name) {
      calls.push(['remove', name])
      removalStarted()
      return new Promise(resolve => { releaseRemoval = resolve })
    },
    async installBundle(spec) {
      calls.push(['install', spec])
      return { changed: true, application: 'restart-required' }
    },
  }
  const f = fixture({ pm })
  const pending = f.maintenance._test.updateUnpinnedGithub(pm, ITEM, 'req-stopping-remove')
  await started
  f.maintenance.stop()
  releaseRemoval({ application: 'applied' })
  const answer = await pending
  assert.deepEqual(calls, [['remove', 'demo-git'], ['install', `github:acme/demo#${OLD}`]])
  assert.equal(calls.some(call => call[1] === ITEM.spec), false)
  assert.equal(answer.restore.application, 'restart-required')
  assert.equal(answer.result.application, 'failed')
  assert.equal(answer.result.error.code, 'stopping')
  assert.match(answer.result.error.diagnostic, /已回滚到 1\.0\.0/)
})

test('P1 stopping during a registered install requests official cancellation and never overlaps rollback', async () => {
  const calls = []
  let finishTarget
  let targetStarted
  const started = new Promise(resolve => { targetStarted = resolve })
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    installBundle(spec) {
      calls.push(['install', spec])
      if (spec === ITEM.spec) {
        targetStarted()
        return new Promise(resolve => { finishTarget = resolve })
      }
      return Promise.resolve({ changed: true, application: 'restart-required' })
    },
    async cancelInstall(requestId) {
      assert.equal(requestId, 'req-stopping-target-target')
      await new Promise(resolve => setTimeout(resolve, 20))
      finishTarget({ changed: false, application: 'failed', stage: 'install', error: { code: 'cancelled', diagnostic: 'cancelled on host stop' } })
      return { status: 'cancelled' }
    },
  }
  const f = fixture({ pm, config: { githubCancelGraceMs: 120 } })
  const pending = f.maintenance._test.updateUnpinnedGithub(pm, ITEM, 'req-stopping-target')
  await started
  f.maintenance.stop()
  const answer = await pending
  assert.deepEqual(calls, [['remove', 'demo-git'], ['install', ITEM.spec], ['install', `github:acme/demo#${OLD}`]])
  assert.equal(answer.result.application, 'failed')
  assert.equal(answer.result.error.code, 'stopping')
  assert.match(answer.result.error.diagnostic, /已回滚到 1\.0\.0/)
})

test('P1 stop persists an interrupted receipt instead of leaving an orphaned applying slot', () => {
  const f = fixture({ pm: {} })
  Object.assign(f.state.updates, {
    apply: { id: 'req-interrupted', scanId: 'scan', selections: ['plugin:demo-git'], state: 'running', ok: null },
  })
  f.state.phase = 'applying'
  f.state.maintenancePhase = 'applying'
  f.maintenance.stop()
  assert.equal(f.state.updates.apply, null)
  assert.equal(f.state.updates.lastApply.id, 'req-interrupted')
  assert.equal(f.state.updates.lastApply.state, 'complete')
  assert.equal(f.state.updates.lastApply.interrupted, true)
  assert.equal(f.state.updates.lastApply.ok, false)
  assert.equal(f.state.ok, false)
  assert.equal(f.state.phase, 'complete')
})
