import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve as resolvePath } from 'node:path'
import { test } from 'node:test'
import { tempDir } from './temp-dir.cjs'

const RUN_SCRIPT = join(import.meta.dirname, 'run.mjs')

const FAKE_BIN = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const name = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
const line = [name, ...args].join(' ')
appendFileSync(process.env.FAKE_LOG, JSON.stringify([name, ...args]) + '\\n')
const replies = JSON.parse(readFileSync(process.env.FAKE_REPLIES, 'utf8'))
const key = Object.keys(replies).filter(prefix => line.startsWith(prefix)).sort((a, b) => b.length - a.length)[0]
const option = flag => args[args.indexOf(flag) + 1]
const { execFileSync } = require('node:child_process')
const { existsSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const registry = path.join(path.dirname(process.env.FAKE_LOG), 'orca-worktrees.json')
const registered = () => (existsSync(registry) ? JSON.parse(readFileSync(registry, 'utf8')) : [])
const git = (cwd, ...rest) => execFileSync('git', ['-C', cwd, ...rest], { encoding: 'utf8' }).trim()
const free = (taken, base) => { let name = base; for (let n = 2; taken(name); n++) name = base + '-' + n; return name }
const createWorktree = mode => {
  const repo = option('--repo').replace(/^path:/, '')
  if (isLinked(repo)) {
    return { reply: { ok: false, error: { code: 'repo_not_found', message: 'repo_not_found' } }, code: 1 }
  }
  const name = option('--name')
  const branch = free(b => Boolean(git(repo, 'for-each-ref', 'refs/heads/' + b)), name)
  const dir = free(d => existsSync(path.join(path.dirname(repo), d)), name)
  const where = path.join(path.dirname(repo), dir)
  git(repo, 'worktree', 'add', '-q', '-b', branch, where, option('--base-branch'))
  writeFileSync(registry, JSON.stringify([...registered(), { path: where, displayName: name, branch: 'refs/heads/' + branch }]))
  if (mode === 'held') git(repo, 'worktree', 'add', '-q', path.join(path.dirname(repo), 'racer'), option('--base-branch'))
  if (mode === 'lost') return { reply: { ok: false, error: { message: 'reply lost' } }, code: 1 }
  return { reply: { ok: true, result: { worktree: { path: where, branch: 'refs/heads/' + branch } } }, code: 0 }
}
const removeWorktree = () => {
  const where = option('--worktree').replace(/^path:/, '')
  const forced = process.argv.includes('--force') ? ['--force'] : []
  execFileSync('git', ['worktree', 'remove', ...forced, where], { cwd: path.dirname(git(where, 'rev-parse', '--path-format=absolute', '--git-common-dir')) })
  writeFileSync(registry, JSON.stringify(registered().filter(entry => entry.path !== where)))
  return { reply: { ok: true, result: {} }, code: 0 }
}
const removeThenMoveBranch = () => {
  const where = option('--worktree').replace(/^path:/, '')
  const common = git(where, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  const removed = removeWorktree()
  git(path.dirname(common), 'branch', '-f', 'feature', 'main')
  return removed
}
const removeThenLoseReply = () => {
  removeWorktree()
  return { reply: 'not json', code: 1 }
}
const isLinked = repo => git(repo, 'rev-parse', '--path-format=absolute', '--git-dir') !== git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir')
const listWorktrees = () => {
  if (isLinked(option('--repo').replace(/^path:/, ''))) return { reply: { ok: false, error: { code: 'repo_not_found', message: 'repo_not_found' } }, code: 1 }
  const current = where => {
    if (!existsSync(where)) return null
    const branch = git(where, 'rev-parse', '--abbrev-ref', 'HEAD')
    return branch === 'HEAD' ? null : 'refs/heads/' + branch
  }
  return { reply: { ok: true, result: { worktrees: registered().map(entry => ({ ...entry, branch: current(entry.path) })) } }, code: 0 }
}
const busyAfterFirstList = () => {
  const lists = readFileSync(process.env.FAKE_LOG, 'utf8').split('\\n').filter(entry => entry.includes('"agent","list"'))
  const agents = lists.length > Number(process.env.BUSY_AFTER) ? [{ paneKey: 'other', state: 'working', title: 'Kiko' }] : []
  return { reply: { ok: true, result: { agents } }, code: 0 }
}
const unmark = () => {
  writeFileSync(process.env.MARKER, JSON.stringify({ url: 'another pull request' }))
  return { reply: { ok: true, result: { agents: [] } }, code: 0 }
}
const simulate = mode => {
  if (mode === 'unmark') return unmark()
  if (mode === 'busy-later') return busyAfterFirstList()
  if (mode === 'list') return listWorktrees()
  if (mode === 'rm') return removeWorktree()
  if (mode === 'rm-then-lose-reply') return removeThenLoseReply()
  if (mode === 'rm-then-move-branch') return removeThenMoveBranch()
  return createWorktree(mode)
}
if (!key) { process.stderr.write('no fake reply for ' + line); process.exitCode = 2 } else {
  const { stdout = '', stderr = '', code = 0, orca: mode } = replies[key]
  const { reply, code: exit } = mode ? simulate(mode) : { reply: stdout, code }
  process.stdout.write(typeof reply === 'string' ? reply : JSON.stringify(reply))
  process.stderr.write(stderr)
  process.exitCode = exit
}
`

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t'
}
const MR = 'https://gitlab.com/acme/api/-/merge_requests/5'
const CLI_TIMEOUT_MS = 30_000

const setup = (t, { remote = 'git@gitlab.com:acme/api.git' } = {}) => {
  const root = realpathSync(tempDir('run-cli-'))
  t.after(() => rmSync(root, { recursive: true }))
  const tree = join(root, 'repo')
  const origin = join(root, 'origin.git')
  const bin = join(root, 'bin')
  const home = join(root, 'home')
  mkdirSync(bin)
  mkdirSync(join(home, '.claude', 'skills', 'acme-loop-review'), { recursive: true })
  writeFileSync(join(home, '.claude', 'skills', 'acme-loop-review', 'SKILL.md'), '---\nname: acme-loop-review\ndescription: x\n---\n')
  for (const name of ['orca', 'glab', 'gh', 'grok']) {
    writeFileSync(join(bin, name), FAKE_BIN)
    chmodSync(join(bin, name), 0o755)
  }
  const gitEnv = { ...process.env, ...GIT_ENV }
  delete gitEnv.ORCA_PANE_KEY
  delete gitEnv.CLAUDE_CODE_SESSION_ID
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: gitEnv })
  mkdirSync(tree)
  const git = (...args) => execFileSync('git', args, { cwd: tree, env: gitEnv, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', remote)
  git('config', `url.${origin}.insteadOf`, remote)
  git('commit', '-q', '--allow-empty', '-m', 'init')
  git('push', '-q', '-u', 'origin', 'main')
  const log = join(root, 'calls.log')
  writeFileSync(log, '')
  const stateFile = join(tree, '.git', 'autonomous', 'state.json')
  const repliesFile = join(root, 'replies.json')
  const run = (args, replies, env = {}, cwd = tree) => {
    writeFileSync(repliesFile, JSON.stringify(replies))
    const result = spawnSync(process.execPath, [RUN_SCRIPT, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: CLI_TIMEOUT_MS,
      env: {
        ...gitEnv,
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_LOG: log,
        FAKE_REPLIES: repliesFile,
        AUTONOMOUS_POLL_MS: '1',
        ...env
      }
    })
    return { ...result, json: result.status === 0 ? JSON.parse(result.stdout) : null }
  }
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const state = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null)
  const setState = ({ review, ...value }) => {
    mkdirSync(join(stateFile, '..'), { recursive: true })
    const running = review === undefined ? {} : { running: review ? { [review.url]: review } : {} }
    writeFileSync(stateFile, JSON.stringify({ stopped: null, reviews: {}, ...value, ...running }))
  }
  const reviewTree = join(root, 'review-5')
  const onPullRequest = ({ head = 'feature', issue = 3 } = {}) => {
    git('switch', '-q', '-c', head)
    git('commit', '-q', '--allow-empty', '-m', 'fix')
    git('push', '-q', '-u', 'origin', head)
    const saved = state() ?? {}
    setState({ ...saved, pullRequests: { ...saved.pullRequests, [MR]: { issue, head, reviewed: false } } })
    return reviewTree
  }
  return { tree, home, bin, git, run, calls, state, setState, onPullRequest, reviewTree }
}

const onlyReview = state => Object.values(state?.running ?? {})[0] ?? null

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const ok = result => ({ stdout: { ok: true, result } })
const doneSummary = ({ url, done, reviewed }) => ({ url, done, reviewed })
const STALE = { stdout: { ok: false, error: { code: 'terminal_handle_stale', message: 'terminal_handle_stale' } }, code: 1 }
const ALIVE = ok({ terminal: { connected: true } })
const launched = (delivery = 'handed-to-terminal') => ok({ outcome: { kind: 'terminal', handle: 'term_1', paneKey: 'tab:leaf' }, prompt: { outcome: delivery } })
const READY_TO_LAUNCH = {
  'orca agent installed': ok({ agents: [{ id: 'claude' }, { id: 'grok' }] }),
  'orca agent list': ok({ agents: [] }),
  'orca agent launch': launched(),
  'orca worktree create': { orca: 'create' },
  'orca worktree list': { orca: 'list' },
  'orca worktree rm': { orca: 'rm' },
  'orca worktree set': ok({}),
  'grok --trust': { stdout: '' }
}
const RUNNING = { url: MR, agent: 'claude', prompt: `/acme-loop-review ${MR}`, paneKey: 'tab:leaf', terminal: 'term_1', pending: false }
const SETTLED_MS = 61_000
const JUST_BEGAN_MS = 5_000
const reviewer = (state, lastAssistantMessage = null, ageMs = SETTLED_MS) => ok({ agents: [{ paneKey: 'tab:leaf', state, lastAssistantMessage, updatedAt: Date.now() - ageMs }] })

const gitlabIssue = (iid, labels, createdAt = '2026-11-01T00:00:00Z') => ({
  iid, title: `issue ${iid}`, web_url: `https://gitlab.com/acme/api/-/issues/${iid}`, created_at: createdAt, labels, assignees: []
})

const GITLAB_NEXT = {
  'glab api --paginate projects/acme%2Fapi/issues': { stdout: JSON.stringify([gitlabIssue(1, ['priority::low']), gitlabIssue(2, ['priority::high'])]) + JSON.stringify([gitlabIssue(3, ['priority::critical']), gitlabIssue(4, [])]) },
  'glab api --paginate projects/acme%2Fapi/merge_requests': { stdout: '[{"iid":9}][{"iid":10}]' },
  'glab api projects/acme%2Fapi': { stdout: { id: 42 } },
  'glab api projects/acme%2Fapi/merge_requests/9/closes_issues': { stdout: [{ iid: 3, project_id: 42 }] },
  'glab api projects/acme%2Fapi/merge_requests/10/closes_issues': { stdout: [{ iid: 4, project_id: 99 }] },
  'glab api user': { stdout: { username: 'kiko' } }
}

test('next asks GitLab for open issues and merge requests only, on every page', t => {
  const { run, calls } = setup(t)
  const { status, json, stderr } = run(['next'], GITLAB_NEXT)
  assert.equal(status, 0, stderr)
  assert.equal(json.repo, 'gitlab.com/acme/api')
  assert.equal(json.next.number, 2)
  assert.equal(json.candidates, 3)
  assert.deepEqual(json.upcoming.map(({ number }) => number), [2, 4, 1])
  assert.deepEqual(Object.keys(json.upcoming[0]).sort(), ['bug', 'number', 'priority', 'title'])
  assert.deepEqual(json.skipped.map(({ number, reason }) => [number, reason]), [[3, 'an open pull request already closes it']])
  const lists = calls().filter(call => call[2] === '--paginate').map(call => call[3])
  assert.deepEqual(lists.sort(), ['projects/acme%2Fapi/issues?state=opened&per_page=100', 'projects/acme%2Fapi/merge_requests?state=opened&per_page=100'])
})

test('next on GitHub asks for open issues and pull requests and uses their closing references', t => {
  const { run, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const { status, json, stderr } = run(['next'], {
    'gh issue list': { stdout: [1, 2].map(number => ({ number, title: `i${number}`, url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] })) },
    'gh pr list': { stdout: [{ number: 7, closingIssuesReferences: [{ number: 1, repository: { name: 'api', owner: { login: 'acme' } } }] }] },
    'gh api user': { stdout: 'kiko' }
  })
  assert.equal(status, 0, stderr)
  assert.equal(json.next.number, 2)
  assert.equal(json.truncated, undefined)
  for (const command of ['issue', 'pr']) {
    const call = calls().find(args => args[0] === 'gh' && args[1] === command)
    assert.equal(call[call.indexOf('--state') + 1], 'open', command)
  }
})

test('next says when GitHub may have cut either list short', t => {
  const { run } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const items = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const user = { 'gh api user': { stdout: 'kiko' } }
  assert.equal(run(['next'], { ...user, 'gh issue list': { stdout: items }, 'gh pr list': { stdout: [] } }).json.truncated, true)
  assert.equal(run(['next'], { ...user, 'gh issue list': { stdout: [] }, 'gh pr list': { stdout: items } }).json.truncated, true)
})

test('next refuses while a review runs in this checkout, while a stopped one waits, and on a dirty tree', t => {
  const { run, setState, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.match(run(['next'], GITLAB_NEXT).stderr, /review of .*merge_requests\/5 is still running/)
  setState({ review: { ...RUNNING, tree: realpathSync(tree), startedAt: Date.now() } })
  assert.match(run(['next'], GITLAB_NEXT).stderr, /still running in this checkout/)
  setState({ stopped: { url: MR, forced: true } })
  assert.match(run(['next'], GITLAB_NEXT).stderr, /stopped and was not acted on yet/)
  setState({})
  writeFileSync(join(tree, 'leftover.js'), 'x')
  assert.match(run(['next'], GITLAB_NEXT).stderr, /has uncommitted changes/)
})

const pushBranch = (git, name, from, commits) => {
  git('switch', '-q', '-c', name, from)
  for (const message of commits) git('commit', '-q', '--allow-empty', '-m', message)
  git('push', '-q', '-u', 'origin', name)
  return git('rev-parse', 'HEAD')
}

const checkPrReplies = ({ sha, base = 'main', closes = [3], others = [] }) => ({
  'glab api projects/acme%2Fapi': { stdout: { id: 42, default_branch: 'main' } },
  'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { iid: 5, source_branch: 'fix', sha, target_branch: base, source_project_id: 42 } },
  'glab api projects/acme%2Fapi/merge_requests/5/closes_issues': { stdout: closes.map(iid => ({ iid, project_id: 42 })) },
  'glab api --paginate projects/acme%2Fapi/merge_requests': { stdout: [{ iid: 5, source_branch: 'fix', source_project_id: 42 }, ...others] }
})

test('check-pr passes a pull request that closes the issue, targets the default branch and stands alone', t => {
  const { run, git } = setup(t)
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const result = run(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'other', source_project_id: 42 }] }))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.json, { url: MR, closes: [3], base: 'main' })
})

test('check-pr refuses a pull request that does not close the issue or targets another branch', t => {
  const { run, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  assert.match(run(['check-pr', MR, '4'], checkPrReplies({ sha })).stderr, /does not close #4 \(it closes: #3\); start its description with "Closes #4"/)
  assert.match(run(['check-pr', MR, '3'], checkPrReplies({ sha, base: 'develop' })).stderr, /targets develop, not the default branch main/)
})

test('check-pr refuses a branch stacked on another open pull request', t => {
  const { run, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  const result = run(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /shares commits with the open pull request branch earlier: rebuild its branch from origin\/main/)
})

test('check-pr still sees the stack after the other pull request moved on', t => {
  const { run, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  git('switch', '-q', 'earlier')
  git('commit', '-q', '--allow-empty', '-m', 'review fix on earlier')
  git('push', '-q', 'origin', 'earlier')
  const result = run(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.match(result.stderr, /shares commits with the open pull request branch earlier/)
})

test('check-pr ignores an open pull request with no commits of its own and branches of forks', t => {
  const { run, git } = setup(t)
  pushBranch(git, 'empty', 'main', [])
  pushBranch(git, 'forked', 'main', ['fork work'])
  const sha = pushBranch(git, 'fix', 'forked', ['fix'])
  const others = [
    { iid: 6, source_branch: 'empty', source_project_id: 42 },
    { iid: 7, source_branch: 'forked', source_project_id: 77 }
  ]
  const result = run(['check-pr', MR, '3'], checkPrReplies({ sha, others }))
  assert.equal(result.status, 0, result.stderr)
})

test('review moves the pull request branch into its own Orca workspace and launches the reviewer there', t => {
  const { run, calls, tree, git, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const { status, json, stderr } = run(['review', `${MR}/`, '--agent', 'grok'], READY_TO_LAUNCH)
  assert.equal(status, 0, stderr)
  assert.equal(json.prompt, `/acme-loop-review ${MR}/`)
  assert.equal(json.review, 1)
  assert.equal(json.tree, reviewTree)
  const create = calls().find(call => call[1] === 'worktree' && call[2] === 'create')
  assert.deepEqual(create.slice(3), ['--repo', `path:${tree}`, '--name', 'review-5', '--base-branch', 'feature', '--parent-worktree', `path:${tree}`, '--json'])
  assert.ok(!calls().some(call => call[1] === 'worktree' && call[2] === 'set'), 'a new workspace gets its parent when Orca makes it')
  assert.equal(git('for-each-ref', 'refs/heads/review-5'), '', 'the branch Orca made for the workspace is deleted once it is on the pull request branch')
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'the run checkout lets go of the branch')
  assert.equal(execFileSync('git', ['-C', reviewTree, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(), 'feature')
  const lists = calls().filter(call => call[1] === 'agent' && call[2] === 'list').map(call => call[4])
  assert.deepEqual(lists, [`path:${tree}`, `path:${reviewTree}`], 'the checkout holding the branch is checked for agents, then the new workspace for the panes already there')
  const launch = calls().find(call => call[2] === 'launch')
  assert.deepEqual(launch.slice(3, 7), ['--agent', 'grok', '--worktree', `path:${reviewTree}`])
  const trust = calls().findIndex(call => call[0] === 'grok')
  assert.deepEqual(calls()[trust], ['grok', '--trust', '--cwd', reviewTree, 'models'])
  assert.ok(calls().findIndex(call => call[2] === 'create') < trust && trust < calls().findIndex(call => call[2] === 'launch'))
  const review = onlyReview(state())
  assert.deepEqual([review.url, review.tree, review.paneKey, review.terminal, review.pending, review.delivery], [MR, reviewTree, 'tab:leaf', 'term_1', false, 'handed-to-terminal'])
  assert.deepEqual(state().reviews, { [MR]: 1 })
})

test('a second review reuses the pull request workspace instead of creating another', t => {
  const { run, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  assert.equal(run(['review', MR], READY_TO_LAUNCH).status, 0)
  setState({ ...state(), review: null })
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(state().reviews[MR], 2)
})

test('a new workspace that cannot take the pull request branch is removed, and the review stops', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'held' } })
  assert.equal(result.status, 1)
  assert.match(result.stderr, new RegExp(`the new review workspace ${literal(reviewTree)} could not switch to feature, so it was removed`))
  const removal = calls().find(call => call[2] === 'rm')
  assert.deepEqual(removal.slice(3), ['--worktree', `path:${reviewTree}`, '--force', '--json'], 'removing never deletes a branch through Orca')
  assert.equal(existsSync(reviewTree), false)
  assert.equal(git('for-each-ref', 'refs/heads/review-5'), '')
  assert.notEqual(git('for-each-ref', 'refs/heads/feature'), '')
  assert.ok(!calls().some(call => call[2] === 'launch'))
  assert.equal(onlyReview(state()), null)
})

test('a branch left out of every checkout is put in a new workspace once it matches the pull request', t => {
  const { run, git, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  git('switch', '-q', '--detach')
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
})

test('a pull request branch missing locally is restored from the forge before its workspace is made', t => {
  const { run, git, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  git('switch', '-q', '--detach', 'main')
  git('branch', '-q', '-D', 'feature')
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(execFileSync('git', ['-C', reviewTree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), git('rev-parse', 'origin/feature'))
  assert.notEqual(git('rev-parse', 'origin/feature'), git('rev-parse', 'HEAD'), 'the branch starts from the forge, not from the run checkout')
  assert.equal(upstreamOf(reviewTree), 'origin/feature')
  assert.equal(onlyReview(state()).tree, reviewTree)
})

test('review refuses a pull request check-pr never recorded', t => {
  const { run, calls } = setup(t)
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /is not recorded by this run: run check-pr on it first/)
  assert.ok(!calls().some(call => call[2] === 'create' || call[2] === 'launch'))
})

test('a person working in the pull request workspace makes review wait', t => {
  const { run, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  assert.equal(run(['review', MR], READY_TO_LAUNCH).status, 0)
  setState({ ...state(), review: null })
  const talking = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'earlier:reviewer', state: 'working', title: 'Grok' }] }) }
  const result = run(['review', MR], talking)
  assert.equal(result.status, 1)
  assert.match(result.stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(Grok\\): it may be a person working on this pull request`))
  assert.equal(calls().filter(call => call[2] === 'launch').length, 1)
})

test('a grok reviewer that cannot trust the checkout is never launched, and nothing is recorded', t => {
  const { run, calls, state, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR, '--agent', 'grok'], { ...READY_TO_LAUNCH, 'grok --trust': { stdout: '', code: 1 } })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /grok cannot trust .+ folder-trust question/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
  assert.equal(onlyReview(state()), null)
})

test('a grok reviewer missing from the PATH is named as missing, not as untrusted', t => {
  const { run, bin, onPullRequest } = setup(t)
  onPullRequest()
  rmSync(join(bin, 'grok'))
  const nodeOnly = join(dirname(bin), 'node-only')
  mkdirSync(nodeOnly)
  symlinkSync(process.execPath, join(nodeOnly, 'node'))
  const PATH = process.env.PATH.split(':').filter(dir => !existsSync(join(dir, 'grok'))).join(':')
  const result = run(['review', MR, '--agent', 'grok'], READY_TO_LAUNCH, { PATH: `${bin}:${nodeOnly}:${PATH}` })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /grok is not on this script's PATH, though Orca lists it/)
})

test('a claude reviewer is launched without a folder-trust step', t => {
  const { run, calls, onPullRequest } = setup(t)
  onPullRequest()
  assert.equal(run(['review', MR, '--agent', 'claude'], READY_TO_LAUNCH).status, 0)
  assert.ok(!calls().some(call => call[0] === 'grok'))
})

test('a launch whose reply is lost stays on record, and only a retry by operation id resumes it', t => {
  const { run, state, calls, onPullRequest } = setup(t)
  onPullRequest()
  const lost = run(['review', MR], {
    ...READY_TO_LAUNCH,
    'orca agent launch': { stdout: { ok: false, error: { message: 'reply lost', data: { operationId: 'op-7' } } }, code: 1 }
  })
  assert.match(lost.stderr, /retry with --retry-launch op-7, never as a fresh launch/)
  assert.deepEqual([onlyReview(state()).pending, onlyReview(state()).operationId], [true, 'op-7'])
  assert.match(run(['next'], GITLAB_NEXT).stderr, /launch of the review of .+ is not confirmed/)
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /still running/)
  assert.equal(run(['review-state'], {}).json.state, 'launching')
  const waited = run(['review-wait'], {}).json
  assert.deepEqual([waited.state, waited.next], ['launching', 'run review --retry-launch op-7 with the same url'])
  assert.match(run(['review-stop'], {}).stderr, /may have started a reviewer: run review --retry-launch op-7/)
  const startedAt = onlyReview(state()).startedAt
  const busy = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'x', state: 'working' }] }) }
  const retried = run(['review', MR, '--retry-launch', 'op-7'], busy)
  assert.equal(retried.status, 0, retried.stderr)
  assert.deepEqual(calls().at(-1).slice(-3), ['--retry-launch', 'op-7', '--json'])
  assert.deepEqual(state().reviews, { [MR]: 1 })
  assert.equal(onlyReview(state()).startedAt, startedAt)
})

test('a retry only resumes the pending launch of the same pull request', t => {
  const { run, setState } = setup(t)
  setState({ review: { url: MR, agent: 'claude', prompt: 'p', startedAt: Date.now(), pending: true, operationId: 'op-7' } })
  assert.match(run(['review', `${MR.slice(0, -1)}6`, '--retry-launch', 'op-7'], READY_TO_LAUNCH).stderr, /merge_requests\/6 has no lost launch to retry/)
  assert.match(run(['review', MR, '--retry-launch', 'op-1'], READY_TO_LAUNCH).stderr, /the lost launch of .* is op-7, not op-1: retry with --retry-launch op-7/)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.match(run(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH).stderr, /still running/)
})

test('review-stop can abandon a launch Orca no longer knows', t => {
  const { run, setState, state } = setup(t)
  setState({ review: { url: MR, agent: 'claude', prompt: 'p', startedAt: Date.now(), pending: true, operationId: 'op-7' } })
  const busy = ok({ agents: [{ paneKey: 'tab:leaf', state: 'working', title: 'loop-review' }] })
  assert.match(run(['review-stop', '--abandon-launch'], { 'orca agent list': busy }).stderr, /an agent is working in .* \(loop-review\) and may be the reviewer this launch started/)
  assert.equal(onlyReview(state()).pending, true)
  const { json } = run(['review-stop', '--abandon-launch'], { 'orca agent list': ok({ agents: [] }) })
  assert.deepEqual([json.forced, json.reviewer], [true, 'launching'])
  assert.equal(onlyReview(state()), null)
})

const ORPHAN = { url: MR, agent: 'claude', prompt: 'p', pending: true }

test('a launch without a pane stays on record and is never relaunched while a reviewer may be starting', t => {
  const { run, state, setState, calls, onPullRequest } = setup(t)
  onPullRequest()
  const noPane = run(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': ok({ outcome: { kind: 'terminal' }, prompt: { outcome: 'handed-to-terminal' } }) })
  assert.match(noPane.stderr, /did not return the reviewer pane and terminal/)
  assert.equal(onlyReview(state()).pending, true)
  const nobody = { 'orca agent list': ok({ agents: [] }) }
  const waiting = run(['review-wait', '--max-seconds', '0'], nobody).json
  assert.deepEqual([waiting.state, waiting.final], ['launching', false])
  const lookedIn = calls().filter(call => call[2] === 'list' && call[3] === '--worktree').at(-1)
  assert.equal(lookedIn[4], `path:${onlyReview(state()).tree}`, 'an orphan is looked for in the pull request workspace')
  assert.match(run(['review-stop'], nobody).stderr, /may still be starting: run review-wait/)
  setState({ review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
  const failed = run(['review-wait'], nobody).json
  assert.deepEqual([failed.state, failed.final], ['launch-failed', true])
  const stopped = run(['review-stop'], nobody).json
  assert.deepEqual([stopped.forced, stopped.reviewer], [true, 'launch-failed'])
})

test('a launch without a pane, recorded before reviews had their own workspace, adopts the one reviewer that turns up in the checkout', t => {
  const { run, state, setState, tree } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const replies = {
    [`orca agent list --worktree path:${tree}`]: ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca agent list --json': reviewer('working'),
    'orca terminal list': ok({ terminals: [{ handle: 'term_other', tabId: 'tab', leafId: 'other' }, { handle: 'term_9', tabId: 'tab', leafId: 'leaf' }] }),
    'orca terminal show': ALIVE
  }
  const adopted = run(['review-wait', '--max-seconds', '0'], replies).json
  assert.deepEqual([adopted.state, adopted.terminal], ['working', 'term_9'])
  assert.deepEqual([onlyReview(state()).pending, onlyReview(state()).paneKey, onlyReview(state()).terminal, onlyReview(state()).adopted], [false, 'tab:leaf', 'term_9', true])
})

test('a launch without a pane stops the run when several agents turn up', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const two = ok({ agents: [{ paneKey: 'a', state: 'working' }, { paneKey: 'b', state: 'working' }] })
  const result = run(['review-wait'], { 'orca agent list': two }).json
  assert.deepEqual([result.state, result.final], ['ambiguous', true])
  assert.match(result.next, /stop the run/)
})

test('a prompt Orca did not deliver closes the tab and does not count as a review', t => {
  const { run, state, calls, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('not-delivered'), 'orca terminal close': ok({}) })
  assert.match(result.stderr, /prompt was not delivered \(not-delivered\); its tab was closed/)
  assert.deepEqual(calls().at(-1), ['orca', 'terminal', 'close', '--terminal', 'term_1', '--tab', '--json'])
  assert.deepEqual([onlyReview(state()), state().reviews[MR]], [null, 0])
})

test('an unconfirmed prompt is recorded and watched like any other', t => {
  const { run, state, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('unconfirmed') })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(onlyReview(state()).delivery, 'unconfirmed')
})

test('review refuses while another agent is busy where the branch is checked out, before moving it, but not because of itself', t => {
  const { run, git, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const busy = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'me', state: 'working' }, { paneKey: 'x', state: 'working', title: 'Fixing #9' }] }) }
  assert.match(run(['review', MR], busy, { ORCA_PANE_KEY: 'me' }).stderr, /an agent is working in .*repo \(Fixing #9\)/)
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature')
  assert.equal(calls().some(call => call[2] === 'create'), false)
  const self = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'me', state: 'working' }] }) }
  assert.equal(run(['review', MR], self, { ORCA_PANE_KEY: 'me' }).status, 0)
  setState({ ...state(), review: null })
  assert.match(run(['review', MR], busy, { ORCA_PANE_KEY: 'me' }).stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(Fixing #9\\)`))
})

test('review allows a third review of a pull request and refuses a fourth, however its URL is written', t => {
  const { run, setState, state, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), reviews: { [MR]: 2 } })
  assert.equal(run(['review', `${MR}?tab=changes`], READY_TO_LAUNCH).json.review, 3)
  setState({ ...state(), review: null, reviews: { [MR]: 3 } })
  assert.match(run(['review', `${MR}/`], READY_TO_LAUNCH).stderr, /already reviewed 3 times without being ready: escalate it/)
})

