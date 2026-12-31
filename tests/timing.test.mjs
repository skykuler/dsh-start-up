import test from 'node:test'
import assert from 'node:assert/strict'
import {
  appendTimingHistory, createTiming, durationsOf, finishForegroundTiming,
  formatDurationSeconds, formatElapsedClock, markTiming, normalizeTimingHistory, timingRecord,
} from '../timing.js'

test('wait-all records core, plugin and included check stages in wall-clock epochs', () => {
  const timing = createTiming({ runId: 'cold-1', mode: 'wait-all', startedAtMs: 1000 })
  assert.equal(markTiming(timing, 'gateShown', 1500), true)
  assert.equal(markTiming(timing, 'gateShown', 9999), false, 'first gate boundary is retained')
  assert.equal(markTiming(timing, 'pluginsReady', 3000), true)
  assert.deepEqual(durationsOf(timing), { coreMs: 500, pluginsMs: 1500, checksMs: null, totalMs: null })
  assert.equal(finishForegroundTiming(timing, 4500), true)
  assert.deepEqual(timing.durations, { coreMs: 500, pluginsMs: 1500, checksMs: 1500, totalMs: 3500 })
  assert.equal(timing.foregroundReadyAt, new Date(4500).toISOString())
  assert.equal(finishForegroundTiming(timing, 9000), false, 'a manual check cannot move the foreground boundary')
  assert.equal(timing.durations.totalMs, 3500)
})

test('background entry freezes at plugin ready and excludes maintenance wait', () => {
  const timing = createTiming({ runId: 'cold-2', mode: 'background', startedAtMs: 1000 })
  markTiming(timing, 'gateShown', 1200)
  markTiming(timing, 'pluginsReady', 2200)
  assert.equal(finishForegroundTiming(timing, 2200), true)
  assert.deepEqual(timing.durations, { coreMs: 200, pluginsMs: 1000, checksMs: 0, totalMs: 1200 })
  assert.equal(finishForegroundTiming(timing, 9200), false)
  const record = timingRecord(timing, { outcome: 'background', pluginCounts: { total: 9, active: 8, waiting: 1 } })
  assert.equal(record.checksMs, null)
  assert.equal(record.checksIncluded, false)
  assert.equal(record.totalMs, 1200)
})

test('timing records survive reload, deduplicate a run and retain the newest ten', () => {
  const history = []
  for (let i = 0; i < 12; i++) {
    const t = createTiming({ runId: `run-${i}`, startedAtMs: 1000 + i })
    markTiming(t, 'gateShown', 1100 + i)
    markTiming(t, 'pluginsReady', 1500 + i)
    finishForegroundTiming(t, 1700 + i)
    const next = appendTimingHistory(history, timingRecord(t, { outcome: 'ok' }), 10)
    history.length = 0
    history.push(...next)
  }
  assert.equal(history.length, 10)
  assert.equal(history[0].runId, 'run-11')
  assert.equal(history.at(-1).runId, 'run-2')
  const duplicate = appendTimingHistory(history, { ...history[3], totalMs: 777 }, 10)
  assert.equal(duplicate.length, 10)
  assert.equal(duplicate.filter(item => item.runId === history[3].runId).length, 1)
  assert.equal(duplicate[0].totalMs, 777)
  assert.equal(normalizeTimingHistory([null, {}, { runId: 'bad', totalMs: 'x', startedAt: new Date().toISOString() }, ...duplicate]).length, 10)
})

test('running clock is mm:ss, summaries use one decimal second and never go negative', () => {
  assert.equal(formatElapsedClock(0), '00:00')
  assert.equal(formatElapsedClock(999), '00:00')
  assert.equal(formatElapsedClock(61234), '01:01')
  assert.equal(formatElapsedClock(3661000), '1:01:01')
  assert.equal(formatDurationSeconds(33765), '33.8 秒')
  assert.equal(formatDurationSeconds(-4), '0.0 秒')
  assert.equal(formatDurationSeconds(NaN), '—')
})
