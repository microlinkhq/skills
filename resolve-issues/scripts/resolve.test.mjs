import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const RESOLVE = join(import.meta.dirname, 'resolve.mjs')

const FAKE_BIN = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs')
const name = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
const line = [name, ...args].join(' ')
appendFileSync(process.env.FAKE_LOG, JSON.stringify([name, ...args]) + '\\n')
const replies = JSON.parse(readFileSync(process.env.FAKE_REPLIES, 'utf8'))
const key = Object.keys(replies).filter(prefix => line.startsWith(prefix)).sort((a, b) => b.length - a.length)[0]
if (!key) { process.stderr.write('no fake reply for ' + line); process.exitCode = 2 } else {
  const { stdout = '', code = 0 } = replies[key]
  process.stdout.write(typeof stdout === 'string' ? stdout : JSON.stringify(stdout))
  process.exitCode = code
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'resolve-cli-')))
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
  const stateFile = join(tree, '.git', 'resolve-issues', 'state.json')
  const repliesFile = join(root, 'replies.json')
  const resolve = (args, replies, env = {}) => {
    writeFileSync(repliesFile, JSON.stringify(replies))
    const result = spawnSync(process.execPath, [RESOLVE, ...args], {
      cwd: tree,
      encoding: 'utf8',
      timeout: CLI_TIMEOUT_MS,
      env: {
        ...gitEnv,
        HOME: home,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_LOG: log,
        FAKE_REPLIES: repliesFile,
        RESOLVE_ISSUES_POLL_MS: '1',
        ...env
      }
    })
    return { ...result, json: result.status === 0 ? JSON.parse(result.stdout) : null }
  }
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const state = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null)
  const setState = value => {
    mkdirSync(join(stateFile, '..'), { recursive: true })
    writeFileSync(stateFile, JSON.stringify({ review: null, stopped: null, reviews: {}, ...value }))
  }
  return { tree, home, bin, git, resolve, calls, state, setState }
}

const ok = result => ({ stdout: { ok: true, result } })
const doneSummary = ({ url, done, reviewed }) => ({ url, done, reviewed })
const STALE = { stdout: { ok: false, error: { code: 'terminal_handle_stale', message: 'terminal_handle_stale' } }, code: 1 }
const ALIVE = ok({ terminal: { connected: true } })
const launched = (delivery = 'handed-to-terminal') => ok({ outcome: { kind: 'terminal', handle: 'term_1', paneKey: 'tab:leaf' }, prompt: { outcome: delivery } })
const READY_TO_LAUNCH = {
  'orca agent installed': ok({ agents: [{ id: 'claude' }, { id: 'grok' }] }),
  'orca agent list': ok({ agents: [] }),
  'orca agent launch': launched(),
  'grok --trust': { stdout: '' }
}
const RUNNING = { url: MR, agent: 'claude', prompt: `/acme-loop-review ${MR}`, paneKey: 'tab:leaf', terminal: 'term_1', pending: false }
const reviewer = (state, lastAssistantMessage = null) => ok({ agents: [{ paneKey: 'tab:leaf', state, lastAssistantMessage, updatedAt: Date.now() }] })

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
  const { resolve, calls } = setup(t)
  const { status, json, stderr } = resolve(['next'], GITLAB_NEXT)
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
  const { resolve, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const { status, json, stderr } = resolve(['next'], {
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
  const { resolve } = setup(t, { remote: 'https://github.com/acme/api.git' })
  const items = Array.from({ length: 1000 }, (_, index) => ({ number: index + 1, title: 't', url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const user = { 'gh api user': { stdout: 'kiko' } }
  assert.equal(resolve(['next'], { ...user, 'gh issue list': { stdout: items }, 'gh pr list': { stdout: [] } }).json.truncated, true)
  assert.equal(resolve(['next'], { ...user, 'gh issue list': { stdout: [] }, 'gh pr list': { stdout: items } }).json.truncated, true)
})

test('next refuses while a review runs, while a stopped one waits, and on a dirty tree', t => {
  const { resolve, setState, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.match(resolve(['next'], GITLAB_NEXT).stderr, /review of .*merge_requests\/5 is still running/)
  setState({ stopped: { url: MR, forced: true } })
  assert.match(resolve(['next'], GITLAB_NEXT).stderr, /stopped and was not acted on yet/)
  setState({})
  writeFileSync(join(tree, 'leftover.js'), 'x')
  assert.match(resolve(['next'], GITLAB_NEXT).stderr, /has uncommitted changes/)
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
  const { resolve, git } = setup(t)
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const result = resolve(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'other', source_project_id: 42 }] }))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.json, { url: MR, closes: [3], base: 'main' })
})

