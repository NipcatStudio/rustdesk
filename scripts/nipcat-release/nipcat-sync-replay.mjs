import { execFileSync } from 'node:child_process'
import { writeFileSync, readdirSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, scan } from './nipcat-privacy-gate.mjs'

export const allowed = ['bridge.yml', 'nipcat-release.yml', 'sync-upstream.yml']
export function enforce(dir) {
  for (const file of readdirSync(dir)) {
    if (!allowed.includes(file)) rmSync(join(dir, file), { recursive: true })
  }
  const entries = readdirSync(dir, { withFileTypes: true })
  if (entries.length !== allowed.length || entries.some(e => !e.isFile())) throw Error('Missing workflow')
}

export function baseline(ref) {
  const version = git('show', ref + ':Cargo.toml').match(/^version\s*=\s*"(\d+\.\d+\.\d+)"$/m)?.[1]
  if (!version) throw Error('Cannot resolve base')
  return version
}

export function fetchBase(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid upstream version')
  const ref = 'refs/nipcat/upstream/' + version
  git('fetch', '--no-tags', 'https://github.com/rustdesk/rustdesk.git', 'refs/tags/' + version + ':' + ref)
  return ref
}

export function linear(base, head) {
  git('merge-base', '--is-ancestor', base, head)
  if (git('rev-list', '--merges', base + '..' + head)) throw Error('Nonlinear history')
  return git('rev-list', '--reverse', base + '..' + head).split('\n').filter(Boolean)
}

// Replay in a detached tree. Never run candidate scripts with write credentials.
export function replay(base, head, target) {
  const commits = linear(base, head)
  git('merge-base', '--is-ancestor', base, target)
  if (!commits.length) throw Error('No customizations')
  const dir = mkdtempSync(join(tmpdir(), 'nipcat-'))
  const run = (...args) => git('-C', dir, ...args)
  try {
    git('worktree', 'add', '--detach', dir, target)
    for (const sha of commits) {
      try {
        run('cherry-pick', '--no-commit', sha)
      } catch (error) {
        // Stable bumps often edit the old build workflows this fork deletes.
        const conflicts = run('diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean)
        if (!conflicts.length || conflicts.some(name =>
          !/^\.github\/workflows\/[^/]+$/.test(name) || allowed.includes(name.split('/').pop()))) throw error
        run('rm', '--', ...conflicts)
      }
      run('commit', '--allow-empty', '-C', sha)
    }
    enforce(join(dir, '.github/workflows'))
    run('add', '-A', '--', '.github/workflows')
    if (run('diff', '--cached', '--name-only')) run('commit', '-m', '清理上游附带的工作流')
    const candidate = run('rev-parse', 'HEAD')
    if (baseline(candidate) !== baseline(target)) throw Error('Unexpected version')
    // The public candidate must carry exactly the reviewed workflow definitions.
    run('diff', '--exit-code', '--quiet', head, candidate, '--', '.github/workflows')
    scan(target, candidate)
    return candidate
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
const repo = 'repos/{owner}/{repo}'
function blocker(version) {
  const title = 'Review upstream sync ' + version
  const body = 'Automatic replay stopped. Inspect the Actions log and resolve the history, conflicts or validation errors before retrying.'
  const issues = gh('api', repo, '--jq', '.has_issues') === 'true'
  if (issues) {
    const existing = gh('api', '--paginate', repo + '/issues?state=open&per_page=100',
      '--jq', `.[] | select(.pull_request == null and .title == "${title}") | .number`)
    if (!existing) gh('issue', 'create', '--title', title, '--body', body)
  } else {
    const branch = 'blocker/upstream-' + version
    if (gh('pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--jq', 'length') !== '0') return
    if (!git('ls-remote', '--heads', 'origin', branch)) {
      const dir = mkdtempSync(join(tmpdir(), 'blocker-'))
      git('worktree', 'add', '--detach', dir, 'HEAD')
      try {
        const name = 'upstream-review-' + version + '.md'
        writeFileSync(join(dir, name), title + '\n\n' + body + '\n', { flag: 'wx' })
        git('-C', dir, 'add', '--', name)
        git('-C', dir, 'commit', '-m', title)
        push(git('-C', dir, 'rev-parse', 'HEAD'), branch)
      } finally {
        git('worktree', 'remove', '--force', dir)
      }
    }
    gh('pr', 'create', '--draft', '--base', 'main', '--head', branch, '--title', title, '--body', body)
  }
}

function push(sha, branch) {
  git('-c', 'credential.helper=!gh auth git-credential', 'push', 'origin', sha + ':refs/heads/' + branch)
}

function sync() {
  const latest = gh('api', 'repos/rustdesk/rustdesk/releases/latest', '--jq', '.tag_name')
  if (!/^\d+\.\d+\.\d+$/.test(latest)) throw Error('Not stable')
  try {
    const current = baseline('HEAD')
    if (latest.localeCompare(current, 'en', { numeric: true }) <= 0) return
    const base = fetchBase(current), target = fetchBase(latest)
    const branch = 'candidate/upstream-' + latest
    const candidate = replay(base, 'HEAD', target)
    const remote = git('ls-remote', '--heads', 'origin', branch)
    if (!remote) push(candidate, branch)
    else {
      git('fetch', '--no-tags', 'origin', 'refs/heads/' + branch)
      if (git('rev-parse', 'FETCH_HEAD^{tree}') !== git('rev-parse', candidate + '^{tree}'))
        throw Error('Existing candidate differs')
      linear(target, 'FETCH_HEAD')
      scan(target, 'FETCH_HEAD')
    }
    if (gh('pr', 'list', '--head', branch, '--state', 'all', '--json', 'number', '--jq', 'length') === '0')
      gh('pr', 'create', '--draft', '--base', 'main', '--head', branch,
        '--title', 'Review RustDesk ' + latest, '--body', 'Review replayed changes and validate both builds before integration. Preserve linear history for the next sync.')
  } catch (error) {
    blocker(latest)
    throw error
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'verify') {
    const ref = process.argv[3], version = process.argv[4]
    if (baseline(ref) !== version) throw Error('Tag/source version mismatch')
    scan(fetchBase(version), ref)
  } else if (process.argv[2] === 'sync') sync()
  else throw Error('Unknown command')
}
