import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const TIER_RANKS = {
  critical: 0,
  urgent: 0,
  blocker: 0,
  highest: 0,
  high: 1,
  major: 1,
  medium: 2,
  normal: 2,
  low: 4,
  minor: 4,
  trivial: 4,
  lowest: 4
}
const LOWEST_RANK = 4
const PRIORITY_WORDS = new Set(['priority', 'severity', 'prio', 'sev'])
const PRIORITY_FILLER = new Set(['bug', 'issue'])
const TIER_CODE = /^[ps](\d)$/
const UNLABELED_RANK = 3
const BUG_WORDS = new Set(['bug', 'regression'])
const SKIP_PHRASES = [
  ['blocked'],
  ['on', 'hold'],
  ['needs', 'input'],
  ['needs', 'decision'],
  ['needs', 'info'],
  ['awaiting', 'response'],
  ['question'],
  ['discussion'],
  ['duplicate'],
  ['invalid'],
  ['wontfix'],
  ['wont', 'fix'],
  ["won't", 'fix']
]
const FORGE_HOST_ALIASES = { 'ssh.github.com': 'github.com', 'www.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com', 'www.gitlab.com': 'gitlab.com' }
const SCP_REMOTE = /^(?:[^@/]+@)?([^/:]+):(.+?)(?:\.git)?\/?$/
const UNDELIVERED_PROMPT = 'not-delivered'
const LOOP_REVIEW_SKILL = 'loop-review'
const REVIEW_STATUS = /\*\*Status:\*\*\s*(DONE|BLOCKED)\b/
const REVIEW_AUTOPILOT = /\*\*Autopilot:\*\*\s*([^\n]+)/
const LIVE_AGENT_STATES = new Set(['working', 'waiting', 'blocked'])
const NEEDS_A_PERSON = new Set(['waiting', 'blocked'])
const PASSING_WAIT_SECONDS = 60

export const MAX_REVIEWS_PER_PULL_REQUEST = 3
export const REVIEW_CAP_SECONDS = 8 * 60 * 60
export const CI_WAIT_CAP_SECONDS = 60 * 60
export const STUCK_STARTING_SECONDS = 3 * 60
export const STALLED_IDLE_SECONDS = 75 * 60
export const UNREACHABLE_SECONDS = 5 * 60
export const OUTAGE_GAP_SECONDS = 3 * 60
export const ADOPT_WINDOW_SECONDS = 5 * 60

const repoKey = (host, path) =>
  `${FORGE_HOST_ALIASES[host.toLowerCase()] ?? host}/${path.replace(/^\/+/, '').replace(/(?:\.git)?\/*$/, '')}`.toLowerCase()

export const remoteRepo = remote => {
  const value = remote.trim()
  if (/^[\w+]+:\/\//.test(value)) {
    try {
      const url = new URL(value)
      return url.hostname && url.pathname.length > 1 ? repoKey(url.hostname, url.pathname) : null
    } catch {
      return null
    }
  }
  const match = value.match(SCP_REMOTE)
  return match ? repoKey(match[1], match[2]) : null
}

export const forgeOf = repo => {
  if (repo?.startsWith('gitlab.com/')) return 'gitlab'
  if (repo?.startsWith('github.com/')) return 'github'
  return null
}

export const parsePages = text => {
  const pages = []
  let rest = text.trim()
  while (rest) {
    const end = pageEnd(rest)
    pages.push(...JSON.parse(rest.slice(0, end)))
    rest = rest.slice(end).trim()
  }
  return pages
}

const pageEnd = text => {
  let depth = 0
  let inString = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (char === '\\') index++
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '[' || char === '{') depth++
    else if ((char === ']' || char === '}') && --depth === 0) return index + 1
  }
  throw new SyntaxError('unterminated JSON page')
}

