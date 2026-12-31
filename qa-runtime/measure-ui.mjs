import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
const here = path.dirname(fileURLToPath(import.meta.url))
const browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true })
for (const c of [
  { name: 'overlay-default-800', file: 'overlay-preview.html', w: 1280, h: 800 },
  { name: 'overlay-attention-900', file: 'overlay-preview.html?attention=1', w: 1280, h: 900 },
  { name: 'overlay-default-mobile', file: 'overlay-preview.html', w: 390, h: 844 },
  { name: 'settings-mobile', file: 'preview.html?theme=light', w: 390, h: 844 },
  { name: 'settings-dark-mobile', file: 'preview.html?theme=dark&failure=1', w: 390, h: 844 },
]) {
  const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 1 })
  const p = await ctx.newPage()
  const [file, query] = c.file.split('?')
  await p.goto(pathToFileURL(path.join(here, file)).href + (query ? '?' + query : ''))
  if (c.file.startsWith('overlay')) await p.getByRole('dialog').waitFor()
  else await p.getByRole('heading', { name: 'Start-Up 启动闸门', exact: true }).waitFor()
  const data = await p.evaluate(() => {
    const root = document.querySelector('.dsu-root')
    const shell = document.querySelector('.dsu-shell,.dsu-picker,.dss-root')
    const rect = shell.getBoundingClientRect()
    const overflowers = [...document.querySelectorAll('button,input,select,[role=checkbox],[role=radio],h1,h2,.dss-card,.dss-last,.dsu-phases,.dsu-attention')].map(e => ({ cls: e.className, text: (e.innerText || '').slice(0, 40), l: Math.round(e.getBoundingClientRect().left), r: Math.round(e.getBoundingClientRect().right), w: Math.round(e.getBoundingClientRect().width) })).filter(x => x.l < -1 || x.r > window.innerWidth + 1)
    return { rootClient: root?.clientWidth, rootScroll: root?.scrollWidth, rootClientH: root?.clientHeight, rootScrollH: root?.scrollHeight, shellBox: { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right), height: Math.round(rect.height) }, docClient: document.documentElement.clientWidth, docScroll: document.documentElement.scrollWidth, overflowers: overflowers.slice(0, 8) }
  })
  console.log(c.name, JSON.stringify(data))
  await p.waitForTimeout(500)
  await p.screenshot({ path: path.join(here, c.name + '.png'), fullPage: c.file.startsWith('preview') })
  await ctx.close()
}
await browser.close()
