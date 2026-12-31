/**
 * DSH Start-Up — host half.
 *
 * This module deliberately has no mandatory Cordis service dependency. The
 * Loader can therefore mount it before the normal third-party gate opens.
 * HTTP registration happens later, when webServer becomes available.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createMaintenance } from './tasks.js'
import { PLUGIN_VERSION } from './version.js'
import {
  DEFAULT_SETTINGS, ENTRY_MODES, MODULE_IDS, WEEKDAY_NAMES,
  loadJson, normalizeSettings, patchSettings, renameWithRetry, scheduleDecision, writeJsonAtomic,
} from './settings.js'
import {
  appendTimingHistory, createTiming, finishForegroundTiming, markTiming,
  normalizeTimingHistory, timingRecord,
} from './timing.js'

export const name = 'start-up'
export const inject = []
// Re-exported from version.js so existing imports keep working; the version
// itself must only be edited in version.js.
export { PLUGIN_VERSION }

const boundedInt = (value, fallback, min, max) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
}

// Display aliases are purely cosmetic: an unknown id falls back to the
// generic "xxx 插件" naming below. Only names with general meaning are kept;
// the list intentionally carries no machine-specific plugin inventory.
const ALIASES = {
  'start-up': 'Start-Up 启动闸门',
  'dsh-start-up': 'Start-Up 启动闸门',
  'boot-defer': '旧启动门控',
  'dsh-plugin-auto-update': '旧自动更新',
}

function prettyName(id, moduleName) {
  if (ALIASES[id]) return ALIASES[id]
  let raw = String(moduleName ?? id ?? 'plugin')
  raw = raw.replace(/^cordis:/, '')
  if (raw.startsWith('.') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    const tail = raw.replace(/\\/g, '/').split('/').pop() || raw
    return ALIASES[tail.replace(/\.(mjs|cjs|js)$/i, '')] || `本地插件 ${tail}`
  }
  raw = raw.replace(/^@deepseek-ai\//, '').replace(/^dsh-/, '')
  return `${raw} 插件`
}

function isGateExpr(disabled) {
  if (disabled == null) return false
  try {
    const text = typeof disabled === 'string' ? disabled : JSON.stringify(disabled)
    return text.includes('__dshBootDefer')
  } catch {
    return false
  }
}

function jsonResponse(res, status, body) {
  if (res.writableEnded) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))

export function apply(ctx, config = {}) {
  const t0 = Date.now()
  // The profile patch gates the third-party entries with
  // `disabled: !!js "!globalThis.__dshBootDefer"`. The initial compose has
  // already evaluated that expression to true (those entries start disabled
  // and rollout enables them one by one), so the flag can be raised here:
  // every later profile recompose (plugin install/upgrade/remove, patch write)
  // then evaluates the expression to false and leaves the entries running.
  // Without it a recompose re-disables all gated entries mid-run -- bili-native
  // among them, whose orphaned fetch interceptor then refuses every model
  // request with "host app is quitting or restarting" (#8051).
  globalThis.__dshBootDefer = true
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const stateDir = join(home, 'start-up')
  const statePath = join(stateDir, 'last-run.json')
  const settingsPath = join(stateDir, 'settings.json')
  const logPath = join(stateDir, 'events.ndjson')
  mkdirSync(stateDir, { recursive: true })
  const nowIso = () => new Date().toISOString()
  const log = (level, message, detail) => {
    try {
      const line = { at: nowIso(), level, message, ...(detail === undefined ? {} : { detail }) }
      writeFileSync(logPath, JSON.stringify(line) + '\n', { flag: 'a', encoding: 'utf8' })
    } catch { /* diagnostics must never break boot */ }
  }
  let settings = normalizeSettings(loadJson(settingsPath, DEFAULT_SETTINGS, log))
  const settingsRevision = () => createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 16)
  // This choice is captured for the current boot. Saving another mode affects
  // the next cold start, never the run that is already in progress.
  const runEntryMode = settings.entryMode
  const saveSettings = (next) => {
    const normalized = normalizeSettings(next)
    writeJsonAtomic(settingsPath, normalized)
    settings = normalized
    return settings
  }
  const priorRun = loadJson(statePath, {}, log)
  // Carry an unresolved warning across cold starts. Builds before 0.2.4 kept
  // only the boolean result; migrate a failed historical run once so updating
  // the plugin cannot silently lose the incident that is already on disk.
  const priorFailure = (() => {
    if (priorRun.lastFailure && typeof priorRun.lastFailure === 'object' && !Array.isArray(priorRun.lastFailure)) return priorRun.lastFailure
    if (Object.prototype.hasOwnProperty.call(priorRun, 'lastFailure') || priorRun.ok !== false) return null
    const items = (Array.isArray(priorRun.tasks) ? priorRun.tasks : [])
      .filter(task => task && (task.status === 'failed' || Number(task.warning) > 0))
      .map(task => ({ id: task.id, title: task.title || task.id, status: task.status || 'failed', detail: task.detail || '', warning: Number(task.warning) || 0 }))
    if (priorRun.error) items.push({ id: 'runtime', title: '启动检查异常', status: 'failed', detail: String(priorRun.error) })
    if (!items.length) return null
    return {
      version: 1,
      id: `legacy:${priorRun.runId || 'previous-run'}`,
      startedAt: priorRun.maintenanceStartedAt || null,
      detectedAt: priorRun.finishedAt || priorRun.maintenanceFinishedAt || nowIso(),
      reason: priorRun.lastRunReason || 'unknown',
      mode: priorRun.maintenanceMode || null,
      acknowledgedAt: null,
      error: priorRun.error ? String(priorRun.error) : null,
      items,
    }
  })()

  // A host HMR reload is not another startup. Keep the original process
  // identity and never append a hot-reload measurement to cold-boot history.
  const PROCESS_BOOT = Symbol.for('dsh-start-up.process-boot')
  const inheritedBoot = globalThis[PROCESS_BOOT]
  const processStartedAtMs = Math.round(Date.now() - process.uptime() * 1000)
  const sameProcessPrevious = !inheritedBoot && priorRun.hostPid === process.pid
    && typeof priorRun.startedAt === 'string' && Date.parse(priorRun.startedAt) >= processStartedAtMs - 250
  const hmrTakeover = Boolean(inheritedBoot || sameProcessPrevious)
  const runId = inheritedBoot?.runId
    ?? (sameProcessPrevious && typeof priorRun.timing?.runId === 'string' ? priorRun.timing.runId : randomUUID())
  const startedAtMs = inheritedBoot?.startedAtMs
    ?? (sameProcessPrevious && Number.isFinite(priorRun.timing?.startedAtMs) ? priorRun.timing.startedAtMs : processStartedAtMs)
  const bootIdentity = inheritedBoot ?? {
    runId,
    startedAtMs,
    timingHistory: normalizeTimingHistory(priorRun.timingHistory),
    gateMode: 'pending',
  }
  if (!inheritedBoot) globalThis[PROCESS_BOOT] = bootIdentity
  // Every evaluation gets a fresh write ticket and ETag namespace. Old
  // asynchronous callbacks may outlive an HMR replacement; they must never
  // overwrite the replacement generation's snapshot.
  const generation = (Number(bootIdentity.generation) || 0) + 1
  bootIdentity.generation = generation
  const generationId = randomUUID()
  const isCurrentGeneration = () => bootIdentity.generation === generation
  let timing = inheritedBoot && priorRun.timing?.runId === runId
    ? priorRun.timing
    : createTiming({ runId, mode: runEntryMode, startedAtMs, hmrTakeover })

  let disposed = false
  let rolloutStarted = false
  let rolloutIssued = false
  let tasksStarted = false
  let stableSince = 0
  let persistTimer = null
  let persistDirty = false
  let persistFailures = 0
  const attempts = new Map()
  const enableErrors = new Map()
  const rearmAt = new Map()
  const REARM_COOLDOWN_MS = 1500
  const runtime = new Map()

  // Cordis HMR runs a plugin's apply() inside an exclusive transaction.
  // Timers created here inherit that AsyncLocalStorage store.  When a timer
  // later calls another plugin (or this plugin updates itself), HMR sees a
  // nested transaction and rejects it.  Run deferred work outside that store;
  // the store is absent on a normal cold boot, so this is a no-op there.
  let hmrIsolationLogged = false
  const outsideHmr = (fn) => {
    let transaction = null
    // Resolve through this plugin's own injected context first. Optional
    // lookups happen in separate guards because an uninjected Cordis service
    // or root access can throw, and that must not discard a working lookup.
    try {
      const candidate = ctx.get('hmr')?.executing
      if (candidate && typeof candidate.exit === 'function' && typeof candidate.getStore === 'function') transaction = candidate
    } catch { /* optional service */ }
    if (!transaction) {
      try {
        const root = ctx.root
        const candidate = root?.get?.('hmr')?.executing
        if (candidate && typeof candidate.exit === 'function' && typeof candidate.getStore === 'function') transaction = candidate
      } catch { /* optional service */ }
    }
    if (transaction && transaction.getStore()) {
      if (!hmrIsolationLogged) {
        hmrIsolationLogged = true
        log('info', 'deferred work isolated from HMR transaction')
      }
      return transaction.exit(fn)
    }
    return fn()
  }

  const state = {
    ok: true,
    plugin: 'dsh-start-up',
    version: PLUGIN_VERSION,
    revision: 0,
    gateMode: bootIdentity.gateMode || 'pending',
    gateNotice: null,
    runId,
    hostPid: process.pid,
    startedAt: new Date(t0).toISOString(),
    startedAtMs,
    phase: 'waiting_ui',
    uiConnected: false,
    uiConnectedAt: null,
    pluginPhase: 'waiting_ui',
    maintenancePhase: 'idle',
    entryMode: runEntryMode,
    maintenanceMode: runEntryMode === 'background' ? 'background' : 'blocking',
    maintenanceStartedAt: null,
    maintenanceFinishedAt: null,
    lastRunReason: null,
    lastFailure: priorFailure,
    lastAutoDay: typeof priorRun.lastAutoDay === 'string' ? priorRun.lastAutoDay : null,
    // Only an all-clear plugin scan is reusable. A round that installed,
    // failed, deferred or was interrupted never seeds this cache.
    pluginFresh: priorRun.pluginFresh && typeof priorRun.pluginFresh === 'object' && !Array.isArray(priorRun.pluginFresh) ? priorRun.pluginFresh : null,
    backgroundMaintenance: runEntryMode === 'background',
    settings,
    timing,
    timingHistory: bootIdentity.timingHistory,
    counts: { total: 0, active: 0, loading: 0, pending: 0, waiting: 0, failed: 0, settled: 0 },
    percent: 0,
    current: '等待启动界面接管',
    plugins: [],
    updates: { scanId: null, scannedAt: null, options: [], pending: false, apply: null, lastApply: null },
    tasks: [
      { id: 'purge', title: '应用 PURGE 全部补丁', pct: 0, status: 'pending', detail: '等待插件加载完成' },
      { id: 'plugins', title: '检查插件更新', pct: 0, status: 'pending', detail: '等待插件加载完成' },
      { id: 'dsh', title: '检查 Harness 版本', pct: 0, status: 'pending', detail: '等待插件加载完成' },
    ],
    finishedAt: null,
    dismissedAt: null,
    // Diagnostics keep a stable display path in snapshots; the absolute path
    // stays local to the log writer and never enters /status or last-run.json.
    logPath: process.env.DSH_HOME ? logPath : '~/.dsh/start-up/events.ndjson',
  }

  let maintenance = null
  let pluginManager = null
  const persistNow = (finalWrite = false) => {
    if (!isCurrentGeneration() || (disposed && !finalWrite)) return false
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    if (!persistDirty) return true
    let tmp = null
    try {
      // HMR can briefly leave an older generation alive in the same process.
      // Give every write its own staging file so those generations cannot
      // rename over one another's temporary file.
      tmp = `${statePath}.tmp-${process.pid}-${randomUUID()}`
      writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
      renameWithRetry(tmp, statePath)
      tmp = null
      persistDirty = false
      persistFailures = 0
      return true
    } catch (error) {
      if (tmp) { try { unlinkSync(tmp) } catch {} }
      log('warn', 'persist failed', String(error?.message || error))
      persistFailures += 1
      if (!disposed && isCurrentGeneration() && !persistTimer) {
        // Keep the dirty flag. A later state transition or this bounded retry
        // will write the complete current snapshot; never claim it was saved.
        persistTimer = setTimeout(() => { persistTimer = null; persistNow() }, Math.min(5000, 250 * 2 ** Math.min(4, persistFailures - 1)))
        if (typeof persistTimer.unref === 'function') persistTimer.unref()
      }
      return false
    }
  }
  const schedulePersist = () => {
    if (disposed || !isCurrentGeneration()) return
    persistDirty = true
    state.revision = (Number(state.revision) || 0) + 1
    if (persistTimer) return
    persistTimer = setTimeout(() => { persistTimer = null; persistNow() }, boundedInt(config.persistMs, 120, 20, 5000))
    if (typeof persistTimer.unref === 'function') persistTimer.unref()
  }

  const scanEntry = (entry) => {
    const o = entry.options || {}
    const id = String(o.id ?? 'unknown')
    const gated = isGateExpr(o.disabled)
    // Explicitly disabled entries and conditionals unrelated to the old gate
    // are not part of this boot. Calling the getter is safe: it is pure.
    let enabled = false
    try { enabled = !entry.disabled } catch { enabled = !o.disabled }
    if (!gated && !enabled) return null
    if (gated && !attempts.has(id) && !entry.fiber) {
      return { id, key: id, name: prettyName(id, o.name), moduleName: String(o.name ?? ''), status: 'pending', gated: true }
    }
    let status = 'pending'
    let error
    const fiber = entry.fiber
    if (fiber) {
      const value = fiber.state
      if (value === 2) status = 'active'
      else if (value === 3) { status = 'failed'; error = fiber.error?.message || fiber.error?.code || '插件启动失败' }
      else if (value === 1 || value === 5) status = 'loading'
      else if (value === 4) status = 'failed'
      else status = entry._initTask ? 'loading' : 'pending'
    } else if (entry._initTask) {
      status = 'loading'
    } else if (attempts.has(id) || enabled) {
      let disabledNow = false
      try { disabledNow = entry.disabled === true } catch { /* expression evaluation failed */ }
      if (gated && disabledNow) {
        // A profile recompose re-applied the patch expression and disabled the
        // entry again; the re-arm guard in scan() enables it back.
        status = 'pending'
      } else {
        status = attempts.has(id) ? 'failed' : (entry.moduleNamespace === undefined && enabled ? 'failed' : 'pending')
      }
      if (status === 'failed' && !error) error = enableErrors.get(id) || '模块未能导入或启动失败'
    }
    return { id, key: id, name: prettyName(id, o.name), moduleName: String(o.name ?? ''), status, gated }
  }

  const scan = () => {
    const now = Date.now()
    const seen = new Set()
    let changed = false
    for (const entry of ctx.loader.entries()) {
      if (entry.options?.group) continue
      let row
      try { row = scanEntry(entry) } catch (error) {
        log('warn', 'scan entry failed', String(error?.stack || error))
        continue
      }
      if (!row) continue
      seen.add(row.key)
      // Safety net: if a profile recompose still disables a gated entry after
      // rollout (for example when the gate expression evaluates against a
      // context where the flag is missing), enable it again.
      if (row.gated && row.status === 'pending' && !entry.fiber && attempts.has(row.key)
        && Date.now() - (rearmAt.get(row.key) ?? 0) >= REARM_COOLDOWN_MS) {
        rearmAt.set(row.key, Date.now())
        log('warn', 're-enabling gated entry disabled after rollout', { id: row.id })
        try {
          const promise = entry.update({ ...entry.options, disabled: false })
          Promise.resolve(promise).catch(error => {
            log('warn', 're-arm failed', { id: row.id, error: String(error?.stack || error) })
          })
        } catch (error) {
          log('warn', 're-arm threw', { id: row.id, error: String(error?.stack || error) })
        }
      }
      let entryState = runtime.get(row.key)
      if (!entryState) {
        entryState = { key: row.key, id: row.id, name: row.name, moduleName: row.moduleName, gated: row.gated, firstSeenAt: nowIso() }
        runtime.set(row.key, entryState)
        changed = true
      }
      if (entryState.name !== row.name) { entryState.name = row.name; changed = true }
      if (entryState.moduleName !== row.moduleName) { entryState.moduleName = row.moduleName; changed = true }
      if (entryState.gated !== row.gated) { entryState.gated = row.gated; changed = true }
      if (row.status === 'loading' && entryState.loadStartedAt == null) { entryState.loadStartedAt = nowIso(); changed = true }
      if ((row.status === 'active' || row.status === 'failed') && entryState.endedAt == null && entryState.loadStartedAt) { entryState.endedAt = nowIso(); changed = true }
      if (entryState.status !== row.status) { entryState.status = row.status; changed = true }
      if (row.error) {
        if (entryState.error !== row.error) { entryState.error = row.error; changed = true }
      } else if ('error' in entryState) { delete entryState.error; changed = true }
    }
    for (const key of [...runtime.keys()]) if (!seen.has(key)) { runtime.delete(key); changed = true }

    const plugins = [...runtime.values()].map(p => ({ ...p, gated: undefined }))
    const counts = { total: plugins.length, active: 0, loading: 0, pending: 0, waiting: 0, failed: 0, settled: 0 }
    for (const p of plugins) {
      if (counts[p.status] !== undefined) counts[p.status] += 1
      if (p.status === 'active' || p.status === 'failed' || p.status === 'waiting') counts.settled += 1
    }
    state.plugins = plugins
    state.counts = counts

    // Newer/older hosts can compose gated entries before this plugin runs.
    // That is not a slow boot we can repair from inside: never pretend to
    // defer them or disable healthy plugins. Record an honest capability
    // fallback so the UI can explain why native startup timing is in use.
    if (state.gateMode === 'pending' && !rolloutStarted && !hmrTakeover) {
      const gatedRows = [...runtime.values()].filter(p => p.gated)
      if (!gatedRows.length) {
        state.gateMode = 'native-fallback'
        state.gateNotice = '当前没有可延后的受控条目，已保留宿主原生启动顺序；计时与维护检查不受影响。若要启用逐个解除门控的完整闸门，请按 README「启用完整启动闸门」章节在 profile 的 cordis.patch.yml 中为第三方条目添加 disabled: !!js "!globalThis.__dshBootDefer" 门控表达式。'
        bootIdentity.gateMode = state.gateMode
        log('warn', 'no gated entries found; native startup retained')
        changed = true
      } else {
        const preloaded = gatedRows.filter(p => !attempts.has(p.key) && (p.status === 'active' || p.status === 'loading'))
        if (preloaded.length) {
          state.gateMode = 'native-fallback'
          state.gateNotice = `当前宿主在 Start-Up 启动前已加载 ${preloaded.length} 个受控插件；已保留原生启动顺序，不重复加载或回滚插件。`
          bootIdentity.gateMode = state.gateMode
          log('warn', 'gated plugins already loaded by host; native startup retained', { count: preloaded.length })
          changed = true
        } else {
          state.gateMode = 'deferred'
          bootIdentity.gateMode = state.gateMode
          changed = true
        }
      }
    }

    if (state.pluginPhase === 'plugins') {
      const tasksPending = ctx.loader.getTasks().length
      const busy = counts.loading > 0 || counts.pending > 0 || tasksPending > 0
      if (!busy && rolloutIssued && counts.total > 0) {
        if (!stableSince) stableSince = now
        if (now - stableSince >= 650) { changed = true; finishPluginPhase() }
      } else {
        stableSince = 0
      }
    }
    return updateDerived() || changed
  }

  const foregroundReached = (atMs = Date.now()) => {
    if (!finishForegroundTiming(state.timing, atMs)) return
    if (!state.timing.hmrTakeover) {
      const record = timingRecord(state.timing, {
        outcome: state.timing.mode === 'background' ? 'background' : (state.ok === false ? 'attention' : 'ok'),
        pluginCounts: state.counts,
        checkReason: state.lastRunReason,
      })
      if (record) {
        state.timingHistory = appendTimingHistory(state.timingHistory, record)
        bootIdentity.timingHistory = state.timingHistory
      }
    }
    log('info', 'foreground timing frozen', {
      ...state.timing.durations, mode: state.timing.mode, recorded: !state.timing.hmrTakeover,
    })
  }

  const finishPluginPhase = () => {
    if (state.pluginPhase === 'done') return
    const finishedAtMs = Date.now()
    // Cordis PENDING with no import/lifecycle tasks left means it loaded and
    // is waiting for an optional service. That is a terminal display state.
    for (const p of runtime.values()) {
      if (p.status === 'pending') p.status = 'waiting'
      if (p.status === 'loading') p.status = p.endedAt ? p.status : 'waiting'
    }
    state.counts.waiting = [...runtime.values()].filter(p => p.status === 'waiting').length
    state.counts.loading = [...runtime.values()].filter(p => p.status === 'loading').length
    state.counts.pending = [...runtime.values()].filter(p => p.status === 'pending').length
    state.counts.settled = [...runtime.values()].filter(p => ['active', 'failed', 'waiting'].includes(p.status)).length
    state.plugins = [...runtime.values()].map(p => ({ ...p, gated: undefined }))
    state.pluginPhase = 'done'
    markTiming(state.timing, 'pluginsReady', finishedAtMs)
    const background = runEntryMode === 'background'
    state.maintenanceMode = background ? 'background' : 'blocking'
    if (background) {
      state.phase = 'ready'
      state.gateReadyAt = nowIso()
      foregroundReached(finishedAtMs)
    } else {
      state.phase = 'tasks'
    }
    log('info', 'plugin phase done', { counts: state.counts, ms: Date.now() - t0, foreground: background ? 'ready' : 'blocking-maintenance', timing: state.timing.durations })
    if (!tasksStarted) {
      try {
        const created = createMaintenance({
          ctx,
          config,
          state,
          profileDir: process.env.DSH_PROFILE_DIR || join(home, 'profiles', 'desktop'),
          homeDir: home,
          log,
          getPluginManager: () => pluginManager,
          getSettings: () => settings,
          onChange: () => { updateDerived(); schedulePersist() },
          onTerminal: () => {
            if (state.phase === 'complete') foregroundReached()
            updateDerived(); schedulePersist(); persistNow()
          },
        })
        maintenance = created
        tasksStarted = true
      } catch (error) {
        log('error', 'maintenance initialization crashed', String(error?.stack || error))
        maintenanceFailed(error)
        return
      }
      Promise.resolve().then(() => outsideHmr(() => maintenance.start({ mode: background ? 'background' : 'blocking' }))).catch(error => {
        log('error', 'maintenance crashed', String(error?.stack || error))
        for (const task of state.tasks) if (task.status === 'running') { task.status = 'failed'; task.detail = String(error?.message || error) }
        maintenanceFailed(error)
      })
    }
  }

  const maintenanceFailed = (error) => {
    const failedAtMs = Date.now()
    const wasBlocking = state.phase === 'tasks'
    if (wasBlocking) state.phase = 'complete'
    state.finishedAt = new Date(failedAtMs).toISOString()
    state.maintenancePhase = 'complete'
    state.maintenanceFinishedAt = state.finishedAt
    state.ok = false
    state.error = String(error?.message || error)
    maintenance?.recordRuntimeFailure?.(error)
    if (wasBlocking) foregroundReached(failedAtMs)
    updateDerived(); schedulePersist(); persistNow()
  }

  const updateDerived = () => {
    const before = [state.percent, state.current, state.gateReadyAt || null, state.finishedAt || null]
    const cs = state.counts
    const ratio = cs.total ? cs.settled / cs.total : 0
    const taskOf = (id) => state.tasks.find(t => t.id === id) || { pct: 0, status: 'pending' }
    const part = (t, weight) => weight * Math.max(0, Math.min(100, Number(t.pct) || 0)) / 100
    const pluginsWeight = state.pluginPhase === 'done' ? 35 : 35 * ratio
    let overall = pluginsWeight + part(taskOf('purge'), 25) + part(taskOf('plugins'), 30) + part(taskOf('dsh'), 10)
    const terminalTasks = state.tasks.every(t => ['done', 'failed', 'skipped', 'latest', 'available', 'handed-off'].includes(t.status))
    if (['ready', 'complete', 'dismissed', 'choice', 'applying', 'handoff'].includes(state.phase)) overall = 100
    state.percent = Math.max(0, Math.min(100, Math.round(overall)))

    if (state.phase === 'waiting_ui') {
      state.current = '正在唤醒启动界面'
    } else if (state.phase === 'plugins') {
      const loading = state.plugins.find(p => p.status === 'loading')
      const pending = state.plugins.find(p => p.status === 'pending')
      state.current = loading ? `正在加载 ${loading.name}` : pending ? `正在准备 ${pending.name}` : '正在完成插件注册'
    } else if (state.phase === 'tasks') {
      const running = state.tasks.find(t => t.status === 'running')
      state.current = running ? running.detail : '正在切换维护阶段'
    } else if (state.phase === 'choice') {
      state.current = '扫描完成，等待选择要更新的项目'
    } else if (state.phase === 'applying') {
      const running = state.tasks.find(t => t.status === 'running')
      state.current = running ? running.detail : '正在应用所选更新'
    } else if (state.phase === 'handoff') {
      state.current = '正在将 Harness 更新转交官方桌面更新器'
    } else if (state.phase === 'ready') {
      state.current = '插件加载完成，正在进入工作区'
      if (!state.gateReadyAt) state.gateReadyAt = nowIso()
    } else if (state.phase === 'complete') {
      state.current = state.ok === false ? '部分步骤需要处理' : '启动完成，正在进入工作区'
      if (!state.finishedAt) state.finishedAt = nowIso()
    } else if (state.phase === 'dismissed') {
      state.current = '已进入 DeepSeek Harness'
    }
    return before[0] !== state.percent || before[1] !== state.current
      || before[2] !== (state.gateReadyAt || null) || before[3] !== (state.finishedAt || null)
  }

  const rollout = async () => {
    if (rolloutStarted) return
    rolloutStarted = true
    // Normally /hello marked the visible gate. In the timeout fallback the
    // gate was not observed, so begin the plugin segment now without claiming
    // that an overlay was painted.
    markTiming(state.timing, 'gateShown', Date.now())
    state.phase = 'plugins'
    state.pluginPhase = 'plugins'
    schedulePersist()
    log('info', 'rollout start', { count: [...runtime.values()].filter(p => p.status === 'pending' && p.gated).length })
    // Give the freshly mounted overlay a chance to paint its first frame.
    await delay(Math.max(0, Number(config.initialPaintMs ?? 220)))
    // native-fallback means the host already owns startup ordering. Join its
    // progress for reporting, but never enable, reload or re-disable an entry.
    const queue = state.gateMode === 'native-fallback'
      ? [] : [...runtime.values()].filter(p => p.gated && p.status === 'pending')
    const gap = Math.max(40, Math.min(800, Number(config.betweenPluginsMs ?? 120)))
    for (const item of queue) {
      if (disposed) return
      if (!runtime.has(item.key)) continue
      const entry = [...ctx.loader.entries()].find(e => e.options?.id === item.id)
      if (!entry) continue
      attempts.set(item.key, Date.now())
      item.loadStartedAt = nowIso()
      try {
        const promise = entry.update({ ...entry.options, disabled: false })
        Promise.resolve(promise).catch(error => {
          enableErrors.set(item.key, String(error?.message || error))
          log('error', 'enable failed', { id: item.id, error: String(error?.stack || error) })
        })
      } catch (error) {
        enableErrors.set(item.key, String(error?.message || error))
        log('error', 'enable threw', { id: item.id, error: String(error?.stack || error) })
      }
      updateDerived()
      await delay(gap)
    }
    rolloutIssued = true
    stableSince = 0
    log('info', 'rollout issued', { ms: Date.now() - t0 })
  }

  const routeRejected = (req, peer) => {
    if (peer !== undefined) return peer && peer.principal && peer.principal.kind === 'owner' ? undefined : 403
    try {
      const connection = ctx.get('connection')
      if (connection && typeof connection.requestRejection === 'function') return connection.requestRejection(req)
      if (connection && typeof connection.admit === 'function') {
        const admission = connection.admit(req)
        return admission && typeof admission === 'object' && 'rejection' in admission ? admission.rejection : undefined
      }
      return 403
    } catch { return 403 }
  }

  const readJsonBody = async (req, limit = 32 * 1024) => {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) { const error = new Error('请求体超过大小限制'); error.statusCode = 413; throw error }
      chunks.push(chunk)
    }
    if (!size) return {}
    let value
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (error) {
      const wrapped = new Error(`请求 JSON 无效：${error?.message || error}`); wrapped.statusCode = 400; throw wrapped
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      const error = new Error('请求 JSON 无效：必须是 JSON 对象'); error.statusCode = 400; throw error
    }
    return value
  }

  const maintenanceSnapshot = () => {
    const tasks = state.tasks.map(task => ({
      ...task,
      ...(Array.isArray(task.items) ? { items: task.items.map(item => ({ ...item })) } : {}),
    }))
    const failure = state.lastFailure ? JSON.parse(JSON.stringify(state.lastFailure)) : null
    return {
      ok: state.ok,
      running: Boolean(maintenance?.isRunning?.()),
      phase: state.maintenancePhase,
      mode: state.maintenanceMode,
      reason: state.lastRunReason,
      startedAt: state.maintenanceStartedAt,
      finishedAt: state.maintenanceFinishedAt,
      autoSkippedReason: state.autoSkippedReason || null,
      lastAutoDay: state.lastAutoDay || null,
      lastFailure: failure,
      attention: failure && !failure.acknowledgedAt ? failure : null,
      updates: state.updates ? JSON.parse(JSON.stringify(state.updates)) : null,
      tasks,
    }
  }

  let savingSettings = false
  const handle = async (req, res, peer) => {
    const rejection = routeRejected(req, peer)
    if (rejection !== undefined) return jsonResponse(res, rejection, { ok: false, error: 'owner access required' })
    const url = new URL(String(req.url || '/'), 'http://127.0.0.1')
    const route = url.pathname.replace(/\/+$/, '') || '/start-up'
    try {
      if (req.method === 'GET' && (route === '/start-up' || route === '/start-up/status')) {
        if (scan()) schedulePersist()
        const unresolved = state.lastFailure && !state.lastFailure.acknowledgedAt
          ? JSON.parse(JSON.stringify(state.lastFailure)) : null
        const etag = `"startup-${runId}-${generationId}-${state.revision}"`
        res.setHeader('etag', etag)
        res.setHeader('cache-control', 'no-store')
        if (String(req.headers?.['if-none-match'] || '') === etag) {
          res.statusCode = 304
          res.end()
          return
        }
        return jsonResponse(res, 200, { ...state, attention: unresolved, maintenanceRunning: Boolean(maintenance?.isRunning?.()) })
      }
      if (req.method === 'GET' && route === '/start-up/settings') {
        if (scan()) schedulePersist()
        const payload = {
          ok: true, settings, settingsRevision: settingsRevision(), defaults: DEFAULT_SETTINGS, weekdays: WEEKDAY_NAMES, modules: MODULE_IDS,
          entryModes: ENTRY_MODES, timing: state.timing, history: state.timingHistory,
          schedule: scheduleDecision(settings, new Date(), state.lastAutoDay), status: maintenanceSnapshot(),
        }
        const etag = `"startup-settings-${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}"`
        res.setHeader('etag', etag)
        res.setHeader('cache-control', 'no-store')
        if (String(req.headers?.['if-none-match'] || '') === etag) {
          res.statusCode = 304
          res.end()
          return
        }
        return jsonResponse(res, 200, payload)
      }
      if (req.method === 'POST' && route === '/start-up/settings') {
        if (savingSettings) return jsonResponse(res, 409, { ok: false, error: '设置正在保存，请稍后重试' })
        savingSettings = true
        try {
          let body
          try { body = await readJsonBody(req) } catch (error) { return jsonResponse(res, error.statusCode || 400, { ok: false, error: String(error?.message || error) }) }
          const expectedRevision = body.expectedRevision
          if (expectedRevision !== undefined && typeof expectedRevision !== 'string') {
            return jsonResponse(res, 400, { ok: false, error: 'expectedRevision 必须是字符串' })
          }
          if (expectedRevision !== undefined && expectedRevision !== settingsRevision()) {
            return jsonResponse(res, 409, { ok: false, error: '设置已在其他窗口更新，请先重新载入当前设置', settingsRevision: settingsRevision(), settings })
          }
          const { expectedRevision: _expectedRevision, ...patch } = body
          let next
          try { next = patchSettings(settings, patch) } catch (error) { return jsonResponse(res, 400, { ok: false, error: String(error?.message || error) }) }
          const previousEntryMode = settings.entryMode
          saveSettings(next)
          state.settings = settings
          log('info', 'settings updated', { modules: settings.modules, schedule: settings.schedule, entryMode: settings.entryMode })
          updateDerived(); schedulePersist(); persistNow()
          return jsonResponse(res, 200, {
            ok: true, settings, settingsRevision: settingsRevision(), defaults: DEFAULT_SETTINGS, weekdays: WEEKDAY_NAMES, modules: MODULE_IDS,
            entryModes: ENTRY_MODES, timing: state.timing, history: state.timingHistory,
            schedule: scheduleDecision(settings, new Date(), state.lastAutoDay), status: maintenanceSnapshot(),
            note: previousEntryMode !== settings.entryMode
              ? '已保存。进入时机从下一次冷启动生效，本次启动继续使用原有模式；其余改动按各自的检查时机生效。'
              : '已保存。定时计划与模块开关在下一次自动或手动检查时生效，不影响正在运行的一轮。',
          })
        } finally { savingSettings = false }
      }
      if (req.method === 'POST' && route === '/start-up/check') {
        req.resume()
        if (!maintenance || !tasksStarted) return jsonResponse(res, 409, { ok: false, error: '插件加载阶段尚未结束，请稍后再试' })
        const result = maintenance.runManual()
        if (!result.started) return jsonResponse(res, result.busy || result.disabled ? 409 : 503, { ok: false, ...result, status: maintenanceSnapshot() })
        log('info', 'manual check requested', { modules: settings.modules })
        return jsonResponse(res, 202, { ok: true, ...result, status: maintenanceSnapshot() })
      }
      if (req.method === 'POST' && route === '/start-up/hello') {
        req.resume()
        if (!state.uiConnected) {
          const uiAtMs = Date.now()
          state.uiConnected = true
          state.uiConnectedAt = new Date(uiAtMs).toISOString()
          markTiming(state.timing, 'gateShown', uiAtMs)
          log('info', 'ui connected', { sinceBootMs: Date.now() - t0, sinceProcessStartMs: uiAtMs - state.timing.startedAtMs })
          schedulePersist(); persistNow()
          setTimeout(() => { if (!disposed) outsideHmr(() => rollout()) }, Math.max(0, Number(config.paintDelayMs ?? 100)))
        }
        return jsonResponse(res, 200, { ok: true, runId, phase: state.phase, pluginPhase: state.pluginPhase, percent: state.percent })
      }
      if (req.method === 'POST' && ['/start-up/updates/apply', '/start-up/updates/handoff', '/start-up/updates/return'].includes(route)) {
        if (!maintenance || !tasksStarted) return jsonResponse(res, 409, { ok: false, error: '维护任务尚未开始，请稍后再试', status: maintenanceSnapshot() })
        let body
        try { body = await readJsonBody(req) } catch (error) { return jsonResponse(res, error.statusCode || 400, { ok: false, error: String(error?.message || error) }) }
        let result
        if (route.endsWith('/apply')) {
          result = maintenance.applySelected(body)
          log('info', 'explicit update request handled', { ok: result.ok, code: result.code || null, accepted: Boolean(result.accepted), applyId: result.applyId || null })
        } else if (route.endsWith('/handoff')) {
          result = maintenance.acknowledgeHandoff(body.applyId)
          log('info', 'official updater handoff acknowledged', { ok: result.ok, code: result.code || null, applyId: body.applyId || null })
        } else {
          result = maintenance.returnHandoff(body.applyId, typeof body.error === 'string' ? body.error : undefined)
          log('info', 'official updater handoff returned', { ok: result.ok, code: result.code || null, applyId: body.applyId || null })
        }
        if (!result.ok) {
          const status = ['busy', 'stale-scan', 'stale-apply', 'module-disabled', 'not-handoff'].includes(result.code) ? 409
            : ['empty-selection', 'invalid-selection', 'stopping'].includes(result.code) ? 400 : 500
          return jsonResponse(res, status, { ...result, status: maintenanceSnapshot() })
        }
        updateDerived(); schedulePersist(); persistNow()
        return jsonResponse(res, 202, { ...result, status: maintenanceSnapshot() })
      }
      if (req.method === 'POST' && route === '/start-up/dismiss') {
        req.resume()
        if (state.phase === 'choice' && maintenance?.skipPendingSelection?.()) {
          // skipPendingSelection freezes the foreground timing and records the
          // skipped choice; dismissal below is the final presentation step.
        }
        const terminal = state.phase === 'complete' || state.phase === 'ready'
        if (!terminal) return jsonResponse(res, 409, { ok: false, error: '任务尚未到达终态', status: maintenanceSnapshot() })
        state.phase = 'dismissed'
        state.dismissedAt = nowIso()
        if (state.lastFailure && !state.lastFailure.acknowledgedAt) {
          state.lastFailure.acknowledgedAt = state.dismissedAt
          log('info', 'unresolved startup warning acknowledged', { failureId: state.lastFailure.id, items: (state.lastFailure.items || []).map(item => item.id) })
        }
        updateDerived(); schedulePersist(); persistNow()
        return jsonResponse(res, 200, { ok: true })
      }
      return jsonResponse(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      log('error', 'http handler failed', String(error?.stack || error))
      return jsonResponse(res, 500, { ok: false, error: String(error?.message || error) })
    }
  }

  // The official Plugin Manager supplies the native update API. Keeping this
  // as an optional injection means the gate still mounts when it is absent.
  try {
    ctx.inject(['pluginManager'], (scope) => {
      pluginManager = scope.pluginManager
      log('info', 'pluginManager injection ready', { nativeUpdate: typeof pluginManager?.updateBundle === 'function' })
      if (scope.effect) scope.effect(() => () => { if (pluginManager === scope.pluginManager) pluginManager = null })
    })
  } catch (error) {
    log('warn', 'pluginManager injection failed', String(error?.stack || error))
  }

  // Cordis optional injection: the callback runs once the service exists and
  // is disposed with this plugin.
  try {
    ctx.inject(['webServer'], (scope) => {
      scope.effect(() => {
        const dispose = scope.webServer.register({ kind: 'prefix', path: '/start-up', auth: 'required', handler: handle })
        return () => { try { dispose() } catch { /* already gone */ } }
      })
    })
  } catch (error) {
    log('error', 'route injection failed', String(error?.stack || error))
  }

  ctx.effect(() => () => {
    disposed = true
    try { maintenance?.stop?.() } catch { /* already disposed */ }
    try { persistNow(true) } catch { /* noop */ }
    log('info', 'host plugin disposed', { ms: Date.now() - t0 })
  })

  // Log optional-service visibility for the first live hand-off.  This is
  // deliberately tiny and contains no user data; it makes boot/HMR diagnosis
  // possible from events.ndjson without a shell inside the host process.
  try {
    const tools = ctx.get?.('tools')
    const hmr = ctx.get?.('hmr') ?? ctx.root?.get?.('hmr')
    log('info', 'runtime capabilities', {
      hmr: Boolean(hmr),
      inHmrTransaction: Boolean(hmr?.executing?.getStore?.()),
      tools: Boolean(tools),
      purgeApplyTool: Boolean(tools?.get?.('purge_apply')),
      purgeToolType: typeof tools?.get?.('purge_apply'),
      purgeToolKeys: tools?.get?.('purge_apply') ? Object.keys(tools.get('purge_apply')) : [],
    })
  } catch (error) { log('warn', 'runtime capability probe failed', String(error?.message || error)) }

  outsideHmr(() => { scan(); updateDerived() })
  schedulePersist()
  const every = boundedInt(config.pollMs, 100, 60, 10000)
  const idleEvery = boundedInt(config.idlePollMs, 1000, 250, 60000)
  let pollTimer = null
  const activeForeground = () => state.phase === 'waiting_ui' || state.phase === 'plugins'
  const nextPoll = () => {
    if (disposed) return
    pollTimer = setTimeout(() => {
      pollTimer = null
      outsideHmr(() => {
        try {
          if (scan()) schedulePersist()
        } catch (error) { log('error', 'tick failed', String(error?.stack || error)) }
        finally { nextPoll() }
      })
    }, activeForeground() ? every : idleEvery)
    if (typeof pollTimer.unref === 'function') pollTimer.unref()
  }
  nextPoll()
  ctx.effect(() => () => { disposed = true; if (pollTimer) { clearTimeout(pollTimer); pollTimer = null } })

  // The normal path is the overlay's /hello once its first frame is painted.
  // Keep a bounded fallback so a refreshed host module, a late overlay, or a
  // renderer failure cannot leave maintenance waiting forever.  rollout() is
  // idempotent, so whichever signal arrives second is harmless.
  const uiFallback = setTimeout(() => {
    if (disposed || rolloutStarted) return
    log('info', 'ui hello timeout, starting deferred rollout', { ms: Date.now() - t0 })
    outsideHmr(() => { rollout().catch(error => log('error', 'rollout crashed', String(error?.stack || error))) })
  }, boundedInt(config.uiFallbackMs, 3000, 0, 120000))
  if (typeof uiFallback.unref === 'function') uiFallback.unref()
  ctx.effect(() => () => clearTimeout(uiFallback))
  log('info', 'host plugin applied', { ms: Date.now() - t0, hasWebServer: Boolean(ctx.get('webServer')) })
}
