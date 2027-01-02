import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tempDir } from './temp-dir.cjs'

import {
  busyAgents,
  forgeOf,
  githubClosedIssues,
  gitlabClosedIssues,
  isFinal,
  launchArgs,
  launchedReviewer,
  normalizeIssue,
  orphanLaunch,
  paneKeyOf,
  parsePages,
  parseReport,
  priorityRank,
  pullRequestKey,
  pullRequestRepo,
  ciWaitOf,
  isRebuildable,
  waitsOnCi,
  reviewFinished,
  rankIssues,
  parseIssueScope,
  scopeQueue,
  remoteRepo,
  REVIEW_CAP_SECONDS,
  reviewerState,
  installedSkillName,
  setAsideIssue,
  skillInvocation,
  styleInvocation,
  skillRoots,
  STALLED_IDLE_SECONDS,
  recordedIssues,
  STUCK_STARTING_SECONDS,
  summarizeQueue,
  unrecordedPullRequest,
  unreviewedPullRequests,
  folderTrustArgs,
  createdWorktree,
  reviewWorkspaceName,
  worktreeCreateArgs,
  worktreeParentArgs,
  worktreeOfBranch,
  listsWorktree,
  unfinishedWorkspaces,
  isOrcaBranchFor,
  worktreePaths,
  mainWorktree,
  workspacesNamed,
  gitAtLeast
} from './lib.mjs'

const issue = (number, labels = [], { createdAt = '2026-11-01T00:00:00Z', assignees = [] } = {}) => ({
  number,
  title: `issue ${number}`,
  url: `https://gitlab.com/acme/api/-/issues/${number}`,
  createdAt,
  labels,
  assignees
})

const order = result => result.ranked.map(({ number }) => number)
const rank = (...labels) => priorityRank(issue(1, labels))
const skipped = (...labels) => rankIssues({ me: 'kiko', closed: [], issues: [issue(1, labels)] }).skipped.length === 1

test('remoteRepo reads ssh, https, ports and the forges\' ssh-over-443 hosts', () => {
  assert.equal(remoteRepo('git@gitlab.com:microlink/api.git'), 'gitlab.com/microlink/api')
  assert.equal(remoteRepo('https://github.com/Microlinkhq/Skills.git'), 'github.com/microlinkhq/skills')
  assert.equal(remoteRepo('ssh://git@gitlab.com/group/sub/project.git'), 'gitlab.com/group/sub/project')
  assert.equal(remoteRepo('ssh://git@gitlab.com:2222/a/b.git'), 'gitlab.com/a/b')
  assert.equal(remoteRepo('ssh://git@ssh.github.com:443/acme/api.git'), 'github.com/acme/api')
  assert.equal(remoteRepo('ssh://git@altssh.gitlab.com:443/acme/api.git'), 'gitlab.com/acme/api')
  assert.equal(remoteRepo('https://www.github.com/acme/api.git'), 'github.com/acme/api')
  assert.equal(remoteRepo('https://www.gitlab.com/acme/api.git'), 'gitlab.com/acme/api')
  assert.equal(remoteRepo('not a remote'), null)
})

test('forgeOf knows GitHub and GitLab only', () => {
  assert.equal(forgeOf('gitlab.com/microlink/api'), 'gitlab')
  assert.equal(forgeOf('github.com/microlinkhq/skills'), 'github')
  assert.equal(forgeOf('bitbucket.org/acme/api'), null)
  assert.equal(forgeOf(null), null)
})

test('parsePages joins the pages glab --paginate prints back to back', () => {
  assert.deepEqual(parsePages('[{"a":1}][{"a":2},{"a":3}]\n'), [{ a: 1 }, { a: 2 }, { a: 3 }])
  assert.deepEqual(parsePages('[{"t":"a ] [ b \\" ]"}]\n[]'), [{ t: 'a ] [ b " ]' }])
  assert.deepEqual(parsePages(''), [])
  assert.throws(() => parsePages('[{"a":1}'), SyntaxError)
})

test('normalizeIssue maps both forges to one shape', () => {
  const fromGitlab = normalizeIssue('gitlab', {
    iid: 7, title: 't', web_url: 'u', created_at: 'c', labels: ['bug'], assignees: [{ username: 'kiko' }]
  })
  const fromGithub = normalizeIssue('github', {
    number: 7, title: 't', url: 'u', createdAt: 'c', labels: [{ name: 'bug' }], assignees: [{ login: 'kiko' }]
  })
  assert.deepEqual(fromGitlab, fromGithub)
  assert.deepEqual(fromGitlab, { number: 7, title: 't', url: 'u', createdAt: 'c', labels: ['bug'], assignees: ['kiko'] })
})

test('githubClosedIssues keeps only issues of this repository', () => {
  const references = [
    { number: 1, repository: { name: 'api', owner: { login: 'Acme' } } },
    { number: 2, repository: { name: 'other', owner: { login: 'acme' } } },
    { number: 3 }
  ]
  assert.deepEqual(githubClosedIssues(references, 'github.com/acme/api'), [1, 3])
  assert.deepEqual(githubClosedIssues(undefined, 'github.com/acme/api'), [])
})

