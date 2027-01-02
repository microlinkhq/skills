#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, resolve as resolvePath } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'

import {
  busyAgents,
  forgeOf,
  githubClosedIssues,
  gitlabClosedIssues,
  isFinal,
  folderTrustArgs,
  reviewWorkspaceName,
  worktreeCreateArgs,
  worktreeParentArgs,
  worktreeOfBranch,
  listsWorktree,
  createdWorktree,
  unfinishedWorkspaces,
  isOrcaBranchFor,
  mainWorktree,
  workspacesNamed,
  gitAtLeast,
  MIN_GIT,
  launchArgs,
  launchedReviewer,
  ADOPT_WINDOW_SECONDS,
  MAX_REVIEWS_PER_PULL_REQUEST,
  normalizeIssue,
  ciWaitOf,
  ciWaitLeftSeconds,
  closedWhileWaiting,
  unlistedWaitingIssues,
  stillWaiting,
  orphanLaunch,
  isRebuildable,
  reviewFinished,
  paneKeyOf,
  parsePages,
  parseReport,
  pullRequestKey,
  pullRequestRepo,
  rankIssues,
  parseIssueScope,
  scopeQueue,
  remoteRepo,
  REVIEW_CAP_SECONDS,
  reviewerState,
  setAsideIssue,
  installedSkillName,
  skillInvocation,
  skillRoots,
  styleInvocation,
  recordedIssues,
  summarizeQueue,
  OUTAGE_GAP_SECONDS,
  UNREACHABLE_SECONDS,
  unrecordedPullRequest,
  unreviewedPullRequests,
  workLeft
} from './lib.mjs'

const COMMAND_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const PAGE_SIZE = 100
const GITHUB_LIMIT = 1000
const DEFAULT_REVIEWER = 'claude'
const STALE_TERMINAL = 'terminal_handle_stale'
const RUN_DIR = 'autonomous'
const LEGACY_RUN_DIR = 'resolve-issues'
const STATE_FILE = `${RUN_DIR}/state.json`
const REVIEW_WORKSPACE_FILE = `${RUN_DIR}/review-workspace.json`
const MAX_ERROR_LINE = 200
const PANE_TAIL_LINES = '80'
const DEFAULT_WAIT_SECONDS = 60
const ORCA_QUERY_TIMEOUT_MS = 10_000
const CLOSING_LOOKUP_CONCURRENCY = 8
const MAX_LAUNCH_FAILURES = 3
const MAX_GOAL_REFILLS = 3
const MAX_WORKING_REVIEWS = 2
const MAX_PARALLEL_REVIEWS = 4
const MOVED_STATE = '[]\n'
const POLL_MS = Number(process.env.AUTONOMOUS_POLL_MS ?? 30_000)
const GIT_IN_PROGRESS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'index.lock']
const USAGE = `usage:
  run.mjs preflight
  run.mjs next
  run.mjs scope <issue number or url>... [--add] | --all
  run.mjs goal [<goal> --done-when <check> | --done]
  run.mjs reviewer [<orca agent id>]
  run.mjs check-pr <pull request url> <issue number>
  run.mjs review <pull request url> [--agent <orca agent id>] [--command </loop-review command>] [--retry-launch <operation id>]
  run.mjs review-upstream <pull request url> <workspace> [--agent <orca agent id>] [--command </loop-review command>] [--retry-launch <operation id>]
  run.mjs upstream
  run.mjs review-wait [--max-seconds <n>]
  run.mjs review-state
  run.mjs review-stop [<pull request url>] [--abandon-launch] [--force]
  run.mjs save-leftovers
  run.mjs review-done
  run.mjs settle <pull request url> [--waiting]
  run.mjs pause`

class Failure extends Error {}

const COMMAND_OPTIONS = { encoding: 'utf8', timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES }
const execFileAsync = promisify(execFile)

