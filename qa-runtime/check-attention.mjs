/**
 * Isolated browser QA for unresolved startup-check warnings.
 * Synthetic API replies only: this verifies presentation and acknowledgement
 * behavior without touching the running DSH host.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const preview = name => pathToFileURL(path.join(here, name)).href
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })

  await page.goto(`${preview('overlay-preview.html')}?attention=1`)
  const dialog = page.getByRole('dialog', { name: 'DeepSeek Harness 启动进度' })
  await dialog.waitFor()
  const overlayAlert = dialog.getByRole('alert', { name: '需要处理的启动问题' })
  await overlayAlert.waitFor()
  assert.equal(await dialog.getByRole('heading', { name: '启动检查需要处理', exact: true }).count(), 1)
  assert.match(await overlayAlert.innerText(), /Purge 检测到桌面程序正在使用/)
  assert.doesNotMatch(await overlayAlert.innerText(), /ERROR:/, 'known technical error is translated into actionable copy')
  const enter = dialog.getByRole('button', { name: '先进入工作区', exact: true })
  assert.equal(await enter.count(), 1)
  const gateLayout = await page.evaluate(() => {
    const root = document.querySelector('.dsu-root')
    const button = [...root.querySelectorAll('button')].find(el => el.textContent.includes('先进入工作区'))
    return { clientHeight: root.clientHeight, scrollHeight: root.scrollHeight, buttonBottom: button.getBoundingClientRect().bottom }
  })
  assert.ok(gateLayout.scrollHeight <= gateLayout.clientHeight, 'actionable warning fits a 1280x900 viewport without hiding its action below the fold')
  assert.ok(gateLayout.buttonBottom <= gateLayout.clientHeight, 'warning acknowledgement is visible without scrolling')
  await page.screenshot({ path: path.join(here, 'overlay-attention.png') })
  await page.waitForTimeout(2300)
  assert.equal(await dialog.count(), 1, 'an unresolved warning must not auto-dismiss at the normal 1.9 second deadline')
  const automaticDismissals = await page.evaluate(() => window.__overlayCalls.filter(call => call.method === 'POST' && call.url.endsWith('/dismiss')).length)
  assert.equal(automaticDismissals, 0)
  await enter.click()
  await dialog.waitFor({ state: 'detached' })
  const overlayCalls = await page.evaluate(() => window.__overlayCalls)
  assert.equal(overlayCalls.filter(call => call.method === 'POST' && call.url.endsWith('/dismiss')).length, 1)

  await page.goto(`${preview('preview.html')}?theme=light&failure=1`)
  await page.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor()
  const settingsAlert = page.getByRole('alert', { name: '需要处理的启动问题' })
  await settingsAlert.waitFor()
  assert.equal(await settingsAlert.getByText('启动检查需要处理', { exact: true }).count(), 1)
  assert.match(await settingsAlert.innerText(), /Purge 检测到桌面程序正在使用/)
  assert.match(await settingsAlert.innerText(), /按上方提示处理，再点击本页下方的“立即检查”/)
  assert.equal(await page.getByText('有项目需要处理', { exact: true }).count(), 1)
  await page.screenshot({ path: path.join(here, 'settings-attention-light.png'), fullPage: true })

  await page.goto(`${preview('preview.html')}?theme=dark&failure=1&acknowledged=1`)
  await settingsAlert.waitFor()
  assert.equal(await settingsAlert.getByText('上次启动有未解决的问题', { exact: true }).count(), 1)
  assert.match(await settingsAlert.innerText(), /问题记录不会因进入工作区而消失/)
  await page.screenshot({ path: path.join(here, 'settings-attention-ack-dark.png'), fullPage: true })

  assert.deepEqual(errors, [])
  console.log(JSON.stringify({
    ok: true, isolatedPreviewOnly: true, browser: 'Edge headless',
    assertions: [
      'overlay shows friendly actionable warning and waits past normal auto-dismiss',
      'entering explicitly posts one acknowledgement',
      'settings keeps unacknowledged incident visible with red status',
      'acknowledged incident remains as history with a different title',
      'no console or page errors',
    ],
  }, null, 2))
} finally {
  await browser.close()
}