test('check-pr refuses a pull request that does not close the issue or targets another branch', t => {
  const { resolve, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  assert.match(resolve(['check-pr', MR, '4'], checkPrReplies({ sha })).stderr, /does not close #4 \(it closes: #3\); start its description with "Closes #4"/)
  assert.match(resolve(['check-pr', MR, '3'], checkPrReplies({ sha, base: 'develop' })).stderr, /targets develop, not the default branch main/)
})

test('check-pr refuses a branch stacked on another open pull request', t => {
  const { resolve, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  const result = resolve(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /shares commits with the open pull request branch earlier: rebuild its branch from origin\/main/)
})

test('check-pr still sees the stack after the other pull request moved on', t => {
  const { resolve, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  git('switch', '-q', 'earlier')
  git('commit', '-q', '--allow-empty', '-m', 'review fix on earlier')
  git('push', '-q', 'origin', 'earlier')
  const result = resolve(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.match(result.stderr, /shares commits with the open pull request branch earlier/)
})

test('check-pr ignores an open pull request with no commits of its own and branches of forks', t => {
  const { resolve, git } = setup(t)
  pushBranch(git, 'empty', 'main', [])
  pushBranch(git, 'forked', 'main', ['fork work'])
  const sha = pushBranch(git, 'fix', 'forked', ['fix'])
  const others = [
    { iid: 6, source_branch: 'empty', source_project_id: 42 },
    { iid: 7, source_branch: 'forked', source_project_id: 77 }
  ]
  const result = resolve(['check-pr', MR, '3'], checkPrReplies({ sha, others }))
  assert.equal(result.status, 0, result.stderr)
})

test('review records the reviewer before launching it, then completes the record', t => {
  const { resolve, calls, tree, state } = setup(t)
  const { status, json, stderr } = resolve(['review', `${MR}/`, '--agent', 'grok'], READY_TO_LAUNCH)
  assert.equal(status, 0, stderr)
  assert.equal(json.prompt, `/acme-loop-review ${MR}/`)
  assert.equal(json.review, 1)
  const busyCheck = calls().find(call => call[1] === 'agent' && call[2] === 'list')
  assert.deepEqual(busyCheck.slice(3), ['--worktree', `path:${tree}`, '--json'])
  const launch = calls().find(call => call[2] === 'launch')
  assert.deepEqual(launch.slice(3, 7), ['--agent', 'grok', '--worktree', `path:${tree}`])
  const trust = calls().findIndex(call => call[0] === 'grok')
  assert.deepEqual(calls()[trust], ['grok', '--trust', '--cwd', tree, 'models'])
  assert.ok(trust < calls().findIndex(call => call[2] === 'launch'))
  const { review } = state()
  assert.deepEqual([review.url, review.paneKey, review.terminal, review.pending, review.delivery], [MR, 'tab:leaf', 'term_1', false, 'handed-to-terminal'])
  assert.deepEqual(state().reviews, { [MR]: 1 })
})

test('a grok reviewer that cannot trust the checkout is never launched, and nothing is recorded', t => {
  const { resolve, calls, state } = setup(t)
  const result = resolve(['review', MR, '--agent', 'grok'], { ...READY_TO_LAUNCH, 'grok --trust': { stdout: '', code: 1 } })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /grok cannot trust .+ folder-trust question/)
  assert.ok(!calls().some(call => call[2] === 'launch'))
  assert.equal(state()?.review ?? null, null)
})

test('a grok reviewer missing from the PATH is named as missing, not as untrusted', t => {
  const { resolve, bin } = setup(t)
  rmSync(join(bin, 'grok'))
  const nodeOnly = join(dirname(bin), 'node-only')
  mkdirSync(nodeOnly)
  symlinkSync(process.execPath, join(nodeOnly, 'node'))
  const PATH = process.env.PATH.split(':').filter(dir => !existsSync(join(dir, 'grok'))).join(':')
  const result = resolve(['review', MR, '--agent', 'grok'], READY_TO_LAUNCH, { PATH: `${bin}:${nodeOnly}:${PATH}` })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /grok is not on this script's PATH, though Orca lists it/)
})

test('a claude reviewer is launched without a folder-trust step', t => {
  const { resolve, calls } = setup(t)
  assert.equal(resolve(['review', MR, '--agent', 'claude'], READY_TO_LAUNCH).status, 0)
  assert.ok(!calls().some(call => call[0] === 'grok'))
})

test('a launch whose reply is lost stays on record, and only a retry by operation id resumes it', t => {
  const { resolve, state, calls } = setup(t)
  const lost = resolve(['review', MR], {
    ...READY_TO_LAUNCH,
    'orca agent launch': { stdout: { ok: false, error: { message: 'reply lost', data: { operationId: 'op-7' } } }, code: 1 }
  })
  assert.match(lost.stderr, /retry with --retry-launch op-7, never as a fresh launch/)
  assert.deepEqual([state().review.pending, state().review.operationId], [true, 'op-7'])
  assert.match(resolve(['next'], GITLAB_NEXT).stderr, /still running/)
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /still running/)
  assert.equal(resolve(['review-state'], {}).json.state, 'launching')
  const waited = resolve(['review-wait'], {}).json
  assert.deepEqual([waited.state, waited.next], ['launching', 'run review --retry-launch op-7 with the same url'])
  assert.match(resolve(['review-stop'], {}).stderr, /may have started a reviewer: run review --retry-launch op-7/)
  const startedAt = state().review.startedAt
  const busy = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'x', state: 'working' }] }) }
  const retried = resolve(['review', MR, '--retry-launch', 'op-7'], busy)
  assert.equal(retried.status, 0, retried.stderr)
  assert.deepEqual(calls().at(-1).slice(-3), ['--retry-launch', 'op-7', '--json'])
  assert.deepEqual(state().reviews, { [MR]: 1 })
  assert.equal(state().review.startedAt, startedAt)
})

test('a retry only resumes the pending launch of the same pull request', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { url: MR, agent: 'claude', prompt: 'p', startedAt: Date.now(), pending: true, operationId: 'op-7' } })
  assert.match(resolve(['review', `${MR.slice(0, -1)}6`, '--retry-launch', 'op-7'], READY_TO_LAUNCH).stderr, /still running/)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.match(resolve(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH).stderr, /still running/)
})

test('review-stop can abandon a launch Orca no longer knows', t => {
  const { resolve, setState, state } = setup(t)
  setState({ review: { url: MR, agent: 'claude', prompt: 'p', startedAt: Date.now(), pending: true, operationId: 'op-7' } })
  const busy = ok({ agents: [{ paneKey: 'tab:leaf', state: 'working', title: 'loop-review' }] })
  assert.match(resolve(['review-stop', '--abandon-launch'], { 'orca agent list': busy }).stderr, /an agent is working in .* \(loop-review\) and may be the reviewer this launch started/)
  assert.equal(state().review.pending, true)
  const { json } = resolve(['review-stop', '--abandon-launch'], { 'orca agent list': ok({ agents: [] }) })
  assert.deepEqual([json.forced, json.reviewer], [true, 'launching'])
  assert.equal(state().review, null)
})