test('gitlabClosedIssues keeps only issues of this project', () => {
  const issues = [{ iid: 1, project_id: 10 }, { iid: 2, project_id: 11 }, { iid: 3 }]
  assert.deepEqual(gitlabClosedIssues(issues, 10), [1, 3])
  assert.deepEqual(gitlabClosedIssues(null, 10), [])
})

test('priorityRank reads the usual ways of writing a priority label', () => {
  assert.equal(rank('priority::critical'), 0)
  assert.equal(rank('P0 - Critical'), 0)
  assert.equal(rank('critical bug'), 0)
  assert.equal(rank('Priority: Highest'), 0)
  assert.equal(rank('priority/critical-urgent'), 0)
  assert.equal(rank('P1'), 1)
  assert.equal(rank('High Priority'), 1)
  assert.equal(rank('priority::1'), 1)
  assert.equal(rank('Priority: Medium'), 2)
  assert.equal(rank('p2'), 2)
  assert.equal(rank(), 3)
  assert.equal(rank('priority::low'), 4)
  assert.equal(rank('Priority: Lowest'), 4)
  assert.equal(rank('P3'), 4)
  assert.equal(rank('priority::3'), 4)
  assert.equal(rank('P5'), 4)
  assert.equal(rank('priority::5'), 4)
  assert.equal(rank('priority::low', 'severity::high'), 1)
})

test('priorityRank ignores labels that only contain a priority word', () => {
  assert.equal(rank('highlight'), 3)
  assert.equal(rank('high-availability'), 3)
  assert.equal(rank('low hanging fruit'), 3)
  assert.equal(rank('bug'), 3)
  assert.equal(rank('3'), 3)
})

test('skip labels are found however they are scoped or spelled', () => {
  for (const label of [
    'blocked', 'workflow::blocked', 'Status: Blocked', 'blocked by upstream', 'status: on hold', 'on-hold',
    'Status: Needs Decision', 'needs-info', 'needs input', 'awaiting response', 'Type: Question',
    'Resolution: Duplicate', 'invalid', 'wontfix', 'wont-fix', "won't fix", 'Type: Discussion'
  ]) {
    assert.equal(skipped(label), true, label)
  }
  for (const label of ['unblocked', 'bug', 'priority::high', 'questionnaire', 'holdout']) {
    assert.equal(skipped(label), false, label)
  }
})

test('rankIssues orders by priority, then bugs, then oldest, then number', () => {
  const day = d => ({ createdAt: `2026-11-0${d}T00:00:00Z` })
  const result = rankIssues({
    me: 'kiko',
    closed: [],
    issues: [
      issue(1, ['priority::low']),
      issue(2, []),
      issue(3, ['priority::medium'], day(3)),
      issue(4, ['priority::medium'], day(2)),
      issue(5, ['priority::medium', 'type::bug'], day(4)),
      issue(6, ['priority::critical']),
      issue(8, ['priority::medium'], day(3)),
      issue(7, ['priority::medium'], day(3))
    ]
  })
  assert.deepEqual(order(result), [6, 5, 4, 3, 7, 8, 2, 1])
  assert.equal(result.ranked[1].bug, true)
})

test('rankIssues skips issues a person must act on first', () => {
  const result = rankIssues({
    me: 'kiko',
    closed: [1],
    issues: [
      issue(1, ['priority::critical']),
      issue(2, ['blocked']),
      issue(3, [], { assignees: ['someone'] }),
      issue(4, [], { assignees: ['kiko'] })
    ]
  })
  assert.deepEqual(order(result), [4])
  assert.deepEqual(result.skipped.map(({ number, reason }) => [number, reason]), [
    [1, 'an open pull request already closes it'],
    [2, 'labeled as waiting on a person'],
    [3, 'assigned to someone']
  ])
})

