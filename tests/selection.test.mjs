import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMaintenance } from '../tasks.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const cleanups = []
test.after(() => { for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch {} } })

async function until(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const value = check()
    if (value) return value
    await sleep(15)
  }
  throw new Error('timed out waiting for an explicit update transition')
}

function registryPM(names, { delayMs = 0 } = {}) {
  const calls = []
  return {
    calls,
    async listBundles() {
      calls.push(['listBundles'])
      return names.map(name => ({ name, version: '1.0.0', update: 'registry', enabled: true }))
    },
    async listVersions(name) {
      calls.push(['listVersions', name])
      return {
        status: 'listed', registry: 'https://registry.example/',
        versions: [{ version: '1.1.0', bundle: true, deprecated: false, incompatible: false }],
      }
    },
    async updateBundle(name, version, options) {
      calls.push(['updateBundle', name, version, options])
      if (delayMs) await sleep(delayMs)
      return { result: { application: 'restart-required' } }
    },
    async installBundle() { throw new Error('unexpected installBundle') },
    async removeBundle() { throw new Error('unexpected removeBundle') },
  }
}

function fixture({ names = ['alpha-demo', 'beta-demo'], pm = registryPM(names), modules = { purge: false, plugins: true, dsh: false } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-start-up-selection-'))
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
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'selection-fixture', private: true, dependencies }))
  const state = {
    ok: true, phase: 'tasks', maintenanceMode: 'blocking', maintenancePhase: 'running',
    tasks: ['purge', 'plugins', 'dsh'].map(id => ({ id, status: 'pending', pct: 0 })),
  }
  const settings = { modules, schedule: { mode: 'daily', weekday: 1 }, entryMode: 'wait-all' }
  const logs = []
  let terminals = 0
  const maintenance = createMaintenance({
    ctx: {}, config: { currentDshVersion: '9.9.9-selection-test', githubMirrors: [], githubRoundBudgetMs: 1000 },
    state, profileDir, homeDir: dir, getPluginManager: () => pm, getSettings: () => settings,
    log: (level, message, detail) => logs.push({ level, message, detail }),
    onChange: () => {}, onTerminal: () => { terminals++ }, settings,
  })
  return { maintenance, state, pm, logs, settings, get terminals() { return terminals } }
}

function harnessFixture() {
  const f = fixture({ names: [] })
  const tasks = f.state.tasks
  tasks.find(task => task.id === 'plugins').status = 'skipped'
  tasks.find(task => task.id === 'purge').status = 'skipped'
  Object.assign(tasks.find(task => task.id === 'dsh'), {
    status: 'available', current: '0.4.0-rc.1', latest: '0.4.0-rc.2',
    detail: '发现官方新版；等待选择',
  })
  f.state.ok = true
  f.state.phase = 'choice'
  f.state.maintenanceMode = 'blocking'
  f.state.maintenancePhase = 'awaiting-selection'
  f.state.maintenanceStartedAt = new Date().toISOString()
  f.state.updates = {
    scanId: 'scan-harness', scannedAt: new Date().toISOString(), pending: true,
    options: [{ id: 'harness', type: 'harness', name: 'DeepSeek Harness', from: '0.4.0-rc.1', to: '0.4.0-rc.2' }],
    apply: null, lastApply: null,
  }
  Object.assign(f.settings, { modules: { purge: false, plugins: false, dsh: true }, schedule: { mode: 'manual', weekday: 1 }, entryMode: 'wait-all' })
  return f
}

test('blocking startup scan pauses at a real choice and updates only the selected registry plugin', async () => {
  const pm = registryPM(['alpha-demo', 'beta-demo'])
  const f = fixture({ pm })
  await f.maintenance.start({ mode: 'blocking' })
  assert.equal(f.state.phase, 'choice')
  assert.equal(f.state.maintenanceMode, 'blocking')
  assert.equal(f.state.maintenancePhase, 'awaiting-selection')
  assert.equal(f.maintenance.isRunning(), false)
  assert.deepEqual(f.state.updates.options.map(option => option.id), ['plugin:alpha-demo', 'plugin:beta-demo'])
  assert.equal(f.state.updates.pending, true)
  assert.equal(f.state.updates.apply, null)
  assert.equal(pm.calls.filter(call => call[0] === 'updateBundle').length, 0, 'a read-only scan must not install anything')

  const scanId = f.state.updates.scanId
  assert.equal(f.maintenance.applySelected({ scanId, selections: [] }).code, 'empty-selection')
  assert.equal(f.maintenance.applySelected({ scanId: 'expired', selections: ['plugin:alpha-demo'] }).code, 'stale-scan')
  assert.equal(f.maintenance.applySelected({ scanId, selections: ['plugin:unknown'] }).code, 'stale-scan')
  assert.equal(pm.calls.filter(call => call[0] === 'updateBundle').length, 0)

  const accepted = f.maintenance.applySelected({ scanId, selections: ['plugin:alpha-demo', 'plugin:alpha-demo'] })
  assert.equal(accepted.accepted, true)
  assert.deepEqual(accepted.apply.pluginNames, ['alpha-demo'])
  await until(() => f.state.updates.lastApply && f.state.updates.lastApply.finishedAt)
  const updates = f.state.updates
  assert.equal(updates.apply, null)
  assert.equal(updates.lastApply.state, 'complete')
  assert.equal(updates.lastApply.ok, true)
  assert.deepEqual(updates.lastApply.selections, ['plugin:alpha-demo'])
  assert.equal(updates.lastApply.updated, 1)
  assert.equal(updates.lastApply.runStartedAt, f.state.maintenanceStartedAt)
  assert.deepEqual(pm.calls.filter(call => call[0] === 'updateBundle').map(call => call[1]), ['alpha-demo'])
  assert.deepEqual(updates.options.map(option => option.id), ['plugin:beta-demo'], 'an unselected available update remains available')
  assert.equal(updates.pending, true)
  assert.equal(f.state.phase, 'complete')
  assert.equal(f.state.ok, true)
  assert.equal(f.state.tasks.find(task => task.id === 'plugins').updated, 1)
  assert.ok(f.terminals >= 1)
})

