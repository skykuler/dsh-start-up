/**
 * Isolated browser QA for the dark startup surface and its temporary theme
 * tokens. The official preload's colour probe is simulated here; this does not
 * claim a Windows caption repaint until the desktop host is exercised.
 * Run: node check-overlay.mjs
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const preview = pathToFileURL(path.join(here, 'overlay-preview.html')).href
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
const expectedActiveFill = [9, 13, 20, 255]
const expectedActiveSymbol = [237, 242, 248, 255]
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', err => errors.push(String(err)))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(preview)
  const dialog = page.getByRole('dialog', { name: 'DeepSeek Harness 启动进度' })
  await dialog.waitFor()
  assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '100')
  // One visible timer plus its aria-live status mirror.
  assert.equal(await page.getByText('总启动 15.9 秒', { exact: true }).count(), 2)
  const phases = await page.locator('.dsu-phase').allInnerTexts()
  assert.deepEqual(phases.map(text => text.replace(/\s+/g, ' ').trim()), [
    '01 后台初始化 12.1 秒',
    '02 启动页阶段 3.7 秒',
    '03 启动检查 0.0 秒',
  ])
  assert.equal(await page.locator('.dsu-phases').getAttribute('title'), '分项四舍五入至 0.1 秒，合计可能有 0.1 秒尾差')
  const gateLayout = await page.evaluate(() => {
    const root = document.querySelector('.dsu-root')
    return { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight }
  })
  assert.equal(gateLayout.scrollWidth, gateLayout.clientWidth, 'startup gate has no horizontal overflow')
  assert.ok(gateLayout.scrollHeight <= gateLayout.clientHeight, 'ready gate fits a 1280x800 viewport without scrolling')
  await page.waitForFunction(expected => {
    const last = window.__nativeAppearanceCalls.at(-1)
    return last && JSON.stringify(last.fill) === JSON.stringify(expected.fill)
      && JSON.stringify(last.symbol) === JSON.stringify(expected.symbol)
  }, { fill: expectedActiveFill, symbol: expectedActiveSymbol })
  const active = await page.evaluate(() => ({
    inlineFill: document.body.style.getPropertyValue('--dsw-specific-sidebar-fill'),
    inlineSymbol: document.body.style.getPropertyValue('--dsw-alias-label-primary'),
    fillPriority: document.body.style.getPropertyPriority('--dsw-specific-sidebar-fill'),
    symbolPriority: document.body.style.getPropertyPriority('--dsw-alias-label-primary'),
    styleCount: document.querySelectorAll('[data-dsh-start-up-style]').length,
  }))
  assert.deepEqual(active, {
    inlineFill: '#090d14', inlineSymbol: '#edf2f8',
    fillPriority: 'important', symbolPriority: 'important', styleCount: 1,
  })
  await page.screenshot({ path: path.join(here, 'overlay-qa.png') })

  // A theme switch while the gate is up must not overwrite the newer choice
  // when the gate later closes.
  await page.evaluate(() => {
    document.body.style.setProperty('--dsw-specific-sidebar-fill', '#262930')
    document.body.style.setProperty('--dsw-alias-label-primary', '#f1f3f5')
  })
  await page.waitForFunction(() => {
    const fill = document.body.style
    return fill.getPropertyValue('--dsw-specific-sidebar-fill') === '#090d14'
      && fill.getPropertyValue('--dsw-alias-label-primary') === '#edf2f8'
      && fill.getPropertyPriority('--dsw-specific-sidebar-fill') === 'important'
  })
  await dialog.waitFor({ state: 'detached', timeout: 6000 })
  await page.waitForFunction(expected => {
    const last = window.__nativeAppearanceCalls.at(-1)
    return last && JSON.stringify(last.fill) === JSON.stringify(expected.fill)
      && JSON.stringify(last.symbol) === JSON.stringify(expected.symbol)
  }, { fill: expectedActiveSymbol.map((_, i) => [38, 41, 48, 255][i]), symbol: [241, 243, 245, 255] })
  const restored = await page.evaluate(() => ({
    inlineFill: document.body.style.getPropertyValue('--dsw-specific-sidebar-fill'),
    inlineSymbol: document.body.style.getPropertyValue('--dsw-alias-label-primary'),
    fillPriority: document.body.style.getPropertyPriority('--dsw-specific-sidebar-fill'),
    symbolPriority: document.body.style.getPropertyPriority('--dsw-alias-label-primary'),
    styleCount: document.querySelectorAll('[data-dsh-start-up-style]').length,
    dismissed: window.__overlayCalls.filter(x => x.method === 'POST' && x.url.endsWith('/dismiss')).length,
    last: window.__nativeAppearanceCalls.at(-1),
  }))
  assert.equal(restored.inlineFill, '#262930')
  assert.equal(restored.inlineSymbol, '#f1f3f5')
  assert.equal(restored.fillPriority, '')
  assert.equal(restored.symbolPriority, '')
  assert.equal(restored.styleCount, 0)
  assert.equal(restored.dismissed, 1)
  assert.deepEqual(restored.last.fill, [38, 41, 48, 255])
  assert.deepEqual(restored.last.symbol, [241, 243, 245, 255])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    ok: true, isolatedPreviewOnly: true, nativeCaptionVerified: false,
    assertions: ['dark gate screenshot', 'measured stages and rounding note render', 'ready gate fits the viewport', 'temporary dark palette reaches computed-colour probe', 'theme change during gate is remembered', 'overlay dismiss restores latest theme'],
    active, restored,
  }, null, 2))
} finally {
  await browser.close()
}