test('parseIssueScope reads numbers, #numbers and issue URLs of this repo, in any separators', () => {
  assert.deepEqual(
    parseIssueScope(
      ['#231,', '232', 'https://gitlab.com/acme/api/-/work_items/254', 'https://gitlab.com/acme/api/-/issues/255#note_1', 'https://github.com/acme/api/issues/9', '232'],
      'gitlab.com/acme/api'
    ),
    { issues: [231, 232, 254, 255], invalid: ['https://github.com/acme/api/issues/9'] }
  )
  assert.deepEqual(parseIssueScope(['https://github.com/Acme/API/issues/7'], 'github.com/acme/api'), { issues: [7], invalid: [] })
  assert.deepEqual(
    parseIssueScope(['these', 'issues', '0', '#07', '12abc', 'https://github.com/acme/api/issues/12abc'], 'github.com/acme/api'),
    { issues: [], invalid: ['these', 'issues', '0', '#07', '12abc', 'https://github.com/acme/api/issues/12abc'] }
  )
  assert.deepEqual(
    parseIssueScope(['3 4;5', '(#6)', '#7.', '#8:', 'https://github.com/acme/api/issues/9/', 'https://github.com/acme/api/issues/10?x=1'], 'github.com/acme/api'),
    { issues: [3, 4, 5, 6, 7, 8, 9, 10], invalid: [] }
  )
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/api/-/issues/incident/11'], 'gitlab.com/acme/api'), { issues: [11], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://www.github.com/acme/api/issues/12'], 'github.com/acme/api'), { issues: [12], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://www.gitlab.com/acme/api/-/issues/13'], 'gitlab.com/acme/api'), { issues: [13], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/issues/123/-/issues/5'], 'gitlab.com/acme/issues/123'), { issues: [5], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/issues/123/-/issues/5'], 'gitlab.com/acme/issues'), { issues: [], invalid: ['https://gitlab.com/acme/issues/123/-/issues/5'] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/api/issues/5/-/issues/9'], 'gitlab.com/acme/api/issues/5'), { issues: [9], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/api/issues/5/-/issues/9'], 'gitlab.com/acme/api'), { issues: [], invalid: ['https://gitlab.com/acme/api/issues/5/-/issues/9'] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/api/-/issues/15/'], 'gitlab.com/acme/api'), { issues: [15], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://gitlab.com/acme/group/api/-/issues/8'], 'gitlab.com/acme/group/api'), { issues: [8], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://github.com/acme/issues/issues/14'], 'github.com/acme/issues'), { issues: [14], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://github.com/acme/api/issues/9/issues/10'], 'github.com/acme/api'), { issues: [9], invalid: [] })
  assert.deepEqual(parseIssueScope(['https://github.com/acme/api/-/work_items/5', 'https://github.com/acme/api/-/issues/16'], 'github.com/acme/api'), { issues: [], invalid: ['https://github.com/acme/api/-/work_items/5', 'https://github.com/acme/api/-/issues/16'] })
  const unsafe = ['9007199254740993', '#9007199254740993', '1'.repeat(400), 'https://github.com/acme/api/issues/9007199254740993']
  assert.deepEqual(parseIssueScope(unsafe, 'github.com/acme/api'), { issues: [], invalid: unsafe })
  const notIssuePaths = ['https://github.com/acme/api?next=/issues/231', 'https://github.com/acme/api#/issues/232', 'https://github.com/acme/api/pull/5?from=/issues/6']
  assert.deepEqual(parseIssueScope(notIssuePaths, 'github.com/acme/api'), { issues: [], invalid: notIssuePaths })
})

test('scopeQueue keeps only the scoped issues, in urgency order, and names the ones that are not open', () => {
  const queue = rankIssues({
    me: 'kiko',
    closed: [3, 5],
    issues: [
      issue(1, ['priority::low']),
      issue(2, ['priority::high']),
      issue(3),
      issue(4),
      issue(5),
      issue(6, ['blocked']),
      issue(7, ['blocked']),
      issue(8, [], { assignees: ['ada'] }),
      issue(10, [], { assignees: ['ada'] })
    ]
  })
  const scoped = scopeQueue({ ...queue, scope: [1, 2, 3, 6, 8, 9] })
  assert.deepEqual(order(scoped), [2, 1])
  assert.deepEqual(scoped.skipped.map(({ number, reason }) => [number, reason]), [
    [3, 'an open pull request already closes it'],
    [6, 'labeled as waiting on a person'],
    [8, 'assigned to ada']
  ])
  assert.deepEqual(scoped.notOpen, [9])
  assert.deepEqual(scopeQueue({ ...queue, scope: null }), queue)
})

test('installedSkillName finds loop-review under whatever prefix it was installed with', t => {
  const root = tempDir('autonomous-')
  t.after(() => rmSync(root, { recursive: true }))
  const write = (dir, content) => {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'SKILL.md'), content)
  }
  const skill = name => `---\nname: ${name}\ndescription: x\n---\n`
  write('a/microlink-review', skill('microlink-review'))
  write('a/microlink-loop-review', skill('microlink-loop-review'))
  writeFileSync(join(root, 'a', '.DS_Store'), '')
  mkdirSync(join(root, 'a', 'aaa-not-a-skill'))
  write('b/loop-review', skill('loop-review'))
  write('c/renamed-dir', skill('acme-loop-review'))
  write('d/loop-reviewer', skill('loop-reviewer'))
  write('e/crlf', '---\r\nname: x-loop-review\r\ndescription: x\r\n---\r\n')
  write('f/body', '---\ndescription: x\n---\n\nname: loop-review\n')
  assert.equal(installedSkillName([join(root, 'missing'), join(root, 'a'), join(root, 'b')]), 'microlink-loop-review')
  assert.equal(installedSkillName([join(root, 'b')]), 'loop-review')
  assert.equal(installedSkillName([join(root, 'c')]), 'acme-loop-review')
  assert.equal(installedSkillName([join(root, 'd')]), null)
  assert.equal(installedSkillName([join(root, 'e')]), 'x-loop-review')
  assert.equal(installedSkillName([join(root, 'f')]), null)
})

test('skillRoots looks only in the user\'s skills, the reviewer\'s own first', () => {
  assert.deepEqual(skillRoots({ home: '/h', agent: 'grok' }), ['/h/.grok/skills', '/h/.agents/skills', '/h/.claude/skills'])
})

