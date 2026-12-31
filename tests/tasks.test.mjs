import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createMaintenance, __test } from '../tasks.js'

const scratch = parent => mkdtempSync(join(tmpdir(), `dsh-start-up-test-${parent}-`))
const OLD = '1'.repeat(40)
const NEW = '2'.repeat(40)
const cleanups = []
test.after(() => { for (const dir of cleanups.reverse()) { try { rmSync(dir, { recursive: true, force: true }) } catch {} } })

function fixture({ lock = false, installed = '1.0.0', recorded = 'github:acme/demo', mirrors, pm = null, deps } = {}) {
  const dir = scratch('maintenance')
  cleanups.push(dir)
  const profileDir = join(dir, 'profile')
  const pkgDir = join(profileDir, 'node_modules', 'demo-git')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'test-profile', private: true, dependencies: deps ?? { 'demo-git': recorded } }, null, 2))
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'demo-git', version: installed, ...(lock ? {} : { gitHead: OLD }) }))
  if (lock) writeFileSync(join(profileDir, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'\npackages:\n  demo-git@https://codeload.github.com/acme/demo/tar.gz/${OLD}:\n    resolution: {tarball: https://codeload.github.com/acme/demo/tar.gz/${OLD}}\n`)
  const state = {
    ok: true,
    tasks: ['purge', 'plugins', 'dsh'].map(id => ({ id, status: 'pending', pct: 0 })),
  }
  const logs = []
  const maintenance = createMaintenance({
    ctx: {},
    config: { githubMirrors: mirrors ?? ['https://mirror-one.example/', 'https://mirror-two.example/'] },
    state, profileDir, homeDir: dir,
    log: (level, message, detail) => logs.push({ level, message, detail }),
    onChange: () => {}, onTerminal: () => {}, getPluginManager: () => pm,
  })
  return { maintenance, state, logs, profileDir }
}

const item = {
  name: 'demo-git', installed: '1.0.0', target: '1.1.0',
  spec: `github:acme/demo#${NEW}`, recorded: 'github:acme/demo',
}

test('GitHub mirror rewrite survives DSH env scrubbing and preserves old global config', async () => {
  const dir = scratch('git')
  cleanups.push(dir)
  const original = join(dir, 'original.gitconfig')
  writeFileSync(original, '[user]\n\tname = Keep Me\n')
  const beforeGlobal = process.env.GIT_CONFIG_GLOBAL
  const beforePrompt = process.env.GIT_TERMINAL_PROMPT
  process.env.GIT_CONFIG_GLOBAL = original
  process.env.GIT_TERMINAL_PROMPT = '1'
  let tempFile = ''
  try {
    await __test.withGitHubMirror(['https://gh-proxy.com/'], async () => {
      tempFile = process.env.GIT_CONFIG_GLOBAL
      assert.ok(tempFile && tempFile !== original)
      assert.equal(process.env.GIT_TERMINAL_PROMPT, '0')
      const body = readFileSync(tempFile, 'utf8').replaceAll('\\', '/')
      assert.match(body, /\[include\][\s\S]*original\.gitconfig/)
      assert.match(body, /\[url "https:\/\/gh-proxy\.com\/https:\/\/github\.com\/"\]/)
      assert.match(body, /insteadOf = "git@github\.com:"/)
      const gitName = spawnSync('git', ['config', '--global', '--includes', '--get', 'user.name'], { encoding: 'utf8' })
      assert.equal(gitName.status, 0, gitName.stderr)
      assert.equal(gitName.stdout.trim(), 'Keep Me')
      // Resolve Git's effective URL from an actual child process without any
      // network request. Canonical GitHub must already be rewritten here.
      const expanded = spawnSync('git', ['ls-remote', '--get-url', 'https://github.com/acme/demo.git'], { encoding: 'utf8' })
      assert.equal(expanded.status, 0, expanded.stderr)
      assert.equal(expanded.stdout.trim(), 'https://gh-proxy.com/https://github.com/acme/demo.git')
    })
    assert.equal(process.env.GIT_CONFIG_GLOBAL, original)
    assert.equal(process.env.GIT_TERMINAL_PROMPT, '1')
    assert.equal(existsSync(dirname(tempFile)), false, 'temporary Git config directory must be removed')

    // https-only: an http mirror is rejected before any Git config is built.
    await __test.withGitHubMirror(['https://mirror-unit.example/'], async () => {
      const expanded = spawnSync('git', ['ls-remote', '--get-url', 'git@github.com:acme/demo.git'], { encoding: 'utf8' })
      assert.equal(expanded.status, 0, expanded.stderr)
      assert.equal(expanded.stdout.trim(), 'https://mirror-unit.example/https://github.com/acme/demo.git')
      const result = await __test.resolveGithubHead('QingYunA', 'answer-me-with-html', [], () => {})
      assert.equal(result.ok, false)
      assert.match(result.error, /没有可用的 GitHub 镜像路径/)
    })

    // A nested mirror run (used while recovering a rollback) must include the
    // real user config, never the outer temporary rewrite.
    let outerFile = ''
    let innerFile = ''
    await __test.withGitHubMirror(['https://mirror-one.example/'], async () => {
      outerFile = process.env.GIT_CONFIG_GLOBAL
      await __test.withGitHubMirror(['https://mirror-two.example/'], async () => {
        innerFile = process.env.GIT_CONFIG_GLOBAL
        const inner = readFileSync(innerFile, 'utf8').replaceAll('\\', '/')
        assert.match(inner, /original\.gitconfig/)
        assert.doesNotMatch(inner, /mirror-one\.example/)
        assert.match(inner, /mirror-two\.example/)
      })
      assert.equal(process.env.GIT_CONFIG_GLOBAL, outerFile)
    })
    assert.notEqual(innerFile, outerFile)
    assert.equal(existsSync(dirname(outerFile)), false)
    assert.equal(existsSync(dirname(innerFile)), false)
  } finally {
    if (beforeGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = beforeGlobal
    if (beforePrompt === undefined) delete process.env.GIT_TERMINAL_PROMPT
    else process.env.GIT_TERMINAL_PROMPT = beforePrompt
  }
})

test('mirror list filters malformed entries, non-https schemes and normalizes slashes', () => {
  assert.deepEqual(__test.usableMirrors([' https://a.example/// ', 'not a url', 'ftp://x', 'http://b.example/x/']), ['https://a.example/'])
  assert.deepEqual(__test.parseGithubSpec('github:acme/demo#path:skills/demo'), { owner: 'acme', repo: 'demo', subdir: 'skills/demo', pinned: false })
  assert.deepEqual(__test.parseGithubSpec(`https://github.com/acme/demo.git#${OLD}`), { owner: 'acme', repo: 'demo', subdir: '', pinned: true })
})

test('unpinned GitHub update pins target, then restores exact old commit after install failure', async () => {
  const f = fixture()
  const calls = []
  const transports = []
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    async installBundle(spec, options) {
      calls.push(['install', spec, options])
      const temp = process.env.GIT_CONFIG_GLOBAL || ''
      assert.ok(temp, 'every GitHub install and restore must carry a mirror transport')
      transports.push(readFileSync(temp, 'utf8').replaceAll('\\', '/'))
      if (spec === item.spec) return { changed: false, application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'download interrupted' } }
      return { changed: true, application: 'restart-required' }
    },
  }
  const result = await f.maintenance._test.updateUnpinnedGithub(pm, item, 'req')
  assert.deepEqual(calls.map(x => x.slice(0, 2)), [
    ['remove', 'demo-git'],
    ['install', item.spec],
    ['install', `github:acme/demo#${OLD}`],
  ])
  assert.deepEqual(calls[1][2].expected, { name: 'demo-git', version: '1.1.0' })
  assert.equal(calls[1][2].saveExact, false)
  assert.equal(calls[1][2].enabled, true)
  assert.equal(result.result.application, 'failed')
  assert.equal(result.result.error.code, 'update-failed')
  assert.match(result.result.error.diagnostic, /已回滚到 1\.0\.0/)
  assert.match(result.result.error.diagnostic, /经镜像 https:\/\/mirror-one\.example\//)
  assert.equal(result.restore.application, 'restart-required')
  assert.equal(transports.length, 2)
  for (const config of transports) assert.match(config, /mirror-one\.example/)
})

test('activation-stage failure removes the half-enabled target before restoring', async () => {
  const f = fixture({ lock: true })
  const calls = []
  const pm = {
    async removeBundle(name) { calls.push(['remove', name]); return { application: 'applied' } },
    async installBundle(spec) {
      calls.push(['install', spec])
      if (spec === item.spec) return { changed: false, application: 'failed', stage: 'enable', error: { code: 'activation-failed', diagnostic: 'boom' } }
      return { application: 'applied' }
    },
  }
  const result = await f.maintenance._test.updateUnpinnedGithub(pm, item, 'req')
  assert.deepEqual(calls, [
    ['remove', 'demo-git'], ['install', item.spec], ['remove', 'demo-git'], ['install', `github:acme/demo#${OLD}`],
  ])
  assert.equal(result.result.error.code, 'update-failed')
})

test('target and rollback obey the configured mirror order and never try GitHub directly', async () => {
  const f = fixture()
  const calls = []
  const restoreSpec = `github:acme/demo#${OLD}`
  const pm = {
    async removeBundle() { calls.push('remove'); return { application: 'applied' } },
    async installBundle(spec) {
      const temp = process.env.GIT_CONFIG_GLOBAL || ''
      assert.ok(temp, 'canonical GitHub transport is forbidden, including during rollback')
      const config = readFileSync(temp, 'utf8').replaceAll('\\', '/')
      calls.push({ spec, temp, config })
      if (spec === item.spec) return { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'offline' } }
      if (/mirror-one\.example/.test(config)) return { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'first mirror still offline' } }
      assert.match(config, /mirror-two\.example/)
      return { application: 'restart-required' }
    },
  }
  const result = await f.maintenance._test.updateUnpinnedGithub(pm, item, 'req')
  assert.match(calls.find(x => x.spec === item.spec).config, /mirror-one\.example/)
  const restores = calls.filter(x => typeof x === 'object' && x.spec === restoreSpec)
  assert.equal(restores.length, 2)
  assert.match(restores[0].config, /mirror-one\.example/)
  assert.doesNotMatch(restores[0].config, /mirror-two\.example/)
  assert.match(restores[1].config, /mirror-two\.example/)
  assert.doesNotMatch(restores[1].config, /mirror-one\.example/)
  assert.equal(existsSync(dirname(restores[1].temp)), false)
  assert.equal(result.result.error.code, 'update-failed')
  assert.match(result.result.error.diagnostic, /经镜像 https:\/\/mirror-two\.example\//)
})