export const normalizeIssue = (forge, raw) =>
  forge === 'github'
    ? {
        number: raw.number,
        title: raw.title,
        url: raw.url,
        createdAt: raw.createdAt,
        labels: (raw.labels ?? []).map(label => label.name),
        assignees: (raw.assignees ?? []).map(user => user.login)
      }
    : {
        number: raw.iid,
        title: raw.title,
        url: raw.web_url,
        createdAt: raw.created_at,
        labels: raw.labels ?? [],
        assignees: (raw.assignees ?? []).map(user => user.username)
      }

export const githubClosedIssues = (references, repo) =>
  (references ?? [])
    .filter(({ repository }) => !repository || `github.com/${repository.owner.login}/${repository.name}`.toLowerCase() === repo)
    .map(({ number }) => number)

export const gitlabClosedIssues = (issues, projectId) =>
  (issues ?? []).filter(issue => issue.project_id === undefined || issue.project_id === projectId).map(issue => issue.iid)

const labelWords = label => label.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean)

const codeRank = digit => (Number(digit) <= TIER_RANKS.medium ? Number(digit) : LOWEST_RANK)

const labelRank = label => {
  const words = labelWords(label)
  const prefixed = words.some(word => PRIORITY_WORDS.has(word))
  const ranks = []
  for (const word of words) {
    if (Object.hasOwn(TIER_RANKS, word)) ranks.push(TIER_RANKS[word])
    else if (TIER_CODE.test(word)) ranks.push(codeRank(word.match(TIER_CODE)[1]))
    else if (prefixed && /^\d$/.test(word)) ranks.push(codeRank(word))
    else if (!PRIORITY_WORDS.has(word) && !PRIORITY_FILLER.has(word)) return undefined
  }
  return ranks.length ? Math.min(...ranks) : undefined
}

export const priorityRank = issue => {
  const ranks = issue.labels.map(labelRank).filter(rank => rank !== undefined)
  return ranks.length ? Math.min(...ranks) : UNLABELED_RANK
}

const containsPhrase = (words, phrase) =>
  words.some((_, start) => phrase.every((word, offset) => words[start + offset] === word))

const isSkipLabel = label => {
  const words = labelWords(label)
  return SKIP_PHRASES.some(phrase => containsPhrase(words, phrase))
}

const isBug = issue => issue.labels.some(label => labelWords(label).some(word => BUG_WORDS.has(word)))

const skipReason = (issue, { taken, me }) => {
  if (taken.has(issue.number)) return 'an open pull request already closes it'
  if (issue.labels.some(isSkipLabel)) return SET_ASIDE_REASON
  if (issue.assignees.length && !issue.assignees.includes(me)) return `assigned to ${issue.assignees.join(', ')}`
  return null
}

const byUrgency = (a, b) =>
  a.priority - b.priority ||
  Number(b.bug) - Number(a.bug) ||
  Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
  a.number - b.number

export const rankIssues = ({ issues, closed, me }) => {
  const taken = new Set(closed)
  const ranked = []
  const skipped = []
  for (const issue of issues) {
    const reason = skipReason(issue, { taken, me })
    if (reason) skipped.push({ number: issue.number, title: issue.title, labels: issue.labels, reason })
    else ranked.push({ ...issue, priority: priorityRank(issue), bug: isBug(issue) })
  }
  return { ranked: ranked.sort(byUrgency), skipped }
}

const frontmatterName = text => {
  const block = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1]
  return block?.match(/^name:\s*["']?([\w-]+)["']?\s*$/m)?.[1] ?? null
}

const isInstallOf = (name, skill) => name === skill || Boolean(name?.endsWith(`-${skill}`))

const installedName = file => (existsSync(file) ? frontmatterName(readFileSync(file, 'utf8')) : null)

export const installedSkillName = (roots, skill = LOOP_REVIEW_SKILL) => {
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root).sort()) {
      const name = installedName(join(root, entry, 'SKILL.md'))
      if (isInstallOf(name, skill)) return name
    }
  }
  return null
}

const SKILL_SIGIL = { codex: '$' }

export const skillInvocation = (agent, name) => `${SKILL_SIGIL[agent] ?? '/'}${name}`