test('review refuses a dirty tree, a git operation in progress and an unknown agent before moving the branch', t => {
  const { run, calls, tree, git, onPullRequest } = setup(t)
  onPullRequest()
  assert.match(run(['review', MR, '--agent', 'cursor'], READY_TO_LAUNCH).stderr, /orca has no agent "cursor"; installed: claude, grok/)
  for (const marker of ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-apply', 'rebase-merge']) {
    writeFileSync(join(tree, '.git', marker), '')
    assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`git operation in progress \\(${literal(marker)}\\)`), marker)
    rmSync(join(tree, '.git', marker))
  }
  writeFileSync(join(tree, 'dirty.txt'), 'x')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /has uncommitted changes/)
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature', 'a refused review leaves the branch where it was')
  assert.equal(calls().some(call => call[2] === 'create' || call[2] === 'launch'), false)
})

test('review-wait returns as soon as the reviewer reports', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json } = run(['review-wait'], { 'orca agent list': reviewer('done', '**Status:** DONE\n**Autopilot:** merge-ready'), 'orca terminal show': ALIVE })
  assert.deepEqual([json.state, json.status, json.autopilot, json.final], ['done', 'DONE', 'merge-ready', true])
})

test('review-wait hands control back at its deadline while the reviewer still works', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json } = run(['review-wait', '--max-seconds', '0'], { 'orca agent list': reviewer('working'), 'orca terminal show': ALIVE })
  assert.deepEqual([json.state, json.final], ['working', false])
})

const ORCA_DOWN = { 'orca agent list': { stdout: 'Orca is restarting', code: 1 } }

test('review-wait rides out a short Orca outage across calls, and remembers when it began', t => {
  const { run, setState, state } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const blip = run(['review-wait', '--max-seconds', '0'], ORCA_DOWN).json
  assert.deepEqual([blip.state, blip.final], ['unreachable', false])
  assert.match(blip.error, /did not reply with JSON: Orca is restarting/)
  const since = onlyReview(state()).failingSince
  assert.ok(since > 0)
  run(['review-wait', '--max-seconds', '0'], ORCA_DOWN)
  assert.equal(onlyReview(state()).failingSince, since)
})

test('review-wait gives up once Orca has failed for five minutes, or past the time limit', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now(), failingSince: Date.now() - 5 * 60 * 1000, failedAt: Date.now() - 60 * 1000 } })
  assert.deepEqual(run(['review-wait'], ORCA_DOWN).json.final, true)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 8 * 60 * 60 * 1000 - 1000 } })
  assert.deepEqual(run(['review-wait'], ORCA_DOWN).json.final, true)
})

test('review-wait clears the outage once Orca answers again', t => {
  const { run, setState, state } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now(), failingSince: Date.now() - 60 * 1000 } })
  const back = run(['review-wait', '--max-seconds', '0'], { 'orca agent list': reviewer('working'), 'orca terminal show': ALIVE }).json
  assert.equal(back.state, 'working')
  assert.equal(onlyReview(state()).failingSince, undefined)
})

test('review-wait and review-state say when no review is on record', t => {
  const { run } = setup(t)
  assert.deepEqual(run(['review-wait'], {}).json, { state: 'none', final: true })
})

test('review-state reads the recorded reviewer and says when it is gone', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.equal(run(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': STALE }).json.state, 'gone')
  assert.equal(run(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': ok({ terminal: { connected: false } }) }).json.state, 'gone')
  const starting = run(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': ALIVE }).json
  assert.deepEqual([starting.state, starting.final], ['starting', false])
})

test('review-stop reads the pane before closing it and keeps the verdict until review-done', t => {
  const { run, setState, state, calls, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() }, reviews: { [MR]: 1 } })
  const replies = {
    'orca agent list': reviewer('waiting', 'Allow git push?'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: ['Allow git push? (y/n)'] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [{ handle: 'term_after_restart', tabId: 'tab', leafId: 'leaf' }] })
  }
  const { json } = run(['review-stop'], replies)
  assert.deepEqual([json.forced, json.reviewer, json.tail], [true, 'waiting', ['Allow git push? (y/n)']])
  const orcaCalls = calls().filter(call => call[0] === 'orca').map(call => call[2])
  assert.ok(orcaCalls.indexOf('read') < orcaCalls.indexOf('close'), orcaCalls.join(' '))
  const close = calls().find(call => call[0] === 'orca' && call[2] === 'close')
  assert.equal(close[close.indexOf('--terminal') + 1], 'term_after_restart')
  assert.equal(onlyReview(state()), null)
  assert.equal(state().stopped.url, MR)
  assert.equal(run(['review-state'], {}).json.state, 'stopped')
  writeFileSync(join(tree, 'leftover.js'), 'x')
  assert.match(run(['review-done'], {}).stderr, /has uncommitted changes/)
  rmSync(join(tree, 'leftover.js'))
  assert.deepEqual(doneSummary(run(['review-done'], {}).json), { url: MR, done: true, reviewed: false })
  assert.deepEqual([onlyReview(state()), state().stopped, state().reviews], [null, null, { [MR]: 1 }])
})

test('review-stop counts a finished review as not forced, and a vanished reviewer as forced', t => {
  const { run, setState, calls } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const done = run(['review-stop'], {
    'orca agent list': reviewer('done', '**Status:** DONE\n**Autopilot:** merge-ready'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.deepEqual([done.json.forced, done.json.status, done.json.autopilot], [false, 'DONE', 'merge-ready'])
  assert.equal(calls().some(call => call[2] === 'close'), false, 'a finished reviewer keeps its tab, so it can be asked about the review')
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const gone = run(['review-stop'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': STALE })
  assert.deepEqual([gone.json.forced, gone.json.reviewer], [true, 'gone'])
})

test('a stuck reviewer is stopped by closing its tab', t => {
  const { run, setState, calls } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 8 * 60 * 60 * 1000 - 1000 } })
  const stopped = run(['review-stop'], {
    'orca agent list': reviewer('working'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: ['still going'] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.equal(stopped.json.forced, true)
  assert.deepEqual(calls().find(call => call[2] === 'close').slice(3), ['--terminal', 'term_1', '--tab', '--json'])
})

const STOP_DONE = {
  'orca agent list': reviewer('done', '**Status:** DONE\n**Autopilot:** merge-ready'),
  'orca terminal show': ALIVE,
  'orca terminal read': ok({ terminal: { tail: [] } }),
  'orca terminal list': ok({ terminals: [] })
}

const NOBODY = { 'orca agent list': ok({ agents: [] }) }

const upstreamOf = tree => execFileSync('git', ['-C', tree, 'rev-parse', '--abbrev-ref', '@{upstream}'], { encoding: 'utf8' }).trim()

const reviewedPullRequest = t => {
  const harness = setup(t)
  const reviewTree = harness.onPullRequest()
  assert.equal(harness.run(['review', MR], READY_TO_LAUNCH).status, 0)
  return { ...harness, reviewTree }
}

test('after a review, leftovers are saved from and checked in the pull request workspace, not the run checkout', t => {
  const { run, state, tree, reviewTree } = reviewedPullRequest(t)
  const stopped = run(['review-stop'], STOP_DONE)
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.equal(state().stopped.tree, reviewTree)
  writeFileSync(join(reviewTree, 'half-done.js'), 'mutation')
  writeFileSync(join(tree, 'next-issue.js'), 'the run is already on its next issue')
  assert.match(run(['review-done'], NOBODY).stderr, new RegExp(`${literal(reviewTree)} has uncommitted changes`))
  const saved = run(['save-leftovers'], NOBODY).json
  assert.equal(saved.saved, true)
  assert.equal(existsSync(join(reviewTree, 'half-done.js')), false)
  assert.equal(readFileSync(join(tree, 'next-issue.js'), 'utf8'), 'the run is already on its next issue')
  assert.equal(execFileSync('git', ['-C', tree, 'show', `${saved.ref}:half-done.js`], { encoding: 'utf8' }), 'mutation')
  assert.equal(run(['review-done'], NOBODY).status, 0)
})

test('a pull request workspace deleted by hand is never confused with the run checkout', t => {
  const { run, state, tree, reviewTree } = reviewedPullRequest(t)
  assert.equal(run(['review-stop'], STOP_DONE).status, 0)
  rmSync(reviewTree, { recursive: true, force: true })
  writeFileSync(join(tree, 'next-issue.js'), 'the run is already on its next issue')
  assert.deepEqual(run(['save-leftovers'], {}).json, { saved: false, reason: `${reviewTree} no longer exists` })
  assert.equal(readFileSync(join(tree, 'next-issue.js'), 'utf8'), 'the run is already on its next issue')
  assert.equal(run(['review-done'], {}).status, 0)
  rmSync(join(tree, 'next-issue.js'))
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.ok(existsSync(reviewTree), 'a pruned workspace is made again')
})

test('run.mjs refuses to run from a pull request workspace, which keeps no run state', t => {
  const { run, tree, reviewTree } = reviewedPullRequest(t)
  for (const command of ['review-state', 'next', 'review']) {
    const result = run([command, MR], READY_TO_LAUNCH, {}, reviewTree)
    assert.equal(result.status, 1, command)
    assert.match(result.stderr, new RegExp(`this is the review workspace of ${literal(MR)}: fix, commit and push here, but run run.mjs from the run's checkout, ${literal(tree)}`), command)
  }
})

test('a reused pull request workspace must be clean and pushed before it is reviewed again', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  writeFileSync(join(reviewTree, 'draft.js'), 'x')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`${literal(reviewTree)} has uncommitted changes`))
  rmSync(join(reviewTree, 'draft.js'))
  execFileSync('git', ['-C', reviewTree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only'])
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /has 1 unpushed commit\(s\): push them first/)
  assert.equal(calls().filter(call => call[2] === 'launch').length, 1)
})

const LOST_LAUNCH = { ...READY_TO_LAUNCH, 'orca agent launch': { stdout: { ok: false, error: { message: 'reply lost', data: { operationId: 'op-7' } } }, code: 1 } }

const NO_PANE = { ...READY_TO_LAUNCH, 'orca agent launch': ok({ outcome: { kind: 'terminal' }, prompt: { outcome: 'handed-to-terminal' } }) }

const lostLaunch = (t, { agents = [], launch = LOST_LAUNCH, error = /retry with --retry-launch op-7/ } = {}) => {
  const harness = setup(t)
  const reviewTree = harness.onPullRequest()
  const replies = { ...launch, [`orca agent list --worktree path:${reviewTree}`]: ok({ agents }) }
  assert.match(harness.run(['review', MR], replies).stderr, error)
  return { ...harness, reviewTree }
}

test('a branch checked out in a worktree this run did not make is never reviewed there', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const own = join(dirname(reviewTree), 'person')
  git('switch', '-q', '--detach')
  git('worktree', 'add', '-q', own, 'feature')
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.match(result.stderr, new RegExp(`feature is checked out in ${literal(own)}, which is not this pull request's review workspace`))
  assert.ok(!calls().some(call => call[2] === 'create' || call[2] === 'launch'))
  assert.equal(existsSync(join(git('rev-parse', '--git-common-dir'), 'worktrees', 'person', 'autonomous')), false, 'no marker is left in a checkout the run does not own')
  assert.equal(run(['review-state'], {}, {}, own).status, 0)
  assert.equal(onlyReview(state()), null)
})

test('a review workspace moved off the pull request branch is named, never made a second time', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  execFileSync('git', ['-C', reviewTree, 'switch', '-q', '-c', 'try-x'])
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the review workspace ${literal(reviewTree)} is on try-x, not feature: switch it back`))
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a review workspace the state lost track of is found again by its marker', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  const { workspace, ...record } = state().pullRequests[MR]
  assert.equal(workspace, reviewTree)
  setState({ ...state(), review: null, pullRequests: { [MR]: record } })
  assert.equal(run(['review', MR], READY_TO_LAUNCH).status, 0)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.equal(onlyReview(state()).tree, reviewTree)
})

test('a git operation in progress in the run checkout stops review before anything moves, even on a detached HEAD', t => {
  const { run, git, tree, calls, onPullRequest } = setup(t)
  onPullRequest()
  git('switch', '-q', '--detach')
  mkdirSync(join(tree, '.git', 'rebase-merge'))
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /git operation in progress \(rebase-merge\)/)
  assert.ok(!calls().some(call => call[2] === 'create'))
})

test('save-leftovers waits while someone works in the pull request workspace', t => {
  const { run, state, reviewTree } = reviewedPullRequest(t)
  assert.equal(run(['review-stop'], STOP_DONE).status, 0)
  writeFileSync(join(reviewTree, 'yours.js'), 'a person is writing this')
  const busy = { 'orca agent list': ok({ agents: [{ paneKey: 'p', state: 'working', title: 'Kiko' }] }) }
  assert.match(run(['save-leftovers'], busy).stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(Kiko\\): it may be a person working on this pull request, so wait for it before saving leftovers`))
  assert.equal(readFileSync(join(reviewTree, 'yours.js'), 'utf8'), 'a person is writing this')
  assert.ok(state().stopped)
})

test('a damaged workspace marker still refuses, in one line', t => {
  const { run, reviewTree } = reviewedPullRequest(t)
  const marker = execFileSync('git', ['-C', reviewTree, 'rev-parse', '--git-path', 'autonomous/review-workspace.json'], { encoding: 'utf8' }).trim()
  writeFileSync(resolvePath(reviewTree, marker), '{not json')
  const result = run(['review-state'], {}, {}, reviewTree)
  assert.equal(result.stderr, "autonomous: this is the review workspace of a pull request: fix, commit and push here, but run run.mjs from the run's checkout, the checkout the run started in\n")
})

test('a review workspace tracks the pull request branch on the forge, so pull and push work there', t => {
  const { reviewTree } = reviewedPullRequest(t)
  assert.equal(upstreamOf(reviewTree), 'origin/feature')
})

test('a workspace Orca made though its reply was lost is taken up by the next review, never made twice', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const lost = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'lost' } })
  assert.match(lost.stderr, /reply lost/)
  assert.ok(existsSync(reviewTree))
  assert.equal(state().pullRequests[MR].creating, 'review-5')
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.deepEqual([onlyReview(state()).tree, state().pullRequests[MR].workspace, state().pullRequests[MR].creating], [reviewTree, reviewTree, undefined])
  assert.equal(upstreamOf(reviewTree), 'origin/feature')
  assert.equal(git('for-each-ref', 'refs/heads/review-5'), '', 'Orca\'s own branch is deleted once the workspace is on the pull request branch')
})

test('check-pr between a lost create and the next review keeps what the run knows about the workspace', t => {
  const { run, git, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest({ head: 'fix' })
  assert.match(run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'lost' } }).stderr, /reply lost/)
  assert.equal(run(['check-pr', MR, '3'], checkPrReplies({ sha: git('rev-parse', 'fix') })).status, 0)
  assert.equal(state().pullRequests[MR].creating, 'review-5')
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.equal(onlyReview(state()).tree, reviewTree)
  setState({ ...state(), review: null })
  assert.equal(run(['check-pr', MR, '3'], checkPrReplies({ sha: git('rev-parse', 'fix') })).status, 0)
  assert.equal(state().pullRequests[MR].workspace, reviewTree)
})

test('an unfinished create never takes over a checkout someone else holds the branch in', t => {
  const { run, git, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const own = join(dirname(reviewTree), 'person')
  git('switch', '-q', '--detach')
  git('worktree', 'add', '-q', own, 'feature')
  setState({ ...state(), pullRequests: { [MR]: { ...state().pullRequests[MR], creating: 'review-5' } } })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`feature is checked out in ${literal(own)}, which is not this pull request's review workspace`))
  assert.ok(!calls().some(call => call[2] === 'create' || call[2] === 'launch'))
})

test('a workspace taken up after a lost create is still checked before its review', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null, pullRequests: { [MR]: { ...state().pullRequests[MR], workspace: undefined } } })
  execFileSync('git', ['-C', reviewTree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local only'])
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /feature in .+review-5 has 1 unpushed commit\(s\)/)
  assert.equal(calls().filter(call => call[2] === 'launch').length, 1)
})

test('a git operation in progress in the review workspace stops its next review', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  const lock = resolvePath(reviewTree, execFileSync('git', ['-C', reviewTree, 'rev-parse', '--git-path', 'index.lock'], { encoding: 'utf8' }).trim())
  writeFileSync(lock, '')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`${literal(reviewTree)} has a git operation in progress \\(index.lock\\)`))
  assert.equal(calls().filter(call => call[2] === 'launch').length, 1)
})

const gitIn = tree => (...args) => execFileSync('git', ['-C', tree, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

const stoppedReview = t => {
  const harness = reviewedPullRequest(t)
  assert.equal(harness.run(['review-stop'], STOP_DONE).status, 0)
  const inTree = gitIn(harness.reviewTree)
  const sha = inTree('rev-parse', 'HEAD')
  const done = (mr = {}, extra = {}, env = {}) =>
    harness.run(['review-done'], {
      ...NOBODY,
      'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { state: 'merged', source_branch: 'feature', sha, ...mr } },
      'orca worktree rm': { orca: 'rm' },
      ...extra
    }, env)
  const removals = () => harness.calls().filter(call => call[0] === 'orca' && call[2] === 'rm')
  const hasBranch = () => harness.git('branch', '--list', 'feature') !== ''
  return { ...harness, inTree, sha, done, removals, hasBranch }
}

test('review-done removes the workspace and the branch of a merged pull request', t => {
  const { done, reviewTree, removals, hasBranch } = stoppedReview(t)
  const { json, stderr } = done()
  assert.equal(json?.workspace, `removed ${reviewTree} and its branch`, stderr)
  assert.equal(existsSync(reviewTree), false)
  assert.equal(hasBranch(), false)
  assert.equal(removals().length, 1)
  assert.equal(removals()[0].includes('--force'), false)
})

test('review-done keeps the workspace of a pull request that is still open', t => {
  const { done, reviewTree, hasBranch } = stoppedReview(t)
  assert.equal(done({ state: 'opened' }).json.workspace, undefined)
  assert.equal(existsSync(reviewTree), true)
  assert.equal(hasBranch(), true)
})

test('review-done keeps a merged workspace with an uncommitted file in a folder named like build output', t => {
  const { done, git, reviewTree } = stoppedReview(t)
  git('config', 'status.showUntrackedFiles', 'no')
  mkdirSync(join(reviewTree, 'build'))
  writeFileSync(join(reviewTree, 'build', 'notes.md'), 'mine')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file build/`)
})

test('review-done never removes the run checkout, even for a merged pull request', t => {
  const { run, setState, onPullRequest, tree, calls } = setup(t)
  onPullRequest()
  setState({ stopped: { url: MR, tree, forced: false, status: 'DONE', autopilot: 'merge-ready' } })
  const { json, stderr } = run(['review-done'], { 'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { state: 'merged', source_branch: 'feature' } } })
  assert.equal(json?.done, true, stderr)
  assert.equal(json.workspace, undefined)
  assert.equal(calls().length, 0)
})

test('review-done keeps a merged workspace with commits the pull request lacks', t => {
  const { done, inTree, reviewTree, hasBranch } = stoppedReview(t)
  inTree('commit', '-q', '--allow-empty', '-m', 'local only')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has commits the pull request does not`)
  assert.equal(existsSync(reviewTree), true)
  assert.equal(hasBranch(), true)
})

const ignoring = (tree, patterns) => writeFileSync(join(tree, '.git', 'info', 'exclude'), patterns)

test('review-done keeps a merged workspace that holds an ignored file, but not build output', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  ignoring(tree, '.env\n*.tsbuildinfo\n')
  writeFileSync(join(reviewTree, '.env'), 'KEY=1')
  writeFileSync(join(reviewTree, 'tsconfig.tsbuildinfo'), '{}')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file .env`)
})

test('review-done sees ignored files when git is told not to show untracked ones', t => {
  const { done, git, tree, reviewTree } = stoppedReview(t)
  git('config', 'status.showUntrackedFiles', 'no')
  ignoring(tree, '.env\n')
  writeFileSync(join(reviewTree, '.env'), 'KEY=1')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file .env`)
})