test('launchArgs starts the reviewer as a terminal in the checkout, retrying by operation id', () => {
  const base = ['agent', 'launch', '--agent', 'grok', '--worktree', 'path:/t', '--prompt', '/loop-review u', '--surface', 'terminal']
  assert.deepEqual(launchArgs({ agent: 'grok', tree: '/t', prompt: '/loop-review u' }), [...base, '--json'])
  assert.deepEqual(launchArgs({ agent: 'grok', tree: '/t', prompt: '/loop-review u', retry: 'op1' }), [...base, '--retry-launch', 'op1', '--json'])
})

test('launchedReviewer needs a pane and a terminal, and says whether the prompt was delivered', () => {
  const outcome = { kind: 'terminal', handle: 'term_1', paneKey: 'tab:leaf' }
  assert.deepEqual(launchedReviewer({ outcome, prompt: { outcome: 'handed-to-terminal' } }), {
    paneKey: 'tab:leaf', terminal: 'term_1', delivery: 'handed-to-terminal', delivered: true
  })
  assert.equal(launchedReviewer({ outcome, prompt: { outcome: 'not-delivered' } }).delivered, false)
  assert.equal(launchedReviewer({ outcome, prompt: { outcome: 'unconfirmed' } }).delivered, true)
  assert.equal(launchedReviewer({ outcome }).delivery, 'unknown')
  assert.throws(() => launchedReviewer({ outcome: { handle: 'term_1' } }), /pane and terminal/)
  assert.throws(() => launchedReviewer(undefined), /pane and terminal/)
})

test('pullRequestKey ignores a trailing slash, a query and a fragment', () => {
  const url = 'https://gitlab.com/acme/api/-/merge_requests/5'
  for (const variant of [url, `${url}/`, `${url}?tab=changes`, `${url}#note_1`, ` ${url} `]) assert.equal(pullRequestKey(variant), url)
})

test('busyAgents lists other agents still working in the checkout', () => {
  const agents = [
    { paneKey: 'me', state: 'working' },
    { paneKey: 'a', state: 'working' },
    { paneKey: 'b', state: 'waiting' },
    { paneKey: 'c', state: 'blocked' },
    { paneKey: 'd', state: 'done' }
  ]
  assert.deepEqual(busyAgents({ agents, ownPaneKey: 'me' }).map(({ paneKey }) => paneKey), ['a', 'b', 'c'])
  assert.equal(busyAgents({ agents, ownPaneKey: null }).length, 4)
})

test('parseReport reads loop-review\'s Status and Autopilot lines', () => {
  const report = '## loop-review: u\n\n**Status:** DONE\n**Autopilot:** waiting: CI still running after 60 minutes\n'
  assert.deepEqual(parseReport(report), { status: 'DONE', autopilot: 'waiting: CI still running after 60 minutes' })
  assert.deepEqual(parseReport('**Status:** BLOCKED\n**Autopilot:** skipped: autopilot not found'), {
    status: 'BLOCKED',
    autopilot: 'skipped: autopilot not found'
  })
  assert.deepEqual(parseReport('Waiting for the pipeline, I will report when it finishes.'), { status: null, autopilot: null })
  assert.deepEqual(parseReport(null), { status: null, autopilot: null })
})

const START = 1_000_000
const review = { paneKey: 'p', startedAt: START }
const at = seconds => START + seconds * 1000
const stateOf = (agents, seconds, terminalAlive = true) => reviewerState({ agents, review, terminalAlive, now: at(seconds) })

test('reviewerState reports a finished review with its parsed report', () => {
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: '**Status:** DONE\n**Autopilot:** merge-ready', updatedAt: at(50) }]
  const state = stateOf(agents, 60)
  assert.equal(state.state, 'done')
  assert.equal(state.status, 'DONE')
  assert.equal(state.autopilot, 'merge-ready')
  assert.equal(state.elapsedSeconds, 60)
  assert.equal(state.timedOut, false)
})

test('reviewerState does not take a reviewer that never ran for a finished one', () => {
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: null, updatedAt: at(1) }]
  assert.equal(stateOf(agents, 5).state, 'starting')
  assert.equal(stateOf([], 5).state, 'starting')
  assert.equal(stateOf([], STUCK_STARTING_SECONDS).state, 'starting')
  assert.equal(stateOf([], STUCK_STARTING_SECONDS + 1).state, 'stuck')
})

test('reviewerState keeps waiting on a reviewer that paused without a report, until it stalls', () => {
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: 'Waiting for the pipeline.', updatedAt: at(600) }]
  assert.equal(stateOf(agents, 600 + 60).state, 'idle')
  assert.equal(isFinal(stateOf(agents, 600 + 60)), false)
  assert.equal(stateOf(agents, 600 + STALLED_IDLE_SECONDS).state, 'idle')
  assert.equal(stateOf(agents, 600 + STALLED_IDLE_SECONDS + 1).state, 'stalled')
})

test('reviewerState measures a pause from the reviewer\'s last update, not from the launch', () => {
  const late = REVIEW_CAP_SECONDS - 60
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: 'Waiting for the pipeline.', updatedAt: at(late) }]
  assert.equal(stateOf(agents, late + 60).state, 'idle')
})

