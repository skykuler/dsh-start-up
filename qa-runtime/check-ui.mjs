/**
 * Isolated browser QA for the installed client revision.
 * Synthetic API replies only: this does not claim the running DSH host has reloaded.
 * Run: node check-ui.mjs
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const preview = pathToFileURL(path.join(here, 'preview.html')).href
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', err => errors.push(String(err)))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(`${preview}?theme=light`)
  await page.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor()

  const save = page.getByRole('button', { name: '保存设置', exact: true })
  const waitAll = page.getByRole('radio', { name: /全部完成后进入/ })
  const background = page.getByRole('radio', { name: /插件就绪后进入/ })
  const purge = page.getByRole('switch', { name: /Purge 自动应用/ })
  const daily = page.getByRole('radio', { name: /每次启动检查/ })
  const weekly = page.getByRole('radio', { name: /每周指定一天/ })
  const manual = page.getByRole('radio', { name: /仅手动/ })

  assert.equal(await waitAll.getAttribute('aria-checked'), 'true')
  assert.equal(await background.getAttribute('aria-checked'), 'false')
  assert.equal(await purge.getAttribute('aria-checked'), 'true')
  assert.equal(await save.isDisabled(), true)
  assert.equal(await page.getByText('已保存到本机', { exact: true }).count(), 1)
  assert.equal(await page.getByText('全部完成后进入 · 已开启 3 / 3 项检查 · 每次启动检查', { exact: true }).count(), 1)
  assert.equal(await page.getByText('16.8 秒', { exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '立即检查', exact: true }).count(), 1)
  await page.screenshot({ path: path.join(here, 'settings-light.png'), fullPage: true })

  await background.click()
  await purge.click()
  await weekly.click()
  assert.equal(await waitAll.getAttribute('aria-checked'), 'false')
  assert.equal(await background.getAttribute('aria-checked'), 'true')
  assert.equal(await purge.getAttribute('aria-checked'), 'false')
  assert.equal(await page.getByRole('radio', { name: '周三', exact: true }).count(), 1)
  await page.getByRole('radio', { name: '周三', exact: true }).click()
  assert.equal(await page.getByText('有未保存的更改', { exact: true }).count(), 1)
  assert.equal(await save.isDisabled(), false)
  // The settings GET polls every 1.1s. It must not overwrite local edits.
  await page.waitForTimeout(1450)
  assert.equal(await background.getAttribute('aria-checked'), 'true')
  assert.equal(await purge.getAttribute('aria-checked'), 'false')
  assert.ok(await page.evaluate(() => window.__apiMeta.notModified) >= 1, 'conditional settings polling should reuse the ETag with HTTP 304')
  await save.click()
  await page.getByText(/已保存。进入时机从下一次冷启动生效/).waitFor()
  const posts = await page.evaluate(() => window.__apiCalls.filter(x => x.method === 'POST' && x.url.endsWith('/settings')).map(x => JSON.parse(x.body)))
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0], { modules: { purge: false, plugins: true, dsh: true }, schedule: { mode: 'weekly', weekday: 3 }, entryMode: 'background', expectedRevision: 'rev-preview-1' })
  assert.equal(await save.isDisabled(), true)
  assert.equal(await page.getByText('插件就绪后进入 · 已开启 2 / 3 项检查 · 每周三检查', { exact: true }).count(), 1)

  await manual.click()
  await page.getByRole('button', { name: '恢复默认', exact: true }).click()
  assert.equal(await waitAll.getAttribute('aria-checked'), 'true')
  assert.equal(await purge.getAttribute('aria-checked'), 'true')
  assert.equal(await daily.getAttribute('aria-checked'), 'true')
  assert.equal(await page.getByRole('radio', { name: '周三', exact: true }).count(), 0)
  await save.click()
  await page.getByText(/已保存。进入时机从下一次冷启动生效/).waitFor()
  assert.equal(await save.isDisabled(), true)

  await page.goto(`${preview}?theme=dark`)
  await page.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor()
  await page.screenshot({ path: path.join(here, 'settings-dark.png'), fullPage: true })
  assert.deepEqual(errors, [])
  const metrics = await page.evaluate(() => ({
    viewport: [innerWidth, innerHeight],
    document: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    stylesheet: document.querySelector('[data-dsh-start-up-style]')?.textContent.length,
  }))
  assert.equal(metrics.document[0], metrics.viewport[0], 'settings do not overflow horizontally')
  console.log(JSON.stringify({ ok: true, isolatedPreviewOnly: true, browser: 'Edge headless', assertions: ['default wait-all', 'dirty state survives polling', 'ETag 304 polling', 'POST payload with expectedRevision', 'saved status', 'reset defaults', 'no horizontal overflow', 'no console/page errors'], metrics }, null, 2))
} finally {
  await browser.close()
}
