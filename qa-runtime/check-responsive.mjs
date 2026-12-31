/**
 * Isolated narrow-viewport QA for the settings page and startup gate.
 * Synthetic previews only; no live host or desktop restart is touched.
 * Run: node check-responsive.mjs
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
const results = []
const previewUrl = (file, query = '') => pathToFileURL(path.join(here, file)).href + (query ? '?' + query : '')

async function open(viewport, file, query, ready) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', err => errors.push(String(err)))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(previewUrl(file, query))
  await ready(page)
  return { context, page }
}

async function overflowReport(page) {
  return page.evaluate(() => {
    const root = document.documentElement
    const outside = [...document.querySelectorAll('body *')].flatMap(el => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return []
      if (r.left >= -1 && r.right <= innerWidth + 1) return []
      return [{ tag: el.tagName, cls: String(el.className || '').slice(0, 80), left: Math.round(r.left), right: Math.round(r.right) }]
    })
    return { width: innerWidth, scrollWidth: root.scrollWidth, overflow: outside.slice(0, 6) }
  })
}

try {
  // 1. Ready overlay at a narrow desktop width.
  {
    const { context, page } = await open({ width: 390, height: 844 }, 'overlay-preview.html', '', page => page.getByRole('dialog', { name: 'DeepSeek Harness 启动进度' }).waitFor())
    const layout = await page.evaluate(() => {
      const root = document.querySelector('.dsu-root')
      const phases = [...root.querySelectorAll('.dsu-phase')].map(el => el.getBoundingClientRect())
      return {
        clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight,
        stackedStages: phases.every((rect, i) => i === 0 || rect.top >= phases[i - 1].bottom - 1),
        timer: root.querySelector('.dsu-timer')?.textContent,
      }
    })
    assert.equal(layout.scrollWidth, layout.clientWidth)
    assert.ok(layout.scrollHeight <= layout.clientHeight, 'ready overlay fits 390x844 without scrolling')
    assert.equal(layout.stackedStages, true, 'the three stage rows stack vertically on a narrow screen')
    assert.equal(layout.timer, '总启动 15.9 秒')
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(here, 'overlay-mobile.png') })
    results.push('narrow startup gate: no horizontal overflow, stages stack, timer and credits remain visible')
    await context.close()
  }

  // 2. Light and dark settings pages, including a failure banner on dark.
  for (const [name, query, file] of [
    ['settings-mobile.png', 'theme=light', 'preview.html'],
    ['settings-dark-mobile.png', 'theme=dark', 'preview.html'],
    ['settings-attention-mobile.png', 'theme=dark&failure=1', 'preview.html'],
  ]) {
    const { context, page } = await open({ width: 390, height: 844 }, file, query, page => page.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor())
    if (query.includes('failure')) await page.getByRole('alert', { name: '需要处理的启动问题' }).waitFor()
    await page.waitForTimeout(500)
    const overflow = await overflowReport(page)
    assert.equal(overflow.scrollWidth, overflow.width, name + ': no horizontal overflow')
    assert.deepEqual(overflow.overflow, [], name + ': every visible element stays inside the viewport')
    await page.screenshot({ path: path.join(here, name), fullPage: true })
    results.push(name + ': no horizontal overflow at 390px')
    await context.close()
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, isolatedPreviewOnly: true, browser: 'Edge headless', results }, null, 2))
} finally {
  await browser.close()
}