const ORPHAN = { url: MR, agent: 'claude', prompt: 'p', pending: true }

test('a launch without a pane stays on record and is never relaunched while a reviewer may be starting', t => {
  const { resolve, state, setState } = setup(t)
  const noPane = resolve(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': ok({ outcome: { kind: 'terminal' }, prompt: { outcome: 'handed-to-terminal' } }) })
  assert.match(noPane.stderr, /did not return the reviewer pane and terminal/)
  assert.equal(state().review.pending, true)
  const nobody = { 'orca agent list': ok({ agents: [] }) }
  const waiting = resolve(['review-wait', '--max-seconds', '0'], nobody).json
  assert.deepEqual([waiting.state, waiting.final], ['launching', false])
  assert.match(resolve(['review-stop'], nobody).stderr, /may still be starting: run review-wait/)
  setState({ review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
  const failed = resolve(['review-wait'], nobody).json
  assert.deepEqual([failed.state, failed.final], ['launch-failed', true])
  const stopped = resolve(['review-stop'], nobody).json
  assert.deepEqual([stopped.forced, stopped.reviewer], [true, 'launch-failed'])
})

test('a launch without a pane adopts the one reviewer that turns up in the checkout', t => {
  const { resolve, state, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const replies = {
    'orca agent list --worktree': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca agent list --json': reviewer('working'),
    'orca terminal list': ok({ terminals: [{ handle: 'term_other', tabId: 'tab', leafId: 'other' }, { handle: 'term_9', tabId: 'tab', leafId: 'leaf' }] }),
    'orca terminal show': ALIVE
  }
  const adopted = resolve(['review-wait', '--max-seconds', '0'], replies).json
  assert.deepEqual([adopted.state, adopted.terminal], ['working', 'term_9'])
  assert.deepEqual([state().review.pending, state().review.paneKey, state().review.terminal, state().review.adopted], [false, 'tab:leaf', 'term_9', true])
})

test('a launch without a pane stops the run when several agents turn up', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const two = ok({ agents: [{ paneKey: 'a', state: 'working' }, { paneKey: 'b', state: 'working' }] })
  const result = resolve(['review-wait'], { 'orca agent list': two }).json
  assert.deepEqual([result.state, result.final], ['ambiguous', true])
  assert.match(result.next, /stop the run/)
})

test('a prompt Orca did not deliver closes the tab and does not count as a review', t => {
  const { resolve, state, calls } = setup(t)
  const result = resolve(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('not-delivered'), 'orca terminal close': ok({}) })
  assert.match(result.stderr, /prompt was not delivered \(not-delivered\); its tab was closed/)
  assert.deepEqual(calls().at(-1), ['orca', 'terminal', 'close', '--terminal', 'term_1', '--tab', '--json'])
  assert.deepEqual([state().review, state().reviews[MR]], [null, 0])
})

test('an unconfirmed prompt is recorded and watched like any other', t => {
  const { resolve, state } = setup(t)
  const result = resolve(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('unconfirmed') })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(state().review.delivery, 'unconfirmed')
})

test('review refuses while another agent is busy in the checkout, but not because of itself', t => {
  const { resolve } = setup(t)
  const busy = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'me', state: 'working' }, { paneKey: 'x', state: 'working', title: 'Fixing #9' }] }) }
  assert.match(resolve(['review', MR], busy, { ORCA_PANE_KEY: 'me' }).stderr, /another agent is working in .* \(Fixing #9\)/)
  const self = { ...READY_TO_LAUNCH, 'orca agent list': ok({ agents: [{ paneKey: 'me', state: 'working' }] }) }
  assert.equal(resolve(['review', MR], self, { ORCA_PANE_KEY: 'me' }).status, 0)
})

test('review allows a third review of a pull request and refuses a fourth, however its URL is written', t => {
  const { resolve, setState } = setup(t)
  setState({ reviews: { [MR]: 2 } })
  assert.equal(resolve(['review', `${MR}?tab=changes`], READY_TO_LAUNCH).json.review, 3)
  setState({ reviews: { [MR]: 3 } })
  assert.match(resolve(['review', `${MR}/`], READY_TO_LAUNCH).stderr, /already reviewed 3 times without being ready: escalate it/)
})

test('review refuses a dirty tree, a git operation in progress and an unknown agent before launching', t => {
  const { resolve, calls, tree } = setup(t)
  assert.match(resolve(['review', MR, '--agent', 'cursor'], READY_TO_LAUNCH).stderr, /orca has no agent cursor; installed: claude, grok/)
  for (const marker of ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-apply', 'rebase-merge']) {
    writeFileSync(join(tree, '.git', marker), '')
    assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, new RegExp(`git operation in progress \\(${marker}\\)`), marker)
    rmSync(join(tree, '.git', marker))
  }
  writeFileSync(join(tree, 'dirty.txt'), 'x')
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /has uncommitted changes/)
  assert.equal(calls().some(call => call[2] === 'launch'), false)
})

test('review-wait returns as soon as the reviewer reports', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json } = resolve(['review-wait'], { 'orca agent list': reviewer('done', '**Status:** DONE\n**Autopilot:** merge-ready'), 'orca terminal show': ALIVE })
  assert.deepEqual([json.state, json.status, json.autopilot, json.final], ['done', 'DONE', 'merge-ready', true])
})

test('review-wait hands control back at its deadline while the reviewer still works', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json } = resolve(['review-wait', '--max-seconds', '0'], { 'orca agent list': reviewer('working'), 'orca terminal show': ALIVE })
  assert.deepEqual([json.state, json.final], ['working', false])
})