const run = (cmd, args, cwd) => execFileSync(cmd, args, { ...COMMAND_OPTIONS, cwd, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const firstLine = text => String(text ?? '').split('\n').map(line => line.trim()).find(Boolean)?.slice(0, MAX_ERROR_LINE)

const describe = (cmd, args) => `${cmd} ${args.slice(0, 2).join(' ')}`

const failed = (cmd, args, error) =>
  new Failure(`${describe(cmd, args)} failed: ${firstLine(error.stderr) ?? firstLine(error.message)}`)

const parseJson = (text, source) => {
  try {
    return JSON.parse(text)
  } catch {
    throw new Failure(`${source} did not reply with JSON: ${firstLine(text) ?? 'empty reply'}`)
  }
}

const runOrFail = (cmd, args, cwd) => {
  try {
    return run(cmd, args, cwd)
  } catch (error) {
    throw failed(cmd, args, error)
  }
}

const runAsync = async (cmd, args, cwd) => {
  try {
    return (await execFileAsync(cmd, args, { ...COMMAND_OPTIONS, cwd })).stdout.trim()
  } catch (error) {
    throw failed(cmd, args, error)
  }
}

const jsonAsync = async (cmd, args, cwd) => parseJson(await runAsync(cmd, args, cwd), describe(cmd, args))

const SLOW_ORCA_COMMANDS = new Set(['agent launch', 'worktree create', 'worktree rm'])

const orcaTimeout = args => (SLOW_ORCA_COMMANDS.has(`${args[0]} ${args[1]}`) ? COMMAND_TIMEOUT_MS : ORCA_QUERY_TIMEOUT_MS)

const orcaReply = args => {
  try {
    const stdout = execFileSync('orca', args, { ...COMMAND_OPTIONS, timeout: orcaTimeout(args), stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    return parseJson(stdout, describe('orca', args))
  } catch (error) {
    if (error instanceof Failure) throw error
    if (error.stdout) return parseJson(error.stdout, describe('orca', args))
    throw failed('orca', args, error)
  }
}

const operationIdOf = reply => JSON.stringify(reply.error ?? {}).match(/"operationId":"([^"]+)"/)?.[1] ?? null

const orcaError = (args, reply) => {
  const retry = operationIdOf(reply)
  const hint = retry ? ` (retry with --retry-launch ${retry}, never as a fresh launch)` : ''
  return Object.assign(new Failure(`${describe('orca', args)} failed: ${reply.error?.message ?? 'unknown error'}${hint}`), {
    operationId: retry
  })
}

const orca = args => {
  const reply = orcaReply(args)
  if (!reply.ok) throw orcaError(args, reply)
  return reply.result
}

const checkout = () => {
  const tree = runOrFail('git', ['rev-parse', '--show-toplevel'])
  const repo = remoteRepo(runOrFail('git', ['config', '--get', 'remote.origin.url'], tree))
  const forge = forgeOf(repo)
  if (!forge) throw new Failure(`${repo ?? 'origin'} is neither GitHub nor GitLab`)
  process.chdir(tree)
  adoptLegacyState(tree)
  const { gitPath } = treeContext(tree)
  refuseReviewWorkspace(gitPath(REVIEW_WORKSPACE_FILE))
  return { tree, repo, forge, gitPath, stateFile: gitPath(STATE_FILE) }
}

const linkedGitDirs = tree => {
  const admin = resolvePath(gitDirOf(tree, '--git-common-dir'), 'worktrees')
  return existsSync(admin) ? readdirSync(admin).map(id => resolvePath(admin, id)) : []
}

const moveFile = (from, to) => {
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

const legacyOf = (gitDir, file) => resolvePath(gitDir, LEGACY_RUN_DIR, basename(file))

const readIfPresent = path => {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

const createFile = (path, content) => {
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(path, content, { flag: 'wx' })
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    return false
  }
}

const adoptLegacyRunState = gitDir => {
  const legacy = legacyOf(gitDir, STATE_FILE)
  const current = resolvePath(gitDir, STATE_FILE)
  const adopted = existsSync(current)
  const saved = readIfPresent(legacy)
  if (saved === null || saved === MOVED_STATE) return
  if (adopted && saved !== readFileSync(current, 'utf8')) {
    throw new Failure(`a resolve-issues run wrote ${legacy} after ${current} was made: let it finish, remove the resolve-issues skill, then keep one of the two files and delete the other`)
  }
  if (adopted || createFile(current, saved)) writeFileSync(legacy, MOVED_STATE)
}

const adoptLegacyMarker = gitDir => {
  const legacy = legacyOf(gitDir, REVIEW_WORKSPACE_FILE)
  const current = resolvePath(gitDir, REVIEW_WORKSPACE_FILE)
  if (existsSync(legacy) && !existsSync(current)) moveFile(legacy, current)
}

const adoptLegacyState = tree => {
  const own = gitDirOf(tree, '--git-dir')
  adoptLegacyRunState(own)
  adoptLegacyMarker(own)
  for (const gitDir of linkedGitDirs(tree)) {
    if (readMarker(legacyOf(gitDir, REVIEW_WORKSPACE_FILE)).runCheckout === tree) adoptLegacyMarker(gitDir)
  }
}

const readMarker = marker => {
  try {
    const parsed = JSON.parse(readFileSync(marker, 'utf8'))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const refuseReviewWorkspace = marker => {
  if (!existsSync(marker)) return
  const { url = 'a pull request', runCheckout = 'the checkout the run started in' } = readMarker(marker)
  throw new Failure(`this is the review workspace of ${url}: fix, commit and push here, but run run.mjs from the run's checkout, ${runCheckout}`)
}

const treeContext = tree => ({ tree, gitPath: path => resolvePath(tree, runOrFail('git', ['rev-parse', '--git-path', path], tree)) })

const EMPTY_STATE = { scope: null, goal: null, current: null, running: {}, stopped: null, reviews: {}, pullRequests: {}, upstream: {} }

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const readState = file => {
  if (!existsSync(file)) return { ...EMPTY_STATE }
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(saved)) throw new Failure(`${file} is damaged (not a JSON object): inspect it before running again`)
  const { review, ...state } = saved
  return { ...EMPTY_STATE, ...state, running: { ...(review && { [review.url]: review }), ...state.running } }
}

const saveState = (file, state) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)
}

const writeState = (file, state) => saveState(file, { ...state, session: process.env.CLAUDE_CODE_SESSION_ID ?? null })

const runningReviews = state => Object.values(state.running)

const withRunning = (state, review) => ({ ...state, running: { ...state.running, [review.url]: review } })

const withoutRunning = (state, url) => ({ ...state, running: Object.fromEntries(Object.entries(state.running).filter(([key]) => key !== url)) })

const updateRunning = (stateFile, url, fields) => {
  const state = readState(stateFile)
  saveState(stateFile, withRunning(state, { ...state.running[url], ...fields }))
}

const requireNoGitOperation = ({ tree, gitPath }) => {
  const inProgress = GIT_IN_PROGRESS.filter(path => existsSync(gitPath(path)))
  if (inProgress.length) throw new Failure(`${tree} has a git operation in progress (${inProgress.join(', ')}); finish or abort it first`)
}

const isDirty = tree => Boolean(runOrFail('git', ['status', '--porcelain'], tree))

const requireCleanTree = context => {
  requireNoGitOperation(context)
  if (isDirty(context.tree)) {
    throw new Failure(`${context.tree} has uncommitted changes; commit them where they belong, or run save-leftovers (never git stash)`)
  }
}

const pushedRef = (tree, head) => {
  runOrFail('git', ['fetch', '--quiet', 'origin', `+refs/heads/${head}:refs/remotes/origin/${head}`], tree)
  return `refs/remotes/origin/${head}`
}

const requirePushed = (tree, head, local = 'HEAD') => {
  let ahead, behind
  try {
    const pushed = pushedRef(tree, head)
    ahead = Number(run('git', ['rev-list', '--count', `${pushed}..${local}`], tree))
    behind = Number(run('git', ['rev-list', '--count', `${local}..${pushed}`], tree))
  } catch (error) {
    if (error instanceof Failure) throw error
    throw new Failure(`cannot compare ${local} with origin/${head}: ${firstLine(error.stderr) ?? firstLine(error.message)}`)
  }
  if (ahead) throw new Failure(`${head} in ${tree} has ${ahead} unpushed commit(s): push them first, so the reviewer reviews what the pull request holds`)
  const update = local === 'HEAD' ? `git pull --ff-only origin ${head} in ${tree}` : `git fetch origin ${head}:${head}`
  if (behind) throw new Failure(`${head} in ${tree} is ${behind} commit(s) behind the pull request: ${update} first, so the reviewer starts from its tip`)
}

const repoPath = repo => repo.split('/').slice(1).join('/')

const gitlabProjectPath = repo => `projects/${encodeURIComponent(repoPath(repo))}`

const mapWithLimit = async (items, limit, task) => {
  const results = new Array(items.length)
  let nextIndex = 0
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const gitlabOpen = async (tree, repo, resource) =>
  parsePages(await runAsync('glab', ['api', '--paginate', `${gitlabProjectPath(repo)}/${resource}?state=opened&per_page=${PAGE_SIZE}`], tree))

const gitlabProject = (tree, repo) => jsonAsync('glab', ['api', gitlabProjectPath(repo)], tree)

const gitlabClosingReferences = (tree, repo, iid) => jsonAsync('glab', ['api', `${gitlabProjectPath(repo)}/merge_requests/${iid}/closes_issues`], tree)

const gitlabClosedBy = async (tree, repo, projectId, iid) => gitlabClosedIssues(await gitlabClosingReferences(tree, repo, iid), projectId)

const githubPullRequestNumber = url => url.match(/\/pull\/(\d+)/)?.[1] ?? url

const gitlabMergeRequestNumber = url => url.match(/merge_requests\/(\d+)/)?.[1] ?? url

const githubOpenPullRequests = (tree, repo, fields) =>
  jsonAsync('gh', ['pr', 'list', '--repo', repoPath(repo), '--state', 'open', '--limit', String(GITHUB_LIMIT), '--json', fields], tree)

const GITHUB_ISSUE_FIELDS = 'number,title,url,createdAt,labels,assignees'
const GITHUB_ISSUE_NOT_FOUND = /could not resolve to an issue/i
const GITHUB_PULL_REQUEST_NOT_FOUND = /could not resolve to a pullrequest/i

const githubIssue = async (tree, repo, number, fields) => {
  try {
    const issue = await jsonAsync('gh', ['issue', 'view', String(number), '--repo', repoPath(repo), '--json', fields], tree)
    return issue.state === 'OPEN' && /\/issues\/\d+$/.test(issue.url) ? issue : null
  } catch (error) {
    if (GITHUB_ISSUE_NOT_FOUND.test(error.message)) return null
    throw error
  }
}

const GITHUB_ISSUE_STATE_FIELDS = `${GITHUB_ISSUE_FIELDS},state`

const githubOpenIssue = (tree, repo, number) => githubIssue(tree, repo, number, GITHUB_ISSUE_STATE_FIELDS)

const githubScopedIssue = (tree, repo, number) =>
  githubIssue(tree, repo, number, `${GITHUB_ISSUE_STATE_FIELDS},closedByPullRequestsReferences`)

const githubPullRequestOpen = async (tree, repo, number) => {
  try {
    const pullRequest = await jsonAsync('gh', ['pr', 'view', String(number), '--repo', repoPath(repo), '--json', 'state,url,headRefName,isCrossRepository'], tree)
    return pullRequest.state === 'OPEN' ? pullRequest : null
  } catch (error) {
    if (GITHUB_PULL_REQUEST_NOT_FOUND.test(error.message)) return null
    throw error
  }
}

const closingPullRequest = reference => {
  const owner = reference?.repository?.owner?.login
  const name = reference?.repository?.name
  if (!owner || !name || !Number.isSafeInteger(reference.number)) return null
  return { number: reference.number, repo: `github.com/${owner}/${name}`.toLowerCase() }
}

const githubIssuesWithOpenClosingPullRequest = async (tree, issues) => {
  const links = issues.flatMap(issue =>
    (issue.closedByPullRequestsReferences ?? []).map(reference => ({ issue: issue.number, pullRequest: closingPullRequest(reference) }))
  )
  const closingKey = pullRequest => `${pullRequest.repo}#${pullRequest.number}`
  const pullRequests = []
  const seen = new Set()
  for (const { pullRequest } of links) {
    if (!pullRequest || seen.has(closingKey(pullRequest))) continue
    seen.add(closingKey(pullRequest))
    pullRequests.push(pullRequest)
  }
  const open = await mapWithLimit(pullRequests, CLOSING_LOOKUP_CONCURRENCY, pullRequest => githubPullRequestOpen(tree, pullRequest.repo, pullRequest.number))
  const viewed = new Map()
  for (let index = 0; index < pullRequests.length; index++) {
    if (open[index]) viewed.set(closingKey(pullRequests[index]), open[index])
  }
  const closedIssues = [...new Set(links.filter(({ pullRequest }) => !pullRequest || viewed.has(closingKey(pullRequest))).map(({ issue }) => issue))]
  const openPullRequests = links.flatMap(({ issue, pullRequest }) => {
    const found = pullRequest && viewed.get(closingKey(pullRequest))
    return found ? [{ issue, url: found.url, head: found.headRefName, fork: found.isCrossRepository === true }] : []
  })
  return { issues: closedIssues, pullRequests: openPullRequests }
}

const FORGE = {
  github: {
    me: tree => runAsync('gh', ['api', 'user', '--jq', '.login'], tree),
    issues: (tree, repo) =>
      jsonAsync('gh', ['issue', 'list', '--repo', repoPath(repo), '--state', 'open', '--limit', String(GITHUB_LIMIT), '--json', GITHUB_ISSUE_FIELDS], tree),
    openIssue: githubOpenIssue,
    scopedIssue: githubScopedIssue,
    openlyClosed: githubIssuesWithOpenClosingPullRequest,
    closed: async (tree, repo) => {
      const pullRequests = await githubOpenPullRequests(tree, repo, 'number,url,headRefName,isCrossRepository,closingIssuesReferences')
      return pullRequests.map(pr => ({ url: pr.url, head: pr.headRefName, fork: pr.isCrossRepository === true, issues: githubClosedIssues(pr.closingIssuesReferences, repo) }))
    },
    pullRequest: async (tree, repo, url) => {
      const number = githubPullRequestNumber(url)
      const [pr, repository, open] = await Promise.all([
        jsonAsync('gh', ['pr', 'view', number, '--repo', repoPath(repo), '--json', 'number,url,headRefName,headRefOid,baseRefName,closingIssuesReferences'], tree),
        jsonAsync('gh', ['repo', 'view', repoPath(repo), '--json', 'defaultBranchRef'], tree),
        githubOpenPullRequests(tree, repo, 'number,headRefName,isCrossRepository')
      ])
      return {
        url: pr.url,
        closes: githubClosedIssues(pr.closingIssuesReferences, repo),
        closesElsewhere: (pr.closingIssuesReferences ?? []).length - githubClosedIssues(pr.closingIssuesReferences, repo).length,
        head: pr.headRefName,
        sha: pr.headRefOid,
        base: pr.baseRefName,
        defaultBranch: repository.defaultBranchRef.name,
        otherHeads: open.filter(other => other.number !== pr.number && !other.isCrossRepository).map(other => other.headRefName)
      }
    }
  },
  gitlab: {
    me: async tree => (await jsonAsync('glab', ['api', 'user'], tree)).username,
    issues: (tree, repo) => gitlabOpen(tree, repo, 'issues'),
    closed: async (tree, repo) => {
      const [project, mergeRequests] = await Promise.all([gitlabProject(tree, repo), gitlabOpen(tree, repo, 'merge_requests')])
      const closed = await mapWithLimit(mergeRequests, CLOSING_LOOKUP_CONCURRENCY, mr => gitlabClosedBy(tree, repo, project.id, mr.iid))
      return mergeRequests.map((mr, index) => ({ url: mr.web_url, head: mr.source_branch, issues: closed[index] }))
    },
    pullRequest: async (tree, repo, url) => {
      const iid = gitlabMergeRequestNumber(url)
      const [project, mr, open] = await Promise.all([
        gitlabProject(tree, repo),
        jsonAsync('glab', ['api', `${gitlabProjectPath(repo)}/merge_requests/${iid}`], tree),
        gitlabOpen(tree, repo, 'merge_requests')
      ])
      const references = await gitlabClosingReferences(tree, repo, iid)
      const closes = gitlabClosedIssues(references, project.id)
      return {
        url: mr.web_url,
        closes,
        closesElsewhere: (references ?? []).length - closes.length,
        head: mr.source_branch,
        sha: mr.sha,
        base: mr.target_branch,
        defaultBranch: project.default_branch,
        otherHeads: open.filter(other => other.iid !== mr.iid && other.source_project_id === mr.source_project_id).map(other => other.source_branch)
      }
    }
  }
}

const refuseRunningReview = (state, url) => {
  if (state.running[url]) throw new Failure(`the review of ${url} is still running: run review-wait, then review-stop`)
}

const refuseReviewInCheckout = (state, checkoutTree) => {
  const here = runningReviews(state).find(({ tree }) => !tree || tree === checkoutTree)
  if (here) throw new Failure(`the review of ${here.url} is still running in this checkout: run review-wait, then review-stop`)
}

const refuseUnconfirmedLaunch = state => {
  const pending = runningReviews(state).find(review => review.pending)
  if (pending) throw new Failure(`the launch of the review of ${pending.url} is not confirmed: run review-wait and do what it says`)
}

const refuseStoppedReview = state => {
  if (state.stopped) {
    throw new Failure(`the review of ${state.stopped.url} stopped and was not acted on yet: act on its verdict (review-state shows it), clean the checkout, then run review-done`)
  }
}

const next = async () => {
  const context = checkout()
  const { tree, repo, forge, stateFile } = context
  const state = readState(stateFile)
  refuseStoppedReview(state)
  refuseReviewInCheckout(state, tree)
  refuseUnconfirmedLaunch(state)
  requireNoGitOperation(context)
  const reviewing = Object.keys(state.running)
  const api = FORGE[forge]
  const [issues, closing, me] = await Promise.all([api.issues(tree, repo), api.closed(tree, repo), api.me(tree)])
  const pullRequestsCut = forge === 'github' && closing.length >= GITHUB_LIMIT
  const issuesCut = forge === 'github' && issues.length >= GITHUB_LIMIT
  const truncated = pullRequestsCut || issuesCut
  const listed = closing.map(({ url }) => url).filter(Boolean).map(pullRequestKey)
  const open = new Set([...listed, ...reviewing, ...(pullRequestsCut ? Object.keys(state.pullRequests) : [])])
  const branch = runOrFail('git', ['rev-parse', '--abbrev-ref', 'HEAD'], tree)
  const unrecorded = unrecordedPullRequest({ current: state.current, closing, pullRequests: state.pullRequests, branch })
  if (unrecorded) {
    const { issue } = state.current
    throw new Failure(`${unrecorded.url} closes #${issue}, the issue this run is on, but check-pr has not passed it: run check-pr ${unrecorded.url} ${issue}, then review it (or settle it if you escalated it)`)
  }
  const listedOpenIssues = issues.map(raw => normalizeIssue(forge, raw))
  const listedNumbers = new Set(listedOpenIssues.map(({ number }) => number))
  const unlistedScope = issuesCut && state.scope ? state.scope.filter(number => !listedNumbers.has(number)) : []
  const omittedCurrent = issuesCut && state.current && !listedNumbers.has(state.current.issue) ? [state.current.issue] : []
  const unlistedNumbers = [...new Set([...omittedCurrent, ...unlistedScope])]
  const listedScope = api.openlyClosed && state.scope ? state.scope.filter(number => listedNumbers.has(number)) : []
  const listedCurrent = api.openlyClosed && pullRequestsCut && state.current && listedNumbers.has(state.current.issue) ? [state.current.issue] : []
  const closerNumbers = [...new Set([...unlistedNumbers, ...listedScope, ...listedCurrent])]
  const fetchedScoped = await mapWithLimit(closerNumbers, CLOSING_LOOKUP_CONCURRENCY, number => (api.scopedIssue ?? api.openIssue)(tree, repo, number))
  const foundScoped = fetchedScoped.filter(Boolean)
  const openIssues = [...listedOpenIssues, ...foundScoped.filter(raw => !listedNumbers.has(normalizeIssue(forge, raw).number)).map(raw => normalizeIssue(forge, raw))]
  const scopedClosed = foundScoped.length && api.openlyClosed ? await api.openlyClosed(tree, foundScoped) : { issues: [], pullRequests: [] }
  const handoff = scopedClosed.pullRequests.find(pullRequest =>
    state.current &&
    pullRequest.issue === state.current.issue &&
    pullRequest.head === branch &&
    pullRequest.url &&
    pullRequestRepo(pullRequest.url) === repo &&
    !pullRequest.fork &&
    !state.pullRequests[pullRequestKey(pullRequest.url)]
  )
  if (handoff) {
    const { issue } = state.current
    throw new Failure(`${handoff.url} closes #${issue}, the issue this run is on, but check-pr has not passed it: run check-pr ${handoff.url} ${issue}, then review it (or settle it if you escalated it)`)
  }
  const listedIssues = new Set(openIssues.map(issue => issue.number))
  const unlisted = issuesCut ? unlistedWaitingIssues({ pullRequests: state.pullRequests, openUrls: open, openIssues: listedIssues }) : []
  const unlistedOpen = await Promise.all(unlisted.map(issue => api.openIssue(tree, repo, issue)))
  const knownOpenIssues = new Set([...listedIssues, ...unlisted.filter((_, index) => unlistedOpen[index])])
  const [closedUnmerged] = closedWhileWaiting({ pullRequests: state.pullRequests, openUrls: open, openIssues: knownOpenIssues })
  if (closedUnmerged) {
    const { url, issue, waitingOn } = closedUnmerged
    throw new Failure(`${url} (closes #${issue}) is no longer open while it was ${waitingOn}, and #${issue} still is: read its state. Closed unmerged: escalate it as a closed pull request (step 5), which ends with settle ${url}. Merged: settle ${url}, and check #${issue} closes`)
  }
  const unreviewed = unreviewedPullRequests({ pullRequests: state.pullRequests, openUrls: open }).filter(({ url }) => !state.running[url])
  if (unreviewed.length) {
    const [{ url, issue }] = unreviewed
    const record = state.pullRequests[url]
    if (record?.waitingOn) {
      const left = ciWaitLeftSeconds(record, Date.now())
      if (!left) throw new Failure(`${url} (closes #${issue}) has been ${record.waitingOn} for an hour: stop polling and settle ${url} --waiting, so it stays listed as still waiting`)
      throw new Failure(`${url} (closes #${issue}) passed its review and is ${record.waitingOn}: poll it and its state for up to ${Math.ceil(left / 60)} more minutes, then review it again when green so loop-review merges it, fix, push and review again when red, or escalate it as a closed pull request (step 5) when closed`)
    }
    throw new Failure(`${url} (closes #${issue}) was opened by this run and is not reviewed yet: run review on it, or settle it if it was escalated`)
  }
  const closed = [...closing.flatMap(({ issues }) => issues), ...scopedClosed.issues, ...recordedIssues({ pullRequests: state.pullRequests, openUrls: open })]
  const queue = rankIssues({ issues: openIssues, closed, me })
  const { ranked, skipped, notOpen } = scopeQueue({ ...queue, scope: state.scope })
  const resumed = ranked.find(issue => issue.number === state.current?.issue)
  const dirty = isDirty(tree)
  if (dirty && !resumed) {
    const lost = state.current && queue.skipped.find(issue => issue.number === state.current.issue)
    const why = lost ? `#${lost.number}, the issue this run was on, is no longer available (${lost.reason})` : 'they belong to no open issue of this run'
    throw new Failure(`${tree} has uncommitted changes, and ${why}: commit them where they belong, or run save-leftovers (never git stash)`)
  }
  const setAside = setAsideIssue({ current: state.current, skipped: queue.skipped })
  const chosen = resumed ?? ranked[0] ?? null
  const latest = readState(stateFile)
  refuseStoppedReview(latest)
  const pullRequests = Object.fromEntries(Object.entries(latest.pullRequests).filter(([url]) => open.has(url)))
  const ranOut = !chosen && !reviewing.length
  const goal = latest.goal && latest.scope?.length && (ranOut || (chosen && latest.goal.drained)) ? { ...latest.goal, drained: !chosen } : latest.goal
  writeState(stateFile, { ...latest, goal, queued: false, current: chosen && { issue: chosen.number, pickedAt: resumed ? state.current.pickedAt : Date.now() }, pullRequests })
  return {
    repo,
    next: chosen,
    ...(reviewing.length && { reviewing }),
    ...(state.goal && { goal: { ...publicGoal(state.goal), refillsLeft: refillsLeft(state.goal) } }),
    ...(state.scope && { scope: state.scope, notOpen }),
    ...(resumed && { resumed: true, dirty }),
    ...(setAside && { setAside }),
    ...summarizeQueue({ ranked, skipped }),
    ...(stillWaiting(pullRequests).length && { stillWaiting: stillWaiting(pullRequests) }),
    ...(truncated && { truncated: true })
  }
}

const publicGoal = ({ text, doneWhen }) => ({ text, doneWhen })

const hasUnfinishedIssueRun = ({ scope, current, running, stopped }) => scope === null && Boolean(current || stopped || Object.keys(running).length)

const setGoal = (words, { 'done-when': doneWhen, done }) => {
  const { stateFile } = checkout()
  const state = readState(stateFile)
  if (done) {
    if (words.length || doneWhen !== undefined) throw new Failure('pass --done alone')
    if (!state.goal) return { goal: null, scope: state.scope }
    writeState(stateFile, { ...state, goal: null, scope: [], reviewer: undefined, queued: false })
    return { goal: null, scope: [] }
  }
  if (!words.length && doneWhen === undefined) {
    return { goal: state.goal && publicGoal(state.goal), scope: state.scope, ...(hasUnfinishedIssueRun(state) && { unfinished: true }) }
  }
  if (words.length > 1) throw new Failure('quote the goal as one argument')
  const goal = { text: words[0]?.trim(), doneWhen: doneWhen?.trim() }
  if (!goal.text || !goal.doneWhen) throw new Failure('pass the goal, and what proves it with --done-when')
  const isSameGoal = state.goal?.text === goal.text
  const scope = isSameGoal ? state.scope : []
  writeState(stateFile, { ...state, goal, scope, reviewer: isSameGoal ? state.reviewer : undefined })
  return { goal, scope }
}

const refillsLeft = ({ refills = 0 }) => MAX_GOAL_REFILLS - refills

const refill = goal => {
  if (!goal?.drained) return goal
  const refills = (goal.refills ?? 0) + 1
  if (refills > MAX_GOAL_REFILLS) {
    throw new Failure(`the units of this goal ran out ${refills} times and its done-when still fails: stop filing, report what you measured and what you would try next, and let the user decide`)
  }
  return { ...goal, refills, drained: false }
}

const refillOnceDone = ({ goal, running }) => (Object.keys(running).length ? goal : refill(goal))

const setScope = (references, { all, add }) => {
  const { repo, stateFile } = checkout()
  if (all && (add || references.length)) throw new Failure('pass the issues to work on, or --all, not both')
  if (all) {
    writeState(stateFile, { ...readState(stateFile), scope: null, goal: null, reviewer: undefined, queued: true })
    return { scope: null }
  }
  const { issues, invalid } = parseIssueScope(references, repo)
  if (invalid.length) throw new Failure(`not an issue of ${repo}: ${invalid.join(', ')}`)
  if (!issues.length) throw new Failure('name the issues to work on (numbers or issue URLs), or pass --all to work on every open issue')
  const state = readState(stateFile)
  if (add && !state.scope) throw new Failure('there is no scope to add to: the run works on every open issue')
  const scope = add ? [...new Set([...state.scope, ...issues])] : issues
  writeState(stateFile, { ...state, scope, goal: add ? refillOnceDone(state) : null, reviewer: add ? state.reviewer : undefined, queued: true })
  return { scope }
}

const commitsOnlyIn = (tree, range) => Number(runOrFail('git', ['rev-list', '--count', ...range], tree))

const sharesCommitsWith = (tree, { base, sha }, ref) => {
  const theirs = commitsOnlyIn(tree, [`origin/${base}..${ref}`])
  return commitsOnlyIn(tree, [`origin/${base}..${ref}`, `^${sha}`]) < theirs
}

const stackedOn = (tree, pr) =>
  pr.otherHeads.filter(head => {
    const ref = `refs/remotes/origin/${head}`
    return Boolean(runOrFail('git', ['for-each-ref', ref], tree)) && sharesCommitsWith(tree, pr, ref)
  })

const requireOwnRepo = (url, repo) => {
  const owner = pullRequestRepo(url)
  if (owner !== repo) throw new Failure(`${url} is not a pull request of ${repo}: give its full URL, and work only on pull requests of this repository`)
}

const checkPullRequest = async (url, issue) => {
  if (!url || !issue) throw new Failure(USAGE)
  const { tree, repo, forge, stateFile } = checkout()
  requireOwnRepo(url, repo)
  refuseRunningReview(readState(stateFile), pullRequestKey(url))
  const pr = await FORGE[forge].pullRequest(tree, repo, url)
  if (pr.base !== pr.defaultBranch) throw new Failure(`${url} targets ${pr.base}, not the default branch ${pr.defaultBranch}`)
  const closes = pr.closes.map(n => `#${n}`).join(', ') || 'nothing'
  if (!pr.closes.includes(Number(issue))) {
    throw new Failure(`${url} does not close #${issue} (it closes: ${closes}); start its description with "Closes #${issue}"`)
  }
  if (pr.closes.length > 1 || pr.closesElsewhere > 0) {
    throw new Failure(`${url} closes ${closes}, not only #${issue}: one pull request closes one issue, so file the others separately and drop them from its description`)
  }
  runOrFail('git', ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*'], tree)
  const stacked = stackedOn(tree, pr)
  if (stacked.length) {
    throw new Failure(`${url} shares commits with the open pull request branch ${stacked.join(', ')}: rebuild its branch from origin/${pr.defaultBranch}`)
  }
  const state = readState(stateFile)
  const key = pullRequestKey(pr.url ?? url)
  const known = state.pullRequests[key]
  const record = { ...known, issue: Number(issue), head: pr.head, reviewed: known?.reviewed ?? false }
  writeState(stateFile, { ...state, pullRequests: { ...state.pullRequests, [key]: record } })
  return { url: key, closes: pr.closes, base: pr.base }
}

const ownPaneKey = () => process.env.ORCA_PANE_KEY ?? null

const trustFolder = ({ agent, tree }) => {
  const args = folderTrustArgs({ agent, tree })
  if (!args) return
  try {
    run(agent, args, tree)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Failure(`${agent} is not on this script's PATH, though Orca lists it: add its folder to PATH`)
    throw new Failure(`${agent} cannot trust ${tree}, so it would stop at its folder-trust question: ${firstLine(error.stderr) ?? firstLine(error.message)}`)
  }
}

const requireReviewable = (tree, head) => {
  requireCleanTree(treeContext(tree))
  requirePushed(tree, head)
}

const hasLocalBranch = (tree, branch) => {
  try {
    run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], tree)
    return true
  } catch {
    return false
  }
}

const listWorktrees = tree => runOrFail('git', ['worktree', 'list', '--porcelain', '-z'], tree)

const gitDirOf = (tree, which) => runOrFail('git', ['rev-parse', '--path-format=absolute', which], tree)

const isMainCheckout = tree => gitDirOf(tree, '--git-dir') === gitDirOf(tree, '--git-common-dir')

const mainCheckout = tree => {
  if (isMainCheckout(tree)) return tree
  const main = mainWorktree(listWorktrees(tree))
  if (!main || !existsSync(resolvePath(main, '.git'))) {
    throw new Failure(`git does not know where the main checkout of ${tree} is (its git directory lives apart from it), so Orca cannot be told which repository it is: run run.mjs from the main checkout`)
  }
  return main
}

const asRunCheckout = (tree, worktrees, path) => (path && path === mainWorktree(worktrees) && isMainCheckout(tree) ? tree : path)

const deleteMergedBranch = (tree, branch) => {
  try {
    run('git', ['branch', '--quiet', '-d', branch], tree)
  } catch {}
}

const discardWorkspace = (tree, { path, branch }) => {
  try {
    if (orcaReply(['worktree', 'rm', '--worktree', `path:${path}`, '--force', '--json']).ok !== true) return false
  } catch {
    return false
  }
  deleteMergedBranch(tree, branch)
  return true
}

const switchOntoHead = (created, head) => {
  if (created.branch === head) return null
  try {
    run('git', ['switch', '--quiet', head], created.path)
    return null
  } catch (error) {
    return firstLine(error.stderr) ?? firstLine(error.message)
  }
}

const untouchedBySwitch = (created, head) => currentBranch(created.path) !== head && !isDirty(created.path)

const moveOntoHead = (tree, created, head) => {
  const failed = switchOntoHead(created, head)
  if (failed && !untouchedBySwitch(created, head)) {
    throw new Failure(`the new review workspace ${created.path} reported an error switching to ${head}, and the switch changed it, so it was kept: inspect it, then review again or remove it in Orca: ${failed}`)
  }
  if (failed) {
    const outcome = discardWorkspace(tree, created) ? 'so it was removed' : 'and Orca could not remove it: remove it in Orca'
    throw new Failure(`the new review workspace ${created.path} could not switch to ${head}, ${outcome}: ${failed}`)
  }
  if (created.branch !== head) deleteMergedBranch(created.path, created.branch)
  return created.path
}

const finishUnfinished = (unfinished, head) => {
  const failed = switchOntoHead(unfinished, head)
  if (failed) throw new Failure(`the unfinished review workspace ${unfinished.path} could not switch to ${head}: ${failed}`)
  if (unfinished.branch !== head) deleteMergedBranch(unfinished.path, unfinished.branch)
  return unfinished.path
}

const createReviewTree = (tree, url, head) => {
  try {
    return createdWorktree(orca(worktreeCreateArgs({ repo: mainCheckout(tree), name: reviewWorkspaceName(url), base: head, parent: tree })))
  } catch (error) {
    if (error instanceof Failure) throw error
    throw new Failure(error.message)
  }
}

const agentsIn = tree => orca(['agent', 'list', '--worktree', `path:${tree}`, '--json']).agents

const refuseBusyTree = (tree, why, knownPanes = []) => {
  const known = new Set(knownPanes)
  const busy = busyAgents({ agents: agentsIn(tree), ownPaneKey: ownPaneKey() }).filter(({ paneKey }) => !known.has(paneKey))
  if (busy.length) throw new Failure(`an agent is ${busy[0].state} in ${tree} (${busy[0].title ?? busy[0].paneKey})${why}`)
}

const BUSY_REVIEW_TREE = ': it may be a person working on this pull request, so wait for it before starting a review'

const markerOf = tree => treeContext(tree).gitPath(REVIEW_WORKSPACE_FILE)

const markReviewWorkspace = ({ reviewTree, url, runCheckout }) => {
  const marker = markerOf(reviewTree)
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, `${JSON.stringify({ url, runCheckout })}\n`)
}

const worktreeList = tree => {
  runOrFail('git', ['worktree', 'prune'], tree)
  return listWorktrees(tree)
}

const isWorkspaceOf = (path, url) =>
  existsSync(resolvePath(path, '.git')) && existsSync(markerOf(path)) && readMarker(markerOf(path)).url === url

const markedWorktrees = tree => {
  const admin = resolvePath(gitDirOf(tree, '--git-common-dir'), 'worktrees')
  if (!existsSync(admin)) return []
  return readdirSync(admin).flatMap(id => {
    const marker = resolvePath(admin, id, REVIEW_WORKSPACE_FILE)
    const pointer = resolvePath(admin, id, 'gitdir')
    if (!existsSync(marker) || !existsSync(pointer)) return []
    return [{ path: dirname(resolvePath(admin, id, readFileSync(pointer, 'utf8').trim())), url: readMarker(marker).url }]
  })
}

const existingWorkspace = ({ tree, worktrees, url, record }) => {
  const marked = markedWorktrees(tree)
    .filter(entry => entry.url === url && existsSync(entry.path) && listsWorktree(worktrees, entry.path))
    .map(entry => entry.path)
  return marked.includes(record.workspace) ? record.workspace : marked[0] ?? null
}

const currentBranch = tree => runOrFail('git', ['rev-parse', '--abbrev-ref', 'HEAD'], tree)

const orcaWorktrees = tree => orca(['worktree', 'list', '--repo', `path:${mainCheckout(tree)}`, '--json']).worktrees

const unfinishedCreate = (tree, worktrees, { creating: name, preexisting }, head) => {
  const isUnmarkedWorktree = path => listsWorktree(worktrees, path) && existsSync(path) && !existsSync(markerOf(path))
  const found = unfinishedWorkspaces({ orcaWorktrees: orcaWorktrees(tree), name, preexisting, isUnmarkedWorktree })
  if (found.length > 1) throw new Failure(`Orca has ${found.length} unfinished workspaces named ${name}: remove the extra ones in Orca, then review again`)
  if (!found.length) return null
  const [path] = found
  refuseBusyTree(path, BUSY_REVIEW_TREE)
  requireNoGitOperation(treeContext(path))
  if (isDirty(path)) throw new Failure(`the unfinished review workspace ${path} has uncommitted changes, which a git hook or a person may have made: inspect them there and remove what does not belong, or remove the workspace in Orca, then review again`)
  const branch = currentBranch(path)
  if (branch !== head && !isOrcaBranchFor(branch, name)) {
    throw new Failure(`the unfinished review workspace ${path} is on ${branch}, which Orca did not make for it: remove the workspace in Orca, then review again`)
  }
  return { path, branch }
}

const requireOnHead = (tree, head, holder) => {
  const branch = currentBranch(tree)
  if (branch === head) return
  const release = holder ? `${holder} holds ${head}, so switch it off first, then ` : ''
  throw new Failure(`the review workspace ${tree} is on ${branch}, not ${head}: ${release}switch it back (git -C ${tree} switch ${head}), then review again`)
}

const prepareWorkspace = (workspace, head, holder) => {
  refuseBusyTree(workspace, BUSY_REVIEW_TREE)
  requireNoGitOperation(treeContext(workspace))
  if (isDirty(workspace)) throw new Failure(`the review workspace ${workspace} has uncommitted changes: commit and push the ones that belong to the pull request, and remove the rest there, then review again`)
  requireOnHead(workspace, head, holder)
  requirePushed(workspace, head)
}

const releaseBranch = ({ tree }, holder, head) => {
  if (holder && holder !== tree && !existsSync(holder)) {
    throw new Failure(`${head} is checked out in ${holder}, a locked worktree whose folder is gone: run git worktree unlock ${holder}, then review again`)
  }
  if (holder && holder !== tree) {
    throw new Failure(`${head} is checked out in ${holder}, which is not this pull request's review workspace: switch that checkout to another branch, then review again`)
  }
  if (holder === tree) {
    refuseBusyTree(tree, BUSY_REVIEW_TREE)
    requireReviewable(tree, head)
    runOrFail('git', ['switch', '--quiet', '--detach'], tree)
  } else if (hasLocalBranch(tree, head)) {
    requirePushed(tree, head, `refs/heads/${head}`)
  } else {
    runOrFail('git', ['branch', '--quiet', '--no-track', head, pushedRef(tree, head)], tree)
  }
}

const recordWorkspace = (stateFile, url, fields) => {
  const state = readState(stateFile)
  writeState(stateFile, { ...state, pullRequests: { ...state.pullRequests, [url]: { ...state.pullRequests[url], ...fields } } })
}

const nestUnderRun = (tree, workspace) => {
  try {
    orcaReply(worktreeParentArgs({ workspace, parent: tree }))
  } catch {}
}

const adoptWorkspace = ({ tree, stateFile }, url, head, workspace) => {
  runOrFail('git', ['branch', '--quiet', `--set-upstream-to=origin/${head}`, head], workspace)
  markReviewWorkspace({ reviewTree: workspace, url, runCheckout: tree })
  recordWorkspace(stateFile, url, { workspace, creating: undefined, preexisting: undefined })
  return workspace
}

const requireReadyAfterSwitch = (workspace, head) => {
  if (isDirty(workspace)) {
    throw new Failure(`the review workspace ${workspace} has uncommitted changes after switching to ${head}, which a git hook may have made: inspect them there, remove what does not belong, then review again`)
  }
  requireOnHead(workspace, head)
  requirePushed(workspace, head)
  return workspace
}

const reviewTreeFor = (context, url, record) => {
  const { tree, stateFile } = context
  const { head } = record
  requireNoGitOperation(context)
  const worktrees = worktreeList(tree)
  const holder = asRunCheckout(tree, worktrees, worktreeOfBranch(worktrees, head))
  const existing = existingWorkspace({ tree, worktrees, url, record })
  if (existing) {
    prepareWorkspace(existing, head, holder === existing ? null : holder)
    nestUnderRun(tree, existing)
    return adoptWorkspace(context, url, head, existing)
  }
  const name = reviewWorkspaceName(url)
  const unfinished = record.creating === name ? unfinishedCreate(tree, worktrees, record, head) : null
  if (unfinished && holder === unfinished.path) requirePushed(unfinished.path, head)
  else releaseBranch(context, holder, head)
  if (unfinished) {
    nestUnderRun(tree, unfinished.path)
    return requireReadyAfterSwitch(adoptWorkspace(context, url, head, finishUnfinished(unfinished, head)), head)
  }
  recordWorkspace(stateFile, url, { creating: name, preexisting: workspacesNamed(orcaWorktrees(tree), name) })
  return requireReadyAfterSwitch(adoptWorkspace(context, url, head, moveOntoHead(tree, createReviewTree(tree, url, head), head)), head)
}

const requireAgent = agent => {
  const installed = orca(['agent', 'installed', '--json']).agents.map(({ id }) => id)
  if (!installed.includes(agent)) throw new Failure(`orca has no agent "${agent}"; installed: ${installed.join(', ')}`)
}

const savedReviewer = stateFile => readState(stateFile).reviewer ?? DEFAULT_REVIEWER

const setReviewer = agent => {
  const { stateFile } = checkout()
  if (agent === undefined) return { reviewer: savedReviewer(stateFile) }
  requireAgent(agent)
  writeState(stateFile, { ...readState(stateFile), reviewer: agent })
  return { reviewer: agent }
}

const loopReviewPrompt = ({ agent, command, url }) => {
  const skill = installedSkillName(skillRoots({ home: homedir(), agent }))
  const loopReview = command ?? (skill && skillInvocation(agent, skill))
  if (!loopReview) throw new Failure('the loop-review skill is not installed: npx -y skills add microlinkhq/skills/loop-review')
  return `${loopReview} ${url}`
}

const isAlive = pid => {
  try {
    return pid > 0 && process.kill(pid, 0)
  } catch {
    return false
  }
}

const isOnlyWaiting = ({ tree }) => {
  try {
    return readdirSync(treeContext(tree).gitPath('loop-review/waiting')).some(name => isAlive(Number(name)))
  } catch {
    return false
  }
}

const hasReviewSlot = reviews =>
  reviews.length < MAX_PARALLEL_REVIEWS && reviews.filter(review => !isOnlyWaiting(review)).length < MAX_WORKING_REVIEWS

const hasReviewLeft = (state, url) => (state.reviews[url] ?? 0) < MAX_REVIEWS_PER_PULL_REQUEST

const refuseFullReviews = state => {
  const reviews = runningReviews(state)
  if (hasReviewSlot(reviews)) return
  const urls = reviews.map(({ url }) => url)
  throw new Failure(`${urls.length} reviews are running (${urls.join(', ')}), the most a run keeps at once (${MAX_WORKING_REVIEWS} working, ${MAX_PARALLEL_REVIEWS} with the ones that only wait for CI or a bot): run review-wait until one is final or it names this pull request in reviewNext`)
}

const startReview = ({ url, agent: named, command, retry }) => {
  const context = checkout()
  const { tree, repo, stateFile } = context
  requireOwnRepo(url, repo)
  const state = readState(stateFile)
  const key = pullRequestKey(url)
  const lost = retry && state.running[key]?.pending ? state.running[key] : null
  if (lost?.operationId && lost.operationId !== retry) {
    throw new Failure(`the lost launch of ${key} is ${lost.operationId}, not ${retry}: retry with --retry-launch ${lost.operationId}`)
  }
  if (!lost) {
    refuseRunningReview(state, key)
    refuseStoppedReview(state)
    if (retry) throw new Failure(`${key} has no lost launch to retry: run review without --retry-launch`)
    refuseFullReviews(state)
  }
  if ((state.launchFailures ?? 0) >= MAX_LAUNCH_FAILURES) {
    writeState(stateFile, { ...state, launchFailures: 0 })
    throw new Failure(`Orca failed to start a reviewer ${MAX_LAUNCH_FAILURES} times in a row: stop the run and report it (the count starts again for the next run)`)
  }
  if (!lost && !hasReviewLeft(state, key)) {
    throw new Failure(`${key} was already reviewed ${MAX_REVIEWS_PER_PULL_REQUEST} times without being ready: escalate it`)
  }
  const reviews = (state.reviews[key] ?? 0) + (lost ? 0 : 1)
  const agent = lost?.agent ?? named ?? savedReviewer(stateFile)
  requireAgent(agent)
  const prompt = lost?.prompt ?? loopReviewPrompt({ agent, command, url })
  const record = state.pullRequests[key]
  if (!record?.head) throw new Failure(`${key} is not recorded by this run: run check-pr on it first`)
  const reviewTree = lost ? lost.tree ?? tree : reviewTreeFor(context, key, record)
  const knownPanes = lost ? lost.knownPanes ?? [] : agentsIn(reviewTree).map(({ paneKey }) => paneKey)
  trustFolder({ agent, tree: reviewTree })
  const startedAt = lost ? lost.startedAt : Date.now()
  const operationId = lost?.operationId ?? null
  const pending = { url: key, agent, tree: reviewTree, knownPanes, prompt, startedAt, pending: true, ...(operationId && { operationId }) }
  const latest = readState(stateFile)
  writeState(stateFile, withRunning({ ...latest, reviews: { ...latest.reviews, [key]: reviews } }, pending))
  return { context, pending, reviews }
}

const review = (url, { agent, command, 'retry-launch': retry }) => {
  if (!url) throw new Failure(USAGE)
  const { context, pending, reviews } = startReview({ url, agent, command, retry })
  const { stateFile } = context
  let result
  try {
    result = orca(launchArgs({ agent: pending.agent, tree: pending.tree, prompt: pending.prompt, retry }))
  } catch (error) {
    updateRunning(stateFile, pending.url, { operationId: error.operationId ?? pending.operationId ?? null })
    throw error
  }
  let reviewer
  try {
    reviewer = launchedReviewer(result)
  } catch (error) {
    throw new Failure(error.message)
  }
  const record = { ...pending, paneKey: reviewer.paneKey, terminal: reviewer.terminal, delivery: reviewer.delivery, pending: false, operationId: undefined }
  writeState(stateFile, withRunning(readState(stateFile), record))
  if (!reviewer.delivered) {
    orca(['terminal', 'close', '--terminal', reviewer.terminal, '--tab', '--json'])
    const state = readState(stateFile)
    writeState(stateFile, { ...withoutRunning(state, pending.url), reviews: { ...state.reviews, [pending.url]: reviews - 1 } })
    throw new Failure(`the reviewer's prompt was not delivered (${reviewer.delivery}); its tab was closed, run review again`)
  }
  writeState(stateFile, { ...readState(stateFile), launchFailures: 0 })
  return { ...record, review: reviews, of: MAX_REVIEWS_PER_PULL_REQUEST }
}

const FORGE_PULL_REQUEST = {
  github: async (repo, number, tree) => {
    const pr = await jsonAsync('gh', ['pr', 'view', number, '--repo', repoPath(repo), '--json', 'headRefName,headRefOid,state,isCrossRepository'], tree)
    return { head: pr.headRefName, sha: pr.headRefOid, merged: pr.state === 'MERGED', open: pr.state === 'OPEN', state: pr.state, fork: pr.isCrossRepository === true }
  },
  gitlab: async (repo, number, tree) => {
    const mr = await jsonAsync('glab', ['api', `${gitlabProjectPath(repo)}/merge_requests/${number}`], tree)
    return { head: mr.source_branch, sha: mr.sha, merged: mr.state === 'merged', open: mr.state === 'opened', state: mr.state, fork: mr.source_project_id !== mr.target_project_id }
  }
}

const forgePullRequest = (key, tree) => {
  const repo = pullRequestRepo(key)
  return FORGE_PULL_REQUEST[forgeOf(repo)](repo, key.split('/').pop(), tree)
}

const upstreamWorkspacePath = (cwd, workspace) => {
  const path = resolvePath(cwd, workspace)
  if (!existsSync(resolvePath(path, '.git'))) throw new Failure(`${path} is not a git checkout: give the workspace the fix was made in`)
  return realpathSync(path)
}

const requireUpstreamWorkspace = ({ workspace, repo, head }) => {
  const origin = remoteRepo(runOrFail('git', ['config', '--get', 'remote.origin.url'], workspace))
  if (origin !== repo) throw new Failure(`${workspace} is a checkout of ${origin}, not of ${repo}`)
  if (isMainCheckout(workspace)) {
    throw new Failure(`${workspace} is the main checkout of ${repo}, which a person may be using: make the fix in its own workspace (orca worktree create --repo path:${workspace} --name <name>), then review it there`)
  }
  if (orcaReply(['worktree', 'show', '--worktree', `path:${workspace}`, '--json']).ok !== true) {
    throw new Failure(`${workspace} is not an Orca workspace: open the fix from one (orca worktree create --repo path:<checkout of ${repo}> --name <name>), so a reviewer can be started there`)
  }
  refuseBusyTree(workspace, BUSY_REVIEW_TREE)
  const branch = currentBranch(workspace)
  if (branch !== head) throw new Failure(`${workspace} is on ${branch}, not on ${head}, the pull request branch: switch it there (git -C ${workspace} switch ${head}), then review again`)
  requireCleanTree(treeContext(workspace))
  requirePushed(workspace, head)
}

const requireReviewableUpstream = async ({ key, repo, workspace, tree }) => {
  const pr = await forgePullRequest(key, tree)
  if (!pr.open) throw new Failure(`${key} is not open (${pr.state}): nothing to review`)
  if (pr.fork) throw new Failure(`${key} comes from a fork: review-upstream needs its branch on ${repo}, so escalate the issue (step 5)`)
  requireUpstreamWorkspace({ workspace, repo, head: pr.head })
}

const writeUpstream = (stateFile, key, record) => {
  const state = readState(stateFile)
  const upstream = { ...state.upstream }
  if (record) upstream[key] = record
  else delete upstream[key]
  writeState(stateFile, { ...state, upstream })
}

const lostUpstreamLaunch = ({ upstream }, key) => (upstream[key]?.operationId ? upstream[key] : null)

const retriedLaunch = (state, key, retry) => {
  const lost = lostUpstreamLaunch(state, key)
  if (!retry && lost) {
    throw new Failure(`the launch of a reviewer for ${key} was lost and may have started one: retry with --retry-launch ${lost.operationId}, never as a fresh launch`)
  }
  if (!retry) return null
  if (!lost) throw new Failure(`no lost launch of ${key} is on record, so there is nothing to retry: run review-upstream without --retry-launch`)
  if (lost.operationId !== retry) throw new Failure(`the lost launch of ${key} is ${lost.operationId}, not ${retry}: retry with --retry-launch ${lost.operationId}`)
  return lost
}

const launchUpstream = ({ stateFile, key, record, retry }) => {
  let result
  try {
    result = orca(launchArgs({ agent: record.agent, tree: record.workspace, prompt: record.prompt, retry }))
  } catch (error) {
    if (error.operationId) writeUpstream(stateFile, key, { ...record, operationId: error.operationId })
    throw error
  }
  try {
    return launchedReviewer(result)
  } catch {
    throw new Failure(`orca returned no reviewer pane for ${key}: a reviewer may still have started in ${record.workspace}, so look there in Orca before launching again; upstream lists it as pending`)
  }
}

const reviewUpstream = async ([url, workspace], { agent: named, command, 'retry-launch': retry }) => {
  if (!url || !workspace) throw new Failure(USAGE)
  const cwd = process.cwd()
  const { tree, repo: runRepo, stateFile } = checkout()
  const key = pullRequestKey(url)
  const repo = pullRequestRepo(url)
  if (!forgeOf(repo)) throw new Failure(`${url} is neither a GitHub pull request nor a GitLab merge request`)
  if (repo === runRepo) {
    throw new Failure(`${url} is a pull request of ${runRepo}, where this ran: run review-upstream from the run's checkout, or review for a pull request of the run's own repository`)
  }
  const lost = retriedLaunch(readState(stateFile), key, retry)
  const workspacePath = upstreamWorkspacePath(cwd, workspace)
  if (lost && lost.workspace !== workspacePath) {
    throw new Failure(`the lost launch of ${key} was in ${lost.workspace}, not ${workspacePath}: retry it there`)
  }
  if (!lost) await requireReviewableUpstream({ key, repo, workspace: workspacePath, tree })
  const agent = lost?.agent ?? named ?? savedReviewer(stateFile)
  requireAgent(agent)
  const record = lost ?? { workspace: workspacePath, agent, prompt: loopReviewPrompt({ agent, command, url }), startedAt: Date.now(), pending: true }
  trustFolder({ agent: record.agent, tree: workspacePath })
  writeUpstream(stateFile, key, record)
  const reviewer = launchUpstream({ stateFile, key, record, retry })
  if (!reviewer.delivered) {
    orca(['terminal', 'close', '--terminal', reviewer.terminal, '--tab', '--json'])
    writeUpstream(stateFile, key, null)
    throw new Failure(`the reviewer's prompt was not delivered (${reviewer.delivery}); its tab was closed, run review-upstream again`)
  }
  const launched = { workspace: record.workspace, agent: record.agent, prompt: record.prompt, startedAt: record.startedAt, paneKey: reviewer.paneKey, terminal: reviewer.terminal }
  writeUpstream(stateFile, key, launched)
  return { url: key, ...launched }
}

const listedPullRequest = async (url, tree) => {
  try {
    return await forgePullRequest(url, tree)
  } catch (error) {
    return { open: true, state: `unknown (${error.message})` }
  }
}

const forgetUpstream = (stateFile, urls) => {
  const state = readState(stateFile)
  saveState(stateFile, { ...state, upstream: Object.fromEntries(Object.entries(state.upstream).filter(([url]) => !urls.includes(url))) })
}

const upstreamReviews = async () => {
  const { tree, stateFile } = checkout()
  const records = Object.entries(readState(stateFile).upstream)
  const listed = await Promise.all(records.map(async ([url, record]) => ({ url, ...record, pullRequest: await listedPullRequest(url, tree) })))
  const ended = listed.filter(({ pullRequest, operationId }) => !pullRequest.open && !operationId).map(({ url }) => url)
  if (ended.length) forgetUpstream(stateFile, ended)
  return { upstream: listed.map(({ pullRequest, ...record }) => ({ ...record, state: pullRequest.state })) }
}

const terminalAlive = terminal => {
  const reply = orcaReply(['terminal', 'show', '--terminal', terminal, '--json'])
  if (reply.ok) return reply.result.terminal?.connected !== false
  if (reply.error?.code === STALE_TERMINAL) return false
  throw orcaError(['terminal', 'show'], reply)
}

const NO_REPORT = { report: null, ...parseReport(null) }

const terminalOfPane = paneKey => orca(['terminal', 'list', '--json']).terminals.find(terminal => paneKeyOf(terminal) === paneKey)

const adoptOrphan = ({ tree, stateFile }, review) => {
  const known = new Set(review.knownPanes ?? [])
  const busy = busyAgents({ agents: agentsIn(review.tree ?? tree), ownPaneKey: ownPaneKey() }).filter(({ paneKey }) => !known.has(paneKey))
  const elapsedSeconds = Math.floor((Date.now() - review.startedAt) / 1000)
  const outcome = orphanLaunch({ busy, elapsedSeconds })
  if (outcome.state !== 'adopt') return { ...outcome, ...NO_REPORT }
  const terminal = terminalOfPane(outcome.agent.paneKey)
  if (!terminal && elapsedSeconds >= ADOPT_WINDOW_SECONDS) {
    return { state: 'ambiguous', final: true, next: 'an agent works in this checkout but Orca names no terminal for it: stop the run and report it', ...NO_REPORT }
  }
  if (!terminal) return { state: 'launching', final: false, next: 'run review-wait again', ...NO_REPORT }
  const adopted = { ...review, paneKey: outcome.agent.paneKey, terminal: terminal.handle, pending: false, adopted: true }
  saveState(stateFile, withRunning(readState(stateFile), adopted))
  return pollRunning(adopted)
}

const pollRunning = review => {
  const { agents } = orca(['agent', 'list', '--json'])
  const status = reviewerState({ agents, review, terminalAlive: terminalAlive(review.terminal), now: Date.now() })
  return { ...status, final: isFinal(status) }
}

const pollReviewer = (context, review) => {
  if (!review.pending) return pollRunning(review)
  if (review.operationId) {
    const next = `run review --retry-launch ${review.operationId} with the same url`
    return { state: 'launching', ...NO_REPORT, operationId: review.operationId, next, final: true }
  }
  return adoptOrphan(context, review)
}

const reviewStatus = (context, review) => ({ url: review.url, ...pollReviewer(context, review), terminal: readState(context.stateFile).running[review.url].terminal ?? null })

const VERDICTLESS_STATES = new Set(['unreachable', 'ambiguous', 'launching'])

const summarizeReviews = statuses => {
  if (statuses.length === 1) return statuses[0]
  const finals = statuses.filter(status => status.final)
  const final = finals.find(({ state }) => !VERDICTLESS_STATES.has(state)) ?? finals.find(({ state }) => state === 'launching') ?? finals[0]
  const reviewing = statuses.filter(status => status !== final).map(({ url }) => url)
  if (!final) return { state: 'working', final: false, reviewing }
  const deferred = VERDICTLESS_STATES.has(final.state) && finals.length < statuses.length
  return { ...final, final: !deferred, reviewing }
}

const isConfirmedOpen = (url, tree) => forgePullRequest(url, tree).then(({ open }) => open, () => false)

const needsTheRun = ({ final, state }) => final || VERDICTLESS_STATES.has(state)

const withReviewNext = async ({ tree, state, statuses }) => {
  const status = summarizeReviews(statuses)
  if (statuses.some(needsTheRun) || state.stopped || !hasReviewSlot(runningReviews(state))) return status
  const unreviewed = Object.entries(state.pullRequests)
    .filter(([url, { reviewed, waitingOn }]) => !reviewed && !waitingOn && !state.running[url] && hasReviewLeft(state, url))
    .map(([url]) => url)
  const open = await Promise.all(unreviewed.map(url => isConfirmedOpen(url, tree)))
  const reviewNext = unreviewed.filter((_, index) => open[index])
  return reviewNext.length ? { ...status, reviewNext } : status
}

const reviewState = () => {
  const context = checkout()
  const state = readState(context.stateFile)
  const { stopped } = state
  const reviewing = Object.keys(state.running)
  if (stopped) return { ...stopped, state: 'stopped', final: true, ...(reviewing.length && { reviewing }) }
  if (!reviewing.length) return { state: 'none', final: true }
  return summarizeReviews(runningReviews(state).map(review => pollTolerant(context, review)))
}

const recordFailure = (stateFile, review, error) => {
  const failedAt = Date.now()
  const sameOutage = failedAt - (review.failedAt ?? 0) <= OUTAGE_GAP_SECONDS * 1000
  const failingSince = (sameOutage && review.failingSince) || failedAt
  updateRunning(stateFile, review.url, { failingSince, failedAt })
  const failingFor = (failedAt - failingSince) / 1000
  const overCap = (failedAt - review.startedAt) / 1000 > REVIEW_CAP_SECONDS
  return { url: review.url, state: 'unreachable', error: error.message, failingSeconds: Math.floor(failingFor), final: failingFor >= UNREACHABLE_SECONDS || overCap }
}

const pollTolerant = (context, review) => {
  const { stateFile } = context
  try {
    const status = reviewStatus(context, review)
    if (review.failingSince) updateRunning(stateFile, review.url, { failingSince: undefined, failedAt: undefined })
    return status
  } catch (error) {
    if (!(error instanceof Failure)) throw error
    return recordFailure(stateFile, review, error)
  }
}

const reviewWait = async ({ 'max-seconds': maxSeconds }) => {
  const context = checkout()
  const { stateFile } = context
  const deadline = Date.now() + Number(maxSeconds ?? DEFAULT_WAIT_SECONDS) * 1000
  while (true) {
    const reviews = runningReviews(readState(stateFile))
    if (!reviews.length) return reviewState()
    const statuses = reviews.map(review => pollTolerant(context, review))
    if (summarizeReviews(statuses).final || Date.now() >= deadline) return withReviewNext({ tree: context.tree, state: readState(stateFile), statuses })
    await sleep(Math.min(POLL_MS, deadline - Date.now()))
  }
}

const paneTail = terminal => {
  const reply = orcaReply(['terminal', 'read', '--terminal', terminal, '--limit', PANE_TAIL_LINES, '--json'])
  return reply.ok ? reply.result.terminal?.tail ?? [] : []
}

const SETTLED_STATES = new Set(['done', 'waiting', 'blocked'])

const liveTerminal = review => {
  try {
    return terminalOfPane(review.paneKey)?.handle ?? review.terminal
  } catch (error) {
    if (error instanceof Failure) return review.terminal
    throw error
  }
}

const NEVER_STARTED = new Set(['launch-failed'])
const MAY_STILL_WORK = new Set(['working', 'starting', 'idle'])

const reviewToStop = (state, url) => {
  if (state.stopped) throw new Failure(`the review of ${state.stopped.url} is already stopped: act on it, then run review-done`)
  const reviews = runningReviews(state)
  if (!reviews.length) throw new Failure('no review is on record')
  if (!url && reviews.length > 1) throw new Failure(`${reviews.length} reviews are running: name the one to stop (${reviews.map(review => review.url).join(', ')})`)
  const review = url ? state.running[pullRequestKey(url)] : reviews[0]
  if (!review) throw new Failure(`no review of ${url} is on record; running: ${reviews.map(review => review.url).join(', ')}`)
  return review
}

const reviewStop = (url, { 'abandon-launch': abandon, force }) => {
  const context = checkout()
  const { stateFile } = context
  const review = reviewToStop(readState(stateFile), url)
  if (review.pending && review.operationId && !abandon) {
    throw new Failure(`the launch of the review of ${review.url} may have started a reviewer: run review --retry-launch ${review.operationId} with the same url first, or pass --abandon-launch if Orca no longer knows that operation`)
  }
  if (review.pending && abandon) refuseBusyTree(review.tree ?? context.tree, ' and may be the reviewer this launch started: wait for it to finish before abandoning the launch', review.knownPanes)
  const status = pollReviewer(context, review)
  if (status.state === 'launching' && !abandon) {
    throw new Failure(`the reviewer of ${review.url} may still be starting: run review-wait until it is final first`)
  }
  if (MAY_STILL_WORK.has(status.state) && !status.timedOut && !force) {
    throw new Failure(`the reviewer of ${review.url} is ${status.state}: run review-wait until it is final, or pass --force to close its tab and lose what it did not commit`)
  }
  const current = readState(stateFile).running[review.url]
  const alive = !current.pending && status.state !== 'gone'
  const terminal = alive ? liveTerminal(current) : null
  const tail = alive ? paneTail(terminal) : []
  const forced = status.state !== 'done'
  if (alive && forced) orca(['terminal', 'close', '--terminal', terminal, '--tab', '--json'])
  const stopped = {
    url: review.url,
    tree: review.tree,
    forced,
    reviewer: status.timedOut && !SETTLED_STATES.has(status.state) ? 'timedOut' : status.state,
    status: status.status,
    autopilot: status.autopilot,
    report: status.report,
    tail
  }
  const latest = readState(stateFile)
  const neverStarted = NEVER_STARTED.has(status.state) || (review.pending && abandon)
  const reviews = neverStarted ? { ...latest.reviews, [review.url]: Math.max(0, (latest.reviews[review.url] ?? 1) - 1) } : latest.reviews
  const launchFailures = (latest.launchFailures ?? 0) + (neverStarted ? 1 : 0)
  writeState(stateFile, { ...withoutRunning(latest, review.url), stopped, reviews, launchFailures })
  return stopped
}

const LEFTOVERS_REF = 'refs/autonomous/leftovers'

const refName = url => url.replace(/^https?:\/\//, '').replace(/[^\w.]+/g, '-')

const stoppedTree = (context, stopped) => {
  if (!stopped?.tree || stopped.tree === context.tree) return context
  return isWorkspaceOf(stopped.tree, stopped.url) ? treeContext(stopped.tree) : null
}

const goneReason = stopped =>
  existsSync(stopped.tree) ? `${stopped.tree} is no longer the review workspace of ${stopped.url}, so it is left alone` : `${stopped.tree} no longer exists`

const saveLeftovers = () => {
  const context = checkout()
  const state = readState(context.stateFile)
  refuseReviewInCheckout(state, context.tree)
  const reviewed = stoppedTree(context, state.stopped)
  if (!reviewed) return { saved: false, reason: goneReason(state.stopped) }
  const { tree, gitPath } = reviewed
  if (tree !== context.tree) refuseBusyTree(tree, ': it may be a person working on this pull request, so wait for it before saving leftovers')
  if (!runOrFail('git', ['status', '--porcelain'], tree)) return { saved: false, reason: 'nothing to save' }
  const index = gitPath(`${RUN_DIR}/leftovers.index`)
  mkdirSync(dirname(index), { recursive: true })
  const withIndex = { ...process.env, GIT_INDEX_FILE: index }
  const git = args => execFileSync('git', args, { ...COMMAND_OPTIONS, cwd: tree, env: withIndex, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const message = `autonomous: reviewer leftovers ${state.stopped?.url ?? ''}`.trim()
  const staged = runOrFail('git', ['commit-tree', runOrFail('git', ['write-tree'], tree), '-p', 'HEAD', '-m', `${message} (staged)`], tree)
  git(['read-tree', staged])
  git(['add', '--all'])
  const commit = git(['commit-tree', git(['write-tree']), '-p', staged, '-m', message])
  rmSync(index, { force: true })
  const ref = `${LEFTOVERS_REF}/${refName(state.stopped?.url ?? 'unknown')}-${Date.now()}`
  runOrFail('git', ['update-ref', ref, commit], tree)
  runOrFail('git', ['reset', '--quiet', '--hard', 'HEAD'], tree)
  runOrFail('git', ['clean', '--quiet', '-d', '--force'], tree)
  return { saved: true, ref, staged: `${ref}^`, restore: `git restore --source=${ref} --worktree -- .`, diff: `git diff HEAD ${ref}` }
}

const markReviewed = (pullRequests, url) =>
  pullRequests[url] ? { ...pullRequests, [url]: { ...pullRequests[url], reviewed: true, waitingOn: undefined, waitingSince: undefined, stillWaitingOn: undefined } } : pullRequests

const recordOutcome = (pullRequests, stopped) => {
  if (reviewFinished(stopped)) return markReviewed(pullRequests, stopped.url)
  if (!pullRequests[stopped.url]) return pullRequests
  const waitingOn = ciWaitOf(stopped)
  return { ...pullRequests, [stopped.url]: { ...pullRequests[stopped.url], reviewed: false, waitingOn, waitingSince: waitingOn && Date.now(), stillWaitingOn: undefined } }
}

const uncommittedFileWorthKeeping = tree =>
  runOrFail('git', ['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=normal'], tree)
    .split('\0')
    .filter(Boolean)
    .find(entry => !(entry.startsWith('!! ') && isRebuildable(entry.slice(3))))
    ?.replace(/^\s*\S{1,2} /, '')

const isAncestor = (tree, tip, sha) => {
  try {
    run('git', ['merge-base', '--is-ancestor', tip, sha], tree)
    return true
  } catch {
    return false
  }
}

const hasMergedEverything = (tree, tip, sha) => {
  if (isAncestor(tree, tip, sha)) return true
  runOrFail('git', ['fetch', '--quiet', 'origin', sha], tree)
  return isAncestor(tree, tip, sha)
}

const mayBeCheckedOut = (tree, branch) => {
  try {
    return Boolean(worktreeOfBranch(listWorktrees(tree), branch))
  } catch {
    return true
  }
}

const deleteBranchAt = (tree, branch, tip) => {
  if (!hasLocalBranch(tree, branch)) return true
  const ref = `refs/heads/${branch}`
  try {
    if (worktreeOfBranch(worktreeList(tree), branch)) return false
    run('git', ['update-ref', '-d', ref, tip], tree)
    if (mayBeCheckedOut(tree, branch)) {
      run('git', ['update-ref', ref, tip, ''], tree)
      return false
    }
  } catch {
    return false
  }
  try {
    run('git', ['config', '--remove-section', `branch.${branch}`], tree)
  } catch {}
  return true
}

const keptWorkspace = (tree, reason) => `kept ${tree}: ${reason}`

const removeWorkspace = path => {
  try {
    orca(['worktree', 'rm', '--worktree', `path:${path}`, '--json'])
  } catch (error) {
    if (existsSync(path)) throw error
  }
}

const removeIfMerged = async (runTree, reviewTree, url) => {
  const pr = await forgePullRequest(url, runTree)
  if (!pr.merged) return undefined
  const kept = reason => keptWorkspace(reviewTree, reason)
  if (pr.fork) return kept('the pull request comes from a fork, so its branch is not this one')
  const branch = runOrFail('git', ['branch', '--show-current'], reviewTree)
  if (branch !== pr.head) return kept(`it is not on ${pr.head}`)
  const tip = runOrFail('git', ['rev-parse', 'HEAD'], reviewTree)
  if (!hasMergedEverything(reviewTree, tip, pr.sha)) return kept('it has commits the pull request does not')
  refuseBusyTree(reviewTree, '')
  if (!isWorkspaceOf(reviewTree, url)) return kept(`it is no longer the review workspace of ${url}`)
  const file = uncommittedFileWorthKeeping(reviewTree)
  if (file) return kept(`it has the uncommitted or ignored file ${file}`)
  removeWorkspace(reviewTree)
  const branchDeleted = deleteBranchAt(runTree, branch, tip)
  return `removed ${reviewTree}${branchDeleted ? ' and its branch' : `, kept its branch ${branch}`}`
}

const removeMergedWorkspace = async (runTree, reviewTree, url) => {
  try {
    return await removeIfMerged(runTree, reviewTree, url)
  } catch (error) {
    return keptWorkspace(reviewTree, error.message)
  }
}

const reviewDone = async () => {
  const context = checkout()
  const state = readState(context.stateFile)
  const { stopped } = state
  if (!stopped) throw new Failure('no stopped review is waiting to be acted on')
  const reviewed = stoppedTree(context, stopped)
  const reviewWorkspace = reviewed && reviewed.tree !== context.tree ? reviewed.tree : null
  if (reviewWorkspace) refuseBusyTree(reviewWorkspace, ': it may be a person working on this pull request, so wait for it before closing the review')
  if (reviewed) requireCleanTree(reviewed)
  const pullRequests = recordOutcome(state.pullRequests, stopped)
  writeState(context.stateFile, { ...state, stopped: null, pullRequests })
  const workspace = reviewWorkspace ? await removeMergedWorkspace(context.tree, reviewWorkspace, stopped.url) : undefined
  return { url: stopped.url, done: true, reviewed: reviewFinished(stopped), status: stopped.status ?? null, autopilot: stopped.autopilot ?? null, ...(workspace && { workspace }) }
}

const settle = (url, keepWaiting) => {
  if (!url) throw new Failure(USAGE)
  const { stateFile } = checkout()
  const state = readState(stateFile)
  const key = pullRequestKey(url)
  refuseRunningReview(state, key)
  refuseStoppedReview(state)
  if (!state.pullRequests[key]) throw new Failure(`${key} was not opened by this run (check-pr records the ones it opens)`)
  const { waitingOn } = state.pullRequests[key]
  const settled = markReviewed(state.pullRequests, key)
  const stillWaitingOn = keepWaiting && (waitingOn || state.pullRequests[key].stillWaitingOn)
  const pullRequests = stillWaitingOn ? { ...settled, [key]: { ...settled[key], stillWaitingOn } } : settled
  writeState(stateFile, { ...state, pullRequests })
  return { url: key, settled: true, ...(stillWaitingOn && { stillWaitingOn }) }
}

const pause = () => {
  const { stateFile } = checkout()
  const state = readState(stateFile)
  saveState(stateFile, { ...state, session: null })
  return { paused: true, left: workLeft(state) }
}

const PSTACK_INSTALL = '/plugin marketplace add michael-denyer/pstack-claude, then /plugin install pstack@pstack-claude'

const preflight = () => {
  const git = runOrFail('git', ['--version'], process.cwd())
  if (!gitAtLeast(git, MIN_GIT)) throw new Failure(`${git} is too old: the run needs git ${MIN_GIT.join('.')} or newer`)
  const style = styleInvocation({ home: homedir(), agent: 'claude' })
  if (!style) throw new Failure(`missing what every run needs: pstack (poteto-mode): ${PSTACK_INSTALL}`)
  return { ready: true, style }
}

const COMMANDS = {
  preflight: () => preflight(),
  next: () => next(),
  scope: (references, values) => setScope(references, values),
  goal: (words, values) => setGoal(words, values),
  reviewer: ([agent]) => setReviewer(agent),
  'check-pr': ([url, issue]) => checkPullRequest(url, issue),
  review: ([url], values) => review(url, values),
  'review-upstream': (args, values) => reviewUpstream(args, values),
  upstream: () => upstreamReviews(),
  'review-wait': (_, values) => reviewWait(values),
  'review-state': () => reviewState(),
  'review-stop': ([url], values) => reviewStop(url, values),
  'save-leftovers': () => saveLeftovers(),
  'review-done': () => reviewDone(),
  settle: ([url], values) => settle(url, values.waiting),
  pause: () => pause()
}

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      command: { type: 'string' },
      'retry-launch': { type: 'string' },
      'max-seconds': { type: 'string' },
      'abandon-launch': { type: 'boolean' },
      force: { type: 'boolean' },
      waiting: { type: 'boolean' },
      all: { type: 'boolean' },
      add: { type: 'boolean' },
      'done-when': { type: 'string' },
      done: { type: 'boolean' }
    }
  })
  const [subcommand, ...rest] = positionals
  const command = COMMANDS[subcommand]
  if (!command) throw new Failure(USAGE)
  console.log(JSON.stringify(await command(rest, values), null, 2))
}

main().catch(error => {
  const expected = error instanceof Failure || error.code?.startsWith('ERR_PARSE_ARGS')
  console.error(`autonomous: ${expected ? error.message : error.stack}`)
  process.exit(1)
})
