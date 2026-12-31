/**
 * DSH Start-Up — user settings and automatic-run schedule.
 *
 * Settings live beside the diagnostics in ~/.dsh/start-up, never in the
 * credentials store. Writes are atomic and validated here so the HTTP handler
 * and tests share exactly the same rules.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

export const MODULE_IDS = ['purge', 'plugins', 'dsh']
export const MODES = ['daily', 'weekly', 'manual']
export const ENTRY_MODES = ['wait-all', 'background']
export const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export const DEFAULT_SETTINGS = Object.freeze({
  modules: Object.freeze({ purge: true, plugins: true, dsh: true }),
  schedule: Object.freeze({ mode: 'daily', weekday: 1 }),
  entryMode: 'wait-all',
})

const clone = value => JSON.parse(JSON.stringify(value))

export function normalizeSettings(input) {
  const out = clone(DEFAULT_SETTINGS)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  if (input.modules && typeof input.modules === 'object') {
    for (const id of MODULE_IDS) if (typeof input.modules[id] === 'boolean') out.modules[id] = input.modules[id]
  }
  if (input.schedule && typeof input.schedule === 'object') {
    if (MODES.includes(input.schedule.mode)) out.schedule.mode = input.schedule.mode
    const day = Number(input.schedule.weekday)
    if (Number.isInteger(day) && day >= 1 && day <= 7) out.schedule.weekday = day
  }
  if (ENTRY_MODES.includes(input.entryMode)) out.entryMode = input.entryMode
  return out
}

/** Apply an untrusted partial update; malformed values reject the whole patch. */
export function patchSettings(current, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('设置必须是 JSON 对象')
  const allowedTop = new Set(['modules', 'schedule', 'entryMode'])
  for (const key of Object.keys(input)) if (!allowedTop.has(key)) throw new TypeError(`未知设置项：${key}`)
  const next = normalizeSettings(current)
  if (input.modules !== undefined) {
    if (!input.modules || typeof input.modules !== 'object' || Array.isArray(input.modules)) throw new TypeError('modules 必须是对象')
    for (const key of Object.keys(input.modules)) {
      if (!MODULE_IDS.includes(key)) throw new TypeError(`未知更新模块：${key}`)
      if (typeof input.modules[key] !== 'boolean') throw new TypeError(`模块 ${key} 的开关必须是布尔值`)
      next.modules[key] = input.modules[key]
    }
  }
  if (input.schedule !== undefined) {
    if (!input.schedule || typeof input.schedule !== 'object' || Array.isArray(input.schedule)) throw new TypeError('schedule 必须是对象')
    for (const key of Object.keys(input.schedule)) if (!['mode', 'weekday'].includes(key)) throw new TypeError(`未知计划字段：${key}`)
    if (input.schedule.mode !== undefined) {
      if (!MODES.includes(input.schedule.mode)) throw new TypeError('检查频率只能是 daily、weekly 或 manual')
      next.schedule.mode = input.schedule.mode
    }
    if (input.schedule.weekday !== undefined) {
      const day = Number(input.schedule.weekday)
      if (!Number.isInteger(day) || day < 1 || day > 7) throw new TypeError('weekday 必须是 1（周一）到 7（周日）')
      next.schedule.weekday = day
    }
  }
  if (input.entryMode !== undefined) {
    if (!ENTRY_MODES.includes(input.entryMode)) throw new TypeError('进入时机只能是 wait-all 或 background')
    next.entryMode = input.entryMode
  }
  return next
}

export function loadJson(file, fallback, log) {
  if (!existsSync(file)) return clone(fallback)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : clone(fallback)
  } catch (error) {
    try { log?.('warn', 'settings file unreadable, using defaults', String(error?.message || error)) } catch {}
    return clone(fallback)
  }
}

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'])

// Windows can briefly deny a replace while a scanner has the destination open.
// Retry only the replace, never the whole operation or the caller's callback.
export function renameWithRetry(source, target, { attempts = 8, baseDelayMs = 20 } = {}) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      renameSync(source, target)
      return
    } catch (error) {
      lastError = error
      if (!TRANSIENT_RENAME_CODES.has(error?.code) || attempt === attempts - 1) break
      const delayMs = Math.min(160, baseDelayMs * (2 ** attempt))
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs)
    }
  }
  throw lastError
}

export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8' })
    renameWithRetry(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch {}
    throw error
  }
}

/** Local calendar key; deliberately not UTC, the UI speaks local weekdays. */
export function localDayKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** ISO weekday: Monday=1 … Sunday=7. */
export function isoWeekday(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  return d.getDay() || 7
}

export function scheduleDecision(settings, now, lastAutoDay) {
  const schedule = normalizeSettings(settings).schedule
  const date = now instanceof Date ? now : new Date(now)
  if (schedule.mode === 'manual') return { due: false, reason: '检查频率设为“仅手动”', mode: schedule.mode }
  const today = localDayKey(date)
  if (lastAutoDay === today) return { due: false, reason: '今天已经完成过自动检查，本次启动沿用缓存；可在设置页手动立即检查', mode: schedule.mode, cached: true }
  if (schedule.mode === 'weekly') {
    const weekday = isoWeekday(date)
    if (weekday !== schedule.weekday) return { due: false, reason: `自动检查计划为每${WEEKDAY_NAMES[schedule.weekday - 1]}；今天已是${WEEKDAY_NAMES[weekday - 1]}` , mode: schedule.mode, weekday, targetWeekday: schedule.weekday }
    return { due: true, reason: `每${WEEKDAY_NAMES[schedule.weekday - 1]}自动检查`, mode: schedule.mode, weekday }
  }
  return { due: true, reason: '每日自动检查', mode: 'daily' }
}