test('reviewerState counts a wait or a block as work until it has lasted a minute', () => {
  for (const state of ['waiting', 'blocked']) {
    const agents = [{ paneKey: 'p', state, lastAssistantMessage: null }]
    assert.equal(stateOf(agents, 59).state, 'working', state)
    assert.equal(stateOf(agents, 60).state, state, state)
    const pastTheLimit = REVIEW_CAP_SECONDS + 1
    assert.equal(stateOf([{ ...agents[0], updatedAt: at(pastTheLimit) }], pastTheLimit).state, state, `${state} past the time limit`)
  }
})

test('reviewerState tells a closed reviewer apart and passes Orca\'s own states through', () => {
  assert.equal(stateOf([], 5, false).state, 'gone')
  assert.equal(stateOf([{ paneKey: 'p', state: 'waiting', lastAssistantMessage: null }], 60).state, 'waiting')
  assert.equal(stateOf([{ paneKey: 'p', state: 'working', lastAssistantMessage: null }], 5).state, 'working')
})

test('reviewerState times out on the time since launch, not since the last poll', () => {
  const working = [{ paneKey: 'p', state: 'working', lastAssistantMessage: null }]
  assert.equal(stateOf(working, REVIEW_CAP_SECONDS).timedOut, false)
  assert.equal(stateOf(working, REVIEW_CAP_SECONDS + 1).timedOut, true)
  assert.equal(isFinal(stateOf(working, REVIEW_CAP_SECONDS + 1)), true)
})

test('isFinal stops the wait only on states that need the resolver', () => {
  for (const state of ['done', 'waiting', 'blocked', 'gone', 'stuck', 'stalled']) assert.equal(isFinal({ state, timedOut: false }), true, state)
  for (const state of ['starting', 'working', 'idle']) assert.equal(isFinal({ state, timedOut: false }), false, state)
})

test('orphanLaunch adopts one agent, stops on several, and gives up after the window', () => {
  assert.equal(orphanLaunch({ busy: [{ paneKey: 'a' }], elapsedSeconds: 0 }).state, 'adopt')
  assert.equal(orphanLaunch({ busy: [{ paneKey: 'a' }, { paneKey: 'b' }], elapsedSeconds: 0 }).state, 'ambiguous')
  assert.deepEqual([orphanLaunch({ busy: [], elapsedSeconds: 299 }).state, orphanLaunch({ busy: [], elapsedSeconds: 299 }).final], ['launching', false])
  assert.deepEqual([orphanLaunch({ busy: [], elapsedSeconds: 300 }).state, orphanLaunch({ busy: [], elapsedSeconds: 300 }).final], ['launch-failed', true])
})

test('paneKeyOf builds the pane key that Orca agent list uses, from a terminal', () => {
  assert.equal(paneKeyOf({ tabId: 't', leafId: 'l' }), 't:l')
})

test('unreviewedPullRequests lists only open pull requests not yet reviewed', () => {
  const pullRequests = { a: { issue: 1, reviewed: false }, b: { issue: 2, reviewed: true }, c: { issue: 3, reviewed: false } }
  assert.deepEqual(unreviewedPullRequests({ pullRequests, openUrls: new Set(['a', 'b']) }), [{ url: 'a', issue: 1 }])
})

test('reviewerState waits out a reviewer whose CI takes up to an hour', () => {
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: 'Waiting for the pipeline.', updatedAt: at(0) }]
  assert.equal(stateOf(agents, 60 * 60).state, 'idle')
})

test('pullRequestKey reduces any page of a pull request to its canonical URL', () => {
  const mr = 'https://gitlab.com/acme/api/-/merge_requests/5'
  for (const typed of [mr, `${mr}/`, `${mr}/diffs`, `${mr}/diffs?view=inline`, `${mr}#note_1`]) assert.equal(pullRequestKey(typed), mr, typed)
  assert.equal(pullRequestKey('https://github.com/a/b/pull/7/files'), 'https://github.com/a/b/pull/7')
})

test('unrecordedPullRequest finds the open pull request that closes the current issue without a check-pr record', () => {
  const closing = [{ url: 'u4', head: 'b', issues: [4] }, { url: 'u2', head: 'b', issues: [2, 3] }]
  assert.deepEqual(unrecordedPullRequest({ current: { issue: 2 }, closing, pullRequests: {}, branch: 'b' }), { url: 'u2', head: 'b', issues: [2, 3] })
  assert.equal(unrecordedPullRequest({ current: { issue: 2 }, closing, pullRequests: { u2: {} }, branch: 'b' }), null)
  assert.equal(unrecordedPullRequest({ current: null, closing, pullRequests: {}, branch: 'b' }), null)
  assert.equal(unrecordedPullRequest({ current: { issue: 2 }, closing: [{ url: 'fork', head: 'b', issues: [2], fork: true }], pullRequests: {}, branch: 'b' }), null)
})

test('summarizeQueue keeps the output short however many issues are open', () => {
  const ranked = Array.from({ length: 90 }, (_, number) => ({ number, title: 't', priority: 3, bug: false, url: 'u', labels: [] }))
  const summary = summarizeQueue({ ranked, skipped: [{ number: 1, title: 't', labels: ['x'], reason: 'r' }] })
  assert.deepEqual([summary.candidates, summary.upcoming.length], [90, 5])
  assert.deepEqual(summary.skipped, [{ number: 1, reason: 'r' }])
})

