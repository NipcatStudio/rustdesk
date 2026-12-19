import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowed, enforce } from '../nipcat-sync-replay.mjs'
import { privateData } from '../nipcat-privacy-gate.mjs'
import { expected, validateUpload, notes, versions, verify } from '../nipcat-release-notes.mjs'
import { missing } from '../publish.mjs'

const tag = 'v1.5.5-nipcat.1'
const folder = '.github/workflows'
const read = file => readFileSync(file, 'utf8')
const release = read(folder + '/nipcat-release.yml')
const bridge = read(folder + '/bridge.yml')
const sync = read(folder + '/sync-upstream.yml')
const job = name => release.split('\n  ' + name + ':\n')[1].split(/\n  [\w-]+:\n/)[0]
const temporary = t => {
  const dir = mkdtempSync(join(tmpdir(), 'test-'))
  t.after(() => rmSync(dir, { recursive: true }))
  return dir
}

test('only hosted runners and the three reviewed workflows', t => {
  assert.deepEqual(allowed, ['bridge.yml', 'nipcat-release.yml', 'sync-upstream.yml'])
  assert.deepEqual(readdirSync(folder).sort(), allowed)
  for (const workflow of [release, bridge, sync]) {
    assert.doesNotMatch(workflow, /self-hosted|runs-on:\s*\$\{\{\s*inputs\.[\w-]+\s*\}\}/i)
    assert.doesNotMatch(workflow, /persist-credentials: true/)
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g))
      assert.match(action, /^(?:\.\/\.github\/workflows\/bridge\.yml|[\w.-]+\/[\w.-]+@[a-f0-9]{40})$/)
  }
  assert.match(bridge, /\non:\n  workflow_call:/)
  assert.doesNotMatch(bridge, /workflow_dispatch:|push:|schedule:|pull_request:/)
  const dir = temporary(t)
  assert.throws(() => enforce(dir))
  for (const name of [...allowed, 'unexpected.yaml']) writeFileSync(join(dir, name), 'test')
  enforce(dir)
  assert.deepEqual(readdirSync(dir).sort(), allowed)
})

test('read-only jobs have no release credentials', () => {
  for (const source of [bridge, ...['prepare', 'bridge-windows', 'bridge-macos', 'build-windows', 'build-macos'].map(job)]) {
    assert.match(source, /permissions:\s+contents: read/)
    assert.doesNotMatch(source, /: write|GH_TOKEN|github\.token|UPLOAD_TOKEN|GITHUB_TOKEN|secrets: inherit|gh release/i)
  }
  assert.equal(release.match(/contents: write/g).length, 1)
  assert.match(job('publish-release'), /contents: write/)
  assert.match(job('publish-release'), /inputs\.dry_run != true/)
  assert.match(job('publish-release'), /always\(\).*? !cancelled\(\)/)
  assert.match(job('publish-release'), /build-windows.result == 'success' \|\| needs.build-macos.result == 'success'/)
  assert.doesNotMatch(read('scripts/nipcat-release/publish.mjs'), /--clobber|'edit'|'delete'/)
})

test('release inputs and native build contracts', () => {
  for (const text of ['workflow_call:', 'workflow_dispatch:', 'v*-nipcat.*', 'cancel-in-progress: false',
    'nipcat-release-', 'options: [all, windows, macos]', 'options: [macos-26, macos-15]']) assert.ok(release.includes(text))
  for (const platform of ['windows', 'macos']) {
    const build = job('build-' + platform)
    assert.ok(build.includes('needs: [prepare, bridge-' + platform + ']'))
    assert.ok(build.includes('ref: $' + '{{ needs.prepare.outputs.source }}'))
    assert.ok(build.includes('name: bridge-' + platform))
    assert.match(build, /nipcat-release-notes\.mjs package/)
  }
  assert.match(bridge, /flutter_rust_bridge_codegen --rust-input .\/src\/flutter_ffi.rs/)
  assert.match(bridge, /generated_bridge.freezed.dart/)
  assert.match(job('build-windows'), /windows-2022/)
  assert.match(job('build-windows'), /--version "\$env:MSI_VERSION"/)
  assert.match(job('build-macos'), /CFBundleShortVersionString -string "\$SHORT_VERSION"/)
  assert.match(job('build-macos'), /CFBundleVersion -string "\$BUILD_NUMBER"/)
  assert.match(job('build-macos'), /com\.carriez\.rustdesk/)
  assert.match(job('build-macos'), /MACOS_CODESIGN_IDENTITY \|\| '-'/)
  assert.match(sync, /nipcat-sync-replay.mjs sync/)
})

