import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Script } from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SETTINGS, MODES, MODULE_IDS, WEEKDAY_NAMES, isoWeekday, localDayKey,
  normalizeSettings, patchSettings, scheduleDecision,
} from '../settings.js'
import { createMaintenance } from '../tasks.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(here, '..')
const cleanups = []
test.after(() => { for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch {} } })

const monday = new Date(2026, 11, 28, 9, 30, 0)
const tuesday = new Date(2026, 11, 29, 9, 30, 0)

test('settings defaults and partial patches preserve valid fields', () => {
  assert.deepEqual(MODULE_IDS, ['purge', 'plugins', 'dsh'])
  assert.deepEqual(MODES, ['daily', 'weekly', 'manual'])
  assert.equal(WEEKDAY_NAMES.length, 7)
  assert.equal(DEFAULT_SETTINGS.entryMode, 'wait-all')
  assert.deepEqual(DEFAULT_SETTINGS.modules, { purge: true, plugins: true, dsh: true })
  assert.deepEqual(DEFAULT_SETTINGS.schedule, { mode: 'daily', weekday: 1 })

  const current = { modules: { purge: true, plugins: true, dsh: true }, schedule: { mode: 'daily', weekday: 1 } }
  const next = patchSettings(current, { modules: { plugins: false, dsh: false }, schedule: { mode: 'weekly', weekday: 5 }, entryMode: 'background' })
  assert.deepEqual(next, { modules: { purge: true, plugins: false, dsh: false }, schedule: { mode: 'weekly', weekday: 5 }, entryMode: 'background' })
  assert.deepEqual(current.modules, { purge: true, plugins: true, dsh: true }, 'patch must not mutate the live settings')
  assert.deepEqual(normalizeSettings({ modules: { purge: 'no' }, schedule: { mode: 'nope', weekday: 99 } }), DEFAULT_SETTINGS)
  assert.equal(patchSettings(next, { modules: { purge: false } }).entryMode, 'background', 'partial updates preserve the entry mode')
})

test('settings validation rejects unknown modules, bad booleans, weekdays and modes', () => {
  for (const input of [
    null, [], 'text', { extra: true }, { modules: null }, { modules: [] }, { modules: { unknown: true } },
    { modules: { purge: 1 } }, { schedule: null }, { schedule: [] }, { schedule: { cron: '*' } },
    { schedule: { mode: 'hourly' } }, { schedule: { weekday: 0 } }, { schedule: { weekday: 8 } },
    { schedule: { weekday: 1.5 } }, { schedule: { weekday: 'Mon' } },
    { entryMode: 'fast' }, { entryMode: null }, { entryMode: 1 },
  ]) {
    assert.throws(() => patchSettings(DEFAULT_SETTINGS, input), TypeError, JSON.stringify(input))
  }
})

test('daily schedule runs at most once per local day and manual never runs automatically', () => {
  assert.equal(localDayKey(monday), '2026-12-28')
  assert.equal(isoWeekday(monday), 1)
  assert.equal(isoWeekday(tuesday), 2)
  assert.equal(scheduleDecision(DEFAULT_SETTINGS, monday, null).due, true)
  assert.equal(scheduleDecision(DEFAULT_SETTINGS, monday, null).mode, 'daily')
  const again = scheduleDecision(DEFAULT_SETTINGS, monday, localDayKey(monday))
  assert.equal(again.due, false)
  assert.equal(again.cached, true)
  assert.equal(scheduleDecision({ schedule: { mode: 'manual' } }, monday, null).due, false)
})