const PSTACK_PLUGIN = /^pstack@/
const STYLE_SKILL = 'poteto-mode'

const installedPlugins = home => {
  const file = join(home, '.claude', 'plugins', 'installed_plugins.json')
  if (!existsSync(file)) return []
  try {
    return Object.keys(JSON.parse(readFileSync(file, 'utf8')).plugins ?? {})
  } catch {
    return []
  }
}

export const styleInvocation = ({ home, agent }) => {
  if (installedPlugins(home).some(name => PSTACK_PLUGIN.test(name))) return `/pstack:${STYLE_SKILL}`
  const skill = installedSkillName(skillRoots({ home, agent }), STYLE_SKILL)
  return skill ? skillInvocation(agent, skill) : null
}

export const skillRoots = ({ home, agent }) => [
  join(home, `.${agent}`, 'skills'),
  join(home, '.agents', 'skills'),
  join(home, '.claude', 'skills')
]

const FOLDER_TRUST = {
  grok: tree => ['--trust', '--cwd', tree, 'models']
}

export const folderTrustArgs = ({ agent, tree }) => FOLDER_TRUST[agent]?.(tree) ?? null

export const launchArgs = ({ agent, tree, prompt, retry }) => [
  'agent', 'launch',
  '--agent', agent,
  '--worktree', `path:${tree}`,
  '--prompt', prompt,
  '--surface', 'terminal',
  ...(retry ? ['--retry-launch', retry] : []),
  '--json'
]

export const reviewWorkspaceName = url => `review-${url.match(/\/(?:pull|merge_requests)\/(\d+)/)?.[1] ?? 'pull-request'}`

export const worktreeCreateArgs = ({ repo, name, base, parent }) => [
  'worktree', 'create',
  '--repo', `path:${repo}`,
  '--name', name,
  '--base-branch', base,
  '--parent-worktree', `path:${parent}`,
  '--json'
]

export const worktreeParentArgs = ({ workspace, parent }) => ['worktree', 'set', '--worktree', `path:${workspace}`, '--parent-worktree', `path:${parent}`, '--json']