const ORCA_DOWN = { 'orca agent list': { stdout: 'Orca is restarting', code: 1 } }

test('review-wait rides out a short Orca outage across calls, and remembers when it began', t => {
  const { resolve, setState, state } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const blip = resolve(['review-wait', '--max-seconds', '0'], ORCA_DOWN).json
  assert.deepEqual([blip.state, blip.final], ['unreachable', false])
  assert.match(blip.error, /did not reply with JSON: Orca is restarting/)
  const since = state().review.failingSince
  assert.ok(since > 0)
  resolve(['review-wait', '--max-seconds', '0'], ORCA_DOWN)
  assert.equal(state().review.failingSince, since)
})

test('review-wait gives up once Orca has failed for five minutes, or past the time limit', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now(), failingSince: Date.now() - 5 * 60 * 1000 } })
  assert.deepEqual(resolve(['review-wait'], ORCA_DOWN).json.final, true)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 3 * 60 * 60 * 1000 - 1000 } })
  assert.deepEqual(resolve(['review-wait'], ORCA_DOWN).json.final, true)
})

test('review-wait clears the outage once Orca answers again', t => {
  const { resolve, setState, state } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now(), failingSince: Date.now() - 60 * 1000 } })
  const back = resolve(['review-wait', '--max-seconds', '0'], { 'orca agent list': reviewer('working'), 'orca terminal show': ALIVE }).json
  assert.equal(back.state, 'working')
  assert.equal(state().review.failingSince, undefined)
})

test('review-wait and review-state say when no review is on record', t => {
  const { resolve } = setup(t)
  assert.deepEqual(resolve(['review-wait'], {}).json, { state: 'none', final: true })
})