test('a busy update rejects overlap and a stale selection cannot start a second installation', async () => {
  const pm = registryPM(['alpha-demo'], { delayMs: 90 })
  const f = fixture({ names: ['alpha-demo'], pm })
  await f.maintenance.start({ mode: 'blocking' })
  const scanId = f.state.updates.scanId
  const accepted = f.maintenance.applySelected({ scanId, selections: ['plugin:alpha-demo'] })
  assert.equal(accepted.accepted, true)
  assert.equal(f.state.phase, 'applying')
  assert.equal(f.maintenance.isRunning(), true)
  assert.equal(f.maintenance.applySelected({ scanId, selections: ['plugin:alpha-demo'] }).code, 'busy')
  await until(() => f.state.updates.lastApply && f.state.updates.lastApply.finishedAt)
  assert.equal(f.maintenance.applySelected({ scanId, selections: ['plugin:alpha-demo'] }).code, 'stale-scan')
  assert.equal(pm.calls.filter(call => call[0] === 'updateBundle').length, 1)
})

test('choosing Harness only hands off to the official updater and never marks installation complete', () => {
  const f = harnessFixture()
  const accepted = f.maintenance.applySelected({ scanId: 'scan-harness', selections: ['harness'] })
  assert.equal(accepted.accepted, true)
  assert.equal(f.state.phase, 'handoff')
  assert.equal(f.state.maintenancePhase, 'handoff')
  assert.equal(f.state.updates.apply.state, 'handoff')
  const dsh = f.state.tasks.find(task => task.id === 'dsh')
  assert.equal(dsh.status, 'available')
  assert.equal(dsh.action, 'awaitingHandoff')
  assert.match(dsh.detail, /官方桌面更新器/)
  assert.equal(f.maintenance.acknowledgeHandoff('wrong-id').code, 'stale-apply')
  assert.equal(f.state.phase, 'handoff', 'a wrong acknowledgement cannot release the handoff')

  const ack = f.maintenance.acknowledgeHandoff(accepted.applyId)
  assert.equal(ack.ok, true)
  assert.equal(f.state.updates.lastApply.state, 'handed-off')
  assert.equal(f.state.updates.lastApply.ok, true)
  assert.equal(dsh.status, 'handed-off')
  assert.equal(dsh.action, null)
  assert.match(dsh.detail, /尚未确认安装结果/)
  assert.equal(f.state.phase, 'complete')
  assert.equal(f.state.ok, true)
  assert.equal(f.maintenance.acknowledgeHandoff(accepted.applyId).idempotent, true)
  assert.equal(f.state.updates.lastApply.updated, 0)
  assert.equal(f.state.updates.lastApply.runStartedAt, f.state.maintenanceStartedAt)
})