test('privacy rejects identifiers but allows public source and noreply', () => {
  for (const data of [[100,64,0,1].join('.'), [100,127,0,2].join('.'), [192,168,0,3].join('.'),
    [172,31,2,1].join('.'), [10,1,2,3].join('.'), 'mac-' + 'air', 'desktop-' + 'abcdefg',
    'peer.' + 'local', ['','Users','example','file'].join('/'), ['D:', 'path'].join('\\'),
    'person' + '@example.org', 'item ' + '#42']) assert.ok(privateData(data), data)
  for (const data of ['https://github.com/rustdesk/rustdesk', 'bot@users.noreply.github.com',
    'macos-26', '1.5.5.1', [100,128,1,2].join('.')]) assert.equal(privateData(data), false)
})

test('versions are bounded, decimal and distinct per build', () => {
  assert.deepEqual(versions(tag), { base: '1.5.5', msi: '1.5.5.1', short: '1.5.5', build: '101' })
  assert.equal(versions('v1.5.5-nipcat.2').build, '102')
  for (const bad of ['1.5.5', 'v1.5.5-nipcat.01', tag + '-beta', 'v256.0.0-nipcat.1',
    'v0.0.65536-nipcat.1', 'v1.5.5-nipcat.9900', tag + '\n']) assert.throws(() => versions(bad))
})

test('reader-facing highlights, upstream diff, download and manual updates', () => {
  const body = notes(tag)
  assert.equal(privateData(body), false)
  assert.match(body, /多屏切换.*新请求/)
  assert.match(body, /### 桌面控制/)
  assert.match(body, /### 下载与更新/)
  assert.match(body, /手动更新/)
  assert.ok(body.includes('rustdesk/rustdesk/compare/1.5.5...NipcatStudio:rustdesk:' + tag))
})

test('uploads form exact, disjoint sets with per-platform checksums', t => {
  assert.deepEqual(expected(tag, 'windows'), ['rustdesk-' + tag + '-x64.msi', 'rustdesk-' + tag + '-x64-payload.zip', 'SHA256SUMS-windows'])
  assert.deepEqual(expected(tag, 'macos'), ['rustdesk-' + tag + '-aarch64.dmg', 'SHA256SUMS-macos'])
  assert.throws(() => expected(tag, 'all'))
  for (const platform of ['windows', 'macos']) {
    const dir = temporary(t)
    const files = expected(tag, platform)
    for (const invalid of [files.slice(1), [...files,'extra'], files.map(() => files[0])])
      assert.throws(() => validateUpload(invalid, tag, platform))
    for (const name of files.slice(0,-1)) writeFileSync(join(dir, name), 'payload')
    const assets = verify(dir, tag, platform, true).map(f => ({ ...f, state: 'uploaded' }))
    assert.deepEqual(missing(assets, verify(dir, tag, platform)), [])
    assert.deepEqual(missing(assets.slice(1), assets), [assets[0].path])
    assert.throws(() => missing([{ ...assets[0], digest: 'wrong' }], assets))
    writeFileSync(assets[0].path, 'changed')
    assert.throws(() => verify(dir, tag, platform))
  }
})

test('stock updates stop before feed, lazy scheduler and root lock', () => {
  const common = read('src/common.rs')
  assert.match(common, /STOCK_UPDATES: bool = !cfg!\(any\(windows, target_os = "macos"\)\)/)
  assert.match(common, /fn do_check_software_update\(\)[^{]+\{\s+if !STOCK_UPDATES/)
  for (const name of ['start_auto_update','stop_auto_update','manually_check_update','check_update','start_auto_update_macos','check_update_as_root'])
    assert.match(read('src/updater.rs'), new RegExp('fn ' + name + '\\([^\\{]+\\{\\s+if !crate::common::STOCK_UPDATES'))
})