test('review-state reads the recorded reviewer and says when it is gone', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  assert.equal(resolve(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': STALE }).json.state, 'gone')
  assert.equal(resolve(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': ok({ terminal: { connected: false } }) }).json.state, 'gone')
  const starting = resolve(['review-state'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': ALIVE }).json
  assert.deepEqual([starting.state, starting.final], ['starting', false])
})

test('review-stop reads the pane before closing it and keeps the verdict until review-done', t => {
  const { resolve, setState, state, calls, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() }, reviews: { [MR]: 1 } })
  const replies = {
    'orca agent list': reviewer('waiting', 'Allow git push?'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: ['Allow git push? (y/n)'] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [{ handle: 'term_after_restart', tabId: 'tab', leafId: 'leaf' }] })
  }
  const { json } = resolve(['review-stop'], replies)
  assert.deepEqual([json.forced, json.reviewer, json.tail], [true, 'waiting', ['Allow git push? (y/n)']])
  const orcaCalls = calls().filter(call => call[0] === 'orca').map(call => call[2])
  assert.ok(orcaCalls.indexOf('read') < orcaCalls.indexOf('close'), orcaCalls.join(' '))
  const close = calls().find(call => call[0] === 'orca' && call[2] === 'close')
  assert.equal(close[close.indexOf('--terminal') + 1], 'term_after_restart')
  assert.equal(state().review, null)
  assert.equal(state().stopped.url, MR)
  assert.equal(resolve(['review-state'], {}).json.state, 'stopped')
  writeFileSync(join(tree, 'leftover.js'), 'x')
  assert.match(resolve(['review-done'], {}).stderr, /has uncommitted changes/)
  rmSync(join(tree, 'leftover.js'))
  assert.deepEqual(doneSummary(resolve(['review-done'], {}).json), { url: MR, done: true, reviewed: false })
  assert.deepEqual([state().review, state().stopped, state().reviews], [null, null, { [MR]: 1 }])
})

test('review-stop counts a finished review as not forced, and a vanished reviewer as forced', t => {
  const { resolve, setState, calls } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const done = resolve(['review-stop'], {
    'orca agent list': reviewer('done', '**Status:** DONE\n**Autopilot:** merge-ready'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.deepEqual([done.json.forced, done.json.status, done.json.autopilot], [false, 'DONE', 'merge-ready'])
  assert.equal(calls().some(call => call[0] === 'orca' && call[2] === 'close'), false, 'a finished reviewer keeps its tab')
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const gone = resolve(['review-stop'], { 'orca agent list': ok({ agents: [] }), 'orca terminal show': STALE })
  assert.deepEqual([gone.json.forced, gone.json.reviewer], [true, 'gone'])
})

test('a reply that is not JSON is reported in one short line, without a stack trace', t => {
  const { resolve } = setup(t)
  const { status, stderr } = resolve(['review', MR], { 'orca agent installed': { stdout: 'Orca is not running\n' } })
  assert.equal(status, 1)
  assert.equal(stderr.trim(), 'resolve-issues: orca agent installed did not reply with JSON: Orca is not running')
  const long = resolve(['review', MR], { 'orca agent installed': { stdout: `<html>${'x'.repeat(5000)}` } })
  assert.ok(long.stderr.length < 300, long.stderr.length)
})

test('usage errors and unknown flags print one line, without a stack trace', t => {
  const { resolve } = setup(t)
  for (const args of [[], ['check-pr', MR], ['review-done'], ['next', '--bogus']]) {
    const { status, stderr } = resolve(args, {})
    assert.equal(status, 1, args.join(' '))
    assert.match(stderr, /^resolve-issues: /)
    assert.doesNotMatch(stderr, /\n\s+at /)
  }
})

test('save-leftovers keeps the reviewer\'s changes on a private ref and leaves the tree clean', t => {
  const { resolve, setState, git, tree } = setup(t)
  writeFileSync(join(tree, 'tracked.js'), 'original\n')
  git('add', 'tracked.js')
  git('commit', '-q', '-m', 'tracked')
  setState({ stopped: { url: MR, forced: true } })
  writeFileSync(join(tree, 'tracked.js'), 'mutated\n')
  writeFileSync(join(tree, 'untracked.js'), 'new\n')
  const { json, stderr } = resolve(['save-leftovers'], {})
  assert.equal(json?.saved, true, stderr)
  assert.match(json.ref, /^refs\/resolve-issues\/leftovers\/gitlab.com-acme-api-merge_requests-5-\d+$/)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(readFileSync(join(tree, 'tracked.js'), 'utf8'), 'original\n')
  assert.equal(git('stash', 'list'), '')
  assert.equal(git('show', `${json.ref}:tracked.js`), 'mutated')
  assert.equal(git('show', `${json.ref}:untracked.js`), 'new')
  assert.deepEqual(resolve(['save-leftovers'], {}).json, { saved: false, reason: 'nothing to save' })
  assert.deepEqual(doneSummary(resolve(['review-done'], {}).json), { url: MR, done: true, reviewed: false })
})

test('save-leftovers refuses while the reviewer may still be writing', t => {
  const { resolve, setState, tree } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  writeFileSync(join(tree, 'x.js'), 'x')
  assert.match(resolve(['save-leftovers'], {}).stderr, /still running: stop it first/)
})

const GITLAB_WITH_OPEN = (mrs, closes = {}, branch = 'main') => ({
  ...GITLAB_NEXT,
  'glab api --paginate projects/acme%2Fapi/merge_requests': { stdout: mrs.map(iid => ({ iid, web_url: `https://gitlab.com/acme/api/-/merge_requests/${iid}`, source_branch: branch })) },
  ...Object.fromEntries(mrs.map(iid => [`glab api projects/acme%2Fapi/merge_requests/${iid}/closes_issues`, { stdout: (closes[iid] ?? []).map(n => ({ iid: n, project_id: 42 })) }]))
})

test('next refuses to move on while a pull request this run opened is not reviewed', t => {
  const { resolve, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } } })
  assert.match(resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /merge_requests\/5 \(closes #2\) was opened by this run and is not reviewed yet/)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  assert.equal(resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).status, 0)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } } })
  const merged = resolve(['next'], GITLAB_WITH_OPEN([]))
  assert.equal(merged.status, 0, merged.stderr)
  assert.deepEqual(state().pullRequests, {})
})

test('next hands back the issue it picked until the forge marks it, even with work in progress', t => {
  const { resolve, state, tree } = setup(t)
  const first = resolve(['next'], GITLAB_NEXT).json
  assert.equal(first.next.number, 2)
  assert.equal(state().current.issue, 2)
  writeFileSync(join(tree, 'fix.js'), 'work in progress')
  const resumed = resolve(['next'], { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(3, ['priority::critical']), gitlabIssue(2, ['priority::high'])] } }).json
  assert.deepEqual([resumed.next.number, resumed.resumed, resumed.dirty], [2, true, true])
  const labeled = resolve(['next'], { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(2, ['blocked']), gitlabIssue(4, [])] } })
  assert.match(labeled.stderr, /uncommitted changes, and #2, the issue this run was on, is no longer available \(labeled as waiting on a person\): .*save-leftovers \(never git stash\)/)
})

test('check-pr records the pull request, review-done marks a clean DONE reviewed, settle marks an escalation', t => {
  const { resolve, git, state, setState } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const typed = `${MR}/diffs?view=inline`
  const replies = { ...checkPrReplies({ sha }), 'glab api projects/acme%2Fapi/merge_requests/5': { stdout: { iid: 5, web_url: MR, source_branch: 'fix', sha, target_branch: 'main', source_project_id: 42 } } }
  assert.equal(resolve(['check-pr', typed, '3'], replies).json.url, MR)
  assert.deepEqual(state().pullRequests, { [MR]: { issue: 3, head: 'fix', reviewed: false } })
  setState({ ...state(), stopped: { url: MR, forced: true, status: 'DONE' } })
  assert.equal(resolve(['review-done'], {}).json.reviewed, false)
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: CI pipeline running' } })
  assert.equal(resolve(['review-done'], {}).json.reviewed, false)
  setState({ ...state(), stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'merge-ready' } })
  assert.deepEqual(doneSummary(resolve(['review-done'], {}).json), { url: MR, done: true, reviewed: true })
  assert.equal(state().pullRequests[MR].reviewed, true)
  resolve(['check-pr', MR, '3'], replies)
  assert.equal(state().pullRequests[MR].reviewed, true)
  setState({ ...state(), review: RUNNING })
  assert.match(resolve(['settle', MR], {}).stderr, /still running/)
  assert.match(resolve(['check-pr', MR, '3'], replies).stderr, /still running: wait for it before checking/)
  setState({ ...state(), review: null, pullRequests: { [MR]: { issue: 3, reviewed: false } }, stopped: { url: MR, forced: false, status: 'BLOCKED' } })
  assert.equal(resolve(['review-done'], {}).json.reviewed, false)
  assert.deepEqual(resolve(['settle', `${MR}/`], {}).json, { url: MR, settled: true })
  assert.equal(state().pullRequests[MR].reviewed, true)
  assert.match(resolve(['settle', 'https://gitlab.com/acme/api/-/merge_requests/99'], {}).stderr, /was not opened by this run/)
})

test('review refuses a branch with unpushed commits, no upstream, or off the pull request branch', t => {
  const { resolve, git, setState } = setup(t)
  git('commit', '-q', '--allow-empty', '-m', 'local only')
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /has 1 unpushed commit\(s\): push them first/)
  git('switch', '-q', '-c', 'no-upstream')
  setState({ pullRequests: { [MR]: { issue: 3, head: 'fix', reviewed: false } } })
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /the checkout is on no-upstream, not the pull request's branch fix: switch to it first/)
  setState({ pullRequests: {} })
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /has no upstream: push it with git push -u origin HEAD first/)
})