test('review-done keeps a merged workspace with a file git was told to hide', t => {
  const { done, git, reviewTree } = stoppedReview(t)
  git('config', 'status.showUntrackedFiles', 'no')
  writeFileSync(join(reviewTree, 'notes.md'), 'mine')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file notes.md`)
})

test('review-done treats build output under a folder with a space as build output', t => {
  const { done, tree, inTree, reviewTree } = stoppedReview(t)
  ignoring(tree, 'node_modules/\n')
  mkdirSync(join(reviewTree, 'pkg a', 'node_modules'), { recursive: true })
  writeFileSync(join(reviewTree, 'pkg a', 'node_modules', 'x'), 'x')
  writeFileSync(join(reviewTree, 'pkg a', 'keep'), 'y')
  inTree('add', 'pkg a/keep')
  inTree('commit', '-q', '-m', 'keep')
  assert.equal(done({ sha: inTree('rev-parse', 'HEAD') }).json.workspace, `removed ${reviewTree} and its branch`)
})

test('review-done fetches a pull request head it does not have before judging the workspace', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  const origin = join(tree, '..', 'origin.git')
  const elsewhere = join(tree, '..', 'elsewhere')
  execFileSync('git', ['clone', '-q', '-b', 'feature', origin, elsewhere])
  const there = gitIn(elsewhere)
  there('commit', '-q', '--allow-empty', '-m', 'suggestion committed on the forge')
  there('push', '-q', 'origin', 'HEAD:refs/merge-requests/5/head')
  assert.equal(done({ sha: there('rev-parse', 'HEAD') }).json.workspace, `removed ${reviewTree} and its branch`)
})

test('review-done keeps a merged workspace whose pull request head cannot be fetched', t => {
  const { done, reviewTree } = stoppedReview(t)
  const { json, stderr } = done({ sha: '1'.repeat(40) })
  assert.match(json?.workspace ?? stderr, /^kept .+review-5: git fetch --quiet failed/)
  assert.equal(existsSync(reviewTree), true)
})

test('review-done says it kept the workspace when the forge does not answer', t => {
  const { done, reviewTree } = stoppedReview(t)
  const down = { stderr: 'forge is down', code: 1 }
  const { json } = done({}, { 'glab api projects/acme%2Fapi/merge_requests/5': down })
  assert.equal(json.workspace, `kept ${reviewTree}: glab api projects/acme%2Fapi/merge_requests/5 failed: forge is down`)
  assert.equal(existsSync(reviewTree), true)
})

test('review-done keeps a merged workspace where an agent started working during the lookup', t => {
  const { done, calls, reviewTree } = stoppedReview(t)
  const listed = calls().filter(call => call[1] === 'agent' && call[2] === 'list').length
  const { json } = done({}, { 'orca agent list': { orca: 'busy-later' } }, { BUSY_AFTER: String(listed + 1) })
  assert.match(json.workspace, /^kept .+review-5: an agent is working in /)
  assert.equal(existsSync(reviewTree), true)
})

test('review-done keeps the branch a checkout took while the workspace was removed', t => {
  const { done, tree, git, reviewTree, hasBranch } = stoppedReview(t)
  git('worktree', 'add', '-q', '--force', join(tree, '..', 'other'), 'feature')
  assert.equal(done().json.workspace, `removed ${reviewTree}, kept its branch feature`)
  assert.equal(hasBranch(), true)
})

const stoppedGithubReview = t => {
  const harness = setup(t, { remote: 'https://github.com/acme/api.git' })
  const url = 'https://github.com/acme/api/pull/5'
  const reviewTree = harness.onPullRequest()
  harness.setState({ pullRequests: { [url]: harness.state().pullRequests[MR] } })
  assert.equal(harness.run(['review', url], READY_TO_LAUNCH).status, 0)
  assert.equal(harness.run(['review-stop'], STOP_DONE).status, 0)
  const inTree = gitIn(reviewTree)
  const sha = inTree('rev-parse', 'HEAD')
  const done = () =>
    harness.run(['review-done'], {
      ...NOBODY,
      'gh pr view': { stdout: { headRefName: 'feature', headRefOid: sha, state: 'MERGED', isCrossRepository: false } },
      'orca worktree rm': { orca: 'rm' }
    })
  return { ...harness, reviewTree, inTree, done }
}

test('review-done still deletes the branch when Orca removed the workspace but its reply was lost', t => {
  const { done, reviewTree, hasBranch } = stoppedReview(t)
  const { json } = done({}, { 'orca worktree rm': { orca: 'rm-then-lose-reply' } })
  assert.equal(json.workspace, `removed ${reviewTree} and its branch`)
  assert.equal(hasBranch(), false)
})

test('review-done restores a branch another checkout took while it was being deleted', t => {
  const { done, tree, git, sha, reviewTree } = stoppedReview(t)
  const other = join(tree, '..', 'other')
  git('worktree', 'add', '-q', '--detach', other)
  const hook = join(tree, '.git', 'hooks', 'reference-transaction')
  writeFileSync(hook, `#!/bin/sh
[ "$1" = committed ] || exit 0
grep -q ' 0\\{40\\} refs/heads/feature$' && env -u GIT_DIR git -C '${other}' symbolic-ref HEAD refs/heads/feature
exit 0
`)
  chmodSync(hook, 0o755)
  assert.equal(done().json.workspace, `removed ${reviewTree}, kept its branch feature`)
  assert.equal(git('rev-parse', 'refs/heads/feature'), sha)
})

test('review-done restores the branch when it cannot tell whether a checkout took it', t => {
  const { done, git, bin, sha, reviewTree } = stoppedReview(t)
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh
[ "$1 $2" = "worktree list" ] && ! '${realGit}' show-ref -q --verify refs/heads/feature && exit 1
exec '${realGit}' "$@"
`)
  chmodSync(join(bin, 'git'), 0o755)
  assert.equal(done().json.workspace, `removed ${reviewTree}, kept its branch feature`)
  rmSync(join(bin, 'git'))
  assert.equal(git('rev-parse', 'refs/heads/feature'), sha)
})

test('review-done sees through a folder that holds nothing but ignored content', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  ignoring(tree, 'node_modules/\n*.env\n')
  mkdirSync(join(reviewTree, 'pkg', 'node_modules'), { recursive: true })
  writeFileSync(join(reviewTree, 'pkg', 'node_modules', 'x'), 'x')
  assert.equal(done().json.workspace, `removed ${reviewTree} and its branch`)
})

test('review-done names an ignored file inside a folder that holds nothing else', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  ignoring(tree, '*.env\n')
  mkdirSync(join(reviewTree, 'pkg'))
  writeFileSync(join(reviewTree, 'pkg', 'a.env'), 'KEY=1')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file pkg/a.env`)
})

test('review-done keeps a workspace that stopped being the review workspace during the lookup', t => {
  const { done, inTree, reviewTree } = stoppedReview(t)
  const listed = inTree('rev-parse', '--path-format=absolute', '--git-dir')
  const marker = execFileSync('find', [listed, '-name', '*.json', '-path', '*autonomous*'], { encoding: 'utf8' }).trim()
  const { json } = done({}, { 'orca agent list': { orca: 'unmark' } }, { MARKER: marker })
  assert.equal(json.workspace, `kept ${reviewTree}: it is no longer the review workspace of ${MR}`)
  assert.equal(existsSync(reviewTree), true)
})

test('review-done keeps a merged workspace with an ignored file that only shares a build folder name', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  ignoring(tree, 'build\n')
  writeFileSync(join(reviewTree, 'build'), 'mine')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file build`)
})

test('review-done treats a linked node_modules as build output', t => {
  const { done, tree, reviewTree } = stoppedReview(t)
  ignoring(tree, 'node_modules\n')
  const shared = join(tree, '..', 'shared')
  mkdirSync(shared)
  symlinkSync(shared, join(reviewTree, 'node_modules'))
  assert.equal(done().json.workspace, `removed ${reviewTree} and its branch`)
  assert.equal(existsSync(shared), true)
})

test('review-done keeps a workspace that got an ignored file while the pull request head was compared', t => {
  const { done, tree, bin, reviewTree } = stoppedReview(t)
  ignoring(tree, '*.env\n')
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh
[ "$1" = merge-base ] && echo KEY=1 > '${join(reviewTree, 'late.env')}'
exec '${realGit}' "$@"
`)
  chmodSync(join(bin, 'git'), 0o755)
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has the uncommitted or ignored file late.env`)
})

test('review-done keeps the workspace and the branch for a pull request from a fork', t => {
  const { done, reviewTree, hasBranch } = stoppedReview(t)
  const { json } = done({ source_project_id: 7, target_project_id: 42 })
  assert.equal(json.workspace, `kept ${reviewTree}: the pull request comes from a fork, so its branch is not this one`)
  assert.equal(existsSync(reviewTree), true)
  assert.equal(hasBranch(), true)
})

test('review-done keeps a branch that moved while the workspace was removed', t => {
  const { done, reviewTree, hasBranch } = stoppedReview(t)
  const { json } = done({}, { 'orca worktree rm': { orca: 'rm-then-move-branch' } })
  assert.equal(json.workspace, `removed ${reviewTree}, kept its branch feature`)
  assert.equal(hasBranch(), true)
})

test('review-done removes the workspace and the branch of a merged GitHub pull request', t => {
  const { done, reviewTree, git } = stoppedGithubReview(t)
  const { json, stderr } = done()
  assert.equal(json?.workspace, `removed ${reviewTree} and its branch`, stderr)
  assert.equal(git('branch', '--list', 'feature'), '')
  assert.equal(git('config', '--list').includes('branch.feature.'), false)
})

test('review-done keeps a merged GitHub workspace with commits the pull request lacks', t => {
  const { done, inTree, reviewTree } = stoppedGithubReview(t)
  inTree('commit', '-q', '--allow-empty', '-m', 'local only')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it has commits the pull request does not`)
})

test('review-done keeps a merged workspace that is on another branch', t => {
  const { done, inTree, reviewTree } = stoppedReview(t)
  inTree('switch', '-q', '-c', 'other')
  assert.equal(done().json.workspace, `kept ${reviewTree}: it is not on feature`)
})

test('review-done says why Orca did not remove a merged workspace', t => {
  const { done, reviewTree, hasBranch } = stoppedReview(t)
  const refused = { stdout: { ok: false, error: { code: 'worktree_busy', message: 'a terminal is busy' } }, code: 1 }
  assert.match(done({}, { 'orca worktree rm': refused }).json.workspace, /^kept .+review-5: .*a terminal is busy/)
  assert.equal(existsSync(reviewTree), true)
  assert.equal(hasBranch(), true)
})

test('review-done waits while someone works in the pull request workspace', t => {
  const { run, state, reviewTree } = reviewedPullRequest(t)
  assert.equal(run(['review-stop'], STOP_DONE).status, 0)
  const busy = { 'orca agent list': ok({ agents: [{ paneKey: 'p', state: 'working', title: 'Kiko' }] }) }
  assert.match(run(['review-done'], busy).stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(Kiko\\): it may be a person working on this pull request, so wait for it before closing the review`))
  assert.ok(state().stopped)
  assert.equal(run(['review-done'], NOBODY).status, 0)
})

test('a local pull request branch behind the forge and checked out nowhere is updated with a fetch, not a pull', t => {
  const { run, git, onPullRequest } = setup(t)
  onPullRequest()
  git('commit', '-q', '--allow-empty', '-m', 'pushed by the reviewer')
  git('push', '-q', 'origin', 'feature')
  git('reset', '-q', '--hard', 'HEAD~1')
  git('switch', '-q', '--detach', 'main')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /feature in .+ is 1 commit\(s\) behind the pull request: git fetch origin feature:feature first/)
})

test('a workspace off its branch while the run checkout holds that branch says to free the branch first', t => {
  const { run, git, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  execFileSync('git', ['-C', reviewTree, 'switch', '-q', '--detach'])
  git('switch', '-q', 'feature')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /is on HEAD, not feature: .+repo holds feature, so switch it off first, then switch it back/)
})

const lostCreate = t => {
  const harness = setup(t)
  const reviewTree = harness.onPullRequest()
  assert.match(harness.run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'lost' } }).stderr, /reply lost/)
  const sub = (...args) => execFileSync('git', ['-C', reviewTree, ...args], { encoding: 'utf8' }).trim()
  return { ...harness, reviewTree, sub }
}

test('an unfinished workspace with someone else\'s changes or agent is refused, never reviewed or removed', t => {
  const { run, calls, reviewTree, sub } = lostCreate(t)
  writeFileSync(join(reviewTree, 'theirs.js'), 'half written')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the unfinished review workspace ${literal(reviewTree)} has uncommitted changes, which a git hook or a person may have made`))
  assert.equal(readFileSync(join(reviewTree, 'theirs.js'), 'utf8'), 'half written')
  rmSync(join(reviewTree, 'theirs.js'))
  const busy = { ...READY_TO_LAUNCH, [`orca agent list --worktree path:${reviewTree}`]: ok({ agents: [{ paneKey: 'p', state: 'working', title: 'Kiko' }] }) }
  assert.match(run(['review', MR], busy).stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(Kiko\\)`))
  assert.equal(sub('rev-parse', '--abbrev-ref', 'HEAD'), 'review-5')
  assert.ok(!calls().some(call => call[2] === 'launch' || call[2] === 'rm'))
})

test('an unfinished workspace someone switched to a branch of their own is refused, and their branch kept', t => {
  const { run, calls, sub } = lostCreate(t)
  sub('switch', '-q', '-c', 'mine')
  sub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'their work')
  const work = sub('rev-parse', 'HEAD')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /is on mine, which Orca did not make for it: remove the workspace in Orca/)
  assert.equal(sub('rev-parse', 'mine'), work)
  sub('switch', '-q', '--detach')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /is on HEAD, which Orca did not make for it/)
  assert.equal(sub('rev-parse', 'mine'), work)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('an unfinished workspace already switched onto the pull request branch is finished, not refused', t => {
  const { run, git, calls, state, reviewTree, sub } = lostCreate(t)
  sub('switch', '-q', 'feature')
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.notEqual(git('for-each-ref', 'refs/heads/review-5'), '', 'a branch the run cannot prove is Orca\'s is left alone')
})

test('an unfinished workspace behind the pull request is told to pull there', t => {
  const { run, git, sub } = lostCreate(t)
  sub('switch', '-q', 'feature')
  git('switch', '-q', '-c', 'helper', 'feature')
  git('commit', '-q', '--allow-empty', '-m', 'pushed by the reviewer')
  git('push', '-q', 'origin', 'helper:feature')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /feature in .+review-5 is 1 commit\(s\) behind the pull request: git pull --ff-only origin feature in .+review-5 first/)
})

test('a git operation in an unfinished workspace is refused before the run checkout lets go of the branch', t => {
  const { run, git, calls, state, reviewTree } = lostCreate(t)
  git('switch', '-q', 'feature')
  const before = JSON.stringify(state())
  const lock = resolvePath(reviewTree, execFileSync('git', ['-C', reviewTree, 'rev-parse', '--git-path', 'index.lock'], { encoding: 'utf8' }).trim())
  writeFileSync(lock, '')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`${literal(reviewTree)} has a git operation in progress \\(index.lock\\)`))
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature')
  assert.equal(JSON.stringify(state()), before)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('without the record of an asked-for workspace, an unmarked one under the same name is never taken over', t => {
  const { run, calls, state, setState, reviewTree } = lostCreate(t)
  setState({ ...state(), pullRequests: { [MR]: { ...state().pullRequests[MR], creating: undefined } } })
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().filter(call => call[2] === 'create').length, 2)
  assert.notEqual(onlyReview(state()).tree, reviewTree)
})

test('a locked worktree whose folder is gone does not block a first review', t => {
  const { run, git, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  const gone = join(dirname(reviewTree), 'gone')
  git('worktree', 'add', '-q', '--detach', gone, 'main')
  git('worktree', 'lock', gone)
  rmSync(gone, { recursive: true, force: true })
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
})

test('a locked unfinished workspace whose folder is gone is never used, and git says why it cannot be made again', t => {
  const { run, git, calls, reviewTree } = lostCreate(t)
  git('worktree', 'lock', reviewTree)
  rmSync(reviewTree, { recursive: true, force: true })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /orca worktree create failed: .+review-5' is a missing but locked worktree/)
  assert.equal(calls().filter(call => call[2] === 'create').length, 2)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('a recorded workspace that is locked and whose folder is gone is not used, and the run says to unlock it', t => {
  const { run, git, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  git('worktree', 'lock', reviewTree)
  rmSync(reviewTree, { recursive: true, force: true })
  const launches = () => calls().filter(call => call[2] === 'launch').length
  const launched = launches()
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`feature is checked out in ${literal(reviewTree)}, a locked worktree whose folder is gone: run git worktree unlock ${literal(reviewTree)}, then review again`))
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
  assert.equal(launches(), launched)
  git('worktree', 'unlock', reviewTree)
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(state().pullRequests[MR].workspace, onlyReview(state()).tree)
  assert.ok(existsSync(onlyReview(state()).tree))
  assert.equal(launches(), launched + 1)
})

test('finishing an unfinished workspace keeps a commit someone made on Orca\'s branch', t => {
  const { run, git, sub } = lostCreate(t)
  sub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'made on the review branch')
  const work = sub('rev-parse', 'HEAD')
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(sub('rev-parse', '--abbrev-ref', 'HEAD'), 'feature')
  assert.equal(git('rev-parse', 'review-5'), work)
})

test('an unfinished workspace deleted by hand is made again, not used', t => {
  const { run, calls, state, reviewTree } = lostCreate(t)
  rmSync(reviewTree, { recursive: true, force: true })
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().filter(call => call[2] === 'create').length, 2)
  assert.ok(existsSync(onlyReview(state()).tree))
})

test('several unfinished workspaces under one name are refused, not guessed between', t => {
  const { run, git, calls, reviewTree } = lostCreate(t)
  const second = join(dirname(reviewTree), 'review-5-2')
  git('worktree', 'add', '-q', '-b', 'review-5-2', second, 'main')
  const registry = join(dirname(reviewTree), 'orca-worktrees.json')
  writeFileSync(registry, JSON.stringify([...JSON.parse(readFileSync(registry, 'utf8')), { path: second, displayName: 'review-5', branch: 'refs/heads/review-5-2' }]))
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /Orca has 2 unfinished workspaces named review-5: remove the extra ones in Orca/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('a run in a linked worktree recovers a lost create by asking Orca about its main checkout', t => {
  const { tree, git, run, calls } = setup(t)
  const runCheckout = join(dirname(tree), 'run')
  git('worktree', 'add', '-q', '--detach', runCheckout, 'main')
  const sub = (...args) => execFileSync('git', ['-C', runCheckout, ...args], { encoding: 'utf8' }).trim()
  sub('switch', '-q', '-c', 'feature')
  sub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'fix')
  sub('push', '-q', '-u', 'origin', 'feature')
  const stateFile = resolvePath(runCheckout, sub('rev-parse', '--git-path', 'autonomous/state.json'))
  mkdirSync(dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ review: null, stopped: null, reviews: {}, pullRequests: { [MR]: { issue: 3, head: 'feature', reviewed: false } } }))
  assert.match(run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'lost' } }, {}, runCheckout).stderr, /reply lost/)
  const again = run(['review', MR], READY_TO_LAUNCH, {}, runCheckout)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(calls().find(call => call[2] === 'list' && call[1] === 'worktree')[4], `path:${tree}`)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a marked workspace off its branch is found even when the state lost its record, never made a second time', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null, pullRequests: { [MR]: { ...state().pullRequests[MR], workspace: undefined } } })
  execFileSync('git', ['-C', reviewTree, 'switch', '-q', '-c', 'try-x'])
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the review workspace ${literal(reviewTree)} is on try-x, not feature`))
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a new workspace that fails to switch keeps every branch with work on it', t => {
  const { run, git, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'held' } })
  assert.equal(result.status, 1)
  assert.notEqual(git('for-each-ref', 'refs/heads/feature'), '')
  assert.equal(git('for-each-ref', 'refs/heads/review-5'), '')
})

test('one pull request never takes over the review workspace of another on the same branch', t => {
  const { run, state, setState, reviewTree } = reviewedPullRequest(t)
  const other = MR.replace(/5$/, '6')
  setState({ ...state(), review: null, pullRequests: { ...state().pullRequests, [other]: { issue: 4, head: 'feature', reviewed: false } } })
  assert.match(run(['review', other], READY_TO_LAUNCH).stderr, new RegExp(`feature is checked out in ${literal(reviewTree)}, which is not this pull request's review workspace`))
})