test('reviewerState reads a reviewer that ended its turn on a question as waiting', () => {
  const agents = [{ paneKey: 'p', state: 'done', lastAssistantMessage: 'Should I drop the migration?  ', updatedAt: at(0) }]
  assert.equal(stateOf(agents, 60).state, 'waiting')
})

test('recordedIssues lists the issues of open pull requests this run opened', () => {
  const pullRequests = { a: { issue: 1 }, b: { issue: 2 } }
  assert.deepEqual(recordedIssues({ pullRequests, openUrls: new Set(['b']) }), [2])
})

test('skillInvocation uses the sigil each reviewer invokes skills with', () => {
  assert.equal(skillInvocation('claude', 'microlink-loop-review'), '/microlink-loop-review')
  assert.equal(skillInvocation('codex', 'microlink-loop-review'), '$microlink-loop-review')
})

test('unrecordedPullRequest only claims a pull request from the branch checked out here', () => {
  const closing = [{ url: 'theirs', head: 'other-session', issues: [2] }, { url: 'ours', head: 'fix-2', issues: [2] }]
  assert.equal(unrecordedPullRequest({ current: { issue: 2 }, closing, pullRequests: {}, branch: 'fix-2' }).url, 'ours')
  assert.equal(unrecordedPullRequest({ current: { issue: 2 }, closing: closing.slice(0, 1), pullRequests: {}, branch: 'fix-2' }), null)
})

test('setAsideIssue reports the current issue once a label set it aside, and nothing else', () => {
  const skipped = [{ number: 2, reason: 'labeled as waiting on a person' }, { number: 3, reason: 'an open pull request already closes it' }]
  assert.equal(setAsideIssue({ current: { issue: 2 }, skipped }), 2)
  assert.equal(setAsideIssue({ current: { issue: 3 }, skipped }), null)
  assert.equal(setAsideIssue({ current: null, skipped }), null)
})

test('pullRequestRepo reads the repository a pull request URL belongs to', () => {
  assert.equal(pullRequestRepo('https://gitlab.com/Acme/API/-/merge_requests/5/diffs'), 'gitlab.com/acme/api')
  assert.equal(pullRequestRepo('https://gitlab.com/group/sub/api/-/merge_requests/5'), 'gitlab.com/group/sub/api')
  assert.equal(pullRequestRepo('https://github.com/acme/api/pull/7/files'), 'github.com/acme/api')
  assert.equal(pullRequestRepo('5'), null)
})

test('a label matching an inherited object property is not a priority', () => {
  assert.equal(priorityRank({ labels: ['constructor'] }), 3)
  assert.equal(priorityRank({ labels: ['constructor', 'priority::high'] }), 1)
})

test('a wait on a review bot is never a CI wait, even when it names its check', () => {
  const stopped = autopilot => ({ forced: false, status: 'DONE', autopilot })
  for (const bot of ['CodeRabbit check rate limited', 'Cursor Bugbot check cancelled', 'a review bot and the CI pipeline']) {
    assert.equal(waitsOnCi(`waiting: ${bot}`), false, bot)
    assert.equal(ciWaitOf(stopped(`waiting: ${bot}`)), undefined, bot)
  }
  assert.equal(ciWaitOf(stopped('waiting: CI pipeline running')), 'waiting: CI pipeline running')
  assert.equal(ciWaitOf(stopped('waiting: merge queue')), 'waiting: merge queue')
})

test('reviewFinished needs a clean DONE that merged, or waits on nothing but a person', () => {
  const done = autopilot => reviewFinished({ forced: false, status: 'DONE', autopilot })
  assert.equal(done('merged 1a2b3c4'), true)
  assert.equal(done('Merged 9F8E7D6'), true)
  assert.equal(done('merged `1a2b3c4d`'), true)
  for (const notMerged of ['merged', 'Merged', 'merged? no: refused by ruleset', 'merged 12ab']) assert.equal(done(notMerged), false, notMerged)
  assert.equal(done('merge-ready'), true)
  assert.equal(done('mergeable soon'), false)
  assert.equal(done('not merged: ruleset'), false)
  assert.equal(done('waiting: approval from a maintainer'), true)
  assert.equal(done('waiting: CI pipeline'), false)
  assert.equal(done('waiting: merge queue still running'), false)
  assert.equal(done("waiting: a person, the base's queue is set to MERGE, not squash"), true)
  assert.equal(done('waiting: required checks'), false)
  for (const unsure of ['approval from a maintainer; CI is green', 'review from @kiko, checks pass', 'approval; CI still running', 'approval, then the pipeline', 'checks have not passed', 'CI not green yet', 'CI to pass']) {
    assert.equal(done(`waiting: ${unsure}`), false, unsure)
  }
  for (const bot of ['Review rate limited, next review in 49 minutes', 'review rate limited after 60 minutes on head 9ac3dc5', 'the automated review of 9ac3dc5', 'CodeRabbit check rate limited', 'Cursor Bugbot check cancelled', 'Code Rabbit', 'rate limited reviewer, retry in 20 minutes', 'coderabbitai[bot] skipped the head', 'a review bot still not done after 60 minutes', 'CodeRabbit rate limited', 'bugbot still running', 'Cursor Bugbot', 'bots']) {
    assert.equal(done(`waiting: ${bot}`), false, bot)
  }
  assert.equal(done('waiting: approval from @kiko, then robots.txt review'), true)
  assert.equal(done('waiting: approval from a required reviewer'), true)
  assert.equal(done('waiting: the author to confirm the cursor pagination contract'), true)
  assert.equal(done('waiting: the author to confirm the rate-limit policy'), true)
  assert.equal(done('waiting: cursor[bot] skipped the head'), false)
  assert.equal(done('skipped: autopilot missing'), false)
  assert.equal(done(null), false)
  assert.equal(reviewFinished({ forced: true, status: 'DONE', autopilot: 'merge-ready' }), false)
  assert.equal(reviewFinished({ forced: true, status: 'DONE', autopilot: 'merged 1a2b3c4' }), false)
  assert.equal(reviewFinished({ forced: false, status: 'BLOCKED', autopilot: 'merged 1a2b3c4' }), false)
})