test('rollback failure is reported distinctly and never treated as an update', async () => {
  const f = fixture()
  const calls = []
  const pm = {
    async removeBundle() { calls.push('remove'); return { application: 'applied' } },
    async installBundle(spec) {
      calls.push(spec)
      assert.ok(process.env.GIT_CONFIG_GLOBAL, 'rollback must never fall back to direct GitHub')
      if (spec === item.spec) return { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'offline' } }
      throw new Error('restore mirror also offline')
    },
  }
  const result = await f.maintenance._test.updateUnpinnedGithub(pm, item, 'req')
  assert.equal(result.result.application, 'failed')
  assert.equal(result.result.error.code, 'rollback-failed')
  assert.match(result.result.error.diagnostic, /回滚失败/)
  assert.equal(calls.filter(s => s.includes(OLD)).length, 2, 'both configured mirrors, with no direct restore')
})

test('a failed removal leaves the installed plugin untouched', async () => {
  const f = fixture()
  let installs = 0
  const pm = {
    async removeBundle() { return { application: 'failed', error: { code: 'bundle-in-use', diagnostic: 'in use' } } },
    async installBundle() { installs++; return { application: 'applied' } },
  }
  const result = await f.maintenance._test.updateUnpinnedGithub(pm, item, 'req')
  assert.equal(result.step, 'remove')
  assert.equal(installs, 0)
  assert.equal(result.result.error.code, 'bundle-in-use')
})