test('a create reply without the new workspace is reported in one line', t => {
  const { run, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': ok({}) })
  assert.equal(result.stderr, 'autonomous: orca did not return the new workspace\n')
})

test('a retried launch goes to the pull request workspace on record', t => {
  const { run, calls, state, reviewTree } = lostLaunch(t, { agents: [{ paneKey: 'earlier:reviewer', state: 'done' }] })
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(run(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH).status, 0)
  assert.deepEqual(onlyReview(state()).knownPanes, ['earlier:reviewer'], 'a retry keeps the panes that were there before the first launch')
  const launches = calls().filter(call => call[2] === 'launch')
  assert.deepEqual(launches.map(call => call[6]), [`path:${reviewTree}`, `path:${reviewTree}`])
})

test('a lost launch of the last review is retried, not refused as a review too many', t => {
  const { run, state, setState } = lostLaunch(t)
  setState({ ...state(), reviews: { [MR]: 3 } })
  const retried = run(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH)
  assert.equal(retried.status, 0, retried.stderr)
  assert.deepEqual([retried.json.review, state().reviews[MR]], [3, 3])
})

test('a lost launch never adopts or waits on an agent that was in the pull request workspace before it', t => {
  const earlier = { paneKey: 'earlier:reviewer', state: 'done', title: 'Grok' }
  const { run, tree, reviewTree, state } = lostLaunch(t, { agents: [earlier], launch: NO_PANE, error: /did not return the reviewer pane/ })
  assert.deepEqual(onlyReview(state()).knownPanes, ['earlier:reviewer'])
  const talking = ok({ agents: [{ ...earlier, state: 'working' }] })
  const replies = { [`orca agent list --worktree path:${reviewTree}`]: talking, [`orca agent list --worktree path:${tree}`]: ok({ agents: [] }) }
  const waited = run(['review-wait', '--max-seconds', '0'], replies).json
  assert.deepEqual([waited.state, waited.final], ['launching', false])
  assert.equal(onlyReview(state()).adopted, undefined)
  const abandoned = run(['review-stop', '--abandon-launch'], replies)
  assert.equal(abandoned.status, 0, abandoned.stderr)
})

test('abandoning a launch looks for its reviewer in the pull request workspace', t => {
  const { run, tree, reviewTree } = lostLaunch(t, { launch: NO_PANE, error: /did not return the reviewer pane/ })
  const replies = {
    [`orca agent list --worktree path:${reviewTree}`]: ok({ agents: [{ paneKey: 'new:reviewer', state: 'working', title: 'loop-review' }] }),
    [`orca agent list --worktree path:${tree}`]: ok({ agents: [] })
  }
  assert.match(run(['review-stop', '--abandon-launch'], replies).stderr, new RegExp(`an agent is working in ${literal(reviewTree)} \\(loop-review\\) and may be the reviewer this launch started`))
})

test('a new workspace Orca cannot remove is named, not claimed removed', t => {
  const { run, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': { orca: 'held' }, 'orca worktree rm': { stdout: { ok: false, error: { message: 'busy' } }, code: 1 } })
  assert.match(result.stderr, /could not switch to feature, and Orca could not remove it: remove it in Orca/)
})

test('a run in a linked worktree asks Orca for its main checkout, the only path Orca knows the repository by', t => {
  const { tree, git, run, calls } = setup(t)
  const runCheckout = join(dirname(tree), 'run')
  git('worktree', 'add', '-q', '--detach', runCheckout, 'main')
  const sub = (...args) => execFileSync('git', ['-C', runCheckout, ...args], { encoding: 'utf8' }).trim()
  sub('switch', '-q', '-c', 'feature')
  sub('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'fix')
  sub('push', '-q', '-u', 'origin', 'feature')
  const stateFile = resolvePath(runCheckout, sub('rev-parse', '--git-path', 'autonomous/state.json'))
  mkdirSync(dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ review: null, stopped: null, reviews: {}, pullRequests: { [MR]: { issue: 3, head: 'feature', reviewed: false } } }))
  const result = run(['review', MR], READY_TO_LAUNCH, {}, runCheckout)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(calls().find(call => call[2] === 'create')[4], `path:${tree}`)
  assert.equal(sub('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD')
  assert.equal(execFileSync('git', ['-C', result.json.tree, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(), 'feature')
})

test('a reply that is not JSON is reported in one short line, without a stack trace', t => {
  const { run } = setup(t)
  const { status, stderr } = run(['review', MR], { 'orca agent installed': { stdout: 'Orca is not running\n' } })
  assert.equal(status, 1)
  assert.equal(stderr.trim(), 'autonomous: orca agent installed did not reply with JSON: Orca is not running')
  const long = run(['review', MR], { 'orca agent installed': { stdout: `<html>${'x'.repeat(5000)}` } })
  assert.ok(long.stderr.length < 300, long.stderr.length)
})

test('usage errors and unknown flags print one line, without a stack trace', t => {
  const { run } = setup(t)
  for (const args of [[], ['check-pr', MR], ['review-done'], ['next', '--bogus']]) {
    const { status, stderr } = run(args, {})
    assert.equal(status, 1, args.join(' '))
    assert.match(stderr, /^autonomous: /)
    assert.doesNotMatch(stderr, /\n\s+at /)
  }
})

test('save-leftovers keeps the reviewer\'s changes on a private ref and leaves the tree clean', t => {
  const { run, setState, git, tree } = setup(t)
  writeFileSync(join(tree, 'tracked.js'), 'original\n')
  git('add', 'tracked.js')
  git('commit', '-q', '-m', 'tracked')
  setState({ stopped: { url: MR, forced: true } })
  writeFileSync(join(tree, 'tracked.js'), 'mutated\n')
  writeFileSync(join(tree, 'untracked.js'), 'new\n')
  const { json, stderr } = run(['save-leftovers'], {})
  assert.equal(json?.saved, true, stderr)
  assert.match(json.ref, /^refs\/autonomous\/leftovers\/gitlab.com-acme-api-merge_requests-5-\d+$/)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(readFileSync(join(tree, 'tracked.js'), 'utf8'), 'original\n')
  assert.equal(git('stash', 'list'), '')
  assert.equal(git('show', `${json.ref}:tracked.js`), 'mutated')
  assert.equal(git('show', `${json.ref}:untracked.js`), 'new')
  assert.deepEqual(run(['save-leftovers'], {}).json, { saved: false, reason: 'nothing to save' })
  assert.deepEqual(doneSummary(run(['review-done'], {}).json), { url: MR, done: true, reviewed: false })
})

test('save-leftovers refuses while the reviewer may still be writing', t => {
  const { run, setState, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  writeFileSync(join(tree, 'x.js'), 'x')
  assert.match(run(['save-leftovers'], {}).stderr, /still running in this checkout/)
})

const GITLAB_WITH_OPEN = (mrs, closes = {}, branch = 'main') => ({
  ...GITLAB_NEXT,
  'glab api --paginate projects/acme%2Fapi/merge_requests': { stdout: mrs.map(iid => ({ iid, web_url: `https://gitlab.com/acme/api/-/merge_requests/${iid}`, source_branch: branch })) },
  ...Object.fromEntries(mrs.map(iid => [`glab api projects/acme%2Fapi/merge_requests/${iid}/closes_issues`, { stdout: (closes[iid] ?? []).map(n => ({ iid: n, project_id: 42 })) }]))
})

test('next refuses to move on while a pull request this run opened is not reviewed', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } } })
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /merge_requests\/5 \(closes #2\) was opened by this run and is not reviewed yet/)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  assert.equal(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).status, 0)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } } })
  const merged = run(['next'], GITLAB_WITH_OPEN([]))
  assert.equal(merged.status, 0, merged.stderr)
  assert.deepEqual(state().pullRequests, {})
})

test('next hands back the issue it picked until the forge marks it, even with work in progress', t => {
  const { run, state, tree } = setup(t)
  const first = run(['next'], GITLAB_NEXT).json
  assert.equal(first.next.number, 2)
  assert.equal(state().current.issue, 2)
  writeFileSync(join(tree, 'fix.js'), 'work in progress')
  const resumed = run(['next'], { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(3, ['priority::critical']), gitlabIssue(2, ['priority::high'])] } }).json
  assert.deepEqual([resumed.next.number, resumed.resumed, resumed.dirty], [2, true, true])
  const labeled = run(['next'], { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(2, ['blocked']), gitlabIssue(4, [])] } })
  assert.match(labeled.stderr, /uncommitted changes, and #2, the issue this run was on, is no longer available \(labeled as waiting on a person\): .*save-leftovers \(never git stash\)/)
})

test('check-pr records the pull request, review-done marks a clean DONE reviewed, settle marks an escalation', t => {
  const { run, git, state, setState } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const typed = `${MR}/diffs?view=inline`
  const replies = { ...checkPrReplies({ sha }), 'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { iid: 5, web_url: MR, source_branch: 'fix', sha, target_branch: 'main', source_project_id: 42 } } }
  assert.equal(run(['check-pr', typed, '3'], replies).json.url, MR)
  assert.deepEqual(state().pullRequests, { [MR]: { issue: 3, head: 'fix', reviewed: false } })
  setState({ ...state(), stopped: { url: MR, forced: true, status: 'DONE' } })
  assert.equal(run(['review-done'], {}).json.reviewed, false)
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: CI pipeline running' } })
  assert.equal(run(['review-done'], {}).json.reviewed, false)
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'merge-ready' } })
  assert.deepEqual(doneSummary(run(['review-done'], {}).json), { url: MR, done: true, reviewed: true })
  assert.equal(state().pullRequests[MR].reviewed, true)
  run(['check-pr', MR, '3'], replies)
  assert.equal(state().pullRequests[MR].reviewed, true)
  setState({ ...state(), review: RUNNING })
  assert.match(run(['settle', MR], {}).stderr, /still running/)
  assert.match(run(['check-pr', MR, '3'], replies).stderr, /still running: run review-wait/)
  setState({ ...state(), review: null, pullRequests: { [MR]: { issue: 3, reviewed: false } }, stopped: { url: MR, forced: false, status: 'BLOCKED' } })
  assert.equal(run(['review-done'], {}).json.reviewed, false)
  assert.deepEqual(run(['settle', `${MR}/`], {}).json, { url: MR, settled: true })
  assert.equal(state().pullRequests[MR].reviewed, true)
  assert.match(run(['settle', 'https://gitlab.com/acme/api/-/merge_requests/99'], {}).stderr, /was not opened by this run/)
})

test('review-done marks a pull request loop-review squash-merged as reviewed', t => {
  const { run, git, state, setState } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const replies = { ...checkPrReplies({ sha }), 'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { iid: 5, web_url: MR, source_branch: 'fix', sha, target_branch: 'main', source_project_id: 42 } } }
  run(['check-pr', MR, '3'], replies)
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'merged 9f8e7d6' } })
  assert.deepEqual(doneSummary(run(['review-done'], {}).json), { url: MR, done: true, reviewed: true })
  assert.equal(state().pullRequests[MR].reviewed, true)
})

test('review refuses a pull request branch with unpushed commits, checked out here or nowhere', t => {
  const { run, git, calls, onPullRequest } = setup(t)
  onPullRequest()
  git('commit', '-q', '--allow-empty', '-m', 'local only')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /has 1 unpushed commit\(s\): push them first/)
  git('switch', '-q', '--detach', 'main')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /feature in .+ has 1 unpushed commit\(s\): push them first/)
  assert.equal(calls().some(call => call[2] === 'create'), false)
})

test('next refuses to move on when an open pull request closes its issue but check-pr never passed it', t => {
  const { run, setState, state } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const result = run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] }))
  assert.match(result.stderr, /merge_requests\/5 closes #2, the issue this run is on, but check-pr has not passed it: run check-pr https:\/\/gitlab.com\/acme\/api\/-\/merge_requests\/5 2/)
  assert.equal(state().current.issue, 2)
  setState({ current: { issue: 2, pickedAt: 1 }, pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  assert.equal(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).status, 0)
})

test('scope keeps next on the named issues, after a compaction too, until scope --all', t => {
  const { run, state } = setup(t)
  const scoped = run(['scope', '#2', 'https://gitlab.com/acme/api/-/work_items/1,', '7'], GITLAB_NEXT)
  assert.deepEqual(scoped.json, { scope: [1, 2, 7] }, scoped.stderr)
  assert.deepEqual(state().scope, [1, 2, 7])
  const { json, stderr } = run(['next'], GITLAB_NEXT)
  assert.equal(json?.next.number, 2, stderr)
  assert.equal(json.candidates, 2)
  assert.deepEqual(json.upcoming.map(({ number }) => number), [2, 1])
  assert.deepEqual(json.skipped, [])
  assert.deepEqual(json.scope, [1, 2, 7])
  assert.deepEqual(json.notOpen, [7])
  assert.deepEqual(state().scope, [1, 2, 7])
  assert.deepEqual(run(['scope', '--all'], GITLAB_NEXT).json, { scope: null })
  const unscoped = run(['next'], GITLAB_NEXT).json
  assert.equal(unscoped.candidates, 3)
  assert.equal(unscoped.scope, undefined)
  assert.equal(run(['scope', '2'], GITLAB_NEXT).status, 0)
  const openOnly = run(['next'], GITLAB_NEXT).json
  assert.equal(openOnly.next.number, 2)
  assert.deepEqual(openOnly.notOpen, [])
  assert.equal(run(['scope', '3'], GITLAB_NEXT).status, 0)
  const held = run(['next'], GITLAB_NEXT).json
  assert.equal(held.next, null)
  assert.equal(held.candidates, 0)
  assert.deepEqual(held.notOpen, [])
  assert.deepEqual(held.skipped, [{ number: 3, reason: 'an open pull request already closes it' }])
})

test('scope replaces the list it stored and keeps the rest of the run', t => {
  const { run, setState, state } = setup(t)
  const kept = {
    current: { issue: 4, pickedAt: 1 },
    running: { [MR]: { url: MR } },
    stopped: { url: MR, forced: true },
    reviews: { [MR]: 1 },
    pullRequests: { [MR]: { issue: 4, reviewed: false } },
    upstream: { [MR]: { workspace: 'w' } }
  }
  setState(kept)
  assert.equal(run(['scope', '2', '4'], GITLAB_NEXT).status, 0)
  assert.deepEqual(state().scope, [2, 4])
  assert.equal(run(['scope', '1'], GITLAB_NEXT).status, 0)
  assert.deepEqual(state().scope, [1])
  const refused = run(['scope', 'https://gitlab.com/acme/web/-/issues/9'], GITLAB_NEXT)
  assert.equal(refused.status, 1)
  assert.deepEqual(state().scope, [1])
  assert.deepEqual(run(['scope', '--all'], GITLAB_NEXT).json, { scope: null })
  assert.equal(state().scope, null)
  for (const [key, value] of Object.entries(kept)) assert.deepEqual(state()[key], value, key)
})

test('a goal starts with an empty scope, grows by scope --add, and next repeats it until the goal is closed', t => {
  const { run, state } = setup(t)
  const goal = { text: 'cheaper proxies', doneWhen: 'fewer credits, no lost pages' }
  assert.deepEqual(run(['goal', goal.text, '--done-when', goal.doneWhen], GITLAB_NEXT).json, { goal, scope: [] })
  const empty = run(['next'], GITLAB_NEXT).json
  assert.equal(empty.next, null)
  assert.equal(empty.candidates, 0)
  assert.deepEqual(empty.goal, { ...goal, refillsLeft: 3 })
  assert.deepEqual(run(['scope', '--add', '1'], GITLAB_NEXT).json, { scope: [1] })
  assert.deepEqual(run(['scope', '--add', '2', '1'], GITLAB_NEXT).json, { scope: [1, 2] })
  const working = run(['next'], GITLAB_NEXT).json
  assert.equal(working.next.number, 2)
  assert.deepEqual(working.goal, { ...goal, refillsLeft: 3 })
  assert.deepEqual(state().goal, goal)
})

test('naming issues or --all closes the goal, so an old goal never narrows or labels a later run', t => {
  const { run, state } = setup(t)
  for (const replacement of [['scope', '2'], ['scope', '--all']]) {
    assert.equal(run(['goal', 'g', '--done-when', 'd'], GITLAB_NEXT).status, 0)
    assert.equal(run(replacement, GITLAB_NEXT).status, 0)
    assert.equal(state().goal, null, replacement.join(' '))
    assert.equal(run(['next'], GITLAB_NEXT).json.goal, undefined)
  }
})

test('a goal needs its proof, and there is nothing to add to on an unscoped run', t => {
  const { run, state } = setup(t)
  assert.deepEqual(run(['goal'], GITLAB_NEXT).json, { goal: null, scope: null })
  assert.match(run(['goal', 'make', 'it', '--done-when', 'd'], GITLAB_NEXT).stderr, /quote the goal/)
  for (const args of [['goal', 'g'], ['goal', ' ', '--done-when', 'd'], ['goal', 'g', '--done-when', ' ']]) {
    assert.match(run(args, GITLAB_NEXT).stderr, /pass the goal, and what proves it/, args.join(' '))
  }
  assert.match(run(['scope', '--add', '2'], GITLAB_NEXT).stderr, /no scope to add to/)
  assert.match(run(['scope', '--add', '--all'], GITLAB_NEXT).stderr, /not both/)
  assert.equal(state(), null)
})