test('styleInvocation names how to invoke poteto-mode, from the pstack plugin or a skill under any prefix', t => {
  const home = tempDir('style-')
  t.after(() => rmSync(home, { recursive: true }))
  assert.equal(styleInvocation({ home, agent: 'claude' }), null)
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true })
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ broken')
  assert.equal(styleInvocation({ home, agent: 'claude' }), null)
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'other@x': [] } }))
  assert.equal(styleInvocation({ home, agent: 'claude' }), null)
  mkdirSync(join(home, '.agents', 'skills', 'p'), { recursive: true })
  writeFileSync(join(home, '.agents', 'skills', 'p', 'SKILL.md'), '---\nname: pstack-poteto-mode\ndescription: x\n---\n')
  assert.equal(styleInvocation({ home, agent: 'claude' }), '/pstack-poteto-mode')
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'pstack@pstack-claude': [] } }))
  assert.equal(styleInvocation({ home, agent: 'claude' }), '/pstack:poteto-mode')
})

test('ciWaitOf keeps only a clean DONE that still waits on CI', () => {
  const stopped = autopilot => ({ forced: false, status: 'DONE', autopilot })
  assert.equal(ciWaitOf(stopped('waiting: CI pipeline')), 'waiting: CI pipeline')
  assert.equal(ciWaitOf(stopped('skipped: autopilot missing')), undefined)
  assert.equal(ciWaitOf(stopped('waiting: approval from a maintainer')), undefined)
  assert.equal(ciWaitOf({ forced: true, status: 'DONE', autopilot: 'waiting: CI' }), undefined)
  assert.equal(ciWaitOf({ forced: false, status: 'BLOCKED', autopilot: 'waiting: CI' }), undefined)
})

test('only grok trusts the checkout before launch, without starting a session', () => {
  assert.deepEqual(folderTrustArgs({ agent: 'grok', tree: '/t' }), ['--trust', '--cwd', '/t', 'models'])
  assert.equal(folderTrustArgs({ agent: 'claude', tree: '/t' }), null)
})

test('a review workspace is named after the pull request number on either forge', () => {
  assert.equal(reviewWorkspaceName('https://gitlab.com/acme/api/-/merge_requests/2199'), 'review-2199')
  assert.equal(reviewWorkspaceName('https://github.com/acme/api/pull/31'), 'review-31')
})

test('a review workspace starts from the pull request branch, nested under the run checkout', () => {
  assert.deepEqual(worktreeCreateArgs({ repo: '/r', name: 'review-5', base: 'fix/x', parent: '/w/run' }), [
    'worktree', 'create', '--repo', 'path:/r', '--name', 'review-5', '--base-branch', 'fix/x', '--parent-worktree', 'path:/w/run', '--json'
  ])
})

test('a reused review workspace is nested under the run checkout by path', () => {
  assert.deepEqual(worktreeParentArgs({ workspace: '/w/review-5', parent: '/w/run' }), [
    'worktree', 'set', '--worktree', 'path:/w/review-5', '--parent-worktree', 'path:/w/run', '--json'
  ])
})

test('a created workspace is read as its path and the branch Orca made for it', () => {
  assert.deepEqual(createdWorktree({ worktree: { path: '/w', branch: 'refs/heads/review-5-2' } }), { path: '/w', branch: 'review-5-2' })
  assert.throws(() => createdWorktree({}), /did not return the new workspace/)
  assert.throws(() => createdWorktree({ worktree: { path: '/w' } }), /did not return the new workspace/)
})

test('an unfinished workspace is one Orca named for the review that carries no marker in this repository', () => {
  const orcaWorktrees = [
    { path: '/w/review-5', displayName: 'review-5', branch: 'refs/heads/review-5' },
    { path: '/w/review-5-2', displayName: 'review-5', branch: 'refs/heads/review-5-2' },
    { path: '/w/review-50', displayName: 'review-50', branch: 'refs/heads/review-50' }
  ]
  const isUnmarkedWorktree = path => path === '/w/review-5-2' || path === '/w/review-50'
  assert.deepEqual(unfinishedWorkspaces({ orcaWorktrees, name: 'review-5', isUnmarkedWorktree }), ['/w/review-5-2'])
  assert.deepEqual(unfinishedWorkspaces({ orcaWorktrees: [], name: 'review-5', isUnmarkedWorktree }), [])
  assert.deepEqual(unfinishedWorkspaces({ orcaWorktrees, name: 'review-5', preexisting: ['/w/review-5-2'], isUnmarkedWorktree }), [])
  assert.deepEqual(workspacesNamed(orcaWorktrees, 'review-5'), ['/w/review-5', '/w/review-5-2'])
})