const branchName = ref => ref?.replace(/^refs\/heads\//, '') ?? null

export const createdWorktree = result => {
  const { path, branch } = result?.worktree ?? {}
  if (!path || !branch) throw new Error('orca did not return the new workspace')
  return { path, branch: branchName(branch) }
}

export const MIN_GIT = [2, 36]

export const gitAtLeast = (version, [major, minor]) => {
  const [, have, haveMinor] = version.match(/(\d+)\.(\d+)/) ?? []
  if (!have) return false
  return Number(have) > major || (Number(have) === major && Number(haveMinor) >= minor)
}

export const workspacesNamed = (orcaWorktrees, name) => orcaWorktrees.filter(({ displayName }) => displayName === name).map(({ path }) => path)

export const unfinishedWorkspaces = ({ orcaWorktrees, name, preexisting = [], isUnmarkedWorktree }) =>
  workspacesNamed(orcaWorktrees, name).filter(path => !preexisting.includes(path) && isUnmarkedWorktree(path))

export const isOrcaBranchFor = (branch, name) => new RegExp(`(^|/)${name}(-\\d+)?$`).test(branch)

const field = line => {
  const space = line.indexOf(' ')
  return space < 0 ? [line, true] : [line.slice(0, space), line.slice(space + 1)]
}

const parseWorktrees = porcelain =>
  porcelain
    .split('\0\0')
    .filter(Boolean)
    .map(record => Object.fromEntries(record.split('\0').filter(Boolean).map(field)))

export const worktreeOfBranch = (porcelain, branch) =>
  parseWorktrees(porcelain).find(entry => entry.branch === `refs/heads/${branch}`)?.worktree ?? null

export const listsWorktree = (porcelain, path) => parseWorktrees(porcelain).some(entry => entry.worktree === path)

export const mainWorktree = porcelain => parseWorktrees(porcelain)[0]?.worktree ?? null

export const worktreePaths = porcelain => parseWorktrees(porcelain).map(entry => entry.worktree)

export const launchedReviewer = result => {
  const { paneKey, handle } = result?.outcome ?? {}
  if (!paneKey || !handle) {
    throw new Error('orca did not return the reviewer pane and terminal: run review-stop to clear the record, then review again')
  }
  const delivery = result.prompt?.outcome ?? 'unknown'
  return { paneKey, terminal: handle, delivery, delivered: delivery !== UNDELIVERED_PROMPT }
}

const PULL_REQUEST_REPO = /^(.+?)\/(?:-\/merge_requests|pull)\/\d+(?:[/?#].*)?$/

export const pullRequestRepo = url => {
  const prefix = url.trim().match(PULL_REQUEST_REPO)?.[1]
  return prefix ? remoteRepo(prefix) : null
}

const PULL_REQUEST_PATH = /^(.*?\/(?:pull|merge_requests)\/\d+)(?:[/?#].*)?$/

export const pullRequestKey = url => {
  const trimmed = url.trim()
  return trimmed.match(PULL_REQUEST_PATH)?.[1] ?? trimmed.replace(/[?#].*$/, '').replace(/\/+$/, '')
}

export const busyAgents = ({ agents, ownPaneKey }) =>
  agents.filter(agent => LIVE_AGENT_STATES.has(agent.state) && agent.paneKey !== ownPaneKey)

export const parseReport = report => ({
  status: report?.match(REVIEW_STATUS)?.[1] ?? null,
  autopilot: report?.match(REVIEW_AUTOPILOT)?.[1].trim() ?? null
})

const secondsBetween = (from, to) => Math.floor((to - from) / 1000)

const asksAQuestion = report => Boolean(report?.trim().endsWith('?'))

export const reviewerState = ({ agents, review, terminalAlive, now }) => {
  const elapsed = secondsBetween(review.startedAt, now)
  const timing = { elapsedSeconds: elapsed, timedOut: elapsed > REVIEW_CAP_SECONDS }
  const agent = agents.find(candidate => candidate.paneKey === review.paneKey)
  if (!agent) {
    if (!terminalAlive) return { state: 'gone', report: null, ...parseReport(null), ...timing }
    const state = elapsed > STUCK_STARTING_SECONDS ? 'stuck' : 'starting'
    return { state, report: null, ...parseReport(null), ...timing }
  }
  const report = agent.lastAssistantMessage ?? null
  const parsed = parseReport(report)
  const idle = secondsBetween(agent.updatedAt ?? review.startedAt, now)
  const isPassingWait = !timing.timedOut && NEEDS_A_PERSON.has(agent.state) && idle < PASSING_WAIT_SECONDS
  if (agent.state !== 'done') return { state: isPassingWait ? 'working' : agent.state, report, ...parsed, ...timing }
  if (parsed.status) return { state: 'done', report, ...parsed, ...timing }
  if (asksAQuestion(report)) return { state: 'waiting', report, ...parsed, ...timing }
  if (report === null && elapsed <= STUCK_STARTING_SECONDS) return { state: 'starting', report, ...parsed, ...timing }
  return { state: idle > STALLED_IDLE_SECONDS ? 'stalled' : 'idle', report, ...parsed, ...timing }
}

const WAITS_ON_CI = /\b(ci|pipelines?|checks?|merge\s+queue)\b/i
const WAITS_ON_A_REVIEW_BOT = /\b(bots?|code\s*rabbit\w*|bugbot|review\w*\s+rate[ -]?limit\w*|rate[ -]?limit\w*\s+review\w*|automated review)\b|\[bot\]/i

const waitingReason = autopilot => autopilot?.match(/^waiting\b:?\s*(.*)$/is)?.[1] ?? null

export const waitsOnCi = autopilot => {
  const reason = waitingReason(autopilot)
  if (reason === null) return false
  return WAITS_ON_CI.test(reason) && !WAITS_ON_A_REVIEW_BOT.test(reason)
}

const isCleanDone = ({ forced, status, autopilot }) => !forced && status === 'DONE' && Boolean(autopilot)

const LEFT_NOTHING_TO_DO = /^(merged\s+`?[0-9a-f]{7,40}\b|merge-ready\b)/i

const REBUILDABLE_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage', '.nyc_output', '.next', '.turbo', '.cache'])

const REBUILDABLE_FILES = new Set(['node_modules', '.eslintcache', '.DS_Store'])

export const isRebuildable = path => {
  const isFolder = path.endsWith('/')
  const name = path.replace(/\/$/, '').split('/').pop()
  if (isFolder) return REBUILDABLE_FOLDERS.has(name)
  return REBUILDABLE_FILES.has(name) || name.endsWith('.tsbuildinfo')
}

export const reviewFinished = stopped => {
  if (!isCleanDone(stopped)) return false
  if (LEFT_NOTHING_TO_DO.test(stopped.autopilot)) return true
  const reason = waitingReason(stopped.autopilot)
  return reason !== null && !WAITS_ON_CI.test(reason) && !WAITS_ON_A_REVIEW_BOT.test(reason)
}

export const ciWaitOf = stopped => (isCleanDone(stopped) && waitsOnCi(stopped.autopilot) ? stopped.autopilot : undefined)

export const isFinal = ({ state, timedOut }) => timedOut || ['done', 'waiting', 'blocked', 'gone', 'stuck', 'stalled'].includes(state)

export const paneKeyOf = terminal => `${terminal.tabId}:${terminal.leafId}`

export const orphanLaunch = ({ busy, elapsedSeconds }) => {
  if (busy.length === 1) return { state: 'adopt', agent: busy[0] }
  if (busy.length > 1) return { state: 'ambiguous', final: true, next: 'several agents are working in this checkout: stop the run and report it' }
  if (elapsedSeconds < ADOPT_WINDOW_SECONDS) return { state: 'launching', final: false, next: 'run review-wait again' }
  return { state: 'launch-failed', final: true, next: 'no reviewer started: run review-stop, then review-done, then review again' }
}

export const unrecordedPullRequest = ({ current, closing, pullRequests, branch }) =>
  current
    ? closing.find(({ url, head, issues, fork }) => head === branch && !fork && issues.includes(current.issue) && !pullRequests[pullRequestKey(url)]) ?? null
    : null

const SET_ASIDE_REASON = 'labeled as waiting on a person'

export const setAsideIssue = ({ current, skipped }) =>
  current ? skipped.find(issue => issue.number === current.issue && issue.reason === SET_ASIDE_REASON)?.number ?? null : null

export const UPCOMING_SHOWN = 5

const ISSUE_NUMBER = /^#?([1-9]\d*)$/
const GITHUB_ISSUE_PATH = /^(\/[^/]+\/[^/]+)\/issues\/([1-9]\d*)(?:\/.*)?$/
const GITLAB_ISSUE_PATH = /^(\/.+)\/-\/(?:issues(?:\/incident)?|work_items)\/([1-9]\d*)(?:\/.*)?$/
const REFERENCE_SEPARATORS = /[\s,;]+/
const SURROUNDING_PUNCTUATION = /^\(+|[.:)]+$/g

const exactNumber = digits => {
  const number = Number(digits)
  return Number.isSafeInteger(number) ? number : null
}

const issueRoute = host => {
  const canonical = FORGE_HOST_ALIASES[host.toLowerCase()] ?? host.toLowerCase()
  if (canonical === 'gitlab.com') return GITLAB_ISSUE_PATH
  if (canonical === 'github.com') return GITHUB_ISSUE_PATH
  return null
}

const issueOfUrl = (reference, repo) => {
  if (!URL.canParse(reference)) return null
  const url = new URL(reference)
  const pattern = issueRoute(url.host)
  const [, project, number] = pattern ? url.pathname.match(pattern) ?? [] : []
  return number && remoteRepo(`${url.protocol}//${url.host}${project}`) === repo ? exactNumber(number) : null
}

const issueOf = (reference, repo) => {
  const number = reference.match(ISSUE_NUMBER)?.[1]
  return number ? exactNumber(number) : issueOfUrl(reference, repo)
}

export const parseIssueScope = (references, repo) => {
  const issues = new Set()
  const invalid = []
  for (const reference of references.flatMap(value => value.split(REFERENCE_SEPARATORS))) {
    const token = reference.replace(SURROUNDING_PUNCTUATION, '')
    if (!token) continue
    const number = issueOf(token, repo)
    if (number) issues.add(number)
    else invalid.push(token)
  }
  return { issues: [...issues].sort((a, b) => a - b), invalid }
}

export const scopeQueue = ({ ranked, skipped, scope }) => {
  if (!scope) return { ranked, skipped }
  const inScope = new Set(scope)
  const listed = new Set([...ranked, ...skipped].map(({ number }) => number))
  return {
    ranked: ranked.filter(({ number }) => inScope.has(number)),
    skipped: skipped.filter(({ number }) => inScope.has(number)),
    notOpen: scope.filter(number => !listed.has(number))
  }
}

export const summarizeQueue = ({ ranked, skipped }) => ({
  candidates: ranked.length,
  upcoming: ranked.slice(0, UPCOMING_SHOWN).map(({ number, title, priority, bug }) => ({ number, title, priority, bug })),
  skipped: skipped.map(({ number, reason }) => ({ number, reason }))
})

export const recordedIssues = ({ pullRequests, openUrls }) =>
  Object.entries(pullRequests).filter(([url]) => openUrls.has(url)).map(([, record]) => record.issue)

const goneWhileWaiting = ({ pullRequests, openUrls }) =>
  Object.entries(pullRequests).filter(([url, record]) => (record.waitingOn || record.stillWaitingOn) && !openUrls.has(url))

export const closedWhileWaiting = ({ pullRequests, openUrls, openIssues }) =>
  goneWhileWaiting({ pullRequests, openUrls })
    .filter(([, record]) => openIssues.has(record.issue))
    .map(([url, record]) => ({ url, issue: record.issue, waitingOn: record.waitingOn || record.stillWaitingOn }))

export const unlistedWaitingIssues = ({ pullRequests, openUrls, openIssues }) => [
  ...new Set(goneWhileWaiting({ pullRequests, openUrls }).map(([, record]) => record.issue).filter(issue => !openIssues.has(issue)))
]

export const ciWaitLeftSeconds = ({ waitingSince }, now) =>
  Math.max(0, Math.ceil(CI_WAIT_CAP_SECONDS - (now - (waitingSince ?? 0)) / 1000))

export const stillWaiting = pullRequests =>
  Object.entries(pullRequests)
    .filter(([, record]) => record.stillWaitingOn)
    .map(([url, record]) => ({ url, issue: record.issue, waitingOn: record.stillWaitingOn }))

export const unreviewedPullRequests = ({ pullRequests, openUrls }) =>
  Object.entries(pullRequests)
    .filter(([url, record]) => !record.reviewed && openUrls.has(url))
    .map(([url, record]) => ({ url, issue: record.issue }))

export const workLeft = ({ running, stopped, current, goal, pullRequests, queued }) => {
  const reviewing = Object.keys(running ?? {})
  const waiting = Object.entries(pullRequests ?? {}).filter(([url, record]) => !record.reviewed && !reviewing.includes(url)).map(([url]) => url)
  return [
    stopped && `the verdict on ${stopped.url} is not acted on (review-state shows it, review-done closes it)`,
    reviewing.length && `in review: ${reviewing.join(', ')} (review-wait)`,
    waiting.length && `not reviewed or settled: ${waiting.join(', ')}`,
    current && `issue #${current.issue} is in hand (next says when nothing is left)`,
    queued && 'the issues of this run are not picked up yet (next)',
    goal && `the goal "${goal.text}" is not closed (check that ${goal.doneWhen}, then goal --done)`
  ].filter(Boolean)
}