test('state a resolve-issues run left behind carries over, in the checkout and in its review workspaces', t => {
  const { tree, git, run } = setup(t)
  const other = join(tree, '..', 'other')
  git('worktree', 'add', '-q', '--detach', other)
  const adminDir = execFileSync('git', ['-C', other, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim()
  for (const gitDir of [join(tree, '.git'), adminDir]) mkdirSync(join(gitDir, 'resolve-issues'))
  writeFileSync(join(tree, '.git', 'resolve-issues', 'state.json'), JSON.stringify({ scope: [2] }))
  writeFileSync(join(adminDir, 'resolve-issues', 'review-workspace.json'), JSON.stringify({ url: MR, runCheckout: tree }))
  const { json, stderr } = run(['next'], GITLAB_NEXT)
  assert.deepEqual(json?.scope, [2], stderr)
  assert.equal(readFileSync(join(tree, '.git', 'resolve-issues', 'state.json'), 'utf8'), '[]\n')
  assert.deepEqual(run(['next'], GITLAB_NEXT).json.scope, [2])
  assert.equal(existsSync(join(adminDir, 'autonomous', 'review-workspace.json')), true)
  assert.match(run(['next'], GITLAB_NEXT, {}, other).stderr, /this is the review workspace/)
})

test('setting a goal over a run keeps its records, and only the same goal keeps its units', t => {
  const { run, setState, state } = setup(t)
  const kept = { running: { [MR]: { url: MR } }, stopped: { url: MR }, reviews: { [MR]: 1 }, pullRequests: { [MR]: { issue: 4, reviewed: false } } }
  setState({ ...kept, scope: [4], goal: { text: 'old', doneWhen: 'd', refills: 3 } })
  assert.deepEqual(run(['goal', 'old', '--done-when', 'd'], GITLAB_NEXT).json.scope, [4])
  assert.equal(state().goal.refills, undefined)
  assert.deepEqual(run(['goal', 'new', '--done-when', 'd'], GITLAB_NEXT).json.scope, [])
  for (const [key, value] of Object.entries(kept)) assert.deepEqual(state()[key], value, key)
  assert.deepEqual(run(['goal'], GITLAB_NEXT).json, { goal: { text: 'new', doneWhen: 'd' }, scope: [] })
})

test('a goal whose units keep running out stops taking more', t => {
  const { run, state } = setup(t)
  assert.equal(run(['goal', 'g', '--done-when', 'd'], GITLAB_NEXT).status, 0)
  assert.equal(run(['next'], GITLAB_NEXT).json.next, null)
  assert.equal(run(['scope', '--add', '3'], GITLAB_NEXT).status, 0)
  for (let round = 1; round <= 3; round++) {
    assert.equal(run(['next'], GITLAB_NEXT).json.next, null)
    assert.equal(run(['scope', '--add', '3'], GITLAB_NEXT).status, 0, `refill ${round}`)
    assert.equal(run(['scope', '--add', '3'], GITLAB_NEXT).status, 0, 'a second add in one round is not a refill')
    assert.equal(state().goal.refills, round)
    assert.equal(run(['next'], GITLAB_NEXT).json.goal.refillsLeft, 3 - round)
  }
  run(['next'], GITLAB_NEXT)
  assert.match(run(['scope', '--add', '3'], GITLAB_NEXT).stderr, /ran out 4 times/)
})

test('an old run still writing in this checkout stops the command instead of being ignored', t => {
  const { tree, run } = setup(t)
  for (const dir of ['resolve-issues', 'autonomous']) {
    mkdirSync(join(tree, '.git', dir))
    writeFileSync(join(tree, '.git', dir, 'state.json'), JSON.stringify({ reviews: { [dir]: 1 } }))
  }
  assert.match(run(['next'], GITLAB_NEXT).stderr, /a resolve-issues run wrote .+state\.json after/)
})

test('a migration cut short before the old file was retired is finished by the next command', t => {
  const { tree, run } = setup(t)
  for (const dir of ['resolve-issues', 'autonomous']) {
    mkdirSync(join(tree, '.git', dir))
    writeFileSync(join(tree, '.git', dir, 'state.json'), '{"scope":[2]}')
  }
  assert.deepEqual(run(['next'], GITLAB_NEXT).json?.scope, [2])
  assert.equal(readFileSync(join(tree, '.git', 'resolve-issues', 'state.json'), 'utf8'), '[]\n')
})

const staleView = (tree, suffix, seen) => {
  const preload = join(tree, '..', 'stale-view.cjs')
  writeFileSync(preload, `const fs = require('node:fs')
const exists = fs.existsSync
let stale = true
fs.existsSync = path => (stale && String(path).endsWith('${suffix}') ? ((stale = false), ${seen}) : exists(path))
require('node:module').syncBuiltinESMExports()
`)
  return { NODE_OPTIONS: `--require=${preload}` }
}

test('a marker another command migrated first is not an error', t => {
  const { tree, run } = setup(t)
  const { status, stderr } = run(['goal'], GITLAB_NEXT, staleView(tree, 'resolve-issues/review-workspace.json', true))
  assert.equal(status, 0, stderr)
})

test('a marker already migrated is never replaced by the old skill one', t => {
  const { tree, run } = setup(t)
  for (const [dir, url] of [['resolve-issues', `${MR}0`], ['autonomous', MR]]) {
    mkdirSync(join(tree, '.git', dir))
    writeFileSync(join(tree, '.git', dir, 'review-workspace.json'), JSON.stringify({ url, runCheckout: '/elsewhere' }))
  }
  assert.match(run(['goal'], GITLAB_NEXT).stderr, new RegExp(`review workspace of ${literal(MR)}: `))
})

test('a command that looked before another one migrated never overwrites the adopted state', t => {
  const { tree, run } = setup(t)
  for (const [dir, scope] of [['resolve-issues', 1], ['autonomous', 2]]) {
    mkdirSync(join(tree, '.git', dir))
    writeFileSync(join(tree, '.git', dir, 'state.json'), JSON.stringify({ scope: [scope] }))
  }
  const { status, stderr } = run(['goal'], GITLAB_NEXT, staleView(tree, 'autonomous/state.json', false))
  assert.equal(status, 0, stderr)
  assert.equal(readFileSync(join(tree, '.git', 'autonomous', 'state.json'), 'utf8'), '{"scope":[2]}')
})

test('closing a goal that was never set leaves the scope alone', t => {
  const { run, setState, state } = setup(t)
  setState({ scope: [2] })
  assert.deepEqual(run(['goal', '--done'], GITLAB_NEXT).json, { goal: null, scope: [2] })
  assert.deepEqual(state().scope, [2])
})

test('a drained goal that gets work back without filing it spends no refill', t => {
  const { run, setState, state } = setup(t)
  setState({ scope: [2], goal: { text: 'g', doneWhen: 'd', drained: true } })
  assert.equal(run(['next'], GITLAB_NEXT).json.next.number, 2)
  assert.equal(run(['scope', '--add', '1'], GITLAB_NEXT).status, 0)
  assert.equal(state().goal.refills, undefined)
})

test('reading the goal says when a run over every open issue has not ended', t => {
  const { run, setState } = setup(t)
  const read = () => run(['goal'], GITLAB_NEXT).json
  for (const record of [{ current: { issue: 2 } }, { review: { url: MR } }, { stopped: { url: MR } }]) {
    setState({ scope: null, ...record })
    assert.deepEqual(read(), { goal: null, scope: null, unfinished: true }, Object.keys(record)[0])
    setState({ scope: [2], ...record })
    assert.deepEqual(read(), { goal: null, scope: [2] }, Object.keys(record)[0])
  }
  setState({ scope: null })
  assert.deepEqual(read(), { goal: null, scope: null })
})

test('an empty new folder does not hide the old state', t => {
  const { tree, run } = setup(t)
  mkdirSync(join(tree, '.git', 'resolve-issues'))
  mkdirSync(join(tree, '.git', 'autonomous'))
  writeFileSync(join(tree, '.git', 'resolve-issues', 'state.json'), JSON.stringify({ scope: [2] }))
  assert.deepEqual(run(['next'], GITLAB_NEXT).json.scope, [2])
})

test('the state of a run in another worktree is left where its old script reads it', t => {
  const { tree, git, run } = setup(t)
  const other = join(tree, '..', 'other')
  git('worktree', 'add', '-q', '--detach', other)
  const adminDir = execFileSync('git', ['-C', other, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim()
  mkdirSync(join(adminDir, 'resolve-issues'))
  writeFileSync(join(adminDir, 'resolve-issues', 'state.json'), '{"scope":[2]}')
  writeFileSync(join(adminDir, 'resolve-issues', 'review-workspace.json'), JSON.stringify({ url: MR, runCheckout: '/elsewhere' }))
  assert.equal(run(['next'], GITLAB_NEXT).status, 0)
  assert.equal(existsSync(join(adminDir, 'resolve-issues', 'state.json')), true)
  assert.equal(existsSync(join(adminDir, 'resolve-issues', 'review-workspace.json')), true)
})

test('goal --done closes the goal without widening the run to every open issue', t => {
  const { run, state } = setup(t)
  assert.equal(run(['goal', 'g', '--done-when', 'd'], GITLAB_NEXT).status, 0)
  assert.deepEqual(run(['goal', '--done'], GITLAB_NEXT).json, { goal: null, scope: [] })
  const after = run(['next'], GITLAB_NEXT).json
  assert.equal(after.next, null)
  assert.equal(after.goal, undefined)
  assert.equal(state().goal, null)
  for (const extra of [['g'], ['--done-when', 'd']]) {
    assert.match(run(['goal', ...extra, '--done'], GITLAB_NEXT).stderr, /pass --done alone/, extra.join(' '))
  }
})

test('a proof with no goal is refused, and a saved goal is read without its bookkeeping', t => {
  const { run, setState } = setup(t)
  setState({ scope: [], goal: { text: 'g', doneWhen: 'd', refills: 2, drained: true } })
  assert.match(run(['goal', '--done-when', 'x'], GITLAB_NEXT).stderr, /pass the goal, and what proves it/)
  assert.deepEqual(run(['goal'], GITLAB_NEXT).json, { goal: { text: 'g', doneWhen: 'd' }, scope: [] })
})

test('a review workspace marked by the old skill still refuses the run when the command starts there', t => {
  const { tree, run } = setup(t)
  mkdirSync(join(tree, '.git', 'resolve-issues'))
  writeFileSync(join(tree, '.git', 'resolve-issues', 'review-workspace.json'), JSON.stringify({ url: MR, runCheckout: '/elsewhere' }))
  assert.match(run(['next'], GITLAB_NEXT).stderr, /this is the review workspace/)
})

test('scope refuses what is not an issue of this repo, and an empty list', t => {
  const { run, state } = setup(t)
  const other = run(['scope', '2', 'https://gitlab.com/acme/web/-/issues/3'], GITLAB_NEXT)
  assert.equal(other.status, 1)
  assert.match(other.stderr, /not an issue of gitlab\.com\/acme\/api: https:\/\/gitlab\.com\/acme\/web\/-\/issues\/3/)
  assert.equal(run(['scope'], GITLAB_NEXT).status, 1)
  const both = run(['scope', '2', '--all'], GITLAB_NEXT)
  assert.equal(both.status, 1)
  assert.match(both.stderr, /not both/)
  assert.equal(state()?.scope, undefined)
})

test('next keeps handing back its issue over a more urgent one filed since', t => {
  const { run, setState, state } = setup(t)
  setState({ current: { issue: 1, pickedAt: 7 } })
  const urgent = { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(1, ['priority::low']), gitlabIssue(5, ['priority::critical'])] } }
  const result = run(['next'], urgent).json
  assert.deepEqual([result.next.number, result.resumed, result.upcoming[0].number], [1, true, 5])
  assert.deepEqual(state().current, { issue: 1, pickedAt: 7 })
})

const GITHUB_PR = 'https://github.com/acme/api/pull/5'

const githubCheckPr = ({ sha, others = [], closes = [3] }) => ({
  'gh pr view': { stdout: { number: 5, url: GITHUB_PR, headRefName: 'fix', headRefOid: sha, baseRefName: 'main', closingIssuesReferences: closes.map(number => ({ number, repository: { name: 'api', owner: { login: 'acme' } } })) } },
  'gh repo view': { stdout: { defaultBranchRef: { name: 'main' } } },
  'gh pr list': { stdout: [{ number: 5, headRefName: 'fix' }, ...others] }
})

test('check-pr on GitHub passes a pull request that stands alone and refuses a stacked one', t => {
  const { run, git, state, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const alone = run(['check-pr', `${GITHUB_PR}/files`, '3'], githubCheckPr({ sha, others: [{ number: 6, headRefName: 'other' }] }))
  assert.deepEqual(alone.json, { url: GITHUB_PR, closes: [3], base: 'main' }, alone.stderr)
  assert.deepEqual(state().pullRequests, { [GITHUB_PR]: { issue: 3, head: 'fix', reviewed: false } })
  const view = calls().find(args => args[0] === 'gh' && args[2] === 'view' && args[1] === 'pr')
  assert.deepEqual([view[3], view[view.indexOf('--repo') + 1]], ['5', 'acme/api'])
  const stackedSha = pushBranch(git, 'stacked', 'other', ['fix on top'])
  const stacked = run(['check-pr', GITHUB_PR, '3'], { ...githubCheckPr({ sha: stackedSha, others: [{ number: 6, headRefName: 'other' }] }), 'gh pr view': { stdout: { number: 5, url: GITHUB_PR, headRefName: 'stacked', headRefOid: stackedSha, baseRefName: 'main', closingIssuesReferences: [{ number: 3 }] } } })
  assert.match(stacked.stderr, /shares commits with the open pull request branch other/)
})

test('check-pr refuses a pull request that closes more than its issue', t => {
  const { run, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  assert.match(run(['check-pr', MR, '3'], checkPrReplies({ sha, closes: [3, 4] })).stderr, /closes #3, #4, not only #3: one pull request closes one issue/)
})

test('check-pr fetches every branch, so a narrow fetch refspec cannot hide a stack', t => {
  const { run, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
  git('update-ref', '-d', 'refs/remotes/origin/earlier')
  const result = run(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.match(result.stderr, /shares commits with the open pull request branch earlier/)
})

test('next never hands out an issue this run has an open pull request for, even when the forge link is gone', t => {
  const { run, setState } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  const result = run(['next'], GITLAB_WITH_OPEN([5], { 5: [] })).json
  assert.notEqual(result.next.number, 2)
  assert.deepEqual(result.skipped.find(({ number }) => number === 2), { number: 2, reason: 'an open pull request already closes it' })
})

test('next refuses while a git operation is in progress', t => {
  const { run, tree } = setup(t)
  mkdirSync(join(tree, '.git', 'rebase-merge'))
  assert.match(run(['next'], GITLAB_NEXT).stderr, /git operation in progress \(rebase-merge\)/)
})

test('a launch without a pane keeps waiting when the busy agent has no terminal yet', t => {
  const { run, state, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const result = run(['review-wait', '--max-seconds', '0'], {
    'orca agent list --worktree': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca terminal list': ok({ terminals: [{ handle: 'term_other', tabId: 'tab', leafId: 'other' }] })
  }).json
  assert.deepEqual([result.state, result.final], ['launching', false])
  assert.equal(onlyReview(state()).pending, true)
})

test('save-leftovers keeps a staged version that the working tree changed again', t => {
  const { run, setState, git, tree } = setup(t)
  writeFileSync(join(tree, 'file.js'), 'v0\n')
  git('add', 'file.js')
  git('commit', '-q', '-m', 'file')
  setState({ stopped: { url: MR, forced: true } })
  writeFileSync(join(tree, 'file.js'), 'v1\n')
  git('add', 'file.js')
  writeFileSync(join(tree, 'file.js'), 'v2\n')
  const { json } = run(['save-leftovers'], {})
  assert.equal(git('show', `${json.staged}:file.js`), 'v1')
  assert.equal(git('show', `${json.ref}:file.js`), 'v2')
})

test('review compares the branch with the pull request branch on the forge, not its upstream', t => {
  const { run, git, setState } = setup(t)
  git('switch', '-q', '-c', 'fix', '--track', 'origin/main')
  git('commit', '-q', '--allow-empty', '-m', 'fix')
  git('push', '-q', 'origin', 'fix')
  setState({ pullRequests: { [MR]: { issue: 3, head: 'fix', reviewed: false } } })
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
})

test('next treats a pull request another session opened for its issue as taken, not as its own', t => {
  const { run, setState, state, tree } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const foreign = GITLAB_WITH_OPEN([5], { 5: [2, 4] }, 'someone-else')
  const clean = run(['next'], foreign)
  assert.equal(clean.status, 0, clean.stderr)
  assert.notEqual(clean.json.next.number, 2)
  assert.deepEqual(state().pullRequests, {})
  setState({ current: { issue: 2, pickedAt: 1 } })
  writeFileSync(join(tree, 'fix.js'), 'work in progress')
  assert.match(run(['next'], foreign).stderr, /#2, the issue this run was on, is no longer available \(an open pull request already closes it\)/)
})

test('next names the current issue when a label set it aside, so its record can be checked', t => {
  const { run, setState, state, tree } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const labeled = { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(2, ['needs input']), gitlabIssue(4, [])] } }
  const result = run(['next'], labeled).json
  assert.deepEqual([result.setAside, result.next.number], [2, 4])
  setState({ current: { issue: 4, pickedAt: 1 } })
  assert.equal(run(['next'], labeled).json.setAside, undefined)
  setState({ current: { issue: 2, pickedAt: 1 } })
  assert.equal(run(['scope', '4'], labeled).status, 0)
  const scoped = run(['next'], labeled).json
  assert.deepEqual([scoped.setAside, scoped.next.number, scoped.skipped], [2, 4, []])
  setState({ ...state(), current: { issue: 2, pickedAt: 1 } })
  writeFileSync(join(tree, 'fix.js'), 'work in progress')
  assert.match(run(['next'], labeled).stderr, /#2, the issue this run was on, is no longer available \(labeled as waiting on a person\)/)
})

test('review invokes loop-review with the sigil of the reviewer it launches', t => {
  const { run, state, onPullRequest } = setup(t)
  onPullRequest()
  run(['review', MR, '--agent', 'codex'], { ...READY_TO_LAUNCH, 'orca agent installed': ok({ agents: [{ id: 'codex' }] }) })
  assert.match(onlyReview(state()).prompt, /^\$acme-loop-review /)
})

test('check-pr and review refuse a pull request of another repository', t => {
  const { run } = setup(t)
  const foreign = 'https://gitlab.com/acme/www/-/merge_requests/5'
  assert.match(run(['check-pr', foreign, '3'], {}).stderr, /is not a pull request of gitlab.com\/acme\/api/)
  assert.match(run(['review', foreign], READY_TO_LAUNCH).stderr, /is not a pull request of gitlab.com\/acme\/api/)
  assert.match(run(['check-pr', '5', '3'], {}).stderr, /give its full URL/)
})

test('a launch that never started gives its review back, and three of them stop the run', t => {
  const { run, setState, state } = setup(t)
  const failed = () => {
    setState({ ...state(), review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
    run(['review-stop'], { 'orca agent list': ok({ agents: [] }) })
    run(['review-done'], {})
  }
  setState({ reviews: { [MR]: 1 } })
  failed()
  assert.deepEqual([state().reviews[MR], state().launchFailures], [0, 1])
  failed()
  setState({ ...state(), reviews: { [MR]: 1 } })
  failed()
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /Orca failed to start a reviewer 3 times in a row: stop the run/)
})

test('check-pr on GitHub ignores fork branches that share a name with an origin branch', t => {
  const { run, git } = setup(t, { remote: 'https://github.com/acme/api.git' })
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'other', ['fix on top'])
  const fork = { number: 6, headRefName: 'other', isCrossRepository: true }
  const result = run(['check-pr', GITHUB_PR, '3'], githubCheckPr({ sha, others: [fork] }))
  assert.equal(result.status, 0, result.stderr)
})

test('check-pr refuses a pull request that also closes an issue of another repository', t => {
  const { run, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const replies = { ...checkPrReplies({ sha }), 'glab api projects/acme%2Fapi/merge_requests/5/closes_issues': { stdout: [{ iid: 3, project_id: 42 }, { iid: 9, project_id: 77 }] } }
  assert.match(run(['check-pr', MR, '3'], replies).stderr, /not only #3: one pull request closes one issue/)
})

test('a retried launch keeps the operation id until Orca answers', t => {
  const { run, setState, state, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), review: { url: MR, agent: 'claude', prompt: 'p', startedAt: 1, pending: true, operationId: 'op-7' }, reviews: { [MR]: 1 } })
  const failed = run(['review', MR, '--retry-launch', 'op-7'], { ...READY_TO_LAUNCH, 'orca agent launch': { stdout: 'Orca crashed', code: 1 } })
  assert.equal(failed.status, 1)
  assert.equal(onlyReview(state()).operationId, 'op-7')
  run(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH)
  assert.deepEqual([onlyReview(state()).pending, onlyReview(state()).operationId], [false, undefined])
})

test('a successful launch resets the count of failed launches', t => {
  const { run, setState, state, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), launchFailures: 2 })
  assert.equal(run(['review', MR], READY_TO_LAUNCH).status, 0)
  assert.equal(state().launchFailures, 0)
})

test('the refusal after three failed launches lets the next run start again', t => {
  const { run, setState, state } = setup(t)
  setState({ launchFailures: 3 })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /3 times in a row/)
  assert.equal(state().launchFailures, 0)
})

test('a prompt Orca did not deliver keeps the reviewer on record when its tab will not close', t => {
  const { run, state, onPullRequest } = setup(t)
  onPullRequest()
  const result = run(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('not-delivered'), 'orca terminal close': { stdout: { ok: false, error: { message: 'busy' } }, code: 1 } })
  assert.match(result.stderr, /terminal close failed: busy/)
  assert.deepEqual([onlyReview(state()).terminal, onlyReview(state()).pending, state().reviews[MR]], ['term_1', false, 1])
})

test('review-stop records a reviewer stopped at the time limit as timedOut', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 8 * 60 * 60 * 1000 - 5000 } })
  const { json } = run(['review-stop'], {
    'orca agent list': reviewer('working'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.deepEqual([json.forced, json.reviewer], [true, 'timedOut'])
})

test('a damaged state file stops every command instead of reading as idle', t => {
  const { run, tree } = setup(t)
  const file = execFileSync('git', ['rev-parse', '--git-path', 'autonomous/state.json'], { cwd: tree, encoding: 'utf8' }).trim()
  mkdirSync(join(tree, dirname(file)), { recursive: true })
  for (const damaged of ['null', '[]', '7']) {
    writeFileSync(join(tree, file), damaged)
    assert.match(run(['next'], GITLAB_NEXT).stderr, /is damaged \(not a JSON object\)/, damaged)
  }
})

test('review refuses a checkout behind its pull request branch', t => {
  const { run, git, setState } = setup(t)
  pushBranch(git, 'fix', 'main', ['fix'])
  git('commit', '-q', '--allow-empty', '-m', 'pushed by the reviewer')
  git('push', '-q', 'origin', 'fix')
  git('reset', '-q', '--hard', 'HEAD~1')
  setState({ pullRequests: { [MR]: { issue: 3, head: 'fix', reviewed: false } } })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /1 commit\(s\) behind the pull request: git pull --ff-only origin fix in .+ first/)
})

test('next keeps an unreviewed pull request of this run when GitHub cut the list short', t => {
  const { run, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 3, reviewed: false } } })
  const items = Array.from({ length: 1000 }, (_, index) => ({ number: index + 10, url: `https://github.com/acme/api/pull/${index + 10}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const result = run(['next'], { 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: [] }, 'gh pr list': { stdout: items } })
  assert.match(result.stderr, /pull\/5 \(closes #3\) was opened by this run and is not reviewed yet/)
  assert.ok(state().pullRequests[GITHUB_PR])
})

test('a launch without a pane gives up once its window passes with no terminal for the busy agent', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
  const result = run(['review-wait'], {
    'orca agent list --worktree': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca terminal list': ok({ terminals: [] })
  }).json
  assert.deepEqual([result.state, result.final], ['ambiguous', true])
})

test('preflight refuses to start a run without pstack, and passes once it is installed', t => {
  const { run, home } = setup(t)
  const missing = run(['preflight'], {})
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /pstack \(poteto-mode\): \/plugin marketplace add michael-denyer\/pstack-claude, then \/plugin install pstack@pstack-claude/)
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true })
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'pstack@pstack-claude': [{ version: '0.9.161' }] } }))
  assert.deepEqual(run(['preflight'], {}).json, { ready: true, style: '/pstack:poteto-mode' })
})

test('next drops a recorded pull request that closed when only the issue list was cut short', t => {
  const { run, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 3, reviewed: false } } })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 10, title: 't', url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const result = run(['next'], { 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: issues }, 'gh pr list': { stdout: [] } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.truncated, true)
  assert.deepEqual(state().pullRequests, {})
})

test('review-stop falls back to the stored handle when Orca cannot list terminals', t => {
  const { run, setState, calls } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json, stderr } = run(['review-stop', '--force'], {
    'orca agent list': reviewer('working'),
    'orca terminal show': ALIVE,
    'orca terminal list': { stdout: 'timed out', code: 1 },
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({})
  })
  assert.equal(json?.reviewer, 'working', stderr)
  const close = calls().find(call => call[0] === 'orca' && call[2] === 'close')
  assert.equal(close[close.indexOf('--terminal') + 1], 'term_1')
})

test('review-stop keeps a waiting reviewer as waiting past the time limit, so its question is escalated', t => {
  for (const waitingForMs of [SETTLED_MS, JUST_BEGAN_MS]) {
    const { run, setState } = setup(t)
    setState({ review: { ...RUNNING, startedAt: Date.now() - 8 * 60 * 60 * 1000 - 5000 } })
    const { json } = run(['review-stop'], {
      'orca agent list': reviewer('waiting', 'Allow git push?', waitingForMs),
      'orca terminal show': ALIVE,
      'orca terminal read': ok({ terminal: { tail: [] } }),
      'orca terminal close': ok({}),
      'orca terminal list': ok({ terminals: [] })
    })
    assert.equal(json.reviewer, 'waiting', `waiting for ${waitingForMs} ms`)
  }
})

test('a review that passed but waits on CI is remembered, so next says to poll CI after a compaction', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } }, stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: CI pipeline' } })
  const before = Date.now()
  const done = run(['review-done'], {}).json
  assert.deepEqual([done.reviewed, done.autopilot], [false, 'waiting: CI pipeline'])
  assert.equal(state().pullRequests[MR].waitingOn, 'waiting: CI pipeline')
  assert.ok(state().pullRequests[MR].waitingSince >= before)
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /passed its review and is waiting: CI pipeline: poll it and its state for up to 60 more minutes, then review it again when green so loop-review merges it/)
  setState({ ...state(), pullRequests: { [MR]: { ...state().pullRequests[MR], waitingSince: Date.now() - 45 * 60 * 1000 } } })
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /for up to 15 more minutes/)
  setState({ ...state(), pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: CI pipeline' } } })
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /for an hour: stop polling and settle/)
})

test('a CI or merge queue wait stops after an hour, and a settled wait stays listed as still waiting', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: merge queue still running', waitingSince: Date.now() - 60 * 60 * 1000 - 1000 } } })
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /has been waiting: merge queue still running for an hour: stop polling and settle https:\/\/gitlab\.com\/acme\/api\/-\/merge_requests\/5 --waiting, so it stays listed as still waiting/)
  assert.deepEqual(run(['settle', MR, '--waiting'], {}).json, { url: MR, settled: true, stillWaitingOn: 'waiting: merge queue still running' })
  assert.deepEqual([state().pullRequests[MR].reviewed, state().pullRequests[MR].waitingOn, state().pullRequests[MR].waitingSince], [true, undefined, undefined])
  const next = run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] }))
  assert.equal(next.status, 0, next.stderr)
  assert.deepEqual(next.json.stillWaiting, [{ url: MR, issue: 2, waitingOn: 'waiting: merge queue still running' }])
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'merged 1a2b3c4' } })
  run(['review-done'], {})
  assert.equal(state().pullRequests[MR].stillWaitingOn, undefined)
})

test('a settle with no wait reports none, an escalation clears an obsolete wait, and a new wait clears an old still-waiting mark', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } } })
  assert.deepEqual(run(['settle', MR, '--waiting'], {}).json, { url: MR, settled: true })
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: CI pipeline', waitingSince: Date.now() } } })
  assert.deepEqual(run(['settle', MR], {}).json, { url: MR, settled: true })
  assert.deepEqual([state().pullRequests[MR].waitingOn, state().pullRequests[MR].stillWaitingOn], [undefined, undefined])
  assert.equal(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).json.stillWaiting, undefined)
  setState({ ...state(), pullRequests: { [MR]: { issue: 2, reviewed: true, stillWaitingOn: 'waiting: CI pipeline' } }, stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: CI pipeline' } })
  run(['review-done'], {})
  assert.equal(state().pullRequests[MR].stillWaitingOn, undefined)
})

test('a pull request closed unmerged while it waited on CI is escalated, never dropped with its issue still open', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: CI pipeline', waitingSince: Date.now() } } })
  const closed = run(['next'], GITLAB_WITH_OPEN([]))
  assert.notEqual(closed.status, 0)
  assert.match(closed.stderr, /merge_requests\/5 \(closes #2\) is no longer open while it was waiting: CI pipeline, and #2 still is: read its state\. Closed unmerged: escalate it as a closed pull request \(step 5\), which ends with settle \S+\. Merged: settle/)
  assert.ok(state().pullRequests[MR], 'the record stays until it is settled')
  assert.deepEqual(run(['settle', MR], {}).json, { url: MR, settled: true })
  const after = run(['next'], GITLAB_WITH_OPEN([]))
  assert.equal(after.status, 0, after.stderr)
  assert.deepEqual(state().pullRequests, {})
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true, stillWaitingOn: 'waiting: merge queue still running' } } })
  assert.match(run(['next'], GITLAB_WITH_OPEN([])).stderr, /is no longer open while it was waiting: merge queue still running, and #2 still is/)
  run(['settle', MR, '--waiting'], {})
  assert.equal(state().pullRequests[MR].stillWaitingOn, 'waiting: merge queue still running', 'settle --waiting keeps an earlier still-waiting mark')
  run(['settle', MR], {})
  assert.equal(run(['next'], GITLAB_WITH_OPEN([])).status, 0)
  assert.deepEqual(state().pullRequests, {})
  setState({ pullRequests: { [MR]: { issue: 7, reviewed: false, waitingOn: 'waiting: CI pipeline', waitingSince: Date.now() } } })
  const merged = run(['next'], GITLAB_WITH_OPEN([]))
  assert.equal(merged.status, 0, merged.stderr)
  assert.deepEqual(state().pullRequests, {})
})

test('when GitHub cuts the issue list, next looks up a waiting pull request\'s issue before dropping it', t => {
  const { run, setState, state, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const replies = state => ({ 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: issues }, 'gh pr list': { stdout: [] }, 'gh issue view 1500': { stdout: { number: 1500, url: 'https://github.com/acme/api/issues/1500', state } } })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 1500, reviewed: true, stillWaitingOn: 'waiting: CI' }, 'https://github.com/acme/api/pull/6': { issue: 2, reviewed: true, stillWaitingOn: 'waiting: CI' } } })
  assert.match(run(['next'], replies('OPEN')).stderr, /is no longer open while it was waiting: CI, and #(2|1500) still is/)
  const lookups = calls().map(call => call.join(' ')).filter(line => line.startsWith('gh issue view'))
  assert.deepEqual(lookups, ['gh issue view 1500 --repo acme/api --json number,title,url,createdAt,labels,assignees,state'], 'only the issue missing from the list is looked up')
  setState({ pullRequests: { [GITHUB_PR]: { issue: 1500, reviewed: true, stillWaitingOn: 'waiting: CI' } } })
  assert.match(run(['next'], replies('OPEN')).stderr, /pull\/5 \(closes #1500\) is no longer open while it was waiting: CI, and #1500 still is/)
  const merged = run(['next'], replies('CLOSED'))
  assert.equal(merged.status, 0, merged.stderr)
  assert.deepEqual(state().pullRequests, {})
})

test('when GitHub cuts the issue list, next looks up the scoped issues it left out', t => {
  const { run, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const found = number => ({ number, title: 'scoped', url: `https://github.com/acme/api/issues/${number}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN' })
  const replies = {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: [] },
    'gh issue view 2': { stdout: { ...found(2), closedByPullRequestsReferences: [] } },
    'gh issue view 1500': { stdout: { ...found(1500), closedByPullRequestsReferences: [{ number: 9, repository: { name: 'web', owner: { login: 'acme' } } }] } },
    'gh pr view 9 --repo acme/web ': { stdout: { state: 'OPEN', url: 'https://github.com/acme/web/pull/9', headRefName: 'elsewhere' } },
    'gh issue view 1501': { stdout: { ...found(1501), state: 'CLOSED' } },
    'gh issue view 1502': { stdout: { ...found(1502), url: 'https://github.com/acme/api/pull/1502' } },
    'gh issue view 1503': { code: 1, stderr: 'GraphQL: Could not resolve to an issue or pull request with the number of 1503. (repository.issue)' }
  }
  assert.equal(run(['scope', '2', '1500', '1501', '1502', '1503'], replies).status, 0)
  const { json, stderr } = run(['next'], replies)
  assert.deepEqual(json?.upcoming.map(({ number }) => number), [2], stderr)
  assert.deepEqual(json.skipped, [{ number: 1500, reason: 'an open pull request already closes it' }])
  assert.deepEqual(json.notOpen, [1501, 1502, 1503])
  const lookups = calls().map(call => call.join(' ')).filter(line => line.startsWith('gh issue view')).map(line => line.split(' ')[3])
  assert.deepEqual(lookups.sort(), ['1500', '1501', '1502', '1503', '2'])
  assert.ok(calls().filter(call => call.join(' ').startsWith('gh issue view')).every(call => call.join(' ').includes('closedByPullRequestsReferences')))
  assert.ok(calls().some(call => call.join(' ') === 'gh pr view 9 --repo acme/web --json state,url,headRefName,isCrossRepository'))
  const failing = run(['next'], { ...replies, 'gh issue view 1500': { code: 1, stderr: 'HTTP 502: Bad Gateway' } })
  assert.equal(failing.status, 1)
  assert.match(failing.stderr, /502/)
})

test('when GitHub cuts both lists, a scoped issue it looked up is skipped only while an open pull request closes it', t => {
  const { run, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const pullRequests = Array.from({ length: 1000 }, (_, index) => ({ number: index + 2000, url: `https://github.com/acme/api/pull/${index + 2000}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const sameRepo = number => ({ number, repository: { name: 'api', owner: { login: 'acme' } } })
  const found = (number, closers) => ({ number, title: 'scoped', url: `https://github.com/acme/api/issues/${number}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: closers })
  const replies = {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: pullRequests },
    'gh issue view 1500': { stdout: found(1500, [sameRepo(7)]) },
    'gh issue view 1501': { stdout: found(1501, [sameRepo(8), { number: 9, repository: { name: 'web', owner: { login: 'acme' } } }]) },
    'gh pr view 7 ': { stdout: { state: 'OPEN' } },
    'gh pr view 8 ': { stdout: { state: 'MERGED' } },
    'gh pr view 9 --repo acme/web ': { stdout: { state: 'OPEN' } },
    'gh issue view 1502': { stdout: found(1502, [sameRepo(10)]) },
    'gh pr view 10 ': { code: 1, stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 10. (repository.pullRequest)' },
    'gh issue view 1504': { stdout: found(1504, [{ number: 11 }]) },
    'gh issue view 1505': { stdout: found(1505, [{ number: 12, repository: { name: 'api' } }]) },
    'gh issue view 1506': { stdout: found(1506, [{ number: 13, repository: { owner: { login: 'acme' } } }]) },
    'gh issue view 1507': { stdout: found(1507, [{ number: 9007199254740993, repository: { name: 'api', owner: { login: 'acme' } } }]) }
  }
  assert.equal(run(['scope', '1500', '1501', '1502', '1504', '1505', '1506', '1507'], replies).status, 0)
  const { json, stderr } = run(['next'], replies)
  assert.equal(json?.next.number, 1502, stderr)
  assert.deepEqual(json.skipped.map(({ number }) => number).sort((a, b) => a - b), [1500, 1501, 1504, 1505, 1506, 1507])
  assert.ok(json.upcoming.some(({ number }) => number === 1502))
  const prLookups = calls().map(call => call.join(' ')).filter(line => line.startsWith('gh pr view'))
  assert.deepEqual(prLookups.sort(), [
    'gh pr view 10 --repo acme/api --json state,url,headRefName,isCrossRepository',
    'gh pr view 7 --repo acme/api --json state,url,headRefName,isCrossRepository',
    'gh pr view 8 --repo acme/api --json state,url,headRefName,isCrossRepository',
    'gh pr view 9 --repo acme/web --json state,url,headRefName,isCrossRepository'
  ])
  assert.ok(calls().filter(call => call.join(' ').startsWith('gh issue view')).every(call => call.join(' ').includes('closedByPullRequestsReferences')))
  const failing = run(['next'], { ...replies, 'gh pr view 7 ': { code: 1, stderr: 'HTTP 502: Bad Gateway' } })
  assert.equal(failing.status, 1)
  assert.match(failing.stderr, /502/)
})

test('next names an unrecorded pull request that closes the current issue when the pull request list leaves it out', t => {
  const { run, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const pullRequests = Array.from({ length: 1000 }, (_, index) => ({ number: index + 2000, url: `https://github.com/acme/api/pull/${index + 2000}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const url = 'https://github.com/acme/api/pull/7'
  const replies = head => ({
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: pullRequests },
    'gh issue view 1500': { stdout: { number: 1500, title: 'scoped', url: 'https://github.com/acme/api/issues/1500', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [{ number: 7, repository: { name: 'api', owner: { login: 'acme' } } }] } },
    'gh pr view 7 ': { stdout: { state: 'OPEN', url, headRefName: head } }
  })
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: {} })
  const owned = run(['next'], replies('main'))
  assert.match(owned.stderr, new RegExp(`${literal(url)} closes #1500, the issue this run is on, but check-pr has not passed it`))
  assert.equal(state().current.issue, 1500)
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: {} })
  const other = run(['next'], replies('other'))
  assert.equal(other.status, 0, other.stderr)
  assert.equal(other.json.next, null)
  assert.equal(state().current, null)
  const foreignUrl = 'https://github.com/acme/web/pull/7'
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: {} })
  const foreign = run(['next'], {
    ...replies('main'),
    'gh issue view 1500': { stdout: { number: 1500, title: 'scoped', url: 'https://github.com/acme/api/issues/1500', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [{ number: 7, repository: { name: 'web', owner: { login: 'acme' } } }] } },
    'gh pr view 7 --repo acme/web ': { stdout: { state: 'OPEN', url: foreignUrl, headRefName: 'main' } }
  })
  assert.equal(foreign.status, 0, foreign.stderr)
  assert.equal(foreign.json.next, null)
  assert.equal(state().current, null)
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500, 1501], pullRequests: {} })
  const otherIssueUrl = 'https://github.com/acme/api/pull/8'
  const otherIssue = run(['next'], {
    ...replies('other'),
    'gh issue view 1501': { stdout: { number: 1501, title: 'scoped', url: 'https://github.com/acme/api/issues/1501', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [{ number: 8, repository: { name: 'api', owner: { login: 'acme' } } }] } },
    'gh pr view 8 ': { stdout: { state: 'OPEN', url: otherIssueUrl, headRefName: 'main' } }
  })
  assert.equal(otherIssue.status, 0, otherIssue.stderr)
  assert.equal(otherIssue.json.next, null)
  assert.equal(state().current, null)
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: { [url]: { issue: 1500, reviewed: true } } })
  const recorded = run(['next'], replies('main'))
  assert.equal(recorded.status, 0, recorded.stderr)
  assert.equal(recorded.json.next, null)
  assert.equal(state().current, null)
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: {} })
  const noUrl = run(['next'], {
    ...replies('main'),
    'gh pr view 7 ': { stdout: { state: 'OPEN', headRefName: 'main' } }
  })
  assert.equal(noUrl.status, 0, noUrl.stderr)
  assert.equal(noUrl.json.next, null)
  assert.equal(state().current, null)
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1500], pullRequests: {} })
  const fork = run(['next'], {
    ...replies('main'),
    'gh pr view 7 ': { stdout: { state: 'OPEN', url, headRefName: 'main', isCrossRepository: true } }
  })
  assert.equal(fork.status, 0, fork.stderr)
  assert.equal(fork.json.next, null)
  assert.equal(state().current, null)
})