test('weekly schedule only runs on the selected weekday', () => {
  const settings = { schedule: { mode: 'weekly', weekday: 2 } }
  assert.equal(scheduleDecision(settings, monday, null).due, false)
  assert.match(scheduleDecision(settings, monday, null).reason, /周二/)
  assert.equal(scheduleDecision(settings, tuesday, null).due, true)
  assert.equal(scheduleDecision(settings, tuesday, null).weekday, 2)
  assert.equal(scheduleDecision(settings, tuesday, localDayKey(tuesday)).due, false)
  for (let weekday = 1; weekday <= 7; weekday++) {
    const date = new Date(2026, 11, 27 + weekday, 8, 0, 0) // 2026-12-28 is Monday.
    assert.equal(isoWeekday(date), weekday)
    assert.equal(scheduleDecision({ schedule: { mode: 'weekly', weekday } }, date, null).due, true)
    assert.equal(scheduleDecision({ schedule: { mode: 'weekly', weekday: (weekday % 7) + 1 } }, date, null).due, false)
  }
})

function offlineFixture({ settings, now = () => monday, tools = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-start-up-settings-'))
  cleanups.push(dir)
  const profileDir = join(dir, 'profile')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: {} }))
  const state = {
    ok: true, phase: 'tasks', lastAutoDay: null, lastFailure: null, tasks: ['purge', 'plugins', 'dsh'].map(id => ({ id, title: id, status: 'pending', pct: 0 })),
  }
  let terminals = 0
  let terminalResolve
  const terminal = new Promise(resolve => { terminalResolve = resolve })
  const logs = []
  const maintenance = createMaintenance({
    ctx: { get: service => service === 'tools' ? { get: toolName => tools[toolName] } : undefined },
    config: { githubRoundBudgetMs: 1000, currentDshVersion: '9.9.9-startup-test' }, state, profileDir, homeDir: dir,
    log: (level, message, detail) => logs.push({ level, message, detail }),
    onChange: () => {}, onTerminal: () => { terminals++; terminalResolve() }, getPluginManager: () => null,
    getSettings: () => settings, now,
  })
  return { maintenance, state, logs, get terminals() { return terminals }, terminal }
}

test('start() skips a weekly run on another weekday without calling any module', async () => {
  const settings = { modules: { purge: true, plugins: true, dsh: true }, schedule: { mode: 'weekly', weekday: 2 } }
  const f = offlineFixture({ settings })
  const result = await f.maintenance.start({ mode: 'background' })
  assert.equal(result.started, false)
  assert.equal(result.skipped, true)
  assert.equal(f.state.phase, 'complete')
  assert.equal(f.state.ok, true)
  assert.equal(f.state.lastAutoDay, null, 'a skipped day must not consume the next scheduled day')
  assert.equal(f.state.lastRunReason, 'automatic-skipped')
  assert.ok(f.state.tasks.every(task => task.status === 'skipped'))
  assert.ok(f.state.tasks.every(task => /自动检查本次跳过/.test(task.detail)))
  assert.equal(f.terminals, 1)
  await f.terminal
})

test('manual check ignores the manual-only schedule, runs only enabled modules, and rejects overlap', async () => {
  const settings = { modules: { purge: true, plugins: false, dsh: false }, schedule: { mode: 'manual', weekday: 1 } }
  let calls = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const tools = { purge_apply: { execute: async () => { calls++; await gate; return 'applied=2, already=61' } } }
  const f = offlineFixture({ settings, tools })
  const result = f.maintenance.runManual()
  assert.equal(result.started, true)
  assert.equal(f.maintenance.isRunning(), true)
  const overlapping = f.maintenance.runManual()
  assert.equal(overlapping.started, false)
  assert.equal(overlapping.busy, true)
  release()
  await f.terminal
  const purge = f.state.tasks.find(task => task.id === 'purge')
  assert.equal(purge.status, 'done')
  assert.equal(purge.applied, 2)
  assert.equal(purge.already, 61)
  for (const id of ['plugins', 'dsh']) {
    const task = f.state.tasks.find(item => item.id === id)
    assert.equal(task.status, 'skipped')
    assert.match(task.detail, /已在 Start-Up 插件设置中关闭/)
  }
  assert.equal(calls, 1)
  assert.equal(f.state.maintenancePhase, 'complete')
  assert.equal(f.state.lastRunReason, 'manual')
  assert.equal(f.state.ok, true)
  assert.equal(f.state.lastAutoDay, null, 'manual checks do not consume an automatic schedule day')
})

