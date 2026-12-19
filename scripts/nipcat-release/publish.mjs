import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { verify, versions, notes } from './nipcat-release-notes.mjs'

export function missing(assets, files) {
  const pending = []
  for (const file of files) {
    const existing = assets.find(asset => asset.name === file.name)
    if (!existing) pending.push(file.path)
    else if (existing.state !== 'uploaded' || existing.digest !== file.digest)
      throw Error('Existing asset does not match: ' + file.name)
  }
  return pending
}

export function publish({ TAG, WINDOWS, MACOS, SOURCE }, gh) {
  versions(TAG)
  const batches = []
  const failures = []
  for (const [platform, result] of Object.entries({ windows: WINDOWS, macos: MACOS })) {
    if (result !== 'success') continue
    try {
      batches.push(verify('incoming/' + platform, TAG, platform))
    } catch (error) {
      failures.push(error)
    }
  }
  if (!batches.length) throw new AggregateError(failures, 'No validated artifacts')
  const api = route => JSON.parse(gh('api', 'repos/{owner}/{repo}/' + route))
  const checkRef = () => {
    if (api('commits/' + TAG).sha !== SOURCE) throw Error('Tag moved')
  }
  checkRef()
  const release = () => api('releases/tags/' + TAG)
  let current
  try {
    current = release()
  } catch (error) {
    if (!String(error.stderr).includes('HTTP 404')) throw error
    gh('release', 'create', TAG, '--verify-tag', '--title', 'RustDesk ' + TAG, '--notes', notes(TAG))
    current = release()
  }
  if (current.draft || current.tag_name !== TAG) throw Error('Unexpected release')
  for (const files of batches) {
    try {
      checkRef()
      const paths = missing(current.assets, files)
      if (paths.length) gh('release', 'upload', TAG, ...paths)
      const after = release()
      if (after.id !== current.id || missing(after.assets, files).length) throw Error('Incomplete release')
    } catch (error) {
      failures.push(error)
    }
  }
  checkRef()
  if (failures.length) throw new AggregateError(failures, 'Some assets could not be published')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  publish(process.env, (...args) => execFileSync('gh', args, { encoding: 'utf8' }))
}
