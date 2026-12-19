import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { digest, expected, verify } from '../nipcat-release-notes.mjs'
import { publish } from '../publish.mjs'

const TAG = 'v1.5.5-nipcat.1'
const SOURCE = 'verified'

function fixture(t) {
  const cwd = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'publish-'))
  process.chdir(dir)
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true }) })
  for (const platform of ['macos', 'windows']) {
    const folder = 'incoming/' + platform
    mkdirSync(folder, { recursive: true })
    for (const name of expected(TAG, platform).slice(0, -1)) writeFileSync(join(folder, name), name)
    verify(folder, TAG, platform, true)
  }
  const state = { release: null, writes: [], sha: SOURCE }
  state.gh = (command, action, tag, ...args) => {
    if (command === 'api') {
      if (action.includes('/commits/')) return JSON.stringify({ sha: state.sha })
      if (!state.release) throw Object.assign(Error('missing'), { stderr: 'HTTP 404' })
      return JSON.stringify(state.release)
    }
    assert.equal(command, 'release')
    assert.equal(tag, TAG)
    state.writes.push(action)
    if (action === 'create') {
      assert.ok(args.includes('--verify-tag'))
      assert.equal(state.release, null)
      state.release = { id: 1, tag_name: tag, body: args.at(-1), assets: [] }
    } else {
      assert.equal(action, 'upload')
      for (const path of args) {
        const name = basename(path)
        assert.ok(!state.release.assets.some(asset => asset.name === name))
        state.release.assets.push({ name, state: 'uploaded', digest: 'sha256:' + digest(path) })
      }
    }
  }
  return state
}

test('one successful platform creates a release, backfill preserves edits and rerun writes nothing', t => {
  const state = fixture(t)
  publish({ TAG, SOURCE, WINDOWS: 'failure', MACOS: 'success' }, state.gh)
  assert.deepEqual(state.writes, ['create', 'upload'])
  assert.equal(state.release.assets.length, 2)
  state.release.body = 'Edited notes'
  const both = { TAG, SOURCE, WINDOWS: 'success', MACOS: 'success' }
  publish(both, state.gh)
  publish(both, state.gh)
  assert.equal(state.release.assets.length, 5)
  assert.equal(state.release.body, 'Edited notes')
  assert.deepEqual(state.writes, ['create', 'upload', 'upload'])
})

test('moved tags, empty batches and unexpected assets never authorize writes', t => {
  const state = fixture(t)
  state.sha = 'moved'
  assert.throws(() => publish({ TAG, SOURCE, WINDOWS: 'success' }, state.gh), /Tag moved/)
  state.sha = SOURCE
  writeFileSync('incoming/windows/unexpected', 'extra')
  assert.throws(() => publish({ TAG, SOURCE, WINDOWS: 'success' }, state.gh), /No validated/)
  assert.deepEqual(state.writes, [])
  assert.throws(() => publish({ TAG, SOURCE, WINDOWS: 'success', MACOS: 'success' }, state.gh), /Some assets/)
  assert.deepEqual(state.release.assets.map(asset => asset.name), expected(TAG, 'macos'))
})
