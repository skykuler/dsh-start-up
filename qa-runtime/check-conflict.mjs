/** Isolated browser check: a concurrent settings write must not overwrite either side. */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true })
const errors = []
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 })
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto(`${pathToFileURL(path.join(here, 'preview.html')).href}?theme=light&conflict=1`)
  await page.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor()
  const background = page.getByRole('radio', { name: /插件就绪后进入/ })
  const waitAll = page.getByRole('radio', { name: /全部完成后进入/ })
  const purge = page.getByRole('switch', { name: /Purge 自动应用/ })
  const save = page.getByRole('button', { name: '保存设置', exact: true })
  await background.click()
  await purge.click()
  await save.click()
  await page.getByText('载入最新设置', { exact: true }).waitFor()
  assert.equal(await background.getAttribute('aria-checked'), 'true', 'conflict must retain local entry choice')
  assert.equal(await purge.getAttribute('aria-checked'), 'false', 'conflict must retain local module edits')
  assert.equal(await save.isDisabled(), false)
  await page.waitForTimeout(1350)
  assert.equal(await background.getAttribute('aria-checked'), 'true', 'a dirty conflicted form must also survive background polling')
  await page.screenshot({ path: path.join(here, 'settings-conflict.png'), fullPage: true })
  await page.getByRole('button', { name: '载入最新设置', exact: true }).click()
  await page.getByText(/已载入其他窗口保存的最新设置/).waitFor()
  assert.equal(await waitAll.getAttribute('aria-checked'), 'true')
  assert.equal(await purge.getAttribute('aria-checked'), 'true')
  assert.equal(await background.getAttribute('aria-checked'), 'false')
  await background.click()
  await purge.click()
  await save.click()
  await page.getByText(/已保存。进入时机从下一次冷启动生效/).waitFor()
  const result = await page.evaluate(() => ({
    meta: window.__apiMeta,
    posts: window.__apiCalls.filter(call => call.method === 'POST' && call.url.endsWith('/settings')).map(call => JSON.parse(call.body)),
  }))
  assert.equal(result.meta.conflicts, 1)
  assert.deepEqual(result.posts.map(post => post.expectedRevision), ['rev-preview-1', 'rev-preview-other-window'])
  assert.equal(result.posts[1].entryMode, 'background')
  assert.equal(result.posts[1].modules.purge, false)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ ok: true, isolatedPreviewOnly: true, checks: ['409 retains edits across polling', 'explicit reload loads latest server state', 'reapply uses new revision and saves'] }, null, 2))
} finally {
  await browser.close()
}
