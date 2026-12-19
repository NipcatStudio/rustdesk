import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { privateData } from './nipcat-privacy-gate.mjs'

export function versions(tag) {
  const parts = /^v([0-9]+)\.([0-9]+)\.([0-9]+)-nipcat\.([0-9]+)$/.exec(tag)
  if (!parts || parts.slice(1).some(n => String(Number(n)) !== n)) throw Error('Invalid tag')
  const [major, minor, patch, serial] = parts.slice(1).map(Number)
  if (major > 255 || minor > 255 || patch > 65535 || serial > 9899) throw Error('Version overflow')
  const base = [major, minor, patch].join('.')
  // WiX accepts a fourth revision. MSI compares only the first three fields;
  // upstream AllowSameVersionUpgrades permits installing subsequent revisions.
  return { base, msi: base + '.' + serial, short: base, build: String(serial + 100) }
}

export function expected(tag, platform) {
  versions(tag)
  const prefix = 'rustdesk-' + tag
  if (platform === 'windows') return [prefix + '-x64.msi', prefix + '-x64-payload.zip', 'SHA256SUMS-windows']
  if (platform === 'macos') return [prefix + '-aarch64.dmg', 'SHA256SUMS-macos']
  throw Error('Invalid platform')
}

export function validateUpload(files, tag, platform) {
  const want = expected(tag, platform)
  if (files.length !== want.length || !want.every(name => files.includes(name))) throw Error('Invalid assets')
  return want
}

export function digest(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || !stat.size) throw Error('Expected nonempty regular file')
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function verify(dir, tag, platform, generate = false) {
  const names = expected(tag, platform)
  const manifest = dir + '/' + names.pop()
  const sums = names.map(name => digest(dir + '/' + name) + '  ' + name + '\n').join('')
  if (generate) writeFileSync(manifest, sums, { flag: 'wx' })
  const files = validateUpload(readdirSync(dir), tag, platform)
  if (readFileSync(manifest, 'utf8') !== sums) throw Error('Invalid checksums')
  return files.map(name => ({ name, path: dir + '/' + name, digest: 'sha256:' + digest(dir + '/' + name) }))
}

export function notes(tag) {
  const { base } = versions(tag)
  const body = `RustDesk ${tag} 将多屏切换放进桌面顶栏。Windows 已授权连接不再抢焦点，需要批准的新请求仍会弹窗。

### 桌面控制
- 支持的 Windows 会话默认跟随远端鼠标捕获，可在工具栏按设备关闭。
- Windows 反向桌面接管默认关闭。双方明确启用且新会话已获控制权限并显示画面后，才会结束原会话。

### 下载与更新
按下方已发布的附件选择 Windows x64 MSI、解压版 ZIP 或 Apple 芯片 Mac 的 DMG，用对应平台的 SHA256SUMS 文件校验。构建可能未签名或未经公证。官方更新通道已关闭，请从本项目手动更新。

[与上游 ${base} 比较](https://github.com/rustdesk/rustdesk/compare/${base}...NipcatStudio:rustdesk:${tag})
`
  if (privateData(body)) throw Error('Unsafe notes')
  return body
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, tag, platform] = process.argv
  if (command === 'prepare') {
    for (const [key, value] of Object.entries(versions(tag))) appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n')
    writeFileSync('notes.md', notes(tag))
  } else if (command === 'package') verify('artifacts', tag, platform, true)
  else throw Error('Unknown command')
}