test('next refuses to move on when an open pull request closes its issue but check-pr never passed it', t => {
  const { resolve, setState, state } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const result = resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] }))
  assert.match(result.stderr, /merge_requests\/5 closes #2, the issue this run is on, but check-pr has not passed it: run check-pr https:\/\/gitlab.com\/acme\/api\/-\/merge_requests\/5 2/)
  assert.equal(state().current.issue, 2)
  setState({ current: { issue: 2, pickedAt: 1 }, pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  assert.equal(resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).status, 0)
})

test('next keeps handing back its issue over a more urgent one filed since', t => {
  const { resolve, setState, state } = setup(t)
  setState({ current: { issue: 1, pickedAt: 7 } })
  const urgent = { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(1, ['priority::low']), gitlabIssue(5, ['priority::critical'])] } }
  const result = resolve(['next'], urgent).json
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
  const { resolve, git, state, calls } = setup(t, { remote: 'https://github.com/acme/api.git' })
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const alone = resolve(['check-pr', `${GITHUB_PR}/files`, '3'], githubCheckPr({ sha, others: [{ number: 6, headRefName: 'other' }] }))
  assert.deepEqual(alone.json, { url: GITHUB_PR, closes: [3], base: 'main' }, alone.stderr)
  assert.deepEqual(state().pullRequests, { [GITHUB_PR]: { issue: 3, head: 'fix', reviewed: false } })
  const view = calls().find(args => args[0] === 'gh' && args[2] === 'view' && args[1] === 'pr')
  assert.deepEqual([view[3], view[view.indexOf('--repo') + 1]], ['5', 'acme/api'])
  const stackedSha = pushBranch(git, 'stacked', 'other', ['fix on top'])
  const stacked = resolve(['check-pr', GITHUB_PR, '3'], { ...githubCheckPr({ sha: stackedSha, others: [{ number: 6, headRefName: 'other' }] }), 'gh pr view': { stdout: { number: 5, url: GITHUB_PR, headRefName: 'stacked', headRefOid: stackedSha, baseRefName: 'main', closingIssuesReferences: [{ number: 3 }] } } })
  assert.match(stacked.stderr, /shares commits with the open pull request branch other/)
})

test('check-pr refuses a pull request that closes more than its issue', t => {
  const { resolve, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  assert.match(resolve(['check-pr', MR, '3'], checkPrReplies({ sha, closes: [3, 4] })).stderr, /closes #3, #4, not only #3: one pull request closes one issue/)
})

test('check-pr fetches every branch, so a narrow fetch refspec cannot hide a stack', t => {
  const { resolve, git } = setup(t)
  pushBranch(git, 'earlier', 'main', ['earlier fix'])
  const sha = pushBranch(git, 'fix', 'earlier', ['fix'])
  git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
  git('update-ref', '-d', 'refs/remotes/origin/earlier')
  const result = resolve(['check-pr', MR, '3'], checkPrReplies({ sha, others: [{ iid: 6, source_branch: 'earlier', source_project_id: 42 }] }))
  assert.match(result.stderr, /shares commits with the open pull request branch earlier/)
})

test('next never hands out an issue this run has an open pull request for, even when the forge link is gone', t => {
  const { resolve, setState } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: true } } })
  const result = resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [] })).json
  assert.notEqual(result.next.number, 2)
  assert.deepEqual(result.skipped.find(({ number }) => number === 2), { number: 2, reason: 'an open pull request already closes it' })
})

test('next refuses while a git operation is in progress', t => {
  const { resolve, tree } = setup(t)
  mkdirSync(join(tree, '.git', 'rebase-merge'))
  assert.match(resolve(['next'], GITLAB_NEXT).stderr, /git operation in progress \(rebase-merge\)/)
})

test('a launch without a pane keeps waiting when the busy agent has no terminal yet', t => {
  const { resolve, state, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() } })
  const result = resolve(['review-wait', '--max-seconds', '0'], {
    'orca agent list --worktree': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca terminal list': ok({ terminals: [{ handle: 'term_other', tabId: 'tab', leafId: 'other' }] })
  }).json
  assert.deepEqual([result.state, result.final], ['launching', false])
  assert.equal(state().review.pending, true)
})

test('save-leftovers keeps a staged version that the working tree changed again', t => {
  const { resolve, setState, git, tree } = setup(t)
  writeFileSync(join(tree, 'file.js'), 'v0\n')
  git('add', 'file.js')
  git('commit', '-q', '-m', 'file')
  setState({ stopped: { url: MR, forced: true } })
  writeFileSync(join(tree, 'file.js'), 'v1\n')
  git('add', 'file.js')
  writeFileSync(join(tree, 'file.js'), 'v2\n')
  const { json } = resolve(['save-leftovers'], {})
  assert.equal(git('show', `${json.staged}:file.js`), 'v1')
  assert.equal(git('show', `${json.ref}:file.js`), 'v2')
})

test('review compares the branch with the pull request branch on the forge, not its upstream', t => {
  const { resolve, git, setState } = setup(t)
  git('switch', '-q', '-c', 'fix', '--track', 'origin/main')
  git('commit', '-q', '--allow-empty', '-m', 'fix')
  git('push', '-q', 'origin', 'fix')
  setState({ pullRequests: { [MR]: { issue: 3, head: 'fix', reviewed: false } } })
  const result = resolve(['review', MR], READY_TO_LAUNCH)
  assert.equal(result.status, 0, result.stderr)
})