const porcelainOf = (...records) => records.map(fields => `${fields.join('\0')}\0`).join('\0')

test('the worktree holding a branch is found by its full ref, never by a prefix', () => {
  const porcelain = porcelainOf(
    ['worktree /a', 'HEAD 1', 'branch refs/heads/main'],
    ['worktree /b with space', 'HEAD 2', 'branch refs/heads/fix/x'],
    ['worktree /c', 'HEAD 3', 'detached']
  )
  assert.equal(worktreeOfBranch(porcelain, 'fix/x'), '/b with space')
  assert.equal(worktreeOfBranch(porcelain, 'fix'), null)
  assert.equal(worktreeOfBranch(porcelain, 'main'), '/a')
})

test('a worktree path holding a newline is read whole, never cut at the newline', () => {
  const porcelain = porcelainOf(['worktree /tmp/my\nrepo', 'HEAD 1', 'branch refs/heads/feature'], ['worktree /x', 'HEAD 2', 'locked', 'detached'])
  assert.equal(worktreeOfBranch(porcelain, 'feature'), '/tmp/my\nrepo')
  assert.deepEqual(worktreePaths(porcelain), ['/tmp/my\nrepo', '/x'])
})

test('a worktree is listed only under its exact path', () => {
  const porcelain = porcelainOf(['worktree /a', 'HEAD 1', 'branch refs/heads/main'], ['worktree /a/review-5', 'HEAD 2', 'detached'])
  assert.equal(listsWorktree(porcelain, '/a/review-5'), true)
  assert.equal(listsWorktree(porcelain, '/a/review'), false)
  assert.equal(listsWorktree('', '/a'), false)
})

test('the main worktree is the first git lists, wherever its git directory lives', () => {
  assert.equal(mainWorktree(porcelainOf(['worktree /src/app', 'HEAD 1', 'branch refs/heads/main'], ['worktree /w/review-5', 'HEAD 2', 'detached'])), '/src/app')
  assert.equal(mainWorktree(''), null)
})

test('a branch counts as made by Orca for a workspace only under its name or a numbered copy of it, with or without a prefix', () => {
  assert.equal(isOrcaBranchFor('review-5', 'review-5'), true)
  assert.equal(isOrcaBranchFor('review-5-2', 'review-5'), true)
  assert.equal(isOrcaBranchFor('dev/review-5', 'review-5'), true)
  assert.equal(isOrcaBranchFor('kiko/dev/review-5-3', 'review-5'), true)
  assert.equal(isOrcaBranchFor('review-50', 'review-5'), false)
  assert.equal(isOrcaBranchFor('dev/review-50', 'review-5'), false)
  assert.equal(isOrcaBranchFor('myreview-5', 'review-5'), false)
  assert.equal(isOrcaBranchFor('review-5-x', 'review-5'), false)
  assert.equal(isOrcaBranchFor('mine', 'review-5'), false)
  assert.equal(isOrcaBranchFor('HEAD', 'review-5'), false)
})

test('worktree paths are read from git in order', () => {
  assert.deepEqual(worktreePaths(porcelainOf(['worktree /a', 'HEAD 1', 'branch refs/heads/main'], ['worktree /b', 'HEAD 2', 'detached'])), ['/a', '/b'])
})

test('git is new enough only from 2.36, the first to list worktrees with -z', () => {
  assert.equal(gitAtLeast('git version 2.36.0', [2, 36]), true)
  assert.equal(gitAtLeast('git version 2.39.5 (Apple Git-154)', [2, 36]), true)
  assert.equal(gitAtLeast('git version 3.0.1', [2, 36]), true)
  assert.equal(gitAtLeast('git version 2.35.9', [2, 36]), false)
  assert.equal(gitAtLeast('git version 1.99.0', [2, 36]), false)
  assert.equal(gitAtLeast('not git', [2, 36]), false)
})

test('only build output counts as rebuildable', () => {
  const folders = ['node_modules', 'dist', 'build', 'coverage', '.nyc_output', '.next', '.turbo', '.cache']
  const files = ['node_modules', '.eslintcache', '.DS_Store', 'tsconfig.tsbuildinfo']
  for (const name of folders) {
    assert.equal(isRebuildable(`${name}/`), true, name)
    assert.equal(isRebuildable(`packages/a/${name}/`), true, name)
  }
  for (const name of files) {
    assert.equal(isRebuildable(name), true, name)
    assert.equal(isRebuildable(`packages/a/${name}`), true, name)
  }
  for (const name of folders.filter(name => !files.includes(name))) assert.equal(isRebuildable(name), false, name)
  for (const path of ['.env', 'secrets/', 'dist/.env', 'node_modules.bak', 'tsbuildinfo', 'x.tsbuildinfo/', '.eslintcache/', '.DS_Store/']) assert.equal(isRebuildable(path), false, path)
})
