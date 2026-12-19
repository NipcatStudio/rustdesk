import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const host = /\b(?:(?:home|work|office)-(?:pc|mac)|mac-(?:air|mini|studio|pro)|(?:desktop|laptop)-[\da-z]{5,}|[\w-]+\.(?:local|lan|ts\.net))\b/i
const network = /\b(?:192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/
const local = /\/(?:users|home|tmp|volumes|private\/var|var\/folders)\/[\p{L}\d_.-]+|\b[a-z]:[\\/](?!\/)/iu
const ticket = /\bitem\s*#?\s*\d+/i
const noreply = /^[\w.+-]+@users\.noreply\.github\.com$/i

export function privateData(text) {
  return [host, network, local, ticket].some(re => re.test(text)) ||
    [...text.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi)].some(([email]) => !noreply.test(email))
}

export function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 ** 2 }).trimEnd()
}

export function scan(base, ref = 'HEAD') {
  const commit = name => git('rev-parse', '--verify', '--end-of-options', name + '^{commit}')
  const start = commit(base), end = commit(ref)
  git('merge-base', '--is-ancestor', start, end)
  const hits = new Set()
  const inspect = (text, at) => { if (privateData(text)) hits.add(at) }
  const range = start + '..' + end
  for (const sha of git('rev-list', range).split('\n').filter(Boolean)) {
    const [author, committer, ...rest] = git('show', '-s', '--format=%ae%n%ce%n%an%n%cn%n%B', sha).split('\n')
    if (!noreply.test(author) || !noreply.test(committer)) hits.add(sha + ' identity')
    inspect(rest.join('\n'), sha + ' metadata')
  }
  // Scan each patch too, so removing a secret later cannot sanitize public history.
  let file, number
  for (const line of git('log', '--format=', '--no-renames', '--no-ext-diff', '--no-textconv',
    '-m', '-p', '-U0', range, '--').split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = line.split(' b/').at(-1)
      inspect(file, 'filename')
      number = undefined
    } else if (line.startsWith('@@ ')) {
      number = Number(line.match(/\+(\d+)/)[1])
    } else if (number !== undefined && line.startsWith('+')) {
      inspect(line.slice(1), file + ':' + number++)
    }
  }
  const protectedFiles = git('ls-tree', '-r', '--name-only', '-z', end, '--',
    '.github/workflows', 'scripts/nipcat-release', 'docs', 'src/reverse_session_takeover.rs',
    'src/server/mouse_capture_watch.rs').split('\0').filter(Boolean)
  for (const name of protectedFiles) {
    if (name.startsWith('docs/') && !/^docs\/(lunarmaxim|nipcat)/i.test(name)) continue
    git('show', end + ':' + name).split('\n').forEach((line, i) => inspect(line, name + ':' + (i + 1)))
  }
  if (hits.size) throw Error('Privacy violations\n' + [...hits].join('\n'))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { base: { type: 'string' }, ref: { type: 'string' } } })
  if (!values.base) throw Error('Provide --base')
  scan(values.base, values.ref)
  console.log('Privacy gate passed (0 hits)')
}