test('next treats a pull request another session opened for its issue as taken, not as its own', t => {
  const { resolve, setState, state, tree } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const foreign = GITLAB_WITH_OPEN([5], { 5: [2, 4] }, 'someone-else')
  const clean = resolve(['next'], foreign)
  assert.equal(clean.status, 0, clean.stderr)
  assert.notEqual(clean.json.next.number, 2)
  assert.deepEqual(state().pullRequests, {})
  setState({ current: { issue: 2, pickedAt: 1 } })
  writeFileSync(join(tree, 'fix.js'), 'work in progress')
  assert.match(resolve(['next'], foreign).stderr, /#2, the issue this run was on, is no longer available \(an open pull request already closes it\)/)
})

test('next names the current issue when a label set it aside, so its record can be checked', t => {
  const { resolve, setState } = setup(t)
  setState({ current: { issue: 2, pickedAt: 1 } })
  const labeled = { ...GITLAB_NEXT, 'glab api --paginate projects/acme%2Fapi/issues': { stdout: [gitlabIssue(2, ['needs input']), gitlabIssue(4, [])] } }
  const result = resolve(['next'], labeled).json
  assert.deepEqual([result.setAside, result.next.number], [2, 4])
  setState({ current: { issue: 4, pickedAt: 1 } })
  assert.equal(resolve(['next'], labeled).json.setAside, undefined)
})

test('review invokes loop-review with the sigil of the reviewer it launches', t => {
  const { resolve, state } = setup(t)
  resolve(['review', MR, '--agent', 'codex'], { ...READY_TO_LAUNCH, 'orca agent installed': ok({ agents: [{ id: 'codex' }] }) })
  assert.match(state().review.prompt, /^\$acme-loop-review /)
})

test('check-pr and review refuse a pull request of another repository', t => {
  const { resolve } = setup(t)
  const foreign = 'https://gitlab.com/acme/www/-/merge_requests/5'
  assert.match(resolve(['check-pr', foreign, '3'], {}).stderr, /is not a pull request of gitlab.com\/acme\/api/)
  assert.match(resolve(['review', foreign], READY_TO_LAUNCH).stderr, /is not a pull request of gitlab.com\/acme\/api/)
  assert.match(resolve(['check-pr', '5', '3'], {}).stderr, /give its full URL/)
})

test('a launch that never started gives its review back, and three of them stop the run', t => {
  const { resolve, setState, state } = setup(t)
  const failed = () => {
    setState({ ...state(), review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
    resolve(['review-stop'], { 'orca agent list': ok({ agents: [] }) })
    resolve(['review-done'], {})
  }
  setState({ reviews: { [MR]: 1 } })
  failed()
  assert.deepEqual([state().reviews[MR], state().launchFailures], [0, 1])
  failed()
  setState({ ...state(), reviews: { [MR]: 1 } })
  failed()
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /Orca failed to start a reviewer 3 times in a row: stop the run/)
})

test('check-pr on GitHub ignores fork branches that share a name with an origin branch', t => {
  const { resolve, git } = setup(t, { remote: 'https://github.com/acme/api.git' })
  pushBranch(git, 'other', 'main', ['other work'])
  const sha = pushBranch(git, 'fix', 'other', ['fix on top'])
  const fork = { number: 6, headRefName: 'other', isCrossRepository: true }
  const result = resolve(['check-pr', GITHUB_PR, '3'], githubCheckPr({ sha, others: [fork] }))
  assert.equal(result.status, 0, result.stderr)
})

test('check-pr refuses a pull request that also closes an issue of another repository', t => {
  const { resolve, git } = setup(t)
  const sha = pushBranch(git, 'fix', 'main', ['fix'])
  const replies = { ...checkPrReplies({ sha }), 'glab api projects/acme%2Fapi/merge_requests/5/closes_issues': { stdout: [{ iid: 3, project_id: 42 }, { iid: 9, project_id: 77 }] } }
  assert.match(resolve(['check-pr', MR, '3'], replies).stderr, /not only #3: one pull request closes one issue/)
})

test('a retried launch keeps the operation id until Orca answers', t => {
  const { resolve, setState, state } = setup(t)
  setState({ review: { url: MR, agent: 'claude', prompt: 'p', startedAt: 1, pending: true, operationId: 'op-7' }, reviews: { [MR]: 1 } })
  const failed = resolve(['review', MR, '--retry-launch', 'op-7'], { ...READY_TO_LAUNCH, 'orca agent launch': { stdout: 'Orca crashed', code: 1 } })
  assert.equal(failed.status, 1)
  assert.equal(state().review.operationId, 'op-7')
  resolve(['review', MR, '--retry-launch', 'op-7'], READY_TO_LAUNCH)
  assert.deepEqual([state().review.pending, state().review.operationId], [false, undefined])
})

test('a successful launch resets the count of failed launches', t => {
  const { resolve, setState, state } = setup(t)
  setState({ launchFailures: 2 })
  assert.equal(resolve(['review', MR], READY_TO_LAUNCH).status, 0)
  assert.equal(state().launchFailures, 0)
})

test('the refusal after three failed launches lets the next run start again', t => {
  const { resolve, setState, state } = setup(t)
  setState({ launchFailures: 3 })
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /3 times in a row/)
  assert.equal(state().launchFailures, 0)
})

test('a prompt Orca did not deliver keeps the reviewer on record when its tab will not close', t => {
  const { resolve, state } = setup(t)
  const result = resolve(['review', MR], { ...READY_TO_LAUNCH, 'orca agent launch': launched('not-delivered'), 'orca terminal close': { stdout: { ok: false, error: { message: 'busy' } }, code: 1 } })
  assert.match(result.stderr, /terminal close failed: busy/)
  assert.deepEqual([state().review.terminal, state().review.pending, state().reviews[MR]], ['term_1', false, 1])
})

test('review-stop records a reviewer stopped at the time limit as timedOut', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 3 * 60 * 60 * 1000 - 5000 } })
  const { json } = resolve(['review-stop'], {
    'orca agent list': reviewer('working'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.deepEqual([json.forced, json.reviewer], [true, 'timedOut'])
})

test('a damaged state file stops every command instead of reading as idle', t => {
  const { resolve, tree } = setup(t)
  const file = execFileSync('git', ['rev-parse', '--git-path', 'resolve-issues/state.json'], { cwd: tree, encoding: 'utf8' }).trim()
  mkdirSync(join(tree, dirname(file)), { recursive: true })
  for (const damaged of ['null', '[]', '7']) {
    writeFileSync(join(tree, file), damaged)
    assert.match(resolve(['next'], GITLAB_NEXT).stderr, /is damaged \(not a JSON object\)/, damaged)
  }
})

test('review refuses a checkout behind its pull request branch', t => {
  const { resolve, git, setState } = setup(t)
  pushBranch(git, 'fix', 'main', ['fix'])
  git('commit', '-q', '--allow-empty', '-m', 'pushed by the reviewer')
  git('push', '-q', 'origin', 'fix')
  git('reset', '-q', '--hard', 'HEAD~1')
  setState({ pullRequests: { [MR]: { issue: 3, head: 'fix', reviewed: false } } })
  assert.match(resolve(['review', MR], READY_TO_LAUNCH).stderr, /1 commit\(s\) behind the pull request: git pull --ff-only first/)
})

test('next keeps an unreviewed pull request of this run when GitHub cut the list short', t => {
  const { resolve, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 3, reviewed: false } } })
  const items = Array.from({ length: 1000 }, (_, index) => ({ number: index + 10, url: `https://github.com/acme/api/pull/${index + 10}`, headRefName: `b${index}`, closingIssuesReferences: [] }))
  const result = resolve(['next'], { 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: [] }, 'gh pr list': { stdout: items } })
  assert.match(result.stderr, /pull\/5 \(closes #3\) was opened by this run and is not reviewed yet/)
  assert.ok(state().pullRequests[GITHUB_PR])
})