test('registry bundles keep using the official native updater and its result shape', async () => {
  const calls = []
  const pm = {
    async listBundles() {
      return [
        { name: 'registry-demo', version: '1.0.0', update: 'registry' },
        { name: '@deepseek-ai/dsh-base', version: '1.0.0', official: true },
        { name: 'builtin-demo', version: '1.0.0', builtin: true },
        { name: 'dsh-start-up', version: '0.1.0' },
        { name: 'disabled-demo', version: '1.0.0', enabled: false },
      ]
    },
    async listVersions(name) {
      assert.equal(name, 'registry-demo')
      return {
        status: 'listed', registry: 'https://registry.example/',
        versions: [
          { version: '2.0.0-beta.1', bundle: true },
          { version: '1.1.0', bundle: true, deprecated: false, incompatible: false },
          { version: '1.2.0', bundle: false },
        ],
      }
    },
    async updateBundle(name, target, options) {
      calls.push({ name, target, options })
      return { result: { application: 'restart-required' } }
    },
    async installBundle() { throw new Error('registry path must not call installBundle directly') },
    async removeBundle() { throw new Error('registry path must not call removeBundle') },
  }
  const f = fixture({ pm, deps: { 'registry-demo': '^1.0.0' } })
  await f.maintenance._test.runPlugins()
  const t = f.state.tasks.find(x => x.id === 'plugins')
  assert.equal(t.status, 'done')
  assert.equal(t.updated, 1, JSON.stringify(t))
  assert.equal(t.checked, 1, JSON.stringify(t))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'registry-demo')
  assert.equal(calls[0].target, '1.1.0')
  assert.equal(calls[0].options.registry, 'https://registry.example/')
  assert.match(calls[0].options.requestId, /^dsh-start-up-/)
  assert.equal(t.items[0].via, 'registry')
  assert.equal(t.items[0].status, 'updated')
})