test('a failed official handoff returns to the live choice with the error and the retained selection', () => {
  const f = harnessFixture()
  const first = f.maintenance.applySelected({ scanId: 'scan-harness', selections: ['harness'] })
  assert.equal(f.state.phase, 'handoff')
  const scannedAt = f.state.updates.scannedAt
  const returned = f.maintenance.returnHandoff(first.applyId, '不能调用桌面更新入口')
  assert.equal(returned.ok, true)
  assert.equal(f.state.phase, 'choice')
  assert.equal(f.state.maintenancePhase, 'awaiting-selection')
  assert.equal(f.state.updates.apply, null)
  assert.equal(f.state.updates.lastApply.state, 'returned')
  assert.match(f.state.updates.lastApply.error, /不能调用桌面更新入口/)
  assert.deepEqual(f.state.updates.options.map(option => option.id), ['harness'])
  assert.notEqual(f.state.updates.scanId, 'scan-harness', 'a returned handoff gets a fresh scan id')
  assert.equal(f.state.updates.scannedAt, scannedAt, 'a returned decision keeps the original scan duration')
  assert.equal(f.state.updates.lastApply.updated, 0)
  assert.equal(f.state.tasks.find(task => task.id === 'dsh').status, 'available')
  assert.equal(f.state.tasks.find(task => task.id === 'dsh').action, 'openOfficialUpdater')
  assert.equal(f.maintenance.isRunning(), false)

  const second = f.maintenance.applySelected({ scanId: f.state.updates.scanId, selections: ['harness'] })
  assert.equal(second.accepted, true)
  assert.equal(f.state.phase, 'handoff')
  f.maintenance.acknowledgeHandoff(second.applyId)
  assert.equal(f.state.phase, 'complete')
  assert.equal(f.state.updates.lastApply.state, 'handed-off')
})

test('a combined selection preserves a successful plugin update if Harness handoff cannot open', async () => {
  const pm = registryPM(['alpha-demo'], { delayMs: 20 })
  const f = fixture({ names: ['alpha-demo'], pm, modules: { purge: false, plugins: true, dsh: true } })
  const plugins = f.state.tasks.find(task => task.id === 'plugins')
  Object.assign(plugins, {
    status: 'available', pct: 100,
    items: [{ name: 'alpha-demo', from: '1.0.0', to: '1.1.0', status: 'available', type: 'plugin' }],
  })
  Object.assign(f.state.tasks.find(task => task.id === 'dsh'), {
    status: 'available', current: '0.4.0-rc.1', latest: '0.4.0-rc.2',
  })
  f.state.phase = 'choice'; f.state.maintenanceMode = 'blocking'; f.state.maintenancePhase = 'awaiting-selection'
  f.state.updates = {
    scanId: 'combined-scan', scannedAt: new Date().toISOString(), pending: true,
    options: [
      { id: 'plugin:alpha-demo', type: 'plugin', name: 'alpha-demo', from: '1.0.0', to: '1.1.0', sourceKind: 'registry' },
      { id: 'harness', type: 'harness', name: 'DeepSeek Harness', from: '0.4.0-rc.1', to: '0.4.0-rc.2' },
    ], apply: null, lastApply: null,
  }
  Object.assign(f.settings, { modules: { purge: false, plugins: true, dsh: true }, schedule: { mode: 'manual', weekday: 1 }, entryMode: 'wait-all' })

  const accepted = f.maintenance.applySelected({ scanId: 'combined-scan', selections: ['plugin:alpha-demo', 'harness'] })
  assert.equal(accepted.accepted, true)
  assert.equal(f.state.phase, 'applying')
  assert.equal(f.maintenance.applySelected({ scanId: 'combined-scan', selections: ['harness'] }).code, 'busy')
  await until(() => f.state.phase === 'handoff')
  assert.equal(plugins.updated, 1)
  assert.equal(f.state.updates.apply.state, 'handoff')
  assert.deepEqual(f.state.updates.apply.pluginNames, ['alpha-demo'])
  assert.equal(pm.calls.filter(call => call[0] === 'updateBundle').length, 1)

  const returned = f.maintenance.returnHandoff(accepted.applyId, '未找到官方更新入口')
  assert.equal(returned.ok, true)
  assert.equal(f.state.phase, 'choice')
  assert.equal(f.state.updates.apply, null)
  assert.equal(f.state.updates.lastApply.state, 'returned')
  assert.equal(f.state.updates.lastApply.ok, true, 'the already successful plugin step stays a success')
  assert.equal(f.state.updates.lastApply.updated, 1)
  assert.equal(plugins.updated, 1)
  assert.equal(f.state.tasks.find(task => task.id === 'dsh').status, 'available')
  assert.deepEqual(f.state.updates.options.map(option => option.id), ['harness'])
  assert.equal(pm.calls.filter(call => call[0] === 'updateBundle').length, 1, 'returning does not repeat installation')
})

test('deferring a choice records a skip without invoking either updater', () => {
  const f = harnessFixture()
  assert.equal(f.maintenance.skipPendingSelection(), true)
  assert.equal(f.state.phase, 'complete')
  assert.equal(f.state.maintenancePhase, 'complete')
  assert.equal(f.maintenance.isRunning(), false)
  assert.equal(f.state.updates.apply, null)
  assert.equal(f.state.updates.lastApply.state, 'skipped')
  assert.equal(f.state.updates.lastApply.ok, true)
  assert.deepEqual(f.state.updates.lastApply.selections, [])
  assert.equal(f.state.tasks.find(task => task.id === 'dsh').status, 'available')
  assert.equal(f.maintenance.skipPendingSelection(), false, 'a choice can only be skipped once')
})
