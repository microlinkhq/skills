import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './temp-dir.cjs'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const BOTS = join(SCRIPTS, 'bots.py')
const FIXTURES = join(SCRIPTS, 'fixtures', 'bots')
const PR = 'https://github.com/microlinkhq/skills/pull/39'
const HUNG_AFTER_MS = 120000
const AN_HOUR = '3600'
const WAIT_PAST_HUNG = '7200'
const VIRTUAL_CLOCK = join(SCRIPTS, 'fixtures', 'virtual_clock.py')
const POLL_EVERY_FORTY_MINUTES = { LOOP_REVIEW_POLL_SECONDS: '2400' }
const READS_IN_AN_HOUR = 3

const FAKE_GH = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/calls"
[ -n "\${FAKE_MARKER:-}" ] && { [ -f "$FAKE_MARKER/$PPID" ] && echo caller || echo none; } >> "$FAKE/seen"
[ -n "\${FAKE_FAIL:-}" ] && { echo "HTTP 502" >&2; exit 1; }
[[ " \${FAKE_HANG:-} " == *" $(wc -l < "$FAKE/calls" | tr -d ' ') "* ]] && exec sleep 300
case "$*" in
  "api graphql "*userContentEdits*) [ -n "\${FAKE_FAIL_EDITS:-}" ] && { echo "HTTP 502" >&2; exit 1; }; cat "$FAKE/edits.json" ;;
  "api graphql "*) cat "$FAKE/pr.json" ;;
  "api repos/"*"/check-suites"*) cat "$FAKE/pushed" ;;
  "api "*"/pulls/39/reviews"*) cat "$FAKE/reviews.json" ;;
  "api "*"/issues/39/comments"*) cat "$FAKE/comments.json" ;;
  "api "*"/commits/prev000/check-runs"*) cat "$FAKE/previous.json" ;;
  "api "*"/check-runs"*)
    n=$(( $(cat "$FAKE/served" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE/served"
    [[ " \${FAKE_FAIL_CHECKS_AT:-} " == *" $n "* ]] && { echo "HTTP 502" >&2; exit 1; }
    [ -n "\${FAKE_FAIL_CHECKS_FROM:-}" ] && [ "$n" -ge "$FAKE_FAIL_CHECKS_FROM" ] && { echo "HTTP 502" >&2; exit 1; }
    file="$FAKE/checks.$n.json"; [ -f "$file" ] || file=$(ls "$FAKE"/checks.*.json | sort -t. -k2 -n | tail -1)
    cat "$file" ;;
  ?*) exit 1 ;;
esac
`

const fixture = name => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'))
const checksOf = commit => fixture(`checks-${commit}.json`)[0].check_runs
const REVIEWS = fixture('reviews.json')[0]
const COMMENTS = fixture('comments.json')[0]
const commentsBefore = moment => COMMENTS.filter(comment => comment.created_at < moment)

const RUN_ENDED = '2026-12-06T15:36:06Z'
const FIRST_ASK_REPLIED = '2026-12-06T15:51:00Z'
const SECOND_ASK_REPLIED = '2026-12-06T17:05:30Z'

const check = (slug, name, { status = 'completed', conclusion = 'success', title = 'Finished', summary = '', started = '2026-12-06T15:00:00Z' } = {}) =>
  ({ name, status, conclusion, started_at: started, app: { slug }, output: { title, summary } })
const coderabbit = options => check('coderabbitai', 'CodeRabbit', options)
const bugbot = options => check('cursor', 'Cursor Bugbot', { title: 'Bugbot Review', ...options })
const person = (body, created) => ({ user: { login: 'Kikobeats', type: 'User' }, created_at: created, body })
const botComment = (login, body, created) => ({ user: { login, type: 'Bot' }, created_at: created, body })
const botReview = (login, state, submitted, id = 1) => ({ id, user: { login, type: 'Bot' }, state, commit_id: 'b46d471', submitted_at: submitted })
const EVERY_BOT = 'coderabbitai[bot],cursor[bot]'
const DEFAULT_ASK_BOTS = { LOOP_REVIEW_ASK_BOTS: undefined }
const checkPages = checks => (checks.pages ?? [checks]).map(runs => ({ check_runs: runs }))

const bots = ({ head = 'b46d471', state = 'OPEN', previous = [], parent = 'prev000', headDate = '2026-12-06T15:33:57Z', pushedAt = '', reviews = REVIEWS, comments = commentsBefore(RUN_ENDED), checks = [checksOf('b46d471')], edits = [], current = {}, args = [PR], now = RUN_ENDED, env = {}, virtualClock = false } = {}) => {
  const root = tempDir('loop-review-bots-')
  const bin = join(root, 'bin')
  const fake = join(root, 'fake')
  mkdirSync(bin)
  mkdirSync(fake)
  writeFileSync(join(bin, 'gh'), FAKE_GH)
  chmodSync(join(bin, 'gh'), 0o755)
  const commits = [...(parent ? [{ commit: { oid: parent, committedDate: '2026-12-06T14:00:00Z' } }] : []), { commit: { oid: head, committedDate: headDate } }]
  writeFileSync(join(fake, 'pushed'), pushedAt ? `${pushedAt}\n` : '')
  writeFileSync(join(fake, 'pr.json'), JSON.stringify({ data: { repository: { pullRequest: { state, headRefOid: head, commits: { nodes: commits } } } } }))
  writeFileSync(join(fake, 'previous.json'), JSON.stringify(checkPages(previous)))
  writeFileSync(join(fake, 'reviews.json'), JSON.stringify([reviews]))
  writeFileSync(join(fake, 'comments.json'), JSON.stringify([comments]))
  const notice = comments.find(comment => comment.node_id) ?? {}
  const node = { body: notice.body, updatedAt: notice.updated_at, userContentEdits: { nodes: edits }, ...current }
  writeFileSync(join(fake, 'edits.json'), JSON.stringify({ data: { node } }))
  checks.forEach((runs, index) => writeFileSync(join(fake, `checks.${index + 1}.json`), JSON.stringify(checkPages(runs))))
  const proc = spawnSync('python3', [...(virtualClock ? [VIRTUAL_CLOCK] : []), BOTS, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, LOOP_REVIEW_POLL_SECONDS: '0.05', LOOP_REVIEW_NOW: now, LOOP_REVIEW_ASK_BOTS: EVERY_BOT, ...env },
    timeout: HUNG_AFTER_MS
  })
  const calls = existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n') : []
  const seen = existsSync(join(fake, 'seen')) ? readFileSync(join(fake, 'seen'), 'utf8') : ''
  return { seen, code: proc.status, out: proc.stdout, err: proc.stderr, calls, checkReads: calls.filter(call => call.includes(`/commits/${head}/check-runs`)).length }
}

const lines = out => out.trim().split('\n')
const stateOf = (out, login) => out.match(new RegExp(`^BOT=${login.replace(/[[\]]/g, '\\$&')} STATE=(\\w+)`, 'm'))?.[1]

test('pull request 39 where the run ended: CodeRabbit skipped the head as rate limited, so ask it', () => {
  const { code, out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')] })
  assert.equal(code, 3)
  assert.deepEqual(lines(out), [
    'HEAD=b46d471',
    'BOT=coderabbitai[bot] STATE=skipped CHECK=CodeRabbit: Review rate limited',
    'ASK=coderabbitai[bot] @coderabbitai review',
    'BOT=cursor[bot] STATE=reviewed CHECK=Cursor Bugbot: Bugbot Review',
    'STATUS=pending'
  ])
})

test('pull request 39 after the first ask: CodeRabbit answered rate limited for 20 minutes, so wait what is left', () => {
  const comments = commentsBefore(FIRST_ASK_REPLIED)
  const { code, out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: '2026-12-06T15:55:50Z' })
  assert.equal(code, 3)
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=skipped /m)
  assert.match(out, /^RETRY=coderabbitai\[bot\] 900$/m)
  assert.doesNotMatch(out, /^ASK=/m)
  const later = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: '2026-12-06T16:11:00Z' })
  assert.match(later.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(later.out, /^RETRY=/m)
})

test('a rate limit reply without a number of minutes waits the default', () => {
  const comments = [person('@coderabbitai review', '2026-12-06T15:50:46Z'), botComment('coderabbitai[bot]', 'Review rate limited.', '2026-12-06T15:50:50Z')]
  const { out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: '2026-12-06T15:51:50Z' })
  assert.match(out, /^RETRY=coderabbitai\[bot\] 240$/m)
})

test('pull request 39 after the second ask: CodeRabbit accepted, so wait for its check without asking again', () => {
  const { code, out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments: commentsBefore(SECOND_ASK_REPLIED), now: SECOND_ASK_REPLIED })
  assert.equal(code, 3)
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=asked CHECK=CodeRabbit: Review rate limited$/m)
  assert.doesNotMatch(out, /^(ASK|RETRY)=/m)
})

test('--wait polls an asked bot until its new check lands, then the head is reviewed', () => {
  const { code, out, checkReads } = bots({
    reviews: [],
    checks: [checksOf('b46d471-when-the-run-ended'), checksOf('b46d471-when-the-run-ended'), checksOf('b46d471')],
    comments: commentsBefore(SECOND_ASK_REPLIED),
    now: SECOND_ASK_REPLIED,
    args: [PR, '--wait', WAIT_PAST_HUNG]
  })
  assert.equal(code, 0, out)
  assert.equal(checkReads, 3)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'reviewed')
})

test('an ask that got no check and no answer for 15 minutes is asked again', () => {
  const comments = [person('@coderabbitai review', '2026-12-06T17:05:19Z')]
  const at = moment => bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: moment }).out
  assert.equal(stateOf(at('2026-12-06T17:20:00Z'), 'coderabbitai[bot]'), 'asked')
  assert.match(at('2026-12-06T17:20:30Z'), /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('an ask counts only as a line of its own, from a person, after the last check', () => {
  const skippedCheck = [coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T15:34:12Z' })]
  const asks = [
    [person('@coderabbitai review please', '2026-12-06T16:00:00Z'), 'skipped'],
    [person('thanks\n  @CodeRabbitAI Review  \n', '2026-12-06T16:00:00Z'), 'asked'],
    [person('@coderabbitai full review', '2026-12-06T16:00:00Z'), 'asked'],
    [botComment('github-actions[bot]', '@coderabbitai review', '2026-12-06T16:00:00Z'), 'skipped'],
    [person('@coderabbitai review', '2026-12-06T15:34:00Z'), 'skipped']
  ]
  for (const [comment, expected] of asks) {
    const { out } = bots({ checks: [skippedCheck], comments: [botComment('coderabbitai[bot]', 'summary', '2026-12-06T14:00:57Z'), comment], now: '2026-12-06T16:01:00Z' })
    assert.equal(stateOf(out, 'coderabbitai[bot]'), expected, JSON.stringify(comment))
  }
  const beforeTheCheck = bots({ checks: [skippedCheck], comments: [person('@coderabbitai review', '2026-12-06T15:34:00Z')], now: '2026-12-06T15:40:00Z' })
  assert.match(beforeTheCheck.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('a rate limit reply from another bot does not hold the ask', () => {
  const comments = [person('@coderabbitai review', '2026-12-06T17:05:19Z'), botComment('cursor[bot]', 'Bugbot is rate limited for 30 minutes', '2026-12-06T17:05:25Z')]
  const { out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: '2026-12-06T17:05:30Z' })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'asked')
  assert.doesNotMatch(out, /^RETRY=coderabbitai/m)
})

const pollingBotsIn = prepare => {
  const gitDir = join(tempDir('loop-review-marker-'), '.git')
  spawnSync('git', ['init', '-q', '--bare', gitDir])
  const marker = join(gitDir, 'loop-review', 'waiting')
  prepare(marker)
  const running = [check('cursor', 'Cursor Bugbot', { status: 'in_progress', conclusion: null }), coderabbit()]
  const result = bots({ reviews: [], checks: [running, [bugbot(), coderabbit()]], args: [PR, '--wait', WAIT_PAST_HUNG], env: { GIT_DIR: gitDir, FAKE_MARKER: marker } })
  return { ...result, marker }
}

test('the tree is marked as waiting while the bots are polled, and not after', () => {
  const { code, err, seen, marker } = pollingBotsIn(() => {})
  assert.equal(code, 0, err)
  assert.match(seen, /^none\n/, 'the pull request is read before the wait')
  assert.match(seen, /caller\n$/, 'each poll is marked with the pid of bots.py')
  assert.deepEqual(readdirSync(marker), [])
})

test('a marker that cannot be written does not stop the bots from being judged', () => {
  const { code, out, err } = pollingBotsIn(marker => {
    mkdirSync(dirname(marker))
    writeFileSync(marker, '')
  })
  assert.equal(code, 0, err)
  assert.match(out, /^STATUS=reviewed$/m)
})

test('--wait stops when its time runs out, though a check is still running', () => {
  const running = [bugbot(), coderabbit({ status: 'in_progress', conclusion: null })]
  const { code, out, err, checkReads } = bots({ reviews: [], checks: [running], args: [PR, '--wait', AN_HOUR], env: POLL_EVERY_FORTY_MINUTES, virtualClock: true })
  assert.equal(code, 3)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'running')
  assert.equal(checkReads, READS_IN_AN_HOUR)
  assert.equal(err, `SLEPT=${AN_HOUR}\n`)
})

test('a rate limit reply to an earlier ask does not hold a newer ask', () => {
  const comments = [
    person('@coderabbitai review', '2026-12-06T15:50:46Z'),
    botComment('coderabbitai[bot]', 'Review rate limited. More included reviews will be available in 20 minutes.', '2026-12-06T15:50:50Z'),
    person('@coderabbitai review', '2026-12-06T17:05:19Z')
  ]
  const { out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments, now: '2026-12-06T17:05:30Z' })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'asked')
})

test('a cancelled Bugbot run is a skip, read from its summary, and Bugbot is asked to run', () => {
  const { code, out } = bots({ head: '0833029', checks: [checksOf('0833029')] })
  assert.equal(code, 3)
  assert.match(out, /^BOT=cursor\[bot\] STATE=skipped CHECK=Cursor Bugbot: Bugbot Review$/m)
  assert.match(out, /^ASK=cursor\[bot\] bugbot run$/m)
})

test('a neutral Bugbot check that found issues is a review, not a skip', () => {
  const { out } = bots({ head: 'e264281', checks: [checksOf('e264281')] })
  assert.equal(stateOf(out, 'cursor[bot]'), 'reviewed')
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'skipped')
})

test('every bot reviewed the head', () => {
  for (const commit of ['b46d471', '01a3aca']) {
    const { code, out } = bots({ head: commit, checks: [checksOf(commit)], reviews: [] })
    assert.equal(code, 0, out)
    assert.deepEqual(lines(out).slice(-1), ['STATUS=reviewed'])
    assert.doesNotMatch(out, /^(ASK|RETRY|APPROVE)=/m)
  }
})

test('a review is the conclusion and title of one, never a skip, a limit, a cancel or a failure', () => {
  const cases = [
    [coderabbit({ conclusion: 'success' }), 'coderabbitai[bot]', 'reviewed'],
    [coderabbit({ conclusion: 'success', summary: '| Run analysis checks | Skipped |' }), 'coderabbitai[bot]', 'reviewed'],
    [coderabbit({ conclusion: 'success', title: '' }), 'coderabbitai[bot]', 'reviewed'],
    [coderabbit({ conclusion: 'success', title: 'Review skipped' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'success', title: 'Reviews paused' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'success', title: 'Incremental review skipped' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'success', title: 'No changes to review' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'neutral', title: 'Review rate limited' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'neutral', title: 'Rate limit exceeded' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'neutral', title: 'Reviews paused' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'neutral', title: 'Usage limit reached' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'failure', title: 'Review failed' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'failure', title: '' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'skipped' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'cancelled' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'stale' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'timed_out' }), 'coderabbitai[bot]', 'skipped'],
    [coderabbit({ conclusion: 'success', summary: 'Result: the review request was canceled' }), 'coderabbitai[bot]', 'skipped'],
    [bugbot({ conclusion: 'success' }), 'cursor[bot]', 'reviewed'],
    [bugbot({ conclusion: 'neutral' }), 'cursor[bot]', 'reviewed'],
    [bugbot({ conclusion: 'neutral', summary: 'Result: Bugbot run cancelled' }), 'cursor[bot]', 'skipped'],
    [bugbot({ conclusion: 'neutral', title: 'Bugbot usage limit reached' }), 'cursor[bot]', 'skipped'],
    [bugbot({ conclusion: 'neutral', title: 'Bugbot Review (3 files skipped)' }), 'cursor[bot]', 'skipped'],
    [bugbot({ conclusion: 'failure' }), 'cursor[bot]', 'skipped'],
    [bugbot({ conclusion: 'action_required' }), 'cursor[bot]', 'skipped']
  ]
  for (const [run, login, expected] of cases) {
    assert.equal(stateOf(bots({ reviews: [], comments: [], checks: [[run]] }).out, login), expected, JSON.stringify(run))
  }
})

test('a rate limit announced in hours, minutes or seconds waits that long', () => {
  const ask = person('@coderabbitai review', '2026-12-06T15:50:46Z')
  const at = body => bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments: [ask, botComment('coderabbitai[bot]', body, '2026-12-06T15:50:50Z')], now: '2026-12-06T15:51:50Z' }).out
  assert.match(at('Review rate limited. More reviews will be available in 1 hour.'), /^RETRY=coderabbitai\[bot\] 3540$/m)
  assert.match(at('Review rate limited. Available in 1 hour and 5 minutes.'), /^RETRY=coderabbitai\[bot\] 3840$/m)
  assert.match(at('Review rate limited. Available in 2 hrs 1 min.'), /^RETRY=coderabbitai\[bot\] 7200$/m)
  const secondsOver = at('Review rate limited. More included reviews will be available in 24 seconds.')
  assert.match(secondsOver, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(secondsOver, /^RETRY=/m)
  assert.match(at('Review rate limited. Available in 1 minute and 90 seconds.'), /^RETRY=coderabbitai\[bot\] 90$/m)
  assert.match(at('Review rate limited. Available in 2 mins 5 secs.'), /^RETRY=coderabbitai\[bot\] 65$/m)
  assert.match(at('Review rate limited. Available in 1 minute and 1 second.'), /^RETRY=coderabbitai\[bot\] 1$/m)
  assert.match(at('Review rate limited. Available in 2 min 30 sec.'), /^RETRY=coderabbitai\[bot\] 90$/m)
})

test('a rate limit still running when a new head arrives is waited out, not asked again', () => {
  const comments = [
    person('@coderabbitai review', '2026-12-06T15:50:46Z'),
    botComment('coderabbitai[bot]', 'Review rate limited. More included reviews will be available in 20 minutes.', '2026-12-06T15:50:50Z')
  ]
  const newHead = [bugbot(), coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T16:00:00Z' })]
  const { out } = bots({ checks: [newHead], comments, now: '2026-12-06T16:00:50Z' })
  assert.match(out, /^RETRY=coderabbitai\[bot\] 600$/m)
  assert.doesNotMatch(out, /^ASK=/m)
})

test('a queued check that has not started is newer than any finished one', () => {
  const runs = [coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T15:34:12Z' }), { ...coderabbit({ status: 'queued', conclusion: null }), started_at: null }]
  assert.equal(stateOf(bots({ checks: [runs] }).out, 'coderabbitai[bot]'), 'running')
})

test('--wait rides out a failed read, and gives up after three in a row', () => {
  const running = [bugbot(), coderabbit({ status: 'in_progress', conclusion: null })]
  const once = bots({ reviews: [], checks: [running, running, [bugbot(), coderabbit()]], args: [PR, '--wait', WAIT_PAST_HUNG], env: { FAKE_FAIL_CHECKS_AT: '2' } })
  assert.equal(once.code, 0, once.out)
  const apart = bots({ reviews: [], checks: [running, running, running, running, running, [bugbot(), coderabbit()]], args: [PR, '--wait', WAIT_PAST_HUNG], env: { FAKE_FAIL_CHECKS_AT: '2 4 5' } })
  assert.equal(apart.code, 0, apart.out)
  assert.equal(apart.checkReads, 6)
  const always = bots({ reviews: [], checks: [running], args: [PR, '--wait', WAIT_PAST_HUNG], env: { FAKE_FAIL_CHECKS_FROM: '2' } })
  assert.equal(always.code, 2)
  assert.match(always.out, /^STATUS=blocked/m)
  assert.equal(always.checkReads, 4)
})

test('the latest check of a bot decides, whatever order the API lists them in', () => {
  const limited = coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T15:34:12Z' })
  const asked = coderabbit({ started: '2026-12-06T17:05:34Z' })
  for (const runs of [[limited, asked], [asked, limited]]) assert.equal(stateOf(bots({ checks: [runs] }).out, 'coderabbitai[bot]'), 'reviewed')
})

test('only the named check of a known bot counts, not another check from the same app or another app', () => {
  const runs = [bugbot(), coderabbit(), check('coderabbitai', 'CodeRabbit Docstrings', { conclusion: 'skipped', started: '2026-12-06T16:00:00Z' }), check('github-actions', 'CodeRabbit', { conclusion: 'skipped', started: '2026-12-06T16:00:00Z' })]
  const { code, out } = bots({ reviews: [], checks: [runs] })
  assert.equal(code, 0, out)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'reviewed')
})

test('a bot that commented but posted no check on the head is missing and is asked', () => {
  const { code, out } = bots({ reviews: [], checks: [[bugbot()]] })
  assert.equal(code, 3)
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=missing$/m)
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('--wait gives a missing check its grace after a push before asking, and polls a running one', () => {
  const pushed = bots({ reviews: [], checks: [[bugbot()], [bugbot(), coderabbit({ status: 'in_progress', conclusion: null })], [bugbot(), coderabbit()]], args: [PR, '--wait', WAIT_PAST_HUNG] })
  assert.equal(pushed.code, 0, pushed.out)
  assert.equal(pushed.checkReads, 3)
  const neverCame = bots({ reviews: [], checks: [[bugbot()]], args: [PR, '--wait', WAIT_PAST_HUNG], env: { ...POLL_EVERY_FORTY_MINUTES, LOOP_REVIEW_MISSING_GRACE_SECONDS: AN_HOUR }, virtualClock: true })
  assert.equal(neverCame.code, 3)
  assert.equal(neverCame.checkReads, READS_IN_AN_HOUR)
  assert.match(neverCame.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('without --wait, or when the wait runs out, a running check is pending with nothing to post', () => {
  const running = [bugbot(), coderabbit({ status: 'queued', conclusion: null })]
  for (const args of [[PR], [PR, '--wait', '0']]) {
    const { code, out, checkReads } = bots({ reviews: [], checks: [running, [bugbot(), coderabbit()]], args })
    assert.equal(code, 3)
    assert.match(out, /^BOT=coderabbitai\[bot\] STATE=running CHECK=CodeRabbit: Finished$/m)
    assert.doesNotMatch(out, /^(ASK|RETRY|APPROVE)=/m)
    assert.equal(checkReads, 1)
  }
})

test('a known bot with a check on the head counts before it ever comments or reviews', () => {
  const { code, out } = bots({ reviews: [], comments: [], checks: [[bugbot({ conclusion: 'skipped' })]] })
  assert.equal(code, 3)
  assert.match(out, /^ASK=cursor\[bot\] bugbot run$/m)
})

test('a known bot that never showed up on the pull request is not waited for', () => {
  const { code, out } = bots({ reviews: [], comments: [], checks: [[]] })
  assert.equal(code, 0)
  assert.deepEqual(lines(out), ['HEAD=b46d471', 'STATUS=reviewed'])
})

test('a bot reply on the head is not a review when its check skipped the head', () => {
  const reply = botReview('coderabbitai[bot]', 'COMMENTED', '2026-12-06T15:40:00Z')
  const { out } = bots({ reviews: [...REVIEWS, reply], checks: [checksOf('b46d471-when-the-run-ended')] })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'skipped')
})

test('CodeRabbit reviewed the head but still requests changes: say how to approve once its threads are addressed', () => {
  const { code, out } = bots({ checks: [checksOf('b46d471')] })
  assert.equal(code, 3, out)
  assert.deepEqual(lines(out).slice(-1), ['STATUS=pending'])
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=reviewed CHECK=CodeRabbit: Finished\nAPPROVE=coderabbitai\[bot\] @coderabbitai approve$/m)
  const replied = bots({ checks: [checksOf('b46d471')], reviews: [...REVIEWS, botReview('coderabbitai[bot]', 'COMMENTED', '2026-12-06T19:03:23Z')] })
  assert.match(replied.out, /^APPROVE=/m)
  const approving = bots({ checks: [checksOf('b46d471')], comments: [...commentsBefore(RUN_ENDED), person('@coderabbitai approve', '2026-12-06T17:20:00Z')], now: '2026-12-06T17:20:05Z' })
  assert.equal(approving.code, 3)
  assert.equal(stateOf(approving.out, 'coderabbitai[bot]'), 'approving')
  assert.doesNotMatch(approving.out, /^APPROVE=/m)
  const neverApproved = bots({ checks: [checksOf('b46d471')], comments: [...commentsBefore(RUN_ENDED), person('@coderabbitai approve', '2026-12-06T17:20:00Z')], now: '2026-12-06T17:35:30Z' })
  assert.match(neverApproved.out, /^APPROVE=coderabbitai\[bot\] @coderabbitai approve$/m)
  const approvedLater = bots({
    checks: [checksOf('b46d471')],
    comments: [...commentsBefore(RUN_ENDED), person('@coderabbitai approve', '2026-12-06T17:20:00Z')],
    reviews: [...REVIEWS, botReview('coderabbitai[bot]', 'APPROVED', '2026-12-06T17:20:09Z')],
    now: '2026-12-06T17:20:15Z'
  })
  assert.equal(approvedLater.code, 0, approvedLater.out)
  assert.equal(stateOf(approvedLater.out, 'coderabbitai[bot]'), 'reviewed')
  const askedBeforeTheVerdict = bots({ checks: [checksOf('b46d471')], comments: [...commentsBefore(RUN_ENDED), person('@coderabbitai approve', '2026-12-06T15:20:00Z')], now: '2026-12-06T15:30:00Z' })
  assert.match(askedBeforeTheVerdict.out, /^APPROVE=/m)
  for (const verdict of ['APPROVED', 'DISMISSED']) {
    const settled = bots({ checks: [checksOf('b46d471')], reviews: [...REVIEWS, botReview('coderabbitai[bot]', verdict, '2026-12-06T19:08:16Z')] })
    assert.doesNotMatch(settled.out, /^APPROVE=/m, verdict)
  }
  assert.doesNotMatch(bots({ checks: [checksOf('b46d471-when-the-run-ended')] }).out, /^APPROVE=/m)
  const bugbotOnly = bots({ checks: [checksOf('b46d471')], reviews: [botReview('cursor[bot]', 'CHANGES_REQUESTED', '2026-12-06T19:00:00Z')] })
  assert.doesNotMatch(bugbotOnly.out, /^APPROVE=/m)
})

test('an unknown bot that reviewed is untracked and does not hold the merge; one that only commented is not listed', () => {
  const reviews = [botReview('sourcery-ai[bot]', 'COMMENTED', '2026-12-06T15:00:00Z')]
  const comments = [...commentsBefore(RUN_ENDED), botComment('vercel[bot]', 'Deployed', '2026-12-06T15:00:00Z')]
  const { code, out } = bots({ reviews, comments, checks: [[...checksOf('b46d471'), check('sourcery-ai', 'Sourcery', { conclusion: 'skipped' }), check('vercel', 'Vercel', { conclusion: 'skipped' })]] })
  assert.equal(code, 0, out)
  assert.match(out, /^BOT=sourcery-ai\[bot\] STATE=untracked$/m)
  assert.doesNotMatch(out, /vercel/)
})

test('people are not review bots', () => {
  const { code, out } = bots({ reviews: [{ user: { login: 'Kikobeats', type: 'User' }, state: 'APPROVED', commit_id: 'b46d471' }], comments: [person('lgtm', '2026-12-06T15:00:00Z'), { user: null, body: '' }], checks: [[]] })
  assert.equal(code, 0)
  assert.deepEqual(lines(out), ['HEAD=b46d471', 'STATUS=reviewed'])
})

test('it reads the pull request it is given, its head commit, and every page', () => {
  const { calls } = bots({ args: ['microlinkhq/skills#39'] })
  assert.match(calls[0], /^api graphql -f query=.*pullRequest\(number:\$number\).*commits\(last:2\).* -F owner=microlinkhq -F name=skills -F number=39$/)
  assert.deepEqual(calls.slice(1), [
    'api repos/microlinkhq/skills/commits/b46d471/check-suites?per_page=100 --jq [.check_suites[].created_at] | min // empty',
    'api --paginate --slurp repos/microlinkhq/skills/pulls/39/reviews?per_page=100',
    'api --paginate --slurp repos/microlinkhq/skills/issues/39/comments?per_page=100',
    'api --paginate --slurp repos/microlinkhq/skills/commits/b46d471/check-runs?per_page=100&filter=all',
    'api --paginate --slurp repos/microlinkhq/skills/commits/prev000/check-runs?per_page=100'
  ])
  const first = bots({ parent: null, reviews: [] })
  assert.equal(first.code, 0, first.out)
  assert.equal(first.calls.length, 5)
  assert.ok(first.calls.every(call => !call.includes('prev000') && !call.includes('/None/')), first.calls.join('\n'))
  const { out } = bots({ reviews: [], comments: [], checks: [{ pages: [[bugbot()], [coderabbit({ conclusion: 'neutral', title: 'Review rate limited' })]] }] })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'skipped')
  assert.equal(stateOf(out, 'cursor[bot]'), 'reviewed')
})

test('--wait polls an approve until the bot approves', () => {
  const comments = [...commentsBefore(RUN_ENDED), person('@coderabbitai approve', '2026-12-06T17:20:00Z')]
  const { code, out, checkReads } = bots({ checks: [checksOf('b46d471')], comments, now: '2026-12-06T17:20:05Z', args: [PR, '--wait', AN_HOUR], env: POLL_EVERY_FORTY_MINUTES, virtualClock: true })
  assert.equal(code, 3)
  assert.equal(checkReads, READS_IN_AN_HOUR)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'approving')
})

test('a bot that skips every ask on this head is asked twice, then left to a person', () => {
  const skipped = started => bugbot({ conclusion: 'neutral', title: 'Bugbot usage limit reached', started })
  const runs = [skipped('2026-12-06T15:00:00Z'), skipped('2026-12-06T15:05:10Z'), skipped('2026-12-06T15:10:10Z')]
  const once = bots({ reviews: [], comments: [person('bugbot run', '2026-12-06T15:05:00Z')], checks: [runs.slice(0, 2)], now: '2026-12-06T15:06:00Z' })
  assert.match(once.out, /^ASK=cursor\[bot\] bugbot run$/m)
  const twice = bots({ reviews: [], comments: [person('bugbot run', '2026-12-06T15:05:00Z'), person('cursor review', '2026-12-06T15:10:00Z')], checks: [runs], now: '2026-12-06T15:11:00Z' })
  assert.equal(twice.code, 3)
  assert.equal(stateOf(twice.out, 'cursor[bot]'), 'skipped')
  assert.doesNotMatch(twice.out, /^(ASK|RETRY)=/m)
  const onAnEarlierHead = bots({ reviews: [], comments: [person('bugbot run', '2026-12-06T14:05:00Z'), person('bugbot run', '2026-12-06T14:10:00Z')], checks: [runs.slice(0, 1)], now: '2026-12-06T15:01:00Z' })
  assert.match(onAnEarlierHead.out, /^ASK=cursor\[bot\] bugbot run$/m)
})

test('asks answered with a rate limit are not spent', () => {
  const limited = started => coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started })
  const comments = [
    person('@coderabbitai review', '2026-12-06T15:50:46Z'),
    botComment('coderabbitai[bot]', 'Review rate limited. Available in 1 minute.', '2026-12-06T15:50:50Z'),
    person('@coderabbitai review', '2026-12-06T15:52:00Z'),
    botComment('coderabbitai[bot]', 'Review rate limited. Available in 1 minute.', '2026-12-06T15:52:04Z')
  ]
  const { out } = bots({ reviews: [], checks: [[limited('2026-12-06T15:34:12Z')]], comments, now: '2026-12-06T15:54:00Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('only a reply within two minutes of an ask is a rate limit answer', () => {
  const ask = person('@coderabbitai review', '2026-12-06T17:05:19Z')
  const walkthrough = botComment('coderabbitai[bot]', 'This change adds a rate limiter. Retry in 30 minutes.', '2026-12-06T17:08:00Z')
  const { out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments: [ask, walkthrough], now: '2026-12-06T17:09:00Z' })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'asked')
  assert.doesNotMatch(out, /^RETRY=/m)
})

test('a bot comment that is not a reply to an ask never holds the next ask', () => {
  const walkthrough = botComment('coderabbitai[bot]', 'This change adds a rate limiter. Retry in 30 minutes.', '2026-12-06T15:40:00Z')
  const { out } = bots({ checks: [checksOf('b46d471-when-the-run-ended')], comments: [walkthrough], now: '2026-12-06T15:41:00Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(out, /^RETRY=/m)
})

const PUSHED_45 = '2026-12-07T13:35:05Z'
const NOTICE_45 = fixture('comments-ba37f62-at-the-push.json')[0]
const limitedAtThePush45 = [coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-07T13:35:25Z' }), bugbot({ status: 'in_progress', conclusion: null, started: '2026-12-07T13:35:22Z' })]
const pullRequest45 = options => bots({ head: 'ba37f62', reviews: [], comments: NOTICE_45, checks: [limitedAtThePush45], pushedAt: PUSHED_45, headDate: '2026-12-07T13:34:59Z', ...options })

test('pull request 45 after the push: CodeRabbit posted its limit unasked, so wait it out before asking', () => {
  const { code, out } = pullRequest45({ now: '2026-12-07T13:37:55Z' })
  assert.equal(code, 3)
  assert.deepEqual(lines(out), [
    'HEAD=ba37f62',
    'BOT=coderabbitai[bot] STATE=skipped CHECK=CodeRabbit: Review rate limited',
    'RETRY=coderabbitai[bot] 689',
    'BOT=cursor[bot] STATE=running CHECK=Cursor Bugbot: Bugbot Review',
    'STATUS=pending'
  ])
  const limitOver = pullRequest45({ now: '2026-12-07T13:49:24Z' })
  assert.match(limitOver.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(limitOver.out, /^RETRY=/m)
})

test('a limit notice counts from its last edit, whichever head it was posted on, until its wait is over', () => {
  const noticeAt = (created, updated) => [{ ...NOTICE_45[0], created_at: created, updated_at: updated }]
  assert.match(pullRequest45({ comments: noticeAt('2026-12-07T10:00:00Z', '2026-12-07T13:40:00Z'), now: '2026-12-07T13:41:00Z' }).out, /^RETRY=coderabbitai\[bot\] 780$/m)
  assert.match(pullRequest45({ comments: noticeAt('2026-12-07T13:30:00Z', '2026-12-07T13:30:00Z'), now: '2026-12-07T13:37:55Z' }).out, /^RETRY=coderabbitai\[bot\] 365$/m)
  const over = pullRequest45({ comments: noticeAt('2026-12-07T13:00:00Z', '2026-12-07T13:00:00Z'), now: '2026-12-07T13:37:55Z' })
  assert.match(over.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(over.out, /^RETRY=/m)
})

const edit = (editedAt, login) => ({ editedAt, editor: login ? { login } : null })

test('a limit notice is dated by the bot\'s own last edit, not by a person ticking a box in it', () => {
  const ticked = [{ ...NOTICE_45[0], updated_at: '2026-12-07T13:55:00Z' }]
  const tickedByAPerson = pullRequest45({ comments: ticked, edits: [edit('2026-12-07T13:55:00Z', 'Kikobeats'), edit('2026-12-07T13:35:24Z', 'coderabbitai')], now: '2026-12-07T13:56:00Z' })
  assert.match(tickedByAPerson.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(tickedByAPerson.out, /^RETRY=/m)
  const stillLimited = pullRequest45({ comments: ticked, edits: [edit('2026-12-07T13:40:00Z', 'Kikobeats'), edit('2026-12-07T13:35:24Z', 'coderabbitai')], now: '2026-12-07T13:41:00Z' })
  assert.match(stillLimited.out, /^RETRY=coderabbitai\[bot\] 504$/m)
  const reannounced = pullRequest45({ comments: ticked, edits: [edit('2026-12-07T13:55:00Z', 'coderabbitai'), edit('2026-12-07T13:35:24Z', 'coderabbitai')], now: '2026-12-07T13:56:00Z' })
  assert.match(reannounced.out, /^RETRY=coderabbitai\[bot\] 780$/m)
})

test('a limit notice whose history has no edit of the bot\'s, or cannot be read, is dated by its last update', () => {
  const ticked = [{ ...NOTICE_45[0], updated_at: '2026-12-07T13:55:00Z' }]
  for (const options of [{ edits: [] }, { edits: [edit('2026-12-07T13:55:00Z', 'Kikobeats')] }, { env: { FAKE_FAIL_EDITS: '1' } }, { comments: [{ ...ticked[0], node_id: undefined }] }]) {
    const { code, out } = pullRequest45({ comments: ticked, now: '2026-12-07T13:56:00Z', ...options })
    assert.equal(code, 3, JSON.stringify(options))
    assert.match(out, /^RETRY=coderabbitai\[bot\] 780$/m, JSON.stringify(options))
  }
})

test('an edit history the API returns as null, or with null edits, is read as the edits it has', () => {
  const ticked = { updatedAt: '2026-12-07T13:45:00Z' }
  for (const current of [{ ...ticked, userContentEdits: null }, { ...ticked, userContentEdits: { nodes: null } }, { ...ticked, userContentEdits: { nodes: [null] } }]) {
    const { code, out } = pullRequest45({ current, now: '2026-12-07T13:46:00Z' })
    assert.equal(code, 3, JSON.stringify(current))
    assert.match(out, /^RETRY=coderabbitai\[bot\] 780$/m, JSON.stringify(current))
  }
  const afterANull = { ...ticked, userContentEdits: { nodes: [null, edit('2026-12-07T13:35:24Z', 'coderabbitai')] } }
  assert.match(pullRequest45({ current: afterANull, now: '2026-12-07T13:46:00Z' }).out, /^RETRY=coderabbitai\[bot\] 204$/m)
})

test('a wait with part of a second left is still a wait', () => {
  const { out } = pullRequest45({ now: '2026-12-07T13:49:23.500Z' })
  assert.match(out, /^RETRY=coderabbitai\[bot\] 1$/m)
  assert.doesNotMatch(out, /^ASK=/m)
})

test('an edit by an unknown editor may be the bot\'s, so it dates the notice rather than asking inside a limit', () => {
  const edits = [edit('2026-12-07T13:40:00Z', null), edit('2026-12-07T13:35:24Z', 'coderabbitai')]
  const { out } = pullRequest45({ comments: [{ ...NOTICE_45[0], updated_at: '2026-12-07T13:40:00Z' }], edits, now: '2026-12-07T13:41:00Z' })
  assert.match(out, /^RETRY=coderabbitai\[bot\] 780$/m)
})

test('the edit history is read only while working out a wait, not while the bot runs or after it reviewed', () => {
  for (const coderabbitCheck of [coderabbit({ status: 'in_progress', conclusion: null }), coderabbit()]) {
    const { calls } = pullRequest45({ checks: [[coderabbitCheck, bugbot()]], now: '2026-12-07T13:37:55Z' })
    assert.equal(calls.filter(call => call.includes('userContentEdits')).length, 0, JSON.stringify(coderabbitCheck))
  }
})

test('the edit history is read only for a limit notice, by its node id, newest edits first', () => {
  const { calls } = pullRequest45({ now: '2026-12-07T13:37:55Z' })
  const edits = calls.filter(call => call.includes('userContentEdits'))
  assert.equal(edits.length, 1)
  assert.match(edits[0], /^api graphql -f query=.*userContentEdits\(first:\d+\)\{nodes\{editedAt diff editor\{login\}\}\}.* -f id=IC_kwDORAS7kM8AAAABvhBtAw$/)
  assert.equal(bots({}).calls.filter(call => call.includes('userContentEdits')).length, 0)
})

test('the wait is the first line of the limit that names one, not a later number in the comment', () => {
  const withLaterNumbers = [{ ...NOTICE_45[0], body: NOTICE_45[0].body.replace('Learn how review limits work', 'Limits reset every 24 hours, see the 30 minutes guide') }]
  assert.match(pullRequest45({ comments: withLaterNumbers, now: '2026-12-07T13:37:55Z' }).out, /^RETRY=coderabbitai\[bot\] 689$/m)
})

test('a limit notice is the bot\'s own marker, not any comment of its that mentions a rate limit', () => {
  const unmarked = [{ ...NOTICE_45[0], body: NOTICE_45[0].body.replaceAll('<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->', '') }]
  assert.match(pullRequest45({ comments: unmarked, now: '2026-12-07T13:37:55Z' }).out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  const plainText = [{ ...botComment('coderabbitai[bot]', 'Review rate limited. More reviews will be available in 14 minutes.', '2026-12-07T13:35:24Z'), updated_at: '2026-12-07T13:35:24Z' }]
  const { out } = pullRequest45({ comments: plainText, now: '2026-12-07T13:37:55Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(out, /^RETRY=/m)
})

test('a limit notice holds only the bot that posted it, and only a bot with a notice of its own', () => {
  const bugbotSkipped = [limitedAtThePush45[0], bugbot({ conclusion: 'cancelled', started: '2026-12-07T13:35:22Z' })]
  const markedByBugbot = { ...NOTICE_45[0], node_id: 'IC_bugbot', user: { login: 'cursor[bot]', type: 'Bot' } }
  for (const comments of [NOTICE_45, [markedByBugbot]]) {
    const { out } = pullRequest45({ comments, checks: [bugbotSkipped], now: '2026-12-07T13:37:55Z' })
    assert.match(out, /^ASK=cursor\[bot\] bugbot run$/m, comments[0].user.login)
    assert.doesNotMatch(out, /^RETRY=cursor\[bot\]/m, comments[0].user.login)
  }
  const quotedByAPerson = [{ ...NOTICE_45[0], user: { login: 'Kikobeats', type: 'User' } }]
  const { out } = pullRequest45({ comments: quotedByAPerson, now: '2026-12-07T13:37:55Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(out, /^RETRY=/m)
})

test('the longest rate limit still running decides, a reply to an ask or a notice', () => {
  const askedAfterTheNotice = [...NOTICE_45, person('@coderabbitai review', '2026-12-07T13:50:00Z'), botComment('coderabbitai[bot]', 'Review rate limited. Available in 20 minutes.', '2026-12-07T13:50:04Z')]
  assert.match(pullRequest45({ comments: askedAfterTheNotice, now: '2026-12-07T13:51:04Z' }).out, /^RETRY=coderabbitai\[bot\] 1140$/m)
  const repliedBeforeTheNotice = [person('@coderabbitai review', '2026-12-07T13:32:00Z'), botComment('coderabbitai[bot]', 'Review rate limited. Available in 1 minute.', '2026-12-07T13:32:04Z'), ...NOTICE_45]
  assert.match(pullRequest45({ comments: repliedBeforeTheNotice, now: '2026-12-07T13:37:55Z' }).out, /^RETRY=coderabbitai\[bot\] 689$/m)
  const tickedAfterALongerReply = [{ ...NOTICE_45[0], updated_at: '2026-12-07T13:50:00Z' }, person('@coderabbitai review', '2026-12-07T13:45:00Z'), botComment('coderabbitai[bot]', 'Review rate limited. Available in 60 minutes.', '2026-12-07T13:45:04Z')]
  for (const env of [{}, { FAKE_FAIL_EDITS: '1' }]) {
    const { out } = pullRequest45({ comments: tickedAfterALongerReply, edits: [edit('2026-12-07T13:50:00Z', 'Kikobeats')], env, now: '2026-12-07T14:10:00Z' })
    assert.match(out, /^RETRY=coderabbitai\[bot\] 2104$/m, JSON.stringify(env))
  }
})

test('a limit notice is read again with its edit history, so its wait and its date come from the same version', () => {
  const readEarlier = [{ ...NOTICE_45[0], body: NOTICE_45[0].body.replace('14 minutes', '60 minutes') }]
  const shortenedSince = { body: NOTICE_45[0].body.replace('14 minutes', '1 minute'), updatedAt: '2026-12-07T13:40:00Z' }
  const edits = [edit('2026-12-07T13:40:00Z', 'coderabbitai'), edit('2026-12-07T13:35:24Z', 'coderabbitai')]
  assert.match(pullRequest45({ comments: readEarlier, current: shortenedSince, edits, now: '2026-12-07T13:40:30Z' }).out, /^RETRY=coderabbitai\[bot\] 30$/m)
  const tickedSince = { updatedAt: '2026-12-07T13:45:00Z' }
  assert.match(pullRequest45({ current: tickedSince, now: '2026-12-07T13:46:00Z' }).out, /^RETRY=coderabbitai\[bot\] 780$/m)
  const reviewedSince = { body: '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\nWalkthrough: this change waits 30 minutes.', updatedAt: '2026-12-07T13:40:00Z' }
  const { out } = pullRequest45({ current: reviewedSince, edits: [edit('2026-12-07T13:40:00Z', 'coderabbitai')], now: '2026-12-07T13:40:30Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(out, /^RETRY=/m)
})

test('a bot with a check on the previous commit is waited for before its check on the head appears', () => {
  const { code, out } = bots({ reviews: [], comments: [], checks: [[]], previous: [bugbot()] })
  assert.equal(code, 3)
  assert.match(out, /^BOT=cursor\[bot\] STATE=missing$/m)
  const waited = bots({ reviews: [], comments: [], checks: [[], [bugbot({ status: 'queued', conclusion: null })], [bugbot()]], previous: [bugbot()], args: [PR, '--wait', WAIT_PAST_HUNG] })
  assert.equal(waited.code, 0, waited.out)
  assert.equal(stateOf(waited.out, 'cursor[bot]'), 'reviewed')
})

test('a bot with no check on the head is asked twice after the head commit, then left to a person', () => {
  const previous = [bugbot({ started: '2026-12-06T15:00:00Z' })]
  const asks = [person('bugbot run', '2026-12-06T15:10:00Z'), person('bugbot run', '2026-12-06T15:30:00Z')]
  const capped = bots({ reviews: [], comments: asks, checks: [[]], previous, headDate: '2026-12-06T15:05:00Z', now: '2026-12-06T15:50:00Z' })
  assert.equal(capped.code, 3)
  assert.equal(stateOf(capped.out, 'cursor[bot]'), 'missing')
  assert.doesNotMatch(capped.out, /^(ASK|RETRY)=/m)
  const olderAsks = bots({ reviews: [], comments: [person('bugbot run', '2026-12-06T14:10:00Z'), person('bugbot run', '2026-12-06T14:30:00Z')], checks: [[]], previous, headDate: '2026-12-06T15:05:00Z', now: '2026-12-06T15:50:00Z' })
  assert.match(olderAsks.out, /^ASK=cursor\[bot\] bugbot run$/m)
})

test('an ask on an earlier head is not an ask on a new head with no check yet', () => {
  const previous = [bugbot({ started: '2026-12-06T15:00:00Z' })]
  const { code, out } = bots({ reviews: [], comments: [person('bugbot run', '2026-12-06T15:55:00Z')], checks: [[]], previous, headDate: '2026-12-06T16:00:00Z', now: '2026-12-06T16:01:00Z' })
  assert.equal(code, 3)
  assert.match(out, /^BOT=cursor\[bot\] STATE=missing\nASK=cursor\[bot\] bugbot run$/m)
})

test('a head is dated by its push, its first check suite, not by when the commit was made', () => {
  const previous = [bugbot({ started: '2026-12-06T14:00:00Z' })]
  const onTheOldHead = [person('bugbot run', '2026-12-06T15:05:00Z'), person('bugbot run', '2026-12-06T15:10:00Z')]
  const pushedLater = { reviews: [], comments: onTheOldHead, checks: [[]], previous, headDate: '2026-12-06T15:00:00Z', now: '2026-12-06T15:21:00Z' }
  assert.match(bots({ ...pushedLater, pushedAt: '2026-12-06T15:20:00Z' }).out, /^BOT=cursor\[bot\] STATE=missing\nASK=cursor\[bot\] bugbot run$/m)
  assert.doesNotMatch(bots(pushedLater).out, /^ASK=/m)
})

test('a one-commit pull request takes no previous commit from its base', () => {
  const { out, calls } = bots({ parent: null, reviews: [], comments: [], checks: [[]] })
  assert.deepEqual(lines(out), ['HEAD=b46d471', 'STATUS=reviewed'])
  assert.equal(calls.filter(call => call.includes('/check-runs')).length, 1)
})

test('a head reviewed once stays reviewed when a later run on it skips', () => {
  const runs = [coderabbit({ started: '2026-12-06T11:00:00Z' }), coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T11:30:00Z' })]
  const { out } = bots({ reviews: [], checks: [runs] })
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=reviewed CHECK=CodeRabbit: Finished$/m)
  assert.doesNotMatch(out, /^ASK=/m)
  const asked = bots({ reviews: [], checks: [[...runs, coderabbit({ status: 'in_progress', conclusion: null, started: '2026-12-06T12:00:00Z' })]] })
  assert.equal(stateOf(asked.out, 'coderabbitai[bot]'), 'running')
})

test('asks older than the head commit are not counted against it', () => {
  const comments = [botComment('coderabbitai[bot]', 'summary', '2026-12-06T09:00:00Z'), person('@coderabbitai review', '2026-12-06T10:00:00Z'), person('@coderabbitai review', '2026-12-06T11:00:00Z')]
  const { out } = bots({ reviews: [], comments, checks: [[]], now: '2026-12-06T15:40:00Z' })
  assert.match(out, /^BOT=coderabbitai\[bot\] STATE=missing\nASK=coderabbitai\[bot\] @coderabbitai review$/m)
})

test('another check from a bot app is not its review check', () => {
  const { out } = bots({ reviews: [], comments: [], checks: [[coderabbit(), check('cursor', 'Cursor Agent', { title: 'Bugbot Review' })]] })
  assert.deepEqual(lines(out), ['HEAD=b46d471', 'BOT=coderabbitai[bot] STATE=reviewed CHECK=CodeRabbit: Finished', 'STATUS=reviewed'])
})

test('a read that hangs is cut off, retried while polling, and blocked when it never answers', () => {
  const hung = bots({ env: { FAKE_HANG: '1', LOOP_REVIEW_READ_TIMEOUT_SECONDS: '1' } })
  assert.equal(hung.code, 2, hung.out)
  assert.match(hung.out, /^STATUS=blocked\nREASON=`gh api graphql .*` timed out after 1 seconds$/m)
  const recovered = bots({
    args: [PR, '--wait', WAIT_PAST_HUNG],
    checks: [[bugbot(), coderabbit({ status: 'in_progress', conclusion: null })], [bugbot(), coderabbit()]],
    reviews: [],
    env: { FAKE_HANG: '8', LOOP_REVIEW_READ_TIMEOUT_SECONDS: '5' }
  })
  assert.equal(recovered.code, 0, recovered.out)
  assert.equal(recovered.checkReads, 2)
  assert.equal(recovered.calls.filter(call => call.includes('/issues/39/comments')).length, 3)
})

test('a closed pull request, a GitLab merge request and bad input', () => {
  const merged = bots({ state: 'MERGED' })
  assert.deepEqual([merged.code, merged.out, merged.calls.length], [0, 'STATE=MERGED\nSTATUS=closed\n', 1])
  const gitlab = bots({ args: ['group/project!3'] })
  assert.deepEqual([gitlab.code, gitlab.out, gitlab.calls], [0, 'STATUS=unsupported\n', []])
  for (const args of [[], ['nope'], [PR, '--wait'], [PR, '--wait', 'soon'], [PR, '--later', '5']]) {
    const { code, out } = bots({ args })
    assert.equal(code, 2, args.join(' '))
    assert.match(out, /^STATUS=blocked\nREASON=/)
  }
  const failed = bots({ env: { FAKE_FAIL: '1' } })
  assert.equal(failed.code, 2)
  assert.match(failed.out, /^STATUS=blocked\nREASON=`gh api graphql .*` failed: HTTP 502$/m)
})

const LAPSED_NOTICE = [{
  ...NOTICE_45[0],
  body: [
    '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->',
    '<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->',
    '',
    '> [!WARNING]',
    '> ## Review limit reached',
    '> ',
    "> This organization's CodeRabbit subscription is cancelled. Resubscribe in [Billing](https://app.coderabbit.ai/settings/billing) to continue reviews beyond the free-tier limit.",
    '> ',
    '> **Next included review available in 45 minutes.**'
  ].join('\n')
}]
const bugbotReviewed45 = bugbot({ started: '2026-12-07T13:35:22Z' })

test('gateway pull request 561: CodeRabbit says its subscription is cancelled, so it is unavailable and not waited for', () => {
  const { code, out } = pullRequest45({
    now: '2026-12-07T13:37:55Z',
    comments: LAPSED_NOTICE,
    current: { body: LAPSED_NOTICE[0].body },
    checks: [[coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-07T13:35:25Z' }), bugbotReviewed45]]
  })
  assert.equal(code, 0)
  assert.deepEqual(lines(out), [
    'HEAD=ba37f62',
    'BOT=coderabbitai[bot] STATE=unavailable CHECK=CodeRabbit: Review rate limited',
    'BOT=cursor[bot] STATE=reviewed CHECK=Cursor Bugbot: Bugbot Review',
    'STATUS=reviewed'
  ])
})

test('a lapsed CodeRabbit that still reviews the head counts as reviewed', () => {
  const { out } = pullRequest45({
    now: '2026-12-07T13:37:55Z',
    comments: LAPSED_NOTICE,
    checks: [[coderabbit({ title: 'Review completed', started: '2026-12-07T13:35:25Z' }), bugbotReviewed45]]
  })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'reviewed')
})

test('a rate limit notice without a lapsed subscription still waits it out', () => {
  const { code, out } = pullRequest45({
    now: '2026-12-07T13:37:55Z',
    checks: [[coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-07T13:35:25Z' }), bugbotReviewed45]]
  })
  assert.equal(code, 3)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'skipped')
  assert.match(out, /^RETRY=coderabbitai\[bot\] \d+$/m)
})

test('a lapsed notice that the bot has since edited into a plain rate limit is skipped, not unavailable', () => {
  const { out } = pullRequest45({
    now: '2026-12-07T13:37:55Z',
    comments: LAPSED_NOTICE,
    current: { body: NOTICE_45[0].body },
    checks: [[coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-07T13:35:25Z' }), bugbotReviewed45]]
  })
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'skipped')
})

const limitedCodeRabbit = coderabbit({ conclusion: 'neutral', title: 'Review rate limited', started: '2026-12-06T15:34:12Z' })

test('by default a CodeRabbit that skipped or missed the head is optional: not asked, not waited for', () => {
  const skipped = pullRequest45({ now: '2026-12-07T13:37:55Z', checks: [[limitedAtThePush45[0], bugbotReviewed45]], env: DEFAULT_ASK_BOTS })
  assert.equal(skipped.code, 0, skipped.out)
  assert.deepEqual(lines(skipped.out), [
    'HEAD=ba37f62',
    'BOT=coderabbitai[bot] STATE=optional CHECK=CodeRabbit: Review rate limited',
    'BOT=cursor[bot] STATE=reviewed CHECK=Cursor Bugbot: Bugbot Review',
    'STATUS=reviewed'
  ])
  const missing = bots({ reviews: [], comments: [], checks: [[bugbot()]], previous: [coderabbit()], args: [PR, '--wait', WAIT_PAST_HUNG], env: DEFAULT_ASK_BOTS })
  assert.equal(missing.code, 0, missing.out)
  assert.equal(stateOf(missing.out, 'coderabbitai[bot]'), 'optional')
  assert.equal(missing.checkReads, 1)
  assert.doesNotMatch(missing.out, /^(ASK|RETRY)=/m)
})

test('an empty LOOP_REVIEW_ASK_BOTS is the default, never a run that waits for no bot', () => {
  for (const value of ['', ' , ']) {
    const { code, out } = bots({ reviews: [], comments: [], checks: [[limitedCodeRabbit]], previous: [bugbot()], env: { LOOP_REVIEW_ASK_BOTS: value } })
    assert.equal(code, 3, out)
    assert.equal(stateOf(out, 'coderabbitai[bot]'), 'optional')
    assert.match(out, /^ASK=cursor\[bot\] bugbot run$/m)
  }
})

test('LOOP_REVIEW_ASK_BOTS names the bots that are asked, and only those', () => {
  const run = value => bots({ reviews: [], comments: [], checks: [[limitedCodeRabbit]], previous: [bugbot()], env: { LOOP_REVIEW_ASK_BOTS: value } })
  const both = run('coderabbitai[bot], cursor[bot]')
  assert.equal(both.code, 3)
  assert.match(both.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.match(both.out, /^ASK=cursor\[bot\] bugbot run$/m)
  const onlyCodeRabbit = run('coderabbitai[bot]')
  assert.match(onlyCodeRabbit.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.equal(stateOf(onlyCodeRabbit.out, 'cursor[bot]'), 'optional')
})

test('a login LOOP_REVIEW_ASK_BOTS misspells is blocked, not read as a bot nobody waits for', () => {
  const { code, out } = bots({ env: { LOOP_REVIEW_ASK_BOTS: 'cursor,coderabbitai[bot]' } })
  assert.equal(code, 2)
  assert.match(out, /^STATUS=blocked\nREASON=LOOP_REVIEW_ASK_BOTS names an unknown bot: cursor /)
  const env = { LOOP_REVIEW_ASK_BOTS: 'cursor' }
  assert.match(bots({ state: 'MERGED', env }).out, /^STATUS=closed$/m)
  assert.match(bots({ args: ['https://gitlab.com/acme/app/-/merge_requests/7'], env }).out, /^STATUS=unsupported$/m)
})

test('by default a CodeRabbit whose last verdict requests changes is still asked, waited for and approved', () => {
  const requested = [botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T15:20:16Z')]
  const run = options => bots({ reviews: requested, comments: [], checks: [[limitedCodeRabbit, bugbot()]], env: DEFAULT_ASK_BOTS, ...options })
  const skipped = run()
  assert.equal(skipped.code, 3)
  assert.equal(stateOf(skipped.out, 'coderabbitai[bot]'), 'skipped')
  assert.match(skipped.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  const missing = run({ checks: [[bugbot()]] })
  assert.equal(stateOf(missing.out, 'coderabbitai[bot]'), 'missing')
  assert.match(missing.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  const asked = [person('@coderabbitai review', '2026-12-06T15:35:00Z')]
  assert.equal(stateOf(run({ comments: asked }).out, 'coderabbitai[bot]'), 'asked')
  const limited = run({ comments: [...asked, botComment('coderabbitai[bot]', 'Review rate limited. Try again in 20 minutes.', '2026-12-06T15:35:06Z')] })
  assert.match(limited.out, /^DISMISS=coderabbitai\[bot\] 1$/m)
  const reviewed = run({ checks: [[coderabbit(), bugbot()]] })
  assert.equal(reviewed.code, 3)
  assert.match(reviewed.out, /^APPROVE=coderabbitai\[bot\] @coderabbitai approve$/m)
  for (const verdict of ['APPROVED', 'DISMISSED']) {
    const settled = run({ reviews: [...requested, botReview('coderabbitai[bot]', verdict, '2026-12-06T15:30:00Z')] })
    assert.equal(settled.code, 0, settled.out)
    assert.equal(stateOf(settled.out, 'coderabbitai[bot]'), 'optional', verdict)
  }
})

test('by default an ask a person posted on the head is waited for until it is answered or expires, and never repeated', () => {
  const asked = person('@coderabbitai review', '2026-12-06T15:35:00Z')
  const run = options => bots({ reviews: [], comments: [asked], checks: [[limitedCodeRabbit, bugbot()]], env: DEFAULT_ASK_BOTS, ...options })
  const waiting = run()
  assert.equal(waiting.code, 3)
  assert.equal(stateOf(waiting.out, 'coderabbitai[bot]'), 'asked')
  const refused = run({ comments: [asked, botComment('coderabbitai[bot]', 'Review rate limited. Try again in 20 minutes.', '2026-12-06T15:35:06Z')] })
  const expired = run({ now: '2026-12-06T15:50:30Z' })
  const spent = run({ comments: [asked, person('@coderabbitai review', '2026-12-06T15:51:00Z')], now: '2026-12-06T16:06:30Z' })
  for (const { code, out } of [refused, expired, spent]) {
    assert.equal(code, 0, out)
    assert.equal(stateOf(out, 'coderabbitai[bot]'), 'optional')
    assert.doesNotMatch(out, /^(ASK|RETRY)=/m)
  }
})

test('by default a CodeRabbit check still running on the head is waited for', () => {
  const { code, out } = bots({ reviews: [], comments: [], checks: [[coderabbit({ status: 'in_progress', conclusion: null }), bugbot()]], env: DEFAULT_ASK_BOTS })
  assert.equal(code, 3)
  assert.equal(stateOf(out, 'coderabbitai[bot]'), 'running')
})

test('by default Bugbot is asked and waited for as before', () => {
  const { code, out } = bots({ head: '0833029', reviews: [], checks: [checksOf('0833029')], env: DEFAULT_ASK_BOTS })
  assert.equal(code, 3)
  assert.match(out, /^BOT=cursor\[bot\] STATE=skipped CHECK=Cursor Bugbot: Bugbot Review\nASK=cursor\[bot\] bugbot run$/m)
  const missing = bots({ reviews: [], comments: [], checks: [[]], previous: [bugbot()], env: DEFAULT_ASK_BOTS })
  assert.equal(missing.code, 3)
  assert.match(missing.out, /^BOT=cursor\[bot\] STATE=missing\nASK=cursor\[bot\] bugbot run$/m)
})

test('by default a rate limited CodeRabbit that still requests changes is dismissed, not waited for', () => {
  const [asked, refused] = [person('@coderabbitai review', '2026-12-06T15:35:00Z'), botComment('coderabbitai[bot]', 'Review rate limited. Try again in 20 minutes.', '2026-12-06T15:35:06Z')]
  const requested = (id, submitted) => botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', submitted, id)
  const run = options => bots({ reviews: [requested(7, '2026-12-06T15:20:16Z')], comments: [asked, refused], checks: [[limitedCodeRabbit, bugbot()]], env: DEFAULT_ASK_BOTS, ...options })
  const limited = run()
  assert.equal(limited.code, 3, limited.out)
  assert.match(limited.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  assert.doesNotMatch(limited.out, /^(ASK|RETRY)=/m)
  const missing = run({ checks: [[bugbot()]], args: [PR, '--wait', WAIT_PAST_HUNG] })
  assert.match(missing.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  assert.equal(missing.checkReads, 1)
  const limitOver = run({ now: '2026-12-06T15:55:30Z' })
  assert.match(limitOver.out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
  assert.doesNotMatch(limitOver.out, /^DISMISS=/m)
  const running = run({ checks: [[coderabbit({ status: 'in_progress', conclusion: null }), bugbot()]] })
  assert.equal(stateOf(running.out, 'coderabbitai[bot]'), 'running')
  assert.doesNotMatch(running.out, /^DISMISS=/m)
  const ignored = ['2026-12-06T15:37:30Z', '2026-12-06T15:37:31Z'].map(created => person('@coderabbitai review', created))
  const bothAsksSpent = run({ comments: [asked, refused, ...ignored], now: '2026-12-06T15:53:00Z' })
  assert.match(bothAsksSpent.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  const askedFor = run({ env: { LOOP_REVIEW_ASK_BOTS: EVERY_BOT } })
  assert.match(askedFor.out, /^RETRY=coderabbitai\[bot\] 1140$/m)
  assert.doesNotMatch(askedFor.out, /^DISMISS=/m)
  const dismissed = run({ reviews: [botReview('coderabbitai[bot]', 'DISMISSED', '2026-12-06T15:20:16Z', 7)] })
  assert.equal(dismissed.code, 0, dismissed.out)
  assert.equal(stateOf(dismissed.out, 'coderabbitai[bot]'), 'optional')
})

test('every standing change request of the bot is dismissed, oldest first, and no other review', () => {
  const comments = [person('@coderabbitai review', '2026-12-06T15:35:00Z'), botComment('coderabbitai[bot]', 'Review rate limited. Try again in 20 minutes.', '2026-12-06T15:35:06Z')]
  const human = { ...botReview('Kikobeats', 'CHANGES_REQUESTED', '2026-12-06T15:21:00Z', 5), user: { login: 'Kikobeats', type: 'User' } }
  const reviews = [
    botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T15:22:00Z', 4),
    botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T15:10:00Z', 1),
    botReview('coderabbitai[bot]', 'APPROVED', '2026-12-06T15:15:00Z', 2),
    botReview('coderabbitai[bot]', 'DISMISSED', '2026-12-06T15:18:00Z', 6),
    botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', '2026-12-06T15:20:00Z', 3),
    human
  ]
  const { out } = bots({ reviews, comments, checks: [[limitedCodeRabbit, bugbot()]], env: DEFAULT_ASK_BOTS })
  assert.match(out, /^DISMISS=coderabbitai\[bot\] 3 4$/m)
})

test('CodeRabbit answers an ask by editing its limit into its first comment, so the ask is not waited for', () => {
  const ask = person('@coderabbitai review', '2027-01-02T01:29:14Z')
  const limit = { ...NOTICE_45[0], created_at: '2027-01-02T01:14:06Z', updated_at: '2027-01-02T01:29:21Z', body: '<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->\n**Next included review available in 44 minutes.**' }
  const limited = editedAt => ({ ...edit(editedAt, 'coderabbitai'), diff: limit.body })
  const summarized = editedAt => ({ ...edit(editedAt, 'coderabbitai'), diff: 'Summary of the changes, with no limit.' })
  const run = options => bots({
    headDate: '2027-01-02T01:28:00Z',
    reviews: [botReview('coderabbitai[bot]', 'CHANGES_REQUESTED', '2027-01-02T01:18:19Z', 7)],
    comments: [limit, ask],
    checks: [[coderabbit({ title: 'Review skipped: incremental reviews are disabled', started: '2027-01-02T01:28:20Z' }), bugbot()]],
    env: DEFAULT_ASK_BOTS,
    edits: [limited('2027-01-02T01:29:21Z'), summarized('2027-01-02T01:14:06Z')],
    args: [PR, '--wait', WAIT_PAST_HUNG],
    now: '2027-01-02T01:29:45Z',
    ...options
  })
  const refused = run()
  assert.equal(stateOf(refused.out, 'coderabbitai[bot]'), 'skipped')
  assert.match(refused.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  assert.equal(refused.checkReads, 1)
  const ticked = run({ comments: [{ ...limit, updated_at: '2027-01-02T01:29:40Z' }, ask], edits: [edit('2027-01-02T01:29:40Z', 'Kikobeats'), limited('2027-01-02T01:29:21Z')] })
  assert.match(ticked.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  const announcedBefore = run({ comments: [{ ...limit, updated_at: '2027-01-02T01:28:30Z' }, ask], edits: [limited('2027-01-02T01:28:30Z'), summarized('2027-01-02T01:14:06Z')], args: [PR] })
  assert.equal(stateOf(announcedBefore.out, 'coderabbitai[bot]'), 'asked')
  const tickedAfter = run({ comments: [limit, ask], edits: [edit('2027-01-02T01:29:21Z', 'Kikobeats'), limited('2027-01-02T01:28:30Z')], args: [PR] })
  assert.equal(stateOf(tickedAfter.out, 'coderabbitai[bot]'), 'asked')
  const rewrittenLater = run({ comments: [{ ...limit, updated_at: '2027-01-02T01:34:00Z' }, ask], edits: [limited('2027-01-02T01:34:00Z'), limited('2027-01-02T01:29:21Z'), summarized('2027-01-02T01:14:06Z')], now: '2027-01-02T01:35:00Z' })
  assert.match(rewrittenLater.out, /^DISMISS=coderabbitai\[bot\] 7$/m)
  assert.equal(rewrittenLater.checkReads, 1)
  const summarizedAfterTheAsk = run({ comments: [{ ...limit, updated_at: '2027-01-02T01:34:00Z' }, ask], edits: [limited('2027-01-02T01:34:00Z'), summarized('2027-01-02T01:29:21Z')], args: [PR], now: '2027-01-02T01:35:00Z' })
  assert.equal(stateOf(summarizedAfterTheAsk.out, 'coderabbitai[bot]'), 'asked')
  const tickedWithHistoryUnread = run({ comments: [{ ...limit, updated_at: '2027-01-02T01:29:40Z' }, ask], env: { ...DEFAULT_ASK_BOTS, FAKE_FAIL_EDITS: '1' }, args: [PR] })
  assert.equal(stateOf(tickedWithHistoryUnread.out, 'coderabbitai[bot]'), 'asked')
})

test('an ask answered by an edited limit is not spent, whatever the bot edits into it later', () => {
  const asks = ['2026-12-07T13:36:00Z', '2026-12-07T13:38:00Z', '2026-12-07T13:40:00Z'].map(created => person('@coderabbitai review', created))
  const edits = ['2026-12-07T13:40:07Z', '2026-12-07T13:38:07Z', '2026-12-07T13:36:07Z', '2026-12-07T13:35:24Z'].map(editedAt => ({ ...edit(editedAt, 'coderabbitai'), diff: NOTICE_45[0].body }))
  const { out } = pullRequest45({ comments: [{ ...NOTICE_45[0], updated_at: '2026-12-07T13:40:07Z' }, ...asks], edits, now: '2026-12-07T13:56:00Z' })
  assert.match(out, /^ASK=coderabbitai\[bot\] @coderabbitai review$/m)
})