test('next still demands check-pr for the current issue when the scope no longer names it', t => {
  const { run, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const pullRequests = Array.from({ length: 1000 }, (_, index) => ({ number: index + 2000, url: `https://github.com/acme/api/pull/${index + 2000}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const url = 'https://github.com/acme/api/pull/7'
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: null, pullRequests: {} })
  const kept = run(['next'], {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: pullRequests },
    'gh issue view 1500': { stdout: { number: 1500, title: 'scoped', url: 'https://github.com/acme/api/issues/1500', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [{ number: 7, repository: { name: 'api', owner: { login: 'acme' } } }] } },
    'gh pr view 7 ': { stdout: { state: 'OPEN', url, headRefName: 'main', isCrossRepository: false } }
  })
  assert.match(kept.stderr, new RegExp(`${literal(url)} closes #1500, the issue this run is on, but check-pr has not passed it`))
  assert.equal(state().current.issue, 1500)
})

test('next demands check-pr for a listed current issue when the pull request list leaves its pull request out', t => {
  const { run, setState, state, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const pullRequests = Array.from({ length: 1000 }, (_, index) => ({ number: index + 2000, url: `https://github.com/acme/api/pull/${index + 2000}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const url = 'https://github.com/acme/api/pull/7'
  setState({ current: { issue: 2, pickedAt: 1 }, scope: null, pullRequests: {} })
  const kept = run(['next'], {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: pullRequests },
    'gh issue view 2': { stdout: { number: 2, title: 't', url: 'https://github.com/acme/api/issues/2', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [{ number: 7, repository: { name: 'api', owner: { login: 'acme' } } }] } },
    'gh pr view 7 ': { stdout: { state: 'OPEN', url, headRefName: 'main', isCrossRepository: false } }
  })
  assert.match(kept.stderr, new RegExp(`${literal(url)} closes #2, the issue this run is on, but check-pr has not passed it`))
  assert.equal(state().current.issue, 2)
  assert.ok(calls().some(call => call.join(' ').startsWith('gh issue view 2')))
})

test('next skips a listed scoped issue that an open pull request in another repository closes', t => {
  const { run, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issue = { number: 2, title: 't', url: 'https://github.com/acme/api/issues/2', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }
  assert.equal(run(['scope', '2'], {}).status, 0)
  const skipped = run(['next'], {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: [issue] },
    'gh pr list': { stdout: [] },
    'gh issue view 2': { stdout: { ...issue, state: 'OPEN', closedByPullRequestsReferences: [{ number: 9, repository: { name: 'web', owner: { login: 'acme' } } }] } },
    'gh pr view 9 --repo acme/web ': { stdout: { state: 'OPEN', url: 'https://github.com/acme/web/pull/9', headRefName: 'elsewhere', isCrossRepository: false } }
  })
  assert.equal(skipped.status, 0, skipped.stderr)
  assert.equal(skipped.json.next, null)
  assert.deepEqual(skipped.json.skipped, [{ number: 2, reason: 'an open pull request already closes it' }])
  assert.ok(calls().some(call => call.join(' ') === 'gh pr view 9 --repo acme/web --json state,url,headRefName,isCrossRepository'))
})

test('next still names a labeled current issue the new scope leaves out of the cut list', t => {
  const { run, setState, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: `https://github.com/acme/api/issues/${index + 1}`, createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  setState({ current: { issue: 1500, pickedAt: 1 }, scope: [1], pullRequests: {} })
  const result = run(['next'], {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: issues },
    'gh pr list': { stdout: [] },
    'gh issue view 1': { stdout: { number: 1, title: 't', url: 'https://github.com/acme/api/issues/1', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [] } },
    'gh issue view 1500': { stdout: { number: 1500, title: 'scoped', url: 'https://github.com/acme/api/issues/1500', createdAt: '2026-11-01T00:00:00Z', labels: [{ name: 'needs input' }], assignees: [], state: 'OPEN', closedByPullRequestsReferences: [] } }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.setAside, 1500)
  assert.equal(result.json.next.number, 1)
  assert.ok(calls().some(call => call.join(' ').startsWith('gh issue view 1500')))
})

test('next does not claim a fork pull request whose branch is named like this checkout', t => {
  const { run, setState } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const issue = { number: 2, title: 't', url: 'https://github.com/acme/api/issues/2', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }
  setState({ current: { issue: 2, pickedAt: 1 }, pullRequests: {} })
  const fork = run(['next'], {
    'gh api user': { stdout: 'kiko' },
    'gh issue list': { stdout: [issue] },
    'gh pr list': { stdout: [{ number: 7, url: 'https://github.com/acme/api/pull/7', headRefName: 'main', isCrossRepository: true, closingIssuesReferences: [{ number: 2, repository: { name: 'api', owner: { login: 'acme' } } }] }] }
  })
  assert.equal(fork.status, 0, fork.stderr)
  assert.equal(fork.json.next, null)
})

test('next looks up no issue when the list is whole', t => {
  const { run, setState, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 1500, reviewed: true, stillWaitingOn: 'waiting: CI' } } })
  const result = run(['next'], { 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: [] }, 'gh pr list': { stdout: [] } })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!calls().some(call => call.join(' ').startsWith('gh issue view')))
})

test('a later review that waits on a review bot clears an earlier finished review', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true } }, stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: coderabbitai[bot] rate limited' } })
  assert.equal(run(['review-done'], {}).json.reviewed, false)
  assert.deepEqual([state().pullRequests[MR].reviewed, state().pullRequests[MR].waitingOn], [false, undefined])
})

test('a later review clears an old CI wait, so a BLOCKED review is never treated as one', t => {
  const { run, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: CI pipeline' } }, stopped: { url: MR, forced: false, status: 'BLOCKED', autopilot: null } })
  run(['review-done'], {})
  assert.equal(state().pullRequests[MR].waitingOn, undefined)
  assert.equal(state().pullRequests[MR].waitingSince, undefined)
  assert.match(run(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /is not reviewed yet: run review on it/)
})

const markerIn = tree => resolvePath(tree, execFileSync('git', ['-C', tree, 'rev-parse', '--git-path', 'autonomous/review-workspace.json'], { encoding: 'utf8' }).trim())

test('a review workspace whose marker holds JSON null still refuses to run the script, and says so plainly', t => {
  const { run, reviewTree } = reviewedPullRequest(t)
  writeFileSync(markerIn(reviewTree), 'null')
  assert.match(run(['review-state'], {}, {}, reviewTree).stderr, /this is the review workspace of a pull request: fix, commit and push here, but run run.mjs from the run's checkout, the checkout the run started in/)
})

test('a recorded workspace that lost its marker is never reviewed in: it may be a checkout someone made at the same path', t => {
  const { run, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  rmSync(markerIn(reviewTree))
  const launched = calls().filter(call => call[2] === 'launch').length
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /feature is checked out in .+review-5, which is not this pull request's review workspace/)
  assert.equal(calls().filter(call => call[2] === 'launch').length, launched)
  assert.equal(existsSync(markerIn(reviewTree)), false)
})

test('a run whose git directory lives elsewhere gives Orca the main checkout, not the parent of the git directory', t => {
  const { run, git, calls, tree, onPullRequest } = setup(t)
  onPullRequest()
  git('init', '-q', '--separate-git-dir', join(dirname(tree), 'elsewhere.git'))
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
  const create = calls().find(call => call[2] === 'create')
  assert.equal(create[create.indexOf('--repo') + 1], `path:${tree}`)
})

const hookInReviewWorkspace = (git, exitCode) => {
  const hook = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks', 'post-checkout')
  writeFileSync(hook, `#!/bin/sh\n[ "$1" = 0000000000000000000000000000000000000000 ] && exit 0\ncase "$(pwd)" in */review-5) echo made > hooked.txt; exit ${exitCode};; esac\n`)
  chmodSync(hook, 0o755)
}

test('a git hook that leaves files after the switch stops the review, and the workspace is kept and reused once cleaned', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  hookInReviewWorkspace(git, 0)
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the review workspace ${literal(reviewTree)} has uncommitted changes after switching to feature, which a git hook may have made`))
  assert.equal(readFileSync(join(reviewTree, 'hooked.txt'), 'utf8'), 'made\n')
  assert.equal(state().pullRequests[MR].workspace, reviewTree)
  assert.ok(!calls().some(call => call[2] === 'launch' || call[2] === 'rm'))
  rmSync(join(reviewTree, 'hooked.txt'))
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a switch that errors after changing the new workspace keeps it, never force-removes it', t => {
  const { run, git, calls, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  hookInReviewWorkspace(git, 1)
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the new review workspace ${literal(reviewTree)} reported an error switching to feature, and the switch changed it, so it was kept`))
  assert.equal(readFileSync(join(reviewTree, 'hooked.txt'), 'utf8'), 'made\n')
  assert.ok(!calls().some(call => call[2] === 'launch' || call[2] === 'rm'))
})

test('an Orca workspace that had the review name before the create is never taken for the one the create made', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const theirs = onPullRequest()
  git('worktree', 'add', '-q', '-b', 'review-5', theirs, 'main')
  const registry = join(dirname(theirs), 'orca-worktrees.json')
  writeFileSync(registry, JSON.stringify([{ path: theirs, displayName: 'review-5', branch: 'refs/heads/review-5' }]))
  const failed = { stdout: { ok: false, error: { message: 'create failed before making anything' } }, code: 1 }
  assert.match(run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree create': failed }).stderr, /create failed before making anything/)
  assert.deepEqual(state().pullRequests[MR].preexisting, [theirs])
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.notEqual(onlyReview(state()).tree, theirs)
  assert.equal(execFileSync('git', ['-C', theirs, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(), 'review-5')
  assert.equal(calls().filter(call => call[2] === 'create').length, 2)
  assert.equal(state().pullRequests[MR].preexisting, undefined)
})

test('a stopped review whose workspace folder now holds another checkout leaves that checkout alone', t => {
  const { run, git, reviewTree } = reviewedPullRequest(t)
  assert.equal(run(['review-stop'], STOP_DONE).status, 0)
  git('worktree', 'remove', '--force', reviewTree)
  git('worktree', 'add', '-q', '-b', 'mine', reviewTree, 'main')
  writeFileSync(join(reviewTree, 'theirs.js'), 'their work')
  const saved = run(['save-leftovers'], NOBODY)
  assert.equal(saved.status, 0, saved.stderr)
  assert.deepEqual(saved.json, { saved: false, reason: `${reviewTree} is no longer the review workspace of ${MR}, so it is left alone` })
  assert.equal(readFileSync(join(reviewTree, 'theirs.js'), 'utf8'), 'their work')
  const done = run(['review-done'], NOBODY)
  assert.equal(done.status, 0, done.stderr)
  assert.equal(readFileSync(join(reviewTree, 'theirs.js'), 'utf8'), 'their work')
})

test('a longer local branch is never taken for the pull request branch, so git names the real conflict', t => {
  const { run, git, onPullRequest } = setup(t)
  onPullRequest()
  git('switch', '-q', 'main')
  git('branch', '-q', '-D', 'feature')
  git('branch', '-q', 'feature/x', 'main')
  const result = run(['review', MR], READY_TO_LAUNCH)
  assert.match(result.stderr, /cannot lock ref 'refs\/heads\/feature': 'refs\/heads\/feature\/x' exists/)
  assert.doesNotMatch(result.stderr, /cannot compare/)
})

test('a linked worktree of a repository whose git directory lives apart is told to run from the main checkout', t => {
  const { run, git, calls, tree } = setup(t)
  git('switch', '-q', '-c', 'feature')
  git('commit', '-q', '--allow-empty', '-m', 'fix')
  git('push', '-q', '-u', 'origin', 'feature')
  git('switch', '-q', '--detach')
  git('init', '-q', '--separate-git-dir', join(dirname(tree), 'elsewhere.git'))
  const linked = join(dirname(tree), 'run')
  git('worktree', 'add', '-q', '--detach', linked, 'main')
  const stateFile = resolvePath(linked, execFileSync('git', ['-C', linked, 'rev-parse', '--git-path', 'autonomous/state.json'], { encoding: 'utf8' }).trim())
  mkdirSync(dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ review: null, stopped: null, reviews: {}, pullRequests: { [MR]: { issue: 3, head: 'feature', reviewed: false } } }))
  assert.match(run(['review', MR], READY_TO_LAUNCH, {}, linked).stderr, /git does not know where the main checkout of .+run is \(its git directory lives apart from it\).+run run.mjs from the main checkout/)
  assert.ok(!calls().some(call => call[2] === 'create' || call[2] === 'launch'))
})

test('a stopped workspace git cannot read is refused, never taken as cleaned up', t => {
  const { run, state, reviewTree } = reviewedPullRequest(t)
  assert.equal(run(['review-stop'], STOP_DONE).status, 0)
  writeFileSync(join(reviewTree, 'half-done.js'), 'mutation')
  const dotGit = join(reviewTree, '.git')
  const pointer = readFileSync(dotGit, 'utf8')
  writeFileSync(dotGit, 'gitdir: /nowhere\n')
  assert.notEqual(run(['review-done'], NOBODY).status, 0)
  assert.ok(state().stopped)
  writeFileSync(dotGit, pointer)
  assert.match(run(['review-done'], NOBODY).stderr, /has uncommitted changes/)
})

test('a broken checkout elsewhere in the repository never blocks finding the review workspace', t => {
  const { run, git, calls, state, setState, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null, pullRequests: { [MR]: { ...state().pullRequests[MR], workspace: undefined } } })
  const broken = join(dirname(reviewTree), 'broken')
  git('worktree', 'add', '-q', '--detach', broken, 'main')
  writeFileSync(join(broken, '.git'), 'gitdir: /nowhere\n')
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a review workspace git records by a relative path is still found by its marker', t => {
  const { run, git, calls, state, setState, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  git('config', 'worktree.useRelativePaths', 'true')
  assert.equal(run(['review', MR], READY_TO_LAUNCH).status, 0)
  const pointer = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'worktrees', 'review-5', 'gitdir')
  assert.ok(!readFileSync(pointer, 'utf8').startsWith('/'), 'git wrote a relative gitdir')
  setState({ ...state(), review: null, pullRequests: { [MR]: { ...state().pullRequests[MR], workspace: undefined } } })
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
  assert.equal(calls().filter(call => call[2] === 'create').length, 1)
})

test('a git hook that moves the new workspace to another branch at the same commit stops the review before launch', t => {
  const { run, git, calls, state, onPullRequest } = setup(t)
  const reviewTree = onPullRequest()
  git('branch', 'side', 'feature')
  const hook = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks', 'post-checkout')
  writeFileSync(hook, '#!/bin/sh\n[ -n "$MOVED" ] && exit 0\ncase "$(pwd)" in */review-5) [ "$(git rev-parse --abbrev-ref HEAD)" = feature ] && MOVED=1 git switch -q side;; esac\nexit 0\n')
  chmodSync(hook, 0o755)
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`the review workspace ${literal(reviewTree)} is on side, not feature`))
  assert.equal(state().pullRequests[MR].workspace, reviewTree)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

const parentCalls = calls => calls().filter(call => call[1] === 'worktree' && call[2] === 'set').map(call => call.slice(3))

test('a reused review workspace is nested under the run checkout, and a failed nesting never stops the review', t => {
  const { run, calls, state, setState, tree, reviewTree } = reviewedPullRequest(t)
  setState({ ...state(), review: null })
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(parentCalls(calls), [['--worktree', `path:${reviewTree}`, '--parent-worktree', `path:${tree}`, '--json']])
  setState({ ...state(), review: null })
  const refused = { stdout: { ok: false, error: { code: 'not_found', message: 'not_found' } }, code: 1 }
  const third = run(['review', MR], { ...READY_TO_LAUNCH, 'orca worktree set': refused })
  assert.equal(third.status, 0, third.stderr)
  assert.equal(onlyReview(state()).tree, reviewTree)
})

test('a workspace taken up after a lost create is nested under the run checkout', t => {
  const { run, calls, tree, reviewTree } = lostCreate(t)
  const again = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(again.status, 0, again.stderr)
  assert.deepEqual(parentCalls(calls), [['--worktree', `path:${reviewTree}`, '--parent-worktree', `path:${tree}`, '--json']])
})

test('a run in a linked worktree nests the review workspace under that worktree, not the main checkout', t => {
  const { run, git, calls, tree, onPullRequest } = setup(t)
  onPullRequest()
  git('switch', '-q', '--detach')
  const linked = join(dirname(tree), 'run')
  git('worktree', 'add', '-q', '--detach', linked, 'main')
  const stateFile = resolvePath(linked, execFileSync('git', ['-C', linked, 'rev-parse', '--git-path', 'autonomous/state.json'], { encoding: 'utf8' }).trim())
  mkdirSync(dirname(stateFile), { recursive: true })
  writeFileSync(stateFile, JSON.stringify({ review: null, stopped: null, reviews: {}, pullRequests: { [MR]: { issue: 3, head: 'feature', reviewed: false } } }))
  const result = run(['review', MR], READY_TO_LAUNCH, {}, linked)
  assert.equal(result.status, 0, result.stderr)
  const create = calls().find(call => call[2] === 'create')
  assert.equal(create[create.indexOf('--repo') + 1], `path:${tree}`)
  assert.equal(create[create.indexOf('--parent-worktree') + 1], `path:${linked}`)
})

const UPSTREAM = 'https://github.com/acme/lib/pull/7'

const upstreamWorkspace = (t, { remote = 'git@github.com:acme/lib.git', branch = 'fix-lib', push = true } = {}) => {
  const root = realpathSync(tempDir('resolve-upstream-'))
  t.after(() => rmSync(root, { recursive: true }))
  const main = join(root, 'lib')
  const workspace = join(root, 'fix')
  const origin = join(root, 'lib.git')
  const env = { ...process.env, ...GIT_ENV }
  const gitIn = cwd => (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env })
  mkdirSync(main)
  const inMain = gitIn(main)
  inMain('init', '-q', '-b', 'main')
  inMain('remote', 'add', 'origin', remote)
  inMain('config', `url.${origin}.insteadOf`, remote)
  inMain('commit', '-q', '--allow-empty', '-m', 'init')
  inMain('push', '-q', '-u', 'origin', 'main')
  inMain('worktree', 'add', '-q', '-b', branch, workspace)
  const git = gitIn(workspace)
  git('commit', '-q', '--allow-empty', '-m', 'fix')
  if (push) git('push', '-q', '-u', 'origin', branch)
  return { workspace, main, git }
}

const UPSTREAM_READY = {
  ...READY_TO_LAUNCH,
  'gh pr view 7 --repo acme/lib': { stdout: { url: UPSTREAM, headRefName: 'fix-lib', state: 'OPEN' } },
  'orca worktree show': ok({ worktree: { path: 'any' } })
}

