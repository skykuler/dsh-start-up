/**
 * Offline browser QA for the startup update chooser and official handoff.
 * All package versions, status transitions and desktop IPC are synthetic.
 * It executes the exact workspace client; it is not a live-host verification.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const executablePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const lab = pathToFileURL(path.join(here, 'picker-lab.html')).href
const browser = await chromium.launch({ executablePath, headless: true })
const errors = []
const results = []

const options = [
  { id: 'plugin:dsh-context', type: 'plugin', name: 'dsh-context', from: '0.101.3', to: '0.102.0', via: 'direct' },
  { id: 'plugin:dsh-sidebar', type: 'plugin', name: 'dsh-sidebar', from: '0.37.0', to: '0.38.0', via: 'mirror' },
  { id: 'plugin:dsh-mnemon', type: 'plugin', name: 'dsh-mnemon', from: '1.0.10', to: '1.1.0', via: 'direct' },
  { id: 'harness', type: 'harness', name: 'DeepSeek Harness', from: '0.4.0-rc.1', to: '0.4.0-rc.2' },
]
const startedAt = '2026-12-30T00:58:00.000Z'
const scannedAt = '2026-12-30T00:58:12.400Z'
const baseUpdates = { scanId: 'scan-one', scannedAt, checkedPlugins: 27, options, pending: true, apply: null, lastApply: null }
const base = {
  runId: 'qa-gate', ok: true, phase: 'choice', mode: 'wait-all', percent: 100,
  entryMode: 'wait-all', maintenanceMode: 'blocking', maintenancePhase: 'awaiting-selection',
  maintenanceStartedAt: startedAt, maintenanceRunning: false,
  tasks: [
    { id: 'purge', title: '应用 Purge 全部补丁', status: 'done', detail: '没有待应用的更改。' },
    { id: 'plugins', title: '检查插件更新', status: 'available', detail: '3 个项目可更新，等待选择。', checked: 27, updated: 0, failed: 0 },
    { id: 'dsh', title: '检查 Harness 版本', status: 'available', detail: '官方新版可用，等待选择。' },
  ],
  plugins: [], counts: {}, updates: baseUpdates,
}

async function setup(mode, viewport = { width: 1320, height: 800 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', err => errors.push(String(err)))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto(lab)
  await page.evaluate(({ base, mode }) => {
    window.__mock.mode = mode
    window.__mock.snap = structuredClone(base)
    window.__mock.updater = {
      mode: mode === 'reject' ? 'reject' : 'resolve', calls: 0,
      open() {
        this.calls++
        return this.mode === 'reject' ? Promise.reject(new Error('mock IPC unavailable')) : Promise.resolve()
      },
    }
    window.dshDesktop = { updates: window.__mock.updater }
    let applyNo = 0
    let active = null
    window.__mock.handler = async request => {
      const snap = window.__mock.snap
      if (request.url.endsWith('/updates/apply')) {
        const choose = request.body.selections
        const plugins = choose.filter(id => id.startsWith('plugin:'))
        const harness = choose.includes('harness')
        applyNo++
        active = {
          id: `apply-${applyNo}`, scanId: request.body.scanId, selections: choose, state: harness ? 'handoff' : 'running',
          acceptedAt: new Date().toISOString(), pluginNames: plugins.map(id => id.replace(/^plugin:/, '')), harnessSelected: harness, ok: null,
        }
        const updated = structuredClone(base)
        if (window.__mock.testRevisions) updated.revision = ++window.__mock.testRevisions
        updated.updates.scanId = request.body.scanId
        updated.updates.apply = structuredClone(active)
        if (harness) {
          updated.phase = 'handoff'
          updated.maintenancePhase = 'handoff'
        } else {
          updated.phase = 'complete'
          updated.maintenancePhase = 'complete'
          updated.updates.apply = null
          updated.updates.lastApply = { ...active, state: 'complete', ok: true, updated: plugins.length, runStartedAt: base.maintenanceStartedAt, finishedAt: new Date().toISOString() }
          updated.updates.options = base.updates.options.filter(o => !plugins.includes(o.id))
          updated.tasks[1] = { ...updated.tasks[1], status: 'done', updated: plugins.length, detail: `已更新 ${plugins.length} 个所选插件。` }
        }
        window.__mock.snap = updated
        return { body: { ok: true, accepted: true, applyId: active.id, status: updated } }
      }
      if (request.url.endsWith('/updates/handoff')) {
        if (!active || request.body.applyId !== active.id || active.state !== 'handoff') return { status: 409, body: { ok: false, error: 'stale-apply' } }
        const done = structuredClone(window.__mock.snap)
        done.phase = 'complete'
        done.maintenancePhase = 'complete'
        done.updates.apply = null
        done.updates.lastApply = { ...active, state: 'handed-off', ok: true, updated: active.pluginNames.length, runStartedAt: base.maintenanceStartedAt, finishedAt: new Date().toISOString() }
        done.updates.options = base.updates.options.slice(0, 2)
        done.tasks[1] = { ...done.tasks[1], detail: active.pluginNames.length ? `已更新 ${active.pluginNames.length} 个所选插件；其余保持原版本。` : '尚未安装或更新任何插件。' }
        done.tasks[2] = { id: 'dsh', title: '检查并更新 DSH', status: 'handed-off', detail: '已转交官方桌面更新器，尚未确认安装结果。' }
        window.__mock.snap = done
        return { body: { ok: true, handedOff: true, status: done } }
      }
      if (request.url.endsWith('/updates/return')) {
        if (!active || request.body.applyId !== active.id) return { status: 409, body: { ok: false, error: 'stale-apply' } }
        const returned = structuredClone(window.__mock.snap)
        returned.phase = 'choice'
        returned.maintenancePhase = 'awaiting-selection'
        returned.updates = {
          ...base.updates,
          scanId: `scan-${applyNo + 1}`,
          options: base.updates.options.filter(o => o.type === 'harness' || !active.pluginNames.includes(o.name)),
          apply: null,
          lastApply: { ...active, state: 'returned', ok: true, updated: active.pluginNames.length, error: request.body.error, runStartedAt: base.maintenanceStartedAt, finishedAt: new Date().toISOString() },
        }
        returned.tasks[1] = { ...returned.tasks[1], status: active.pluginNames.length ? 'done' : 'available', updated: active.pluginNames.length, detail: active.pluginNames.length ? `已更新 ${active.pluginNames.length} 个所选插件，Harness 尚未更新。` : '尚未更新，等待重新选择。' }
        returned.tasks[2] = { ...returned.tasks[2], status: 'available', action: 'openOfficialUpdater', detail: '官方更新入口未能接管，可重试。' }
        window.__mock.snap = returned
        return { body: { ok: true, returned: true } }
      }
      return null
    }
    window.__mountGate()
  }, { base, mode })
  const pageErrors = []
  return { context, page, pageErrors }
}

try {
  // 1. Default is read-only; selection controls the payload; success is explicit.
  {
    const { context, page } = await setup('resolve')
    const dialog = page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true })
    await dialog.waitFor()
    assert.equal(await page.getByRole('heading', { name: '检查完成，有 4 项可选更新', exact: true }).count(), 1)
    const apply = page.getByRole('button', { name: '更新所选项目（0）', exact: true })
    assert.equal(await apply.isDisabled(), true)
    for (const option of options) assert.equal(await page.getByRole('checkbox', { name: '选择更新 ' + option.name, exact: true }).getAttribute('aria-checked'), 'false')
    assert.equal(await page.evaluate(() => window.__apiCalls.filter(c => /\/updates\/(apply|handoff|return)$/.test(c.url)).length), 0)
    await page.screenshot({ path: path.join(here, 'picker-none.png') })
    await page.getByRole('checkbox', { name: '选择更新 dsh-context', exact: true }).click()
    await page.getByRole('checkbox', { name: '选择更新 dsh-mnemon', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '更新所选项目（2）', exact: true }).isDisabled(), false)
    assert.equal(await page.getByText(/已选择 2 项：其中 2 个插件/).count(), 1)
    // Let the checkbox colour transition settle before capturing its selected state.
    await page.waitForTimeout(180)
    await page.screenshot({ path: path.join(here, 'picker-selected.png') })
    await page.getByRole('button', { name: '更新所选项目（2）', exact: true }).click()
    await page.getByText(/所选插件更新步骤已完成，未勾选的项目保持原版本/).waitFor()
    const call = await page.evaluate(() => window.__apiCalls.find(c => c.url.endsWith('/updates/apply')).body)
    assert.deepEqual(call, { scanId: 'scan-one', selections: ['plugin:dsh-context', 'plugin:dsh-mnemon'] })
    assert.equal(await page.getByText('所选更新流程已完成', { exact: true }).count(), 1)
    await page.waitForFunction(() => window.__apiCalls.some(c => c.url.endsWith('/dismiss') && c.method === 'POST'), null, { timeout: 4000 })
    await page.waitForFunction(() => document.querySelector('#app').children.length === 0)
    results.push('choice defaults, selection payload, explicit success and delayed auto-enter')
    await context.close()
  }

  // 2. Rejected official IPC returns to a real chooser and keeps the error visible.
  //    Retrying later hands off only after open() resolves.
  {
    const { context, page } = await setup('resolve')
    const dialog = page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true })
    await dialog.waitFor()
    const harness = page.getByRole('checkbox', { name: '选择更新 DeepSeek Harness', exact: true })
    await harness.click()
    assert.equal(await page.getByRole('button', { name: '更新所选项目（1）', exact: true }).isDisabled(), false)
    assert.equal(await page.getByText(/Harness 由官方桌面更新器继续处理/).count(), 1)
    await page.evaluate(() => { window.__mock.updater.mode = 'reject' })
    await page.getByRole('button', { name: '更新所选项目（1）', exact: true }).click()
    const alert = page.getByRole('alert')
    await alert.waitFor()
    await page.waitForFunction(() => window.__mock.snap.phase === 'choice' && window.__mock.snap.updates.scanId === 'scan-2')
    await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).waitFor()
    await page.getByText('检查完成，有 4 项可选更新', { exact: true }).waitFor()
    assert.match(await alert.innerText(), /无法打开官方桌面更新器：mock IPC unavailable.*所选插件的结果已保留，Harness 尚未安装/s)
    assert.equal(await page.getByRole('button', { name: '更新所选项目（0）', exact: true }).isDisabled(), true)
    assert.equal(await harness.getAttribute('aria-checked'), 'false')
    assert.equal(await page.evaluate(() => window.__apiCalls.filter(c => c.url.endsWith('/updates/handoff')).length), 0)
    const returned = await page.evaluate(() => window.__apiCalls.find(c => c.url.endsWith('/updates/return')).body)
    assert.equal(returned.applyId, 'apply-1')
    assert.match(returned.error, /未能打开官方桌面更新器/)
    await page.waitForTimeout(600)
    assert.equal(await alert.isVisible(), true, 'new scanId and polling must not erase the handoff error')
    await page.screenshot({ path: path.join(here, 'picker-handoff-error.png') })

    await page.evaluate(() => { window.__mock.updater.mode = 'resolve' })
    await harness.click()
    await page.getByRole('button', { name: '更新所选项目（1）', exact: true }).click()
    await page.getByText(/Harness 更新已转交官方桌面更新器，尚未确认安装结果/).waitFor()
    const history = await page.evaluate(() => ({
      calls: window.__mock.updater.calls,
      handoffs: window.__apiCalls.filter(c => c.url.endsWith('/updates/handoff')).map(c => c.body),
    }))
    assert.equal(history.calls, 2)
    assert.deepEqual(history.handoffs, [{ applyId: 'apply-2' }])
    await page.waitForFunction(() => window.__apiCalls.some(c => c.url.endsWith('/dismiss') && c.method === 'POST'), null, { timeout: 4000 })
    results.push('official IPC rejection restores chooser, persists error across scanId, acknowledged retry remains uninstalled')
    await context.close()
  }

  // 3. Mixed selection retains successful plugin work when Harness handoff fails.
  {
    const { context, page } = await setup('reject')
    await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).waitFor()
    await page.getByRole('checkbox', { name: '选择更新 dsh-context', exact: true }).click()
    await page.getByRole('checkbox', { name: '选择更新 DeepSeek Harness', exact: true }).click()
    await page.getByRole('button', { name: '更新所选项目（2）', exact: true }).click()
    const alert = page.getByRole('alert')
    await alert.waitFor()
    await page.waitForFunction(() => window.__mock.snap.phase === 'choice' && window.__mock.snap.updates.scanId === 'scan-2')
    await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).waitFor()
    await page.getByText('检查完成，有 3 项可选更新', { exact: true }).waitFor()
    const state = await page.evaluate(() => ({
      returned: window.__apiCalls.find(c => c.url.endsWith('/updates/return')).body,
      apply: window.__apiCalls.find(c => c.url.endsWith('/updates/apply')).body,
      handoff: window.__apiCalls.filter(c => c.url.endsWith('/updates/handoff')).length,
      checkboxes: [...document.querySelectorAll('[role=checkbox]')].map(el => el.getAttribute('aria-label')),
      alert: document.querySelector('[role=alert]').innerText,
    }))
    assert.deepEqual(state.apply, { scanId: 'scan-one', selections: ['plugin:dsh-context', 'harness'] })
    assert.equal(state.returned.applyId, 'apply-1')
    assert.equal(state.handoff, 0)
    assert.match(state.alert, /所选插件的结果已保留/)
    assert.deepEqual(state.checkboxes, ['选择更新 dsh-sidebar', '选择更新 dsh-mnemon', '选择更新 DeepSeek Harness'], 'successfully updated plugin is not offered again')
    assert.equal(await page.getByRole('button', { name: '更新所选项目（0）', exact: true }).isDisabled(), true)
    results.push('mixed selection retains plugin result, removes updated option, and does not auto-ack failed handoff')
    await context.close()
  }

  // 4. The chooser stays readable and operable on a narrow viewport.
  {
    const { context, page } = await setup('resolve', { width: 390, height: 844 })
    const dialog = page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true })
    await dialog.waitFor()
    await page.getByRole('checkbox', { name: '选择更新 dsh-context', exact: true }).click()
    await page.getByRole('checkbox', { name: '选择更新 DeepSeek Harness', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '更新所选项目（2）', exact: true }).isDisabled(), false)
    const layout = await page.evaluate(() => {
      const root = document.querySelector('.dsu-root')
      return { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, clientHeight: root.clientHeight, scrollHeight: root.scrollHeight }
    })
    assert.equal(layout.scrollWidth, layout.clientWidth, 'no horizontal overflow on narrow screens')
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(here, 'picker-mobile.png') })
    results.push('narrow viewport keeps all choices readable with no horizontal overflow')
    await context.close()
  }

  // 5. A successful 202 is enough to leave the chooser even when conditional
  //    status polls keep returning the older choice snapshot.
  {
    const { context, page } = await setup('resolve')
    await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).waitFor()
    await page.evaluate(() => {
      window.__mock.testRevisions = 15
      window.__mock.snap.revision = 15
      window.__mock.pollSnap = structuredClone(window.__mock.snap)
    })
    await page.getByRole('checkbox', { name: '选择更新 dsh-context', exact: true }).click()
    const started = Date.now()
    await page.getByRole('button', { name: '更新所选项目（1）', exact: true }).click()
    await page.getByText('所选更新流程已完成', { exact: true }).waitFor({ timeout: 1200 })
    assert.ok(Date.now() - started < 1500)
    assert.equal(await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).count(), 0, 'accepted update immediately replaces the chooser')
    await page.waitForTimeout(500)
    assert.equal(await page.getByRole('dialog', { name: 'DeepSeek Harness 可选更新', exact: true }).count(), 0, 'a delayed stale choice response cannot restore the chooser')
    await page.waitForFunction(() => document.querySelector('#app').children.length === 0, null, { timeout: 4000 })
    results.push('accepted snapshot takes effect immediately and blocks stale polling rollback')
    await context.close()
  }

  assert.deepEqual(errors, [], 'no browser console or page errors')
  console.log(JSON.stringify({ ok: true, syntheticOnly: true, browser: 'Edge headless', results }, null, 2))
} finally {
  await browser.close()
}
