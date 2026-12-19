import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, scan } from '../nipcat-privacy-gate.mjs'
import { baseline, linear, replay } from '../nipcat-sync-replay.mjs'

function setup(t) {
  const cwd = process.cwd()
  const temp = mkdtempSync(join(tmpdir(), 'replay-'))
  process.chdir(temp)
  t.after(() => { process.chdir(cwd); rmSync(temp, { recursive: true }) })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'tester@users.noreply.github.com')
  git('config', 'user.name', 'Tester')
  git('config', 'commit.gpgsign', 'false')
  mkdirSync('.github/workflows', { recursive: true })
  writeFileSync('Cargo.toml', 'version = "1.5.5"\n')
  writeFileSync('.github/workflows/old.yml', 'old\n')
  writeFileSync('client', 'common\n')
  return commit('base')
}

function commit(message) {
  git('add', '-A')
  git('commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}

test('stable replay keeps client changes and drops modified or new upstream workflows', t => {
  const base = setup(t)
  git('switch', '-q', '-c', 'upstream')
  writeFileSync('Cargo.toml', 'version = "1.5.6"\n')
  writeFileSync('.github/workflows/old.yml', 'new release\n')
  writeFileSync('.github/workflows/extra.yml', 'new job\n')
  const target = commit('stable')
  git('switch', '-q', 'main')
  writeFileSync('client', 'custom\n')
  commit('client')
  rmSync('.github/workflows/old.yml')
  for (const name of ['bridge', 'sync-upstream', 'nipcat-release'])
    writeFileSync('.github/workflows/' + name + '.yml', 'reviewed\n')
  const head = commit('workflows')
  const candidate = replay(base, head, target)
  assert.equal(baseline(candidate), '1.5.6')
  assert.equal(git('show', candidate + ':client'), 'custom')
  assert.equal(git('ls-tree', '--name-only', candidate + ':.github/workflows'), 'bridge.yml\nnipcat-release.yml\nsync-upstream.yml')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--short'), '')
})

test('code conflicts stop replay and merges require manual review', t => {
  const base = setup(t)
  git('switch', '-q', '-c', 'upstream')
  writeFileSync('client', 'upstream\n')
  const target = commit('stable')
  git('switch', '-q', 'main')
  writeFileSync('client', 'custom\n')
  const head = commit('client')
  assert.throws(() => replay(base, head, target), /cherry-pick/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--short'), '')
  const merged = git('commit-tree', 'HEAD^{tree}', '-p', head, '-p', target, '-m', 'merge')
  assert.throws(() => linear(base, merged), /Nonlinear/)
})

test('privacy checks old patches, protected files, attribution and ancestry', t => {
  const base = setup(t)
  const sensitive = ['tester', 'example.org'].join('@')
  writeFileSync('client', sensitive)
  commit('intermediate')
  writeFileSync('client', 'common\n')
  const clean = commit('cleanup')
  assert.throws(() => scan(base, clean), /client:1/)
  assert.throws(() => scan(clean, base))
  assert.doesNotThrow(() => scan(clean, clean))
  writeFileSync('.github/workflows/old.yml', sensitive)
  const unsafe = commit('unsafe')
  assert.throws(() => scan(unsafe, unsafe), /old.yml:1/)
  git('config', 'user.email', sensitive)
  writeFileSync('.github/workflows/old.yml', 'safe')
  assert.throws(() => scan(unsafe, commit('change')), /identity/)
})