test('review-upstream launches loop-review in the workspace of another repository and records it without waiting on it', t => {
  const { run, calls, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const { status, json, stderr } = run(['review-upstream', `${UPSTREAM}/`, workspace, '--agent', 'grok'], UPSTREAM_READY)
  assert.equal(status, 0, stderr)
  assert.deepEqual([json.url, json.workspace, json.agent, json.paneKey, json.prompt], [UPSTREAM, workspace, 'grok', 'tab:leaf', `/acme-loop-review ${UPSTREAM}/`])
  const launch = calls().find(call => call[2] === 'launch')
  assert.deepEqual(launch.slice(3, 7), ['--agent', 'grok', '--worktree', `path:${workspace}`])
  assert.deepEqual(calls().find(call => call[0] === 'grok'), ['grok', '--trust', '--cwd', workspace, 'models'])
  assert.deepEqual(calls().find(call => call[1] === 'worktree' && call[2] === 'show').slice(3), ['--worktree', `path:${workspace}`, '--json'])
  assert.ok(!calls().some(call => call[2] === 'create'), 'the fix workspace is the review workspace')
  const saved = state()
  assert.equal(onlyReview(saved), null, 'an upstream review never holds the run')
  assert.deepEqual([saved.upstream[UPSTREAM].workspace, saved.upstream[UPSTREAM].paneKey, saved.upstream[UPSTREAM].terminal], [workspace, 'tab:leaf', 'term_1'])
  assert.deepEqual(run(['upstream'], UPSTREAM_READY).json, { upstream: [{ url: UPSTREAM, ...saved.upstream[UPSTREAM], state: 'OPEN' }] })
})

test('review-upstream runs on GitLab merge requests of another project too', t => {
  const { run } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const url = 'https://gitlab.com/acme/lib/-/merge_requests/9'
  const { workspace } = upstreamWorkspace(t, { remote: 'git@gitlab.com:acme/lib.git' })
  const { status, stderr, json } = run(['review-upstream', url, workspace], {
    ...READY_TO_LAUNCH,
    'glab api projects/acme%2Flib/merge_requests/9': { stdout: { web_url: url, source_branch: 'fix-lib', state: 'opened' } },
    'orca worktree show': ok({ worktree: {} })
  })
  assert.equal(status, 0, stderr)
  assert.equal(json.url, url)
})

test('review-upstream refuses a pull request of the run repository, a closed one, and a missing workspace', t => {
  const { run, calls } = setup(t, { remote: 'https://github.com/acme/lib.git' })
  const { workspace } = upstreamWorkspace(t)
  assert.match(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).stderr, /is a pull request of github\.com\/acme\/lib, where this ran: run review-upstream from the run's checkout/)
  const other = setup(t)
  assert.match(other.run(['review-upstream', UPSTREAM], UPSTREAM_READY).stderr, /usage:/)
  const closed = { ...UPSTREAM_READY, 'gh pr view 7 --repo acme/lib': { stdout: { url: UPSTREAM, headRefName: 'fix-lib', state: 'MERGED' } } }
  assert.match(other.run(['review-upstream', UPSTREAM, workspace], closed).stderr, /is not open \(MERGED\)/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
  assert.ok(!other.calls().some(call => call[2] === 'launch'))
})

test('review-upstream refuses a workspace of another repository, off the pull request branch, dirty, unpushed, or unknown to Orca', t => {
  const { run, calls } = setup(t)
  const wrongRepo = upstreamWorkspace(t, { remote: 'git@github.com:acme/other.git' })
  assert.match(run(['review-upstream', UPSTREAM, wrongRepo.workspace], UPSTREAM_READY).stderr, /is a checkout of github\.com\/acme\/other, not of github\.com\/acme\/lib/)
  const offBranch = upstreamWorkspace(t, { branch: 'other' })
  assert.match(run(['review-upstream', UPSTREAM, offBranch.workspace], UPSTREAM_READY).stderr, /is on other, not on fix-lib/)
  const dirty = upstreamWorkspace(t)
  writeFileSync(join(dirty.workspace, 'leftover.txt'), 'x')
  assert.match(run(['review-upstream', UPSTREAM, dirty.workspace], UPSTREAM_READY).stderr, /uncommitted changes/)
  const unpushed = upstreamWorkspace(t)
  unpushed.git('commit', '-q', '--allow-empty', '-m', 'more')
  assert.match(run(['review-upstream', UPSTREAM, unpushed.workspace], UPSTREAM_READY).stderr, /push/)
  const mainCheckout = upstreamWorkspace(t)
  mainCheckout.git('switch', '-q', '--detach')
  execFileSync('git', ['-C', mainCheckout.main, 'switch', '-q', 'fix-lib'])
  assert.match(run(['review-upstream', UPSTREAM, mainCheckout.main], UPSTREAM_READY).stderr, /is the main checkout of github\.com\/acme\/lib, which a person may be using/)
  const unknown = upstreamWorkspace(t)
  const notInOrca = { ...UPSTREAM_READY, 'orca worktree show': { stdout: { ok: false, error: { code: 'selector_not_found', message: 'selector_not_found' } }, code: 1 } }
  assert.match(run(['review-upstream', UPSTREAM, unknown.workspace], notInOrca).stderr, /is not an Orca workspace: open the fix from one/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('review-upstream refuses while an agent is busy in the workspace, and drops a reviewer whose prompt was not delivered', t => {
  const { run, calls, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const busy = { ...UPSTREAM_READY, 'orca agent list': ok({ agents: [{ paneKey: 'earlier:reviewer', state: 'working', title: 'Claude' }] }) }
  assert.match(run(['review-upstream', UPSTREAM, workspace], busy).stderr, /an agent is working in .* \(Claude\)/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
  const lost = { ...UPSTREAM_READY, 'orca agent launch': launched('not-delivered'), 'orca terminal close': ok({}) }
  assert.match(run(['review-upstream', UPSTREAM, workspace], lost).stderr, /prompt was not delivered \(not-delivered\)/)
  assert.ok(calls().some(call => call[1] === 'terminal' && call[2] === 'close'))
  assert.equal(state()?.upstream?.[UPSTREAM], undefined)
})

test('review-upstream refuses a pull request from a fork, whose branch is not on the repository', t => {
  const { run, calls } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const fork = { ...UPSTREAM_READY, 'gh pr view 7 --repo acme/lib': { stdout: { url: UPSTREAM, headRefName: 'fix-lib', state: 'OPEN', isCrossRepository: true } } }
  assert.match(run(['review-upstream', UPSTREAM, workspace], fork).stderr, /comes from a fork: review-upstream needs its branch on github\.com\/acme\/lib, so escalate the issue/)
  const url = 'https://gitlab.com/acme/lib/-/merge_requests/9'
  const gitlab = upstreamWorkspace(t, { remote: 'git@gitlab.com:acme/lib.git' })
  const forked = { ...UPSTREAM_READY, 'glab api projects/acme%2Flib/merge_requests/9': { stdout: { web_url: url, source_branch: 'fix-lib', state: 'opened', source_project_id: 2, target_project_id: 1 } } }
  assert.match(run(['review-upstream', url, gitlab.workspace], forked).stderr, /comes from a fork/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('review-upstream reads a relative workspace from where it ran, and a symlinked one as its real path', t => {
  const { run, tree } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const sub = join(tree, 'pkg')
  mkdirSync(sub)
  const fromCwd = run(['review-upstream', UPSTREAM, relative(sub, workspace)], UPSTREAM_READY, {}, sub)
  assert.equal(fromCwd.status, 0, fromCwd.stderr)
  assert.equal(fromCwd.json.workspace, workspace)
  const link = join(dirname(tree), 'link-to-fix')
  symlinkSync(workspace, link)
  const linked = run(['review-upstream', UPSTREAM, link], { ...UPSTREAM_READY, 'orca agent list': ok({ agents: [] }) })
  assert.equal(linked.status, 0, linked.stderr)
  assert.equal(linked.json.workspace, workspace)
})

test('a lost upstream launch stays on record as pending, and only --retry-launch relaunches it, as the same operation', t => {
  const { run, calls, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const lost = { ...UPSTREAM_READY, 'orca agent launch': { stdout: { ok: false, error: { message: 'reply lost', data: { operationId: 'op_9' } } }, code: 1 } }
  assert.match(run(['review-upstream', UPSTREAM, workspace], lost).stderr, /retry with --retry-launch op_9/)
  assert.deepEqual([state().upstream[UPSTREAM].pending, state().upstream[UPSTREAM].operationId], [true, 'op_9'])
  assert.deepEqual(run(['upstream'], UPSTREAM_READY).json.upstream.map(({ url, pending }) => [url, pending]), [[UPSTREAM, true]])
  const started = { ...UPSTREAM_READY, 'orca agent list': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working', title: 'Claude' }] }) }
  const retried = run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], started)
  assert.equal(retried.status, 0, retried.stderr)
  const launches = calls().filter(call => call[2] === 'launch')
  assert.deepEqual(launches.at(-1).slice(-3), ['--retry-launch', 'op_9', '--json'])
  assert.equal(state().upstream[UPSTREAM].pending, undefined)
  assert.equal(state().upstream[UPSTREAM].paneKey, 'tab:leaf')
  assert.match(run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], UPSTREAM_READY).stderr, /no lost launch of .* is on record/)
})

test('an upstream launch that names no pane is kept as pending and says where to look, not to run review-stop', t => {
  const { run, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const paneless = { ...UPSTREAM_READY, 'orca agent launch': ok({ outcome: { kind: 'terminal' }, prompt: { outcome: 'handed-to-terminal' } }) }
  const { stderr } = run(['review-upstream', UPSTREAM, workspace], paneless)
  assert.match(stderr, new RegExp(`a reviewer may still have started in ${literal(workspace)}, so look there in Orca before launching again`))
  assert.doesNotMatch(stderr, /review-stop/)
  assert.equal(state().upstream[UPSTREAM].pending, true)
  const relaunched = run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY)
  assert.equal(relaunched.status, 0, relaunched.stderr)
  assert.equal(state().upstream[UPSTREAM].pending, undefined)
})

const LOST_UPSTREAM = { ...UPSTREAM_READY, 'orca agent launch': { stdout: { ok: false, error: { message: 'reply lost', data: { operationId: 'op_9' } } }, code: 1 } }

test('a lost upstream launch refuses a fresh launch, another operation id, and another workspace, so it never starts a second reviewer', t => {
  const { run, calls } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const other = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace], LOST_UPSTREAM)
  const launches = () => calls().filter(call => call[2] === 'launch').length
  assert.equal(launches(), 1)
  assert.match(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).stderr, /was lost and may have started one: retry with --retry-launch op_9, never as a fresh launch/)
  assert.match(run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_1'], UPSTREAM_READY).stderr, /the lost launch of .* is op_9, not op_1/)
  assert.match(run(['review-upstream', UPSTREAM, other.workspace, '--retry-launch', 'op_9'], UPSTREAM_READY).stderr, new RegExp(`was in ${literal(workspace)}, not ${literal(other.workspace)}: retry it there`))
  assert.equal(launches(), 1)
})

test('a retried upstream launch trusts and launches the agent of the lost launch, whatever --agent says', t => {
  const { run, calls } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace, '--agent', 'grok'], LOST_UPSTREAM)
  const retried = run(['review-upstream', UPSTREAM, workspace, '--agent', 'cursor', '--retry-launch', 'op_9'], UPSTREAM_READY)
  assert.equal(retried.status, 0, retried.stderr)
  assert.equal(retried.json.agent, 'grok')
  const launch = calls().filter(call => call[2] === 'launch').at(-1)
  assert.equal(launch[launch.indexOf('--agent') + 1], 'grok')
  assert.equal(calls().filter(call => call[0] === 'grok').length, 2)
})

test('an upstream launch that fails with no operation to retry stays pending, and a fresh launch goes ahead only while no agent works there', t => {
  const { run, state } = setup(t)
  const { workspace, git } = upstreamWorkspace(t)
  const failed = { ...UPSTREAM_READY, 'orca agent launch': { stdout: { ok: false, error: { message: 'timed out' } }, code: 1 } }
  assert.match(run(['review-upstream', UPSTREAM, workspace], failed).stderr, /timed out/)
  assert.equal(state().upstream[UPSTREAM].pending, true)
  const started = { ...UPSTREAM_READY, 'orca agent list': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working', title: 'Claude' }] }) }
  assert.match(run(['review-upstream', UPSTREAM, workspace], started).stderr, /an agent is working in/)
  git('switch', '-q', '--detach')
  assert.match(run(['review-upstream', UPSTREAM, workspace], started).stderr, /an agent is working in/, 'a reviewer that left the branch is found before any advice to switch it back')
  git('switch', '-q', 'fix-lib')
  assert.equal(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).status, 0)
  assert.equal(state().upstream[UPSTREAM].pending, undefined)
})

test('upstream lists each pull request with its state, and forgets one once it was listed closed', t => {
  const { run, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const url = 'https://gitlab.com/acme/lib/-/merge_requests/9'
  const gitlab = upstreamWorkspace(t, { remote: 'git@gitlab.com:acme/lib.git' })
  const mergeRequest = mrState => ({ 'glab api projects/acme%2Flib/merge_requests/9': { stdout: { source_branch: 'fix-lib', state: mrState } } })
  assert.equal(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).status, 0)
  assert.equal(run(['review-upstream', url, gitlab.workspace], { ...UPSTREAM_READY, ...mergeRequest('opened') }).status, 0)
  const merged = { ...UPSTREAM_READY, ...mergeRequest('merged'), 'gh pr view 7 --repo acme/lib': { stdout: { headRefName: 'fix-lib', state: 'OPEN' } } }
  assert.deepEqual(run(['upstream'], merged).json.upstream.map(({ url, state }) => [url, state]), [[UPSTREAM, 'OPEN'], [url, 'merged']])
  assert.deepEqual(Object.keys(state().upstream), [UPSTREAM])
  assert.deepEqual(run(['upstream'], merged).json.upstream.map(({ url }) => url), [UPSTREAM])
})

test('a retried upstream launch accepts the workspace the lost reviewer may already have changed', t => {
  const { run } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace], LOST_UPSTREAM)
  writeFileSync(join(workspace, 'reviewer-edit.txt'), 'x')
  const started = { ...UPSTREAM_READY, 'orca agent list': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working', title: 'Claude' }] }) }
  const retried = run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], started)
  assert.equal(retried.status, 0, retried.stderr)
})

test('review-upstream refuses an agent Orca does not have, a workspace that is no checkout, and a link that is no pull request, before launching', t => {
  const { run, calls } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  assert.match(run(['review-upstream', UPSTREAM, workspace, '--agent', 'nope'], UPSTREAM_READY).stderr, /orca has no agent "nope"/)
  const noSkills = realpathSync(tempDir('resolve-home-'))
  t.after(() => rmSync(noSkills, { recursive: true }))
  assert.match(run(['review-upstream', UPSTREAM, workspace, '--agent', 'nope'], UPSTREAM_READY, { HOME: noSkills }).stderr, /orca has no agent "nope"/)
  assert.match(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY, { HOME: noSkills }).stderr, /the loop-review skill is not installed/)
  assert.match(run(['review-upstream', UPSTREAM, dirname(workspace)], UPSTREAM_READY).stderr, /is not a git checkout/)
  assert.match(run(['review-upstream', 'https://example.com/acme/lib/pull/7', workspace], UPSTREAM_READY).stderr, /is neither a GitHub pull request nor a GitLab merge request/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('a retried upstream launch that fails with no new operation keeps the lost one on record', t => {
  const { run, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace], LOST_UPSTREAM)
  const failed = { ...UPSTREAM_READY, 'orca agent launch': { stdout: { ok: false, error: { message: 'orca is restarting' } }, code: 1 } }
  assert.match(run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], failed).stderr, /orca is restarting/)
  assert.deepEqual([state().upstream[UPSTREAM].pending, state().upstream[UPSTREAM].operationId], [true, 'op_9'])
})

test('upstream keeps listing a pull request it cannot read, with why, next to the ones it can', t => {
  const { run, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  const url = 'https://gitlab.com/acme/lib/-/merge_requests/9'
  const gitlab = upstreamWorkspace(t, { remote: 'git@gitlab.com:acme/lib.git' })
  const mergeRequest = { 'glab api projects/acme%2Flib/merge_requests/9': { stdout: { source_branch: 'fix-lib', state: 'opened' } } }
  assert.equal(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).status, 0)
  assert.equal(run(['review-upstream', url, gitlab.workspace], { ...UPSTREAM_READY, ...mergeRequest }).status, 0)
  const gone = { ...mergeRequest, 'gh pr view 7 --repo acme/lib': { stdout: '', code: 1 } }
  const listed = run(['upstream'], gone)
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(listed.json.upstream.map(({ url, state }) => [url, state.replace(/ \(.*/, '')]), [[UPSTREAM, 'unknown'], [url, 'opened']])
  assert.match(listed.json.upstream[0].state, /gh pr view failed/)
  assert.deepEqual(Object.keys(state().upstream), [UPSTREAM, url])
})

test('a retried upstream launch replays the operation even after its reviewer merged the pull request or left the branch', t => {
  const { run, calls } = setup(t)
  const { workspace, git } = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace], LOST_UPSTREAM)
  git('switch', '-q', '--detach')
  const merged = { ...UPSTREAM_READY, 'gh pr view 7 --repo acme/lib': { stdout: { headRefName: 'fix-lib', state: 'MERGED' } } }
  const before = calls().length
  const retried = run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], merged)
  assert.equal(retried.status, 0, retried.stderr)
  assert.deepEqual(calls().slice(before).filter(call => call[0] === 'gh' || call[2] === 'show' || call[1] === 'agent' && call[2] === 'list'), [])
})

test('upstream keeps a lost launch of a merged pull request on record, so it can still be replayed', t => {
  const { run, state } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  run(['review-upstream', UPSTREAM, workspace], LOST_UPSTREAM)
  const merged = { ...UPSTREAM_READY, 'gh pr view 7 --repo acme/lib': { stdout: { headRefName: 'fix-lib', state: 'MERGED' } } }
  assert.deepEqual(run(['upstream'], merged).json.upstream.map(({ url, state }) => [url, state]), [[UPSTREAM, 'MERGED']])
  assert.equal(state().upstream[UPSTREAM].operationId, 'op_9')
  const retried = run(['review-upstream', UPSTREAM, workspace, '--retry-launch', 'op_9'], merged)
  assert.equal(retried.status, 0, retried.stderr)
  run(['upstream'], merged)
  assert.equal(state().upstream[UPSTREAM], undefined)
})

const OTHER_MR = 'https://gitlab.com/acme/api/-/merge_requests/6'
const THIRD_MR = 'https://gitlab.com/acme/api/-/merge_requests/7'
const reviewOf = (url, pane, fields = {}) => ({ ...RUNNING, url, paneKey: pane, terminal: `term_${pane}`, tree: `/reviews/${pane}`, startedAt: Date.now(), ...fields })
const twoRunning = (a = {}, b = {}) => ({ [MR]: reviewOf(MR, 'a', a), [OTHER_MR]: reviewOf(OTHER_MR, 'b', b) })
const agentsIn = states => ok({ agents: Object.entries(states).map(([paneKey, state]) => ({ paneKey, state, lastAssistantMessage: null, updatedAt: Date.now() - SETTLED_MS })) })
const recorded = (issue, fields = {}) => ({ issue, head: `fix-${issue}`, reviewed: false, ...fields })

test('next hands out another issue while a review runs, and never the one under review', t => {
  const { run, state, setState } = setup(t)
  setState({ running: { [MR]: reviewOf(MR, 'a') }, pullRequests: { [MR]: recorded(2) } })
  const { status, json, stderr } = run(['next'], GITLAB_NEXT)
  assert.equal(status, 0, stderr)
  assert.equal(json.next.number, 4)
  assert.deepEqual(json.reviewing, [MR])
  assert.deepEqual(state().pullRequests[MR], recorded(2), 'a pull request its reviewer just merged stays on record until review-done')
})

test('next still refuses a pull request nobody reviews while another review runs', t => {
  const { run, setState } = setup(t)
  setState({ running: { [MR]: reviewOf(MR, 'a') }, pullRequests: { [MR]: recorded(2), [OTHER_MR]: recorded(4) } })
  const replies = { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/merge_requests': { stdout: [{ iid: 6, web_url: OTHER_MR }] }, 'glab api projects/acme%2Fapi/merge_requests/6/closes_issues': { stdout: [{ iid: 4, project_id: 42 }] } }
  assert.match(run(['next'], replies).stderr, /merge_requests\/6 \(closes #4\) was opened by this run and is not reviewed yet/)
})

test('a goal has not run out of units while one is still in review', t => {
  const { run, state, setState } = setup(t)
  setState({ scope: [2], goal: { text: 'g', doneWhen: 'd' }, running: { [MR]: reviewOf(MR, 'a') }, pullRequests: { [MR]: recorded(2) } })
  const { json } = run(['next'], GITLAB_NEXT)
  assert.deepEqual([json.next, json.reviewing], [null, [MR]])
  assert.equal(state().goal.drained, undefined)
})

test('a second review starts beside the first, and a third is refused', t => {
  const { run, state, setState, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), running: { [OTHER_MR]: reviewOf(OTHER_MR, 'b') } })
  const second = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(second.status, 0, second.stderr)
  assert.deepEqual(Object.keys(state().running).sort(), [MR, OTHER_MR])
  assert.equal(state().running[OTHER_MR].terminal, 'term_b')
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /merge_requests\/5 is still running/)
  setState({ ...state(), running: { [OTHER_MR]: reviewOf(OTHER_MR, 'b'), [THIRD_MR]: reviewOf(THIRD_MR, 'c') } })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /2 reviews are running .+ the most a run keeps at once/)
})

const waitingTree = (t, ...pids) => {
  const tree = realpathSync(tempDir('waiting-'))
  t.after(() => rmSync(tree, { recursive: true }))
  execFileSync('git', ['init', '-q', tree])
  const waiting = join(tree, '.git', 'loop-review', 'waiting')
  mkdirSync(waiting, { recursive: true })
  for (const pid of pids) writeFileSync(join(waiting, String(pid)), '')
  return tree
}
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid

test('a reviewer that only waits leaves its slot to another review', t => {
  const { run, state, setState, onPullRequest } = setup(t)
  onPullRequest()
  const base = state()
  const start = running => {
    setState({ ...base, running })
    return run(['review', MR], READY_TO_LAUNCH)
  }
  const two = tree => ({ [OTHER_MR]: reviewOf(OTHER_MR, 'b', { tree }), [THIRD_MR]: reviewOf(THIRD_MR, 'c') })
  for (const notWaiting of [deadPid(), 0, 'x']) {
    assert.match(start(two(waitingTree(t, notWaiting))).stderr, /2 reviews are running .+ the most a run keeps at once/, `pid ${notWaiting}`)
  }
  const started = start(two(waitingTree(t, 1e9, process.pid)))
  assert.equal(started.status, 0, started.stderr)
  assert.deepEqual(Object.keys(state().running).sort(), [MR, OTHER_MR, THIRD_MR])
})

test('a fifth review is refused even when all the others only wait', t => {
  const { run, state, setState, onPullRequest } = setup(t)
  onPullRequest()
  const base = state()
  const tree = waitingTree(t, process.pid)
  const waiting = count => Object.fromEntries(Array.from({ length: count }, (_, index) => `${MR}${index}`).map((url, index) => [url, reviewOf(url, `w${index}`, { tree })]))
  setState({ ...base, running: waiting(4) })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /4 reviews are running/)
  setState({ ...base, running: waiting(3) })
  const fourth = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(fourth.status, 0, fourth.stderr)
})

test('review-wait names the pull requests a free slot can take', t => {
  const { run, setState } = setup(t)
  const tree = waitingTree(t, process.pid)
  const polled = { 'orca agent list': agentsIn({ a: 'working', b: 'working' }), 'orca terminal show': ALIVE }
  const onForge = state => ({ ...polled, 'glab api': { stdout: JSON.stringify({ source_branch: 'fix', sha: 'abc', state, source_project_id: 1, target_project_id: 1 }) } })
  const working = onForge('opened')
  const wait = (value, replies = working) => {
    setState(value)
    return run(['review-wait', '--max-seconds', '0'], replies).json.reviewNext
  }
  const pullRequests = { [MR]: recorded(2), [OTHER_MR]: recorded(4), [THIRD_MR]: recorded(5) }
  assert.deepEqual(wait({ running: twoRunning({ tree }), pullRequests }), [THIRD_MR])
  assert.equal(wait({ running: twoRunning(), pullRequests }), undefined, 'both work')
  const reviewedTimes = count => ({ running: twoRunning({ tree }), pullRequests, reviews: { [THIRD_MR]: count } })
  assert.deepEqual(wait(reviewedTimes(2)), [THIRD_MR])
  assert.equal(wait(reviewedTimes(3)), undefined, 'no review left')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests: { ...pullRequests, [THIRD_MR]: recorded(5, { reviewed: true }) } }), undefined, 'reviewed')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests: { ...pullRequests, [THIRD_MR]: recorded(5, { waitingOn: 'CI' }) } }), undefined, 'waits for CI by itself')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests, stopped: { url: THIRD_MR } }), undefined, 'a stopped review comes first')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests }, { ...working, 'orca agent list': agentsIn({ a: 'waiting', b: 'working' }) }), undefined, 'a finished review comes first')
  const lostLaunch = reviewOf(OTHER_MR, 'a', { tree, pending: true, operationId: 'op-7' })
  assert.equal(wait({ running: { ...twoRunning({ tree }), [OTHER_MR]: lostLaunch }, pullRequests }), undefined, 'a lost launch is retried first')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests }, { ...working, ...ORCA_DOWN }), undefined, 'an Orca blip is waited out first')
  assert.equal(wait({ running: twoRunning({ tree }), pullRequests }, polled), undefined, 'the forge cannot be read')
  for (const state of ['closed', 'merged']) assert.equal(wait({ running: twoRunning({ tree }), pullRequests }, onForge(state)), undefined, state)
})

test('review-wait returns the review that finished, whichever it is, and names the ones left', t => {
  const { run, setState } = setup(t)
  setState({ running: twoRunning() })
  const wait = states => run(['review-wait', '--max-seconds', '0'], { 'orca agent list': agentsIn(states), 'orca terminal show': ALIVE }).json
  assert.deepEqual(wait({ a: 'working', b: 'working' }), { state: 'working', final: false, reviewing: [MR, OTHER_MR] })
  for (const [states, url, left] of [[{ a: 'waiting', b: 'working' }, MR, OTHER_MR], [{ a: 'working', b: 'waiting' }, OTHER_MR, MR]]) {
    const finished = wait(states)
    assert.deepEqual([finished.url, finished.state, finished.final, finished.reviewing], [url, 'waiting', true, [left]])
  }
})