test('manual check refuses to start when every module is disabled', async () => {
  const settings = { modules: { purge: false, plugins: false, dsh: false }, schedule: { mode: 'manual', weekday: 1 } }
  const f = offlineFixture({ settings })
  const result = f.maintenance.runManual()
  assert.equal(result.started, false)
  assert.equal(result.disabled, true)
  assert.equal(f.maintenance.isRunning(), false)
  assert.equal(f.terminals, 0)
})

test('failed checks persist as an acknowledgement record until a later real check clears them', async () => {
  const settings = { modules: { purge: true, plugins: false, dsh: false }, schedule: { mode: 'manual', weekday: 1 } }
  let toolResult = 'ERROR: 已找到 DeepSeek Harness.exe，官方宿主在 app.asar 里，请在对应客户端点应用。'
  const tools = { purge_apply: { execute: async () => toolResult } }
  const f = offlineFixture({ settings, tools })
  const settle = async () => {
    const until = Date.now() + 3000
    while (f.maintenance.isRunning() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(f.maintenance.isRunning(), false, 'check should finish in the offline fixture')
  }

  const skipped = await f.maintenance.start({ mode: 'background' })
  assert.equal(skipped.skipped, true)
  assert.equal(f.state.lastFailure, null)

  f.maintenance.runManual()
  await settle()
  const failed = f.state.lastFailure
  assert.equal(f.state.ok, false)
  assert.equal(failed.reason, 'manual')
  assert.equal(failed.acknowledgedAt, null)
  assert.deepEqual(failed.items.map(item => item.id), ['purge'])
  assert.match(failed.items[0].detail, /app\.asar/)
  assert.ok(failed.id && failed.detectedAt, 'incident is distinct and timestamped')

  toolResult = 'applied=2, already=61'
  f.maintenance.runManual()
  await settle()
  assert.equal(f.state.ok, true)
  assert.equal(f.state.lastFailure, null, 'only a real all-clear result clears the incident')

  const runtime = f.maintenance.recordRuntimeFailure(new Error('模拟维护线程异常'))
  assert.equal(runtime.error, '模拟维护线程异常')
  assert.deepEqual(runtime.items.map(item => item.id), ['runtime'])
})

test('start-up client compiles and exposes entry timing, timing display and accessible controls', () => {
  const source = readFileSync(join(pkgDir, 'client.js'), 'utf8')
  assert.doesNotThrow(() => new Script(source, { filename: 'client.js' }))
  for (const expected of [
    '（已安装的插件较多时，需要等待更长时间）', 'if (!cancelled && data && data.runId) {',
    '全部完成后进入', '插件就绪后进入', '每次启动检查', '每周指定一天', '仅手动',
    'class', 'dss-savebar', 'dss-btn primary', '保存设置', 'setEntryMode', 'setScheduleMode', 'setWeekday',
    '总耗时', '已用时', 'foregroundReadyAtMs', 'durations.totalMs', '上次启动', '后台运行 · 不计入总耗时',
    "role: 'switch'", "role: 'radio'", "role: 'radiogroup'", "role: 'progressbar'", 'aria-checked', 'aria-label',
    '/settings', '/check', 'void load() }, 1100)', 'If-None-Match', 'AbortController',
    'visibilitychange', 'res.status === 304', '}, [gone])', 'idle ? 1200 : 240'
  ]) assert.ok(source.includes(expected), `client is missing ${expected}`)
  assert.ok(!source.includes('<select'), 'frequency and entry mode must not fall back to native selects')
  assert.ok(!source.includes('data.ok !== false'), 'a failed maintenance result must not hide the terminal snapshot')
  for (const moduleId of MODULE_IDS) assert.match(source, new RegExp(`id: '${moduleId}'`))
})