test('a launch without a pane gives up once its window passes with no terminal for the busy agent', t => {
  const { resolve, setState } = setup(t)
  setState({ review: { ...ORPHAN, startedAt: Date.now() - 6 * 60 * 1000 } })
  const result = resolve(['review-wait'], {
    'orca agent list --worktree': ok({ agents: [{ paneKey: 'tab:leaf', state: 'working' }] }),
    'orca terminal list': ok({ terminals: [] })
  }).json
  assert.deepEqual([result.state, result.final], ['ambiguous', true])
})

test('preflight refuses to start a run without pstack, and passes once it is installed', t => {
  const { resolve, home } = setup(t)
  const missing = resolve(['preflight'], {})
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /pstack \(poteto-mode\): \/plugin marketplace add michael-denyer\/pstack-claude, then \/plugin install pstack@pstack-claude/)
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true })
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'pstack@pstack-claude': [{ version: '0.9.161' }] } }))
  assert.deepEqual(resolve(['preflight'], {}).json, { ready: true, style: '/pstack:poteto-mode' })
})

test('next drops a recorded pull request that closed when only the issue list was cut short', t => {
  const { resolve, setState, state } = setup(t, { remote: 'https://github.com/acme/api.git' })
  setState({ pullRequests: { [GITHUB_PR]: { issue: 3, reviewed: false } } })
  const issues = Array.from({ length: 1000 }, (_, index) => ({ number: index + 10, title: 't', url: 'u', createdAt: '2026-11-01T00:00:00Z', labels: [], assignees: [] }))
  const result = resolve(['next'], { 'gh api user': { stdout: 'kiko' }, 'gh issue list': { stdout: issues }, 'gh pr list': { stdout: [] } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.json.truncated, true)
  assert.deepEqual(state().pullRequests, {})
})

test('review-stop falls back to the stored handle when Orca cannot list terminals', t => {
  const { resolve, setState, calls } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() } })
  const { json, stderr } = resolve(['review-stop'], {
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
  const { resolve, setState } = setup(t)
  setState({ review: { ...RUNNING, startedAt: Date.now() - 3 * 60 * 60 * 1000 - 5000 } })
  const { json } = resolve(['review-stop'], {
    'orca agent list': reviewer('waiting', 'Allow git push?'),
    'orca terminal show': ALIVE,
    'orca terminal read': ok({ terminal: { tail: [] } }),
    'orca terminal close': ok({}),
    'orca terminal list': ok({ terminals: [] })
  })
  assert.equal(json.reviewer, 'waiting')
})

test('a review that passed but waits on CI is remembered, so next says to poll CI after a compaction', t => {
  const { resolve, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false } }, stopped: { url: MR, forced: false, status: 'DONE', autopilot: 'waiting: CI pipeline' } })
  const done = resolve(['review-done'], {}).json
  assert.deepEqual([done.reviewed, done.autopilot], [false, 'waiting: CI pipeline'])
  assert.equal(state().pullRequests[MR].waitingOn, 'waiting: CI pipeline')
  assert.match(resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /passed its review and is waiting: CI pipeline: poll it, then settle it when green/)
  resolve(['settle', MR], {})
  assert.deepEqual([state().pullRequests[MR].reviewed, state().pullRequests[MR].waitingOn], [true, undefined])
})

test('a later review clears an old CI wait, so a BLOCKED review is never treated as one', t => {
  const { resolve, setState, state } = setup(t)
  setState({ pullRequests: { [MR]: { issue: 2, reviewed: false, waitingOn: 'waiting: CI pipeline' } }, stopped: { url: MR, forced: false, status: 'BLOCKED', autopilot: null } })
  resolve(['review-done'], {})
  assert.equal(state().pullRequests[MR].waitingOn, undefined)
  assert.match(resolve(['next'], GITLAB_WITH_OPEN([5], { 5: [2] })).stderr, /is not reviewed yet: run review on it/)
})
