/**
 * DSH Start-Up — foreground timing.
 *
 * These helpers are deliberately free of I/O. The host records epoch
 * milliseconds for each boundary; the renderer uses the same clock boundary
 * to draw its live wall-clock timer, then freezes it on the foregroundReady
 * snapshot. No timer accumulation or progress-based ETA is involved.
 */

export const TIMING_HISTORY_LIMIT = 10
export const TIMING_SCHEMA = 1

const iso = ms => new Date(ms).toISOString()
const at = (timing, field, value) => {
  if (!Number.isFinite(value)) return false
  if (timing[field] != null) return false
  timing[field] = Math.max(0, Math.round(value))
  return true
}
const span = (from, to) => from == null || to == null ? null : Math.max(0, Math.round(to - from))

export function createTiming({ runId, mode = 'wait-all', startedAtMs, hmrTakeover = false }) {
  const start = Number.isFinite(startedAtMs) ? Math.round(startedAtMs) : Date.now()
  return {
    schema: TIMING_SCHEMA,
    runId: String(runId),
    mode: mode === 'background' ? 'background' : 'wait-all',
    startedAtMs: start,
    startedAt: iso(start),
    gateShownAtMs: null,
    pluginsReadyAtMs: null,
    foregroundReadyAtMs: null,
    foregroundReadyAt: null,
    hmrTakeover: Boolean(hmrTakeover),
    durations: { coreMs: null, pluginsMs: null, checksMs: null, totalMs: null },
  }
}

export function markTiming(timing, stage, atMs) {
  if (!timing || !Number.isFinite(atMs)) return false
  let changed = false
  if (stage === 'gateShown') changed = at(timing, 'gateShownAtMs', atMs)
  else if (stage === 'pluginsReady') changed = at(timing, 'pluginsReadyAtMs', atMs)
  else if (stage === 'foregroundReady') changed = at(timing, 'foregroundReadyAtMs', atMs)
  if (changed) timing.durations = durationsOf(timing)
  return changed
}

export function durationsOf(timing) {
  if (!timing) return { coreMs: null, pluginsMs: null, checksMs: null, totalMs: null }
  const coreMs = span(timing.startedAtMs, timing.gateShownAtMs)
  const pluginsMs = span(timing.gateShownAtMs, timing.pluginsReadyAtMs)
  const totalMs = span(timing.startedAtMs, timing.foregroundReadyAtMs)
  const checksMs = timing.mode === 'background' ? (totalMs == null ? null : 0) : span(timing.pluginsReadyAtMs, timing.foregroundReadyAtMs)
  return { coreMs, pluginsMs, checksMs, totalMs }
}

/**
 * Freeze the foreground boundary once. Later maintenance (including a manual
 * check after entering the workspace) never moves this boundary.
 */
export function finishForegroundTiming(timing, atMs) {
  if (!timing || timing.foregroundReadyAtMs != null || !Number.isFinite(atMs)) return false
  const changed = markTiming(timing, 'foregroundReady', atMs)
  if (!changed) return false
  timing.foregroundReadyAt = iso(timing.foregroundReadyAtMs)
  timing.durations = durationsOf(timing)
  return true
}

/** A compact, durable record. Newest entries are stored first. */
export function timingRecord(timing, { outcome = 'ok', pluginCounts = null, checkReason = null } = {}) {
  const durations = durationsOf(timing)
  if (durations.totalMs == null) return null
  return {
    schema: TIMING_SCHEMA,
    runId: timing.runId,
    mode: timing.mode,
    recordedAt: timing.foregroundReadyAt,
    startedAt: timing.startedAt,
    totalMs: durations.totalMs,
    coreMs: durations.coreMs,
    pluginsMs: durations.pluginsMs,
    checksMs: timing.mode === 'background' ? null : durations.checksMs,
    checksIncluded: timing.mode !== 'background',
    outcome,
    checkReason: checkReason == null ? null : String(checkReason),
    pluginCounts: pluginCounts && typeof pluginCounts === 'object'
      ? { total: Number(pluginCounts.total) || 0, active: Number(pluginCounts.active) || 0, waiting: Number(pluginCounts.waiting) || 0, failed: Number(pluginCounts.failed) || 0 }
      : null,
  }
}

export function normalizeTimingHistory(input, limit = TIMING_HISTORY_LIMIT) {
  if (!Array.isArray(input)) return []
  const out = []
  const seen = new Set()
  for (const item of input) {
    if (!item || typeof item !== 'object' || !Number.isFinite(item.totalMs) || !Number.isFinite(Date.parse(item.startedAt || ''))) continue
    const id = typeof item.runId === 'string' ? item.runId : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ ...item })
    if (out.length >= limit) break
  }
  return out
}

export function appendTimingHistory(input, record, limit = TIMING_HISTORY_LIMIT) {
  if (!record || !record.runId) return Array.isArray(input) ? input.slice(0, limit) : []
  const previous = Array.isArray(input) ? input : []
  return [record, ...previous.filter(item => item && item.runId !== record.runId)].slice(0, limit)
}

/** mm:ss while running; expands to h:mm:ss only after an hour. */
export function formatElapsedClock(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = n => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** One decimal is enough for a startup summary; never show negative time. */
export function formatDurationSeconds(ms) {
  if (!Number.isFinite(ms)) return '—'
  return `${(Math.max(0, ms) / 1000).toFixed(1)} 秒`
}