test('review-wait keeps an Orca outage on every review it could not read', t => {
  const { run, state, setState } = setup(t)
  setState({ running: twoRunning() })
  run(['review-wait', '--max-seconds', '0'], ORCA_DOWN)
  assert.deepEqual(Object.values(state().running).map(({ failingSince }) => typeof failingSince), ['number', 'number'])
  run(['review-wait', '--max-seconds', '0'], { 'orca agent list': agentsIn({ a: 'working', b: 'working' }), 'orca terminal show': ALIVE })
  assert.deepEqual(Object.values(state().running).map(({ failingSince }) => failingSince), [undefined, undefined])
})

test('review-stop stops the review it is given, keeps the other, and never drops a verdict', t => {
  const { run, calls, state, setState } = setup(t)
  setState({ running: twoRunning() })
  const replies = { 'orca agent list': agentsIn({ a: 'working', b: 'waiting' }), 'orca terminal show': ALIVE, 'orca terminal list': ok({ terminals: [] }), 'orca terminal read': ok({ terminal: { tail: [] } }), 'orca terminal close': ok({}) }
  assert.match(run(['review-stop'], replies).stderr, /2 reviews are running: name the one to stop/)
  assert.match(run(['review-stop', THIRD_MR], replies).stderr, /no review of .+7 is on record/)
  assert.equal(run(['review-stop', `${OTHER_MR}/`], replies).json.url, OTHER_MR)
  assert.deepEqual(calls().filter(call => call[2] === 'close').map(call => call[4]), ['term_b'])
  assert.deepEqual([Object.keys(state().running), state().stopped.url], [[MR], OTHER_MR])
  assert.match(run(['review-stop', MR], replies).stderr, /merge_requests\/6 is already stopped: act on it/)
  assert.equal(state().stopped.url, OTHER_MR)
  const shown = run(['review-state'], replies).json
  assert.deepEqual([shown.url, shown.state, shown.reviewing], [OTHER_MR, 'stopped', [MR]])
})

test('settle refuses the pull request under review and settles another', t => {
  const { run, state, setState } = setup(t)
  setState({ running: { [MR]: reviewOf(MR, 'a') }, pullRequests: { [MR]: recorded(2), [OTHER_MR]: recorded(4) } })
  assert.match(run(['settle', MR], {}).stderr, /merge_requests\/5 is still running/)
  assert.equal(run(['settle', OTHER_MR], {}).status, 0)
  assert.equal(state().pullRequests[OTHER_MR].reviewed, true)
})

test('a run saved with its one review in the old format goes on with it', t => {
  const { tree, run, state } = setup(t)
  mkdirSync(join(tree, '.git', 'autonomous'))
  writeFileSync(join(tree, '.git', 'autonomous', 'state.json'), JSON.stringify({ review: reviewOf(MR, 'a'), reviews: { [MR]: 1 }, pullRequests: { [MR]: recorded(2) } }))
  assert.equal(run(['next'], GITLAB_NEXT).json.next.number, 4)
  assert.deepEqual([state().review, Object.keys(state().running)], [undefined, [MR]])
})

test('two short Orca failures far apart are not one long outage', t => {
  const { run, state, setState } = setup(t)
  const minutesAgo = minutes => Date.now() - minutes * 60 * 1000
  const failing = fields => setState({ running: twoRunning({}, fields) })
  const wait = () => run(['review-wait', '--max-seconds', '0'], ORCA_DOWN).json
  failing({ failingSince: minutesAgo(30), failedAt: minutesAgo(30) })
  assert.equal(wait().final, false)
  assert.ok(state().running[OTHER_MR].failingSince > minutesAgo(1))
  failing({ failingSince: minutesAgo(6), failedAt: minutesAgo(1) })
  const outage = wait()
  assert.deepEqual([outage.url, outage.state, outage.final], [OTHER_MR, 'unreachable', false], 'a blip on one review is waited out before the other ends the wait')
  setState({ running: twoRunning({ failingSince: minutesAgo(6), failedAt: minutesAgo(1) }, { failingSince: minutesAgo(30), failedAt: minutesAgo(30) }) })
  const own = wait()
  assert.deepEqual([own.url, own.final], [MR, false], 'each review keeps its own outage')
})

test('each review has its own 8 hour cap', t => {
  const { run, setState } = setup(t)
  setState({ running: twoRunning({}, { startedAt: Date.now() - 8 * 60 * 60 * 1000 - 5000 }) })
  const { url, timedOut } = run(['review-wait', '--max-seconds', '0'], { 'orca agent list': agentsIn({ a: 'working', b: 'working' }), 'orca terminal show': ALIVE }).json
  assert.deepEqual([url, timedOut], [OTHER_MR, true])
})

test('a finished review is returned before one Orca cannot read', t => {
  const { run, setState } = setup(t)
  setState({ running: twoRunning({ failingSince: Date.now() - 6 * 60 * 1000, failedAt: Date.now() - 1000 }) })
  const replies = { 'orca agent list': agentsIn({ b: 'waiting' }), 'orca terminal show': ALIVE, 'orca terminal show --terminal term_a': ORCA_DOWN['orca agent list'] }
  const { url, state, reviewing } = run(['review-wait', '--max-seconds', '0'], replies).json
  assert.deepEqual([url, state, reviewing], [OTHER_MR, 'waiting', [MR]])
})

test('a lost launch is never retried for another pull request', t => {
  const { run, calls, state, setState, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), running: { [OTHER_MR]: reviewOf(OTHER_MR, 'b', { pending: true, operationId: 'op-7' }) } })
  assert.match(run(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH).stderr, /merge_requests\/5 has no lost launch to retry/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
})

test('what happens to one review leaves the other on record', t => {
  const { run, state, setState, onPullRequest, reviewTree } = setup(t)
  onPullRequest()
  const other = reviewOf(OTHER_MR, 'b')
  setState({ ...state(), running: { [OTHER_MR]: other } })
  assert.match(run(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('not-delivered'), 'orca terminal close': ok({}) }).stderr, /prompt was not delivered/)
  assert.deepEqual(state().running, { [OTHER_MR]: other })
  setState({ running: { [MR]: { ...ORPHAN, tree: reviewTree, startedAt: Date.now() }, [OTHER_MR]: other } })
  const replies = { 'orca agent list': agentsIn({ 'tab:leaf': 'working', b: 'working' }), [`orca agent list --worktree path:${reviewTree}`]: agentsIn({ 'tab:leaf': 'working' }), 'orca terminal list': ok({ terminals: [{ handle: 'term_9', tabId: 'tab', leafId: 'leaf' }] }), 'orca terminal show': ALIVE }
  run(['review-wait', '--max-seconds', '0'], replies)
  assert.deepEqual([state().running[MR].terminal, state().running[OTHER_MR]], ['term_9', other])
})

test('a new review waits until the stopped one is acted on', t => {
  const { run, state, setState, onPullRequest } = setup(t)
  onPullRequest()
  setState({ ...state(), stopped: { url: OTHER_MR } })
  assert.match(run(['review', MR], READY_TO_LAUNCH).stderr, /merge_requests\/6 stopped and was not acted on yet/)
})

test('adding a unit while a review runs spends no refill', t => {
  const { run, state, setState } = setup(t)
  setState({ scope: [2], goal: { text: 'g', doneWhen: 'd', drained: true }, running: { [MR]: reviewOf(MR, 'a') } })
  assert.equal(run(['scope', '--add', '3'], GITLAB_NEXT).status, 0)
  assert.equal(state().goal.refills, undefined)
})

test('a review Orca cannot read does not end the wait for the other one', t => {
  const { run, calls, setState } = setup(t)
  const down = ORCA_DOWN['orca agent list']
  const unreadable = () => ({ failingSince: Date.now() - 6 * 60 * 1000, failedAt: Date.now() - 1000 })
  const polls = pane => calls().filter(call => call[2] === 'show' && call[4] === `term_${pane}`).length
  setState({ running: twoRunning(unreadable()) })
  const replies = { 'orca agent list': agentsIn({ b: 'working' }), 'orca terminal show': ALIVE, 'orca terminal show --terminal term_a': down }
  const waited = run(['review-wait', '--max-seconds', '5'], replies).json
  assert.deepEqual([waited.url, waited.state, waited.final, waited.reviewing], [MR, 'unreachable', false, [OTHER_MR]])
  assert.ok(polls('b') > 1, 'the healthy review is polled until the wait ends')
  setState({ running: twoRunning({ pending: true, operationId: 'op-7' }) })
  const polled = polls('b')
  const lost = run(['review-wait', '--max-seconds', '5'], replies).json
  assert.deepEqual([lost.url, lost.state, lost.final], [MR, 'launching', false])
  assert.ok(polls('b') - polled > 1, 'a lost launch does not end the wait either')
  setState({ running: twoRunning({ pending: true }) })
  const beforeAmbiguous = polls('b')
  const crowd = { ...replies, 'orca agent list --worktree path:/reviews/a': agentsIn({ x: 'working', y: 'working' }) }
  const ambiguous = run(['review-wait', '--max-seconds', '5'], crowd).json
  assert.deepEqual([ambiguous.url, ambiguous.state, ambiguous.final], [MR, 'ambiguous', false])
  assert.ok(polls('b') - beforeAmbiguous > 1, 'an ambiguous launch does not end the wait either')
  setState({ running: twoRunning(unreadable(), unreadable()) })
  const before = calls().length
  assert.equal(run(['review-wait', '--max-seconds', '10'], ORCA_DOWN).json.final, true)
  assert.equal(calls().length - before, 2, 'with nothing left to wait for, one poll is enough')
})

test('review-wait polls until one review is final, and not after', t => {
  const { run, calls, setState } = setup(t)
  const polls = () => calls().filter(call => call[2] === 'show' && call[4] === 'term_b').length
  setState({ running: twoRunning() })
  run(['review-wait', '--max-seconds', '5'], { 'orca agent list': agentsIn({ a: 'working', b: 'working' }), 'orca terminal show': ALIVE })
  assert.ok(polls() > 1, 'working reviews are polled until the wait ends')
  const polled = polls()
  run(['review-wait'], { 'orca agent list': agentsIn({ a: 'waiting', b: 'working' }), 'orca terminal show': ALIVE })
  assert.equal(polls() - polled, 1, 'a finished review is returned at once')
})

test('review-stop says when no review is on record', t => {
  const { run } = setup(t)
  assert.match(run(['review-stop'], {}).stderr, /no review is on record/)
})

test('a lost launch is returned before a review Orca cannot read', t => {
  const { run, setState } = setup(t)
  const unreadable = { failingSince: Date.now() - 6 * 60 * 1000, failedAt: Date.now() - 1000 }
  setState({ running: twoRunning(unreadable, { pending: true, operationId: 'op-7' }) })
  const { url, state, final } = run(['review-wait', '--max-seconds', '10'], ORCA_DOWN).json
  assert.deepEqual([url, state, final], [OTHER_MR, 'launching', true])
  setState({ running: twoRunning(unreadable, { pending: true }) })
  const replies = { 'orca agent list': agentsIn({}), 'orca terminal show': ORCA_DOWN['orca agent list'] }
  const starting = run(['review-wait', '--max-seconds', '0'], replies).json
  assert.deepEqual([starting.url, starting.state, starting.final], [MR, 'unreachable', false], 'a launch still starting is waited for')
})

test('review-state reports the healthy review while Orca cannot read the other', t => {
  const { run, setState } = setup(t)
  setState({ running: twoRunning() })
  const replies = { 'orca agent list': agentsIn({ b: 'waiting' }), 'orca terminal show': ALIVE, 'orca terminal show --terminal term_a': ORCA_DOWN['orca agent list'] }
  const shown = run(['review-state'], replies)
  assert.equal(shown.status, 0, shown.stderr)
  assert.deepEqual([shown.json.url, shown.json.state, shown.json.reviewing], [OTHER_MR, 'waiting', [MR]])
})

const STOP_HOOK = join(import.meta.dirname, 'stop-hook.mjs')
const stopHook = ({ session = 'chat-1', cwd, project, input }) => {
  const { stdout, status } = spawnSync(process.execPath, [STOP_HOOK], { encoding: 'utf8', input: input ?? JSON.stringify({ session_id: session, cwd }), env: { ...process.env, CLAUDE_PROJECT_DIR: project ?? '' } })
  assert.equal(status, 0)
  return stdout ? JSON.parse(stdout) : null
}

test('the chat that works a run cannot end its turn while the run has work left', t => {
  const { tree, run, setState } = setup(t)
  const held = [
    [{ current: { issue: 7 } }, /issue #7 is in hand/],
    [{ running: { [MR]: reviewOf(MR, 'a') } }, /in review: .+merge_requests\/5/],
    [{ running: { [MR]: reviewOf(MR, 'a') }, pullRequests: { [MR]: recorded(2) } }, /in review: .+merge_requests\/5/],
    [{ stopped: { url: MR } }, /verdict on .+5 is not acted on/],
    [{ goal: { text: 'cheaper', doneWhen: 'it costs less' } }, /the goal "cheaper" is not closed \(check that it costs less/],
    [{ pullRequests: { [MR]: recorded(2) } }, /not reviewed or settled: .+5/],
    [{ scope: [2], queued: true }, /not picked up yet/]
  ]
  for (const [state, why] of held) {
    setState({ ...state, session: 'chat-1' })
    const { decision, reason } = stopHook({ cwd: tree })
    assert.equal(decision, 'block')
    assert.match(reason, why)
    assert.equal(stopHook({ cwd: tree, session: 'chat-2' }), null, 'another chat in this checkout is free')
    assert.equal(stopHook({ cwd: tmpdir(), project: tree }).decision, 'block', 'a chat that moved to another folder is still held')
    assert.equal(run(['pause'], {}).json.left.length, 1)
    assert.equal(stopHook({ cwd: tree }), null)
  }
  setState({ session: 'chat-1', scope: [2], reviews: { [MR]: 1 }, upstream: { [UPSTREAM]: { agent: 'claude' } }, pullRequests: { [MR]: recorded(2, { reviewed: true }) } })
  assert.equal(stopHook({ cwd: tree }), null)
})

test('the stop hook never holds a chat it cannot read a run for', t => {
  const { tree, setState } = setup(t)
  assert.equal(stopHook({ cwd: tree }), null)
  assert.equal(stopHook({ cwd: tmpdir() }), null)
  assert.equal(stopHook({ input: 'not json' }), null)
  setState({ current: { issue: 7 } })
  assert.equal(stopHook({ input: JSON.stringify({ cwd: tree }) }), null, 'a run and a chat that both lack an id do not match')
  writeFileSync(join(tree, '.git', 'autonomous', 'state.json'), '{ damaged')
  assert.equal(stopHook({ cwd: tree }), null)
})

test('a run belongs to the chat that last changed it, until it is paused or over', t => {
  const { tree, run, state } = setup(t)
  const as = session => ({ CLAUDE_CODE_SESSION_ID: session })
  assert.equal(run(['scope', '2'], GITLAB_NEXT, as('chat-1')).status, 0)
  assert.equal(stopHook({ cwd: tree }).decision, 'block', 'a scope no issue was picked from is work left')
  assert.equal(run(['next'], GITLAB_NEXT, as('chat-1')).json.next.number, 2)
  assert.equal(stopHook({ cwd: tree }).decision, 'block')
  run(['next'], GITLAB_NEXT, as('chat-2'))
  assert.equal(stopHook({ cwd: tree }), null)
  assert.equal(stopHook({ cwd: tree, session: 'chat-2' }).decision, 'block')
  run(['pause'], {}, as('chat-2'))
  assert.equal(state().session, null)
  assert.equal(state().current.issue, 2, 'a paused run keeps its place')
  run(['scope', '3'], GITLAB_NEXT, as('chat-2'))
  assert.equal(run(['next'], GITLAB_NEXT, as('chat-2')).json.next, null)
  assert.equal(stopHook({ cwd: tree, session: 'chat-2' }), null)
})

test('the stop hook names a pause command that works from any folder', t => {
  const { tree, setState, state } = setup(t)
  setState({ session: 'chat-1', current: { issue: 7 } })
  const [, command] = stopHook({ cwd: tmpdir(), project: tree }).reason.match(/`(.+)`/)
  const paused = spawnSync('sh', ['-c', command], { cwd: tmpdir(), encoding: 'utf8' })
  assert.equal(paused.status, 0, paused.stderr)
  assert.equal(state().session, null)
})

test('a command without a chat id, as other agents run it, holds no chat', t => {
  const { tree, run, state, setState } = setup(t)
  setState({ session: 'chat-1' })
  assert.equal(run(['next'], GITLAB_NEXT).status, 0)
  assert.equal(state().session, null)
  assert.equal(stopHook({ cwd: tree }), null)
})

test('setting a scope leaves its issues to be picked up, and closing the goal clears that', t => {
  const { run, state } = setup(t)
  run(['scope', '--all'], {})
  assert.equal(state().queued, true)
  run(['goal', 'cheaper', '--done-when', 'it costs less'], {})
  run(['scope', '--add', '2'], {})
  assert.equal(state().queued, true)
  run(['goal', '--done'], {})
  assert.equal(state().queued, false)
})

test('looking at a run never takes it from the chat that owns it, or resumes a paused one', t => {
  const { tree, run, state, setState } = setup(t)
  const looks = [
    [['review-state'], { running: { [MR]: reviewOf(MR, 'a') } }, {}, saved => assert.ok(onlyReview(saved).failingSince)],
    [['review-state'], { running: { [MR]: { ...reviewOf(MR, 'a'), failingSince: 1, failedAt: 1 } } }, { 'orca agent list': ok({ agents: [{ paneKey: reviewOf(MR, 'a').paneKey, state: 'working', updatedAt: Date.now() }] }), 'orca terminal show': ALIVE }, saved => assert.equal(onlyReview(saved).failingSince, undefined)],
    [['review-wait', '--max-seconds', '0'], { running: { [MR]: { ...ORPHAN, startedAt: Date.now() } } }, {
      [`orca agent list --worktree path:${tree}`]: ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
      'orca agent list --json': reviewer('working'),
      'orca terminal list': ok({ terminals: [{ handle: 'term_9', tabId: 'tab', leafId: 'leaf' }] }),
      'orca terminal show': ALIVE
    }, saved => assert.equal(onlyReview(saved).adopted, true)],
    [['upstream'], { upstream: { [UPSTREAM]: { agent: 'claude' } } }, { 'gh pr view 7 --repo acme/lib': { stdout: { headRefName: 'fix-lib', state: 'MERGED' } } }, saved => assert.deepEqual(saved.upstream, {})]
  ]
  for (const [args, saved, replies, changed] of looks) {
    for (const session of ['chat-1', null]) {
      setState({ ...saved, session })
      const looked = run(args, replies, { CLAUDE_CODE_SESSION_ID: 'chat-2' })
      assert.equal(looked.status, 0, looked.stderr)
      changed(state())
      assert.equal(state().session, session, args[0])
    }
  }
})

test('listing upstream reviews writes nothing when none of them ended', t => {
  const { run, state } = setup(t)
  assert.deepEqual(run(['upstream'], {}).json, { upstream: [] })
  assert.equal(state(), null)
})

test('the hook command in SKILL.md runs the stop hook, and lets the turn end once the skill is gone', t => {
  const { tree, setState } = setup(t)
  setState({ session: 'chat-1', current: { issue: 7 } })
  const skill = join(import.meta.dirname, '..')
  const [, command] = readFileSync(join(skill, 'SKILL.md'), 'utf8').match(/^ +command: '(.+)'$/m)
  const hook = root => spawnSync('sh', ['-c', command], { encoding: 'utf8', input: JSON.stringify({ session_id: 'chat-1', cwd: tree }), env: { ...process.env, CLAUDE_PLUGIN_ROOT: root } })
  assert.equal(JSON.parse(hook(skill).stdout).decision, 'block')
  const gone = hook(join(tree, 'removed'))
  assert.deepEqual([gone.status, gone.stdout, gone.stderr], [0, '', ''])
})

const launchedAgent = calls => {
  const launch = calls().findLast(call => call[2] === 'launch')
  return launch[launch.indexOf('--agent') + 1]
}

test('the reviewer of the run is saved, and reviews use it unless --agent names another', t => {
  const { run, calls, onPullRequest } = setup(t)
  const { workspace } = upstreamWorkspace(t)
  assert.deepEqual(run(['reviewer'], READY_TO_LAUNCH).json, { reviewer: 'claude' }, 'claude until the run names one')
  assert.deepEqual(run(['reviewer', 'grok'], READY_TO_LAUNCH).json, { reviewer: 'grok' })
  assert.deepEqual(run(['reviewer'], READY_TO_LAUNCH).json, { reviewer: 'grok' })
  assert.equal(run(['review-upstream', UPSTREAM, workspace, '--agent', 'claude'], UPSTREAM_READY).status, 0)
  assert.equal(launchedAgent(calls), 'claude')
  assert.equal(run(['review-upstream', UPSTREAM, workspace], UPSTREAM_READY).status, 0)
  assert.equal(launchedAgent(calls), 'grok')
  onPullRequest()
  const { status, stderr } = run(['review', MR], READY_TO_LAUNCH)
  assert.equal(status, 0, stderr)
  assert.equal(launchedAgent(calls), 'grok')
})

test('a retried launch keeps the agent and prompt of the lost launch, whatever reviewer the run has now', t => {
  const { run, calls, onPullRequest } = setup(t)
  onPullRequest()
  run(['review', MR, '--agent', 'grok', '--command', '/acme-review'], LOST_LAUNCH)
  assert.equal(run(['reviewer', 'claude'], READY_TO_LAUNCH).status, 0)
  const retried = run(['review', MR, '--agent', 'cursor', '--retry-launch', 'op-7'], READY_TO_LAUNCH)
  assert.equal(retried.status, 0, retried.stderr)
  assert.deepEqual([retried.json.agent, retried.json.prompt], ['grok', `/acme-review ${MR}`])
  assert.equal(launchedAgent(calls), 'grok')
})

test('a reviewer Orca does not have is refused and leaves the saved one', t => {
  const { run } = setup(t)
  assert.equal(run(['reviewer', 'grok'], READY_TO_LAUNCH).status, 0)
  assert.match(run(['reviewer', 'cursor'], READY_TO_LAUNCH).stderr, /orca has no agent "cursor"; installed: claude, grok/)
  assert.match(run(['reviewer', ''], READY_TO_LAUNCH).stderr, /orca has no agent ""; installed: claude, grok/)
  assert.deepEqual(run(['reviewer'], READY_TO_LAUNCH).json, { reviewer: 'grok' })
})

test('the saved reviewer lasts as long as its run', t => {
  const { run } = setup(t)
  const reviewerAfter = (...args) => {
    assert.equal(run(['goal', 'g', '--done-when', 'd'], READY_TO_LAUNCH).status, 0)
    assert.equal(run(['reviewer', 'grok'], READY_TO_LAUNCH).status, 0)
    const { status, stderr } = run(args, READY_TO_LAUNCH)
    assert.equal(status, 0, stderr)
    return run(['reviewer'], READY_TO_LAUNCH).json.reviewer
  }
  assert.equal(reviewerAfter('goal', 'g', '--done-when', 'sharper'), 'grok', 'the same goal is the same run')
  assert.equal(reviewerAfter('scope', '4', '--add'), 'grok')
  assert.equal(reviewerAfter('goal', 'other', '--done-when', 'd'), 'claude')
  assert.equal(reviewerAfter('goal', '--done'), 'claude')
  assert.equal(reviewerAfter('scope', '4'), 'claude')
  assert.equal(reviewerAfter('scope', '--all'), 'claude')
})

test('review-stop leaves alone a reviewer that review-wait would keep waiting for', t => {
  const notFinal = { working: reviewer('working'), idle: reviewer('done', 'Pushed the fix.'), starting: ok({ agents: [] }) }
  for (const [reviewerIs, agents] of Object.entries(notFinal)) {
    const { run, setState, state, calls } = setup(t)
    setState({ review: { ...RUNNING, startedAt: Date.now() } })
    const replies = { 'orca agent list': agents, 'orca terminal show': ALIVE }
    assert.equal(run(['review-wait', '--max-seconds', '0'], replies).json.final, false, reviewerIs)
    const { stderr } = run(['review-stop'], replies)
    assert.match(stderr, new RegExp(`the reviewer of .+ is ${reviewerIs}: run review-wait until it is final, or pass --force`))
    assert.ok(!calls().some(call => call[0] === 'orca' && call[2] === 'close'), reviewerIs)
    assert.equal(onlyReview(state()).terminal, 'term_1', reviewerIs)
  }
})

test('a wait that just began is not a verdict, and does not close the reviewer', t => {
  const { run, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  for (const asks of ['waiting', 'blocked']) {
    const replies = { 'orca agent list': reviewer(asks, null, JUST_BEGAN_MS), 'orca terminal show': ALIVE }
    const { state, final } = run(['review-wait', '--max-seconds', '0'], replies).json
    assert.deepEqual([state, final], ['working', false], asks)
    assert.match(run(['review-stop'], replies).stderr, /is working: run review-wait/, asks)
  }
})