test('official pinned and unpinned GitHub paths use native APIs over configured mirrors', async () => {
  const name = 'answer-me-with-html'
  const spec = 'github:QingYunA/answer-me-with-html'
  const calls = []
  const pm = {
    async listBundles() {
      return [
        { name, version: '0.0.1', update: 'git' },
        { name: 'answer-me-with-html#copy', version: '0.0.1' },
      ]
    },
    async listVersions() { throw new Error('GitHub bundles must not query the npm registry') },
    async updateBundle(n, target, options) {
      calls.push(['updateBundle', n, target, options])
      assert.match(options.spec, new RegExp(`^github:QingYunA/answer-me-with-html#[0-9a-f]{40}$`))
      return { result: { application: 'restart-required' } }
    },
    async installBundle(n, options) {
      calls.push(['installBundle', n, options])
      return { changed: true, application: 'restart-required' }
    },
    async removeBundle(n) {
      calls.push(['removeBundle', n])
      return { application: 'applied' }
    },
  }
  // First run: recorded source is pinned, so only the official updateBundle path is used.
  const pinnedRecorded = `${spec}#${OLD}`
  const liveMirrors = [...__test.DEFAULT_GITHUB_MIRRORS]
  const pinned = fixture({ pm, deps: { [name]: pinnedRecorded }, mirrors: liveMirrors })
  await pinned.maintenance._test.runPlugins()
  const pt = pinned.state.tasks.find(x => x.id === 'plugins')
  assert.equal(pt.status, 'done', JSON.stringify(pt))
  assert.equal(pt.updated, 1, JSON.stringify(pt))
  assert.equal(pt.items[0].via, 'mirror')
  assert.ok(liveMirrors.includes(pt.items[0].mirror))
  assert.equal(calls.filter(x => x[0] === 'updateBundle').length, 1)
  assert.equal(calls.filter(x => x[0] === 'installBundle').length, 0)

  // Second run: unpinned GitHub dependency has no native update kind.
  calls.length = 0
  const unpinnedPM = {
    ...pm,
    async listBundles() { return [{ name, version: '0.0.1', update: undefined }] },
    async updateBundle() { throw new Error('unpinned bundle has no official updateBundle path') },
  }
  const unpinned = fixture({ pm: unpinnedPM, deps: { [name]: spec }, mirrors: liveMirrors })
  await unpinned.maintenance._test.runPlugins()
  const ut = unpinned.state.tasks.find(x => x.id === 'plugins')
  assert.equal(ut.status, 'done', ut.detail)
  assert.equal(ut.updated, 1, ut.detail)
  assert.deepEqual(calls.map(x => x[0]), ['removeBundle', 'installBundle'])
  assert.match(calls[1][1], /^github:QingYunA\/answer-me-with-html#[0-9a-f]{40}$/)
  const opt = calls[1][2]
  assert.match(opt.requestId, /^dsh-start-up-/)
  assert.ok(__test.compareVersion(opt.expected.version, '0.0.1') > 0)
  assert.equal(opt.expected.name, name)
  assert.equal(opt.saveExact, false)
  assert.equal(opt.enabled, true)
  assert.equal(ut.items[0].via, 'mirror')
  assert.ok(liveMirrors.includes(ut.items[0].mirror))
})
