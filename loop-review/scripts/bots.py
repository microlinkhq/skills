#!/usr/bin/env python3
"""Say whether every review bot on a GitHub pull request has reviewed its head commit.

    bots.py <PR> [--wait <seconds>]

The review bots are the ones in REVIEW_BOTS that commented on the pull request,
reviewed it, or posted their check on its head or on the commit of the pull request
before it. Each one's check run on the head
decides, not its reviews: a bot's reply in a thread is a review on the head too,
written without reviewing it. Any other bot that reviewed is listed as untracked.

LOOP_REVIEW_ASK_BOTS names the bots that may be asked for a review, by login and
separated by commas. Unset or empty, it is every bot in REVIEW_BOTS except the ones
in NOT_ASKED_BY_DEFAULT (CodeRabbit). A login that is not in REVIEW_BOTS is blocked.
A bot it leaves out is asked only while its latest verdict requests changes, which a
ruleset can require cleared, and never waited for while it is rate limited.

States, one BOT line each:

  reviewed   its check on the head completed and reviewed the commit
  running    its check on the head is queued or in progress
  asked      a person posted its request command after its last check and after
             the head was pushed (its first check suite, else its commit time),
             and it has not answered with a rate limit, in a comment of its own or
             by an edit of its own that wrote a limit into its limit notice
  skipped    its check completed without the conclusion and title of a review
             (rate limited, skipped, paused, cancelled, failed, a usage limit),
             or it answered an ask with a rate limit
  approving  it reviewed the head, and a person posted its approve command after
             its last CHANGES_REQUESTED verdict; it has not approved yet
  missing    it posted no check on the head
  unavailable  it skipped or missed the head, and its latest limit notice says its
             subscription lapsed (SUBSCRIPTION_LAPSED): it reviews only what a free
             tier allows, so it is not waited for or asked; its threads still count
  optional   it skipped or missed the head, LOOP_REVIEW_ASK_BOTS leaves it out, and
             its latest verdict does not request changes: it is not waited for or
             asked, not even for a check about to appear; its threads still count. An ask
             a person posted on the head makes it asked until it is answered or expires
  untracked  a bot this script does not know: its threads are all there is

After a skipped or missing bot, one of:

  ASK=<login> <command>       post the command as a comment of its own, then run again
                              (none after MAX_ASKS_PER_HEAD asks this head spent: the
                              bot keeps skipping it, so it is waiting on a person)
  DISMISS=<login> <id>...     it is rate limited, LOOP_REVIEW_ASK_BOTS leaves it out, and only
                              its earlier CHANGES_REQUESTED reviews hold the merge: dismiss
                              each one, in this order, once everything else is clear
  RETRY=<login> <seconds>     it is rate limited: wait that long, then run again. The
                              wait is the longest still running of its answer to an ask
                              and its own limit notices (limit_notice), posted unasked
                              and edited in place. A notice is read again with its edit
                              history in one query, so its body and date match: dated by
                              the newest of its last EDITS_READ edits not made by
                              someone else (a person ticking a box in it), else by its
                              last update

After a reviewed bot whose latest verdict still requests changes, when it has a
command that approves (CodeRabbit resolves its threads and approves):

  APPROVE=<login> <command>   post it once every one of its threads is addressed;
                              it shows again when the bot has not approved in 15 minutes

STATUS=reviewed (exit 0) when no known bot is running, asked, approving, skipped
or missing, and none has an APPROVE to post.
STATUS=pending (exit 3) otherwise. --wait polls while a bot is running, asked or approving,
and while a bot is missing (not optional, and with no DISMISS) for the first MISSING_GRACE_SECONDS (a
check appears seconds after a push), for at most that many seconds.
STATUS=closed (exit 0) when the pull request is no longer open.
STATUS=unsupported (exit 0) on GitLab, whose review bots post no checks.
STATUS=blocked (exit 2) with a REASON when a command fails, or gets no answer in
READ_TIMEOUT_SECONDS: a read that hangs never holds the run past --wait.
"""

import json
import math
import os
import re
import sys
import time
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path

from setup import Blocked, parse_ref, run

REVIEW_BOTS = {
    'coderabbitai[bot]': dict(app='coderabbitai', check='CodeRabbit', reviewed_conclusions=('success',), review_title=None,
                              commands=('@coderabbitai review', '@coderabbitai full review'), approve='@coderabbitai approve',
                              limit_notice=re.compile(r'<!-- This is an auto-generated comment: rate limited by coderabbit\.ai -->')),
    'cursor[bot]': dict(app='cursor', check='Cursor Bugbot', reviewed_conclusions=('success', 'neutral'),
                        review_title=re.compile(r'^Bugbot Review$'), commands=('bugbot run', 'cursor review')),
}
NOT_ASKED_BY_DEFAULT = ('coderabbitai[bot]',)
DEFAULT_ASK_BOTS = frozenset(REVIEW_BOTS) - frozenset(NOT_ASKED_BY_DEFAULT)
ASK_BOTS = frozenset(login.strip() for login in os.environ.get('LOOP_REVIEW_ASK_BOTS', '').split(',') if login.strip()) or DEFAULT_ASK_BOTS
SKIPPED_TITLE = re.compile(r'\b(rate[ -]?limit\w*|skipped|paused|cancell?ed|no changes)\b', re.IGNORECASE)
CANCELLED_SUMMARY = re.compile(r'\bcancell?ed\b', re.IGNORECASE)
RATE_LIMIT_REPLY = re.compile(r'rate[ -]?limit', re.IGNORECASE)
SUBSCRIPTION_LAPSED = re.compile(r'subscription is (?:cancell?ed|expired|inactive)\b|\bresubscribe\b', re.IGNORECASE)
RETRY_HOURS = re.compile(r'(\d+)\s*(?:hours?|hrs?)\b', re.IGNORECASE)
RETRY_MINUTES = re.compile(r'(\d+)\s*(?:minutes?|mins?)\b', re.IGNORECASE)
RETRY_SECONDS = re.compile(r'(\d+)\s*(?:seconds?|secs?)\b', re.IGNORECASE)
RETRY_UNITS = ((RETRY_HOURS, 3600), (RETRY_MINUTES, 60), (RETRY_SECONDS, 1))
READ_ATTEMPTS = 3
VERDICTS = ('APPROVED', 'CHANGES_REQUESTED', 'DISMISSED')
WAITING_STATES = ('running', 'asked', 'approving')
GATING_STATES = ('running', 'asked', 'approving', 'skipped', 'missing')
MAX_ASKS_PER_HEAD = 2
REPLY_WINDOW_SECONDS = 120
DEFAULT_RETRY_SECONDS = 300
ASK_EXPIRY_SECONDS = 900
MISSING_GRACE_SECONDS = float(os.environ.get('LOOP_REVIEW_MISSING_GRACE_SECONDS') or 120)
POLL_SECONDS = float(os.environ.get('LOOP_REVIEW_POLL_SECONDS') or 30)
READ_TIMEOUT_SECONDS = float(os.environ.get('LOOP_REVIEW_READ_TIMEOUT_SECONDS') or 30)
PULL_REQUEST_QUERY = ('query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number)'
                      '{state headRefOid commits(last:2){nodes{commit{oid committedDate}}}}}}')
EDITS_READ = 20
NOTICE_QUERY = (f'query($id:ID!){{node(id:$id){{... on IssueComment{{body updatedAt '
                f'userContentEdits(first:{EDITS_READ}){{nodes{{editedAt diff editor{{login}}}}}}}}}}}}')
EXIT_PENDING = 3
EXIT_BLOCKED = 2


def now():
    override = os.environ.get('LOOP_REVIEW_NOW')
    return parse_time(override) if override else datetime.now(timezone.utc)


def parse_time(text):
    return datetime.fromisoformat(text.replace('Z', '+00:00'))


def is_bot(user):
    return bool(user) and user.get('type') == 'Bot'


def login_of(item):
    return (item.get('user') or {}).get('login')


def review_bots(reviews, comments, check_runs, previous_checks):
    reviewers = {login_of(review) for review in reviews if is_bot(review.get('user'))}
    commenters = {login_of(comment) for comment in comments if is_bot(comment.get('user'))}
    known = {login for login, bot in REVIEW_BOTS.items()
             if login in commenters or own_checks(bot, check_runs) or own_checks(bot, previous_checks)}
    return sorted(reviewers | known)


def own_checks(bot, check_runs):
    return [check for check in check_runs
            if (check.get('app') or {}).get('slug') == bot['app'] and check.get('name') == bot['check']]


def latest(items, key):
    return max(items, key=lambda item: item.get(key) or '', default=None)


def latest_check(checks):
    return max(checks, key=lambda check: check.get('started_at') or ('' if check.get('status') == 'completed' else '~'), default=None)


def reviewed_commit(bot, check):
    output = check.get('output') or {}
    title = output.get('title') or ''
    return (check.get('conclusion') in bot['reviewed_conclusions']
            and (bot['review_title'] is None or bool(bot['review_title'].search(title)))
            and not SKIPPED_TITLE.search(title)
            and not CANCELLED_SUMMARY.search(output.get('summary') or ''))


def is_request(comment, commands):
    lines = {line.strip().lower() for line in (comment.get('body') or '').splitlines()}
    return not is_bot(comment.get('user')) and any(command in lines for command in commands)


def requests(comments, commands):
    return [comment for comment in comments if is_request(comment, commands)]


def answers(reply, ask):
    gap = (parse_time(reply['created_at']) - parse_time(ask['created_at'])).total_seconds()
    return 0 <= gap <= REPLY_WINDOW_SECONDS


def rate_limit_replies(login, comments, asks):
    return [comment for comment in comments
            if login_of(comment) == login and RATE_LIMIT_REPLY.search(comment.get('body') or '')
            and any(answers(comment, ask) for ask in asks)]


def spent_asks(asks, replies, since):
    return [ask for ask in asks if ask['created_at'] > since and not any(answers(reply, ask) for reply in replies)]


def announced_wait(body):
    line = next((line for line in body.splitlines() if any(unit.search(line) for unit, _ in RETRY_UNITS)), None)
    if line is None:
        return DEFAULT_RETRY_SECONDS
    return sum(int(match.group(1)) * seconds for unit, seconds in RETRY_UNITS if (match := unit.search(line)))


def limit_notices(login, bot, comments):
    marker = bot.get('limit_notice')
    if marker is None:
        return []
    return [comment for comment in comments if login_of(comment) == login and marker.search(comment.get('body') or '')]


def subscription_lapsed(notices):
    notice = latest(notices, 'updated_at')
    return notice is not None and bool(SUBSCRIPTION_LAPSED.search(notice.get('body') or ''))


def bot_edits(comment, edits):
    bot = login_of(comment).removesuffix('[bot]')
    return [{'created_at': edit['editedAt'], 'body': edit.get('diff') or ''}
            for edit in edits if (edit.get('editor') or {}).get('login', bot) == bot]


def announced_at(notice):
    return max((edit['created_at'] for edit in notice.get('bot_edits', ())), default=None) or notice['updated_at']


def limits_edited_in(login, bot, notices):
    return limit_notices(login, bot, [{**notice, **edit} for notice in notices for edit in notice.get('bot_edits', ())])


def remaining_wait(body, announced, moment):
    return max(0, math.ceil(announced_wait(body) - (moment - parse_time(announced)).total_seconds()))


def retry_seconds(reply, notices, moment):
    waits = [remaining_wait(notice.get('body') or '', announced_at(notice), moment) for notice in notices]
    if reply is not None:
        waits.append(remaining_wait(reply.get('body') or '', reply['created_at'], moment))
    return max(waits, default=0)


def check_state(bot, check):
    if check is None:
        return 'missing', ''
    title = (check.get('output') or {}).get('title') or ''
    detail = f"{check['name']}: {title}" if title else check['name']
    if check['status'] != 'completed':
        return 'running', detail
    return ('reviewed' if reviewed_commit(bot, check) else 'skipped'), detail


def verdicts_of(login, reviews):
    return [review for review in reviews if login_of(review) == login and review.get('state') in VERDICTS]


def blocking_verdict(login, reviews):
    verdict = latest(verdicts_of(login, reviews), 'submitted_at')
    return verdict if verdict and verdict['state'] == 'CHANGES_REQUESTED' else None


def standing_change_requests(login, reviews):
    verdicts = sorted(verdicts_of(login, reviews), key=lambda review: review.get('submitted_at') or '')
    approved = max((index for index, review in enumerate(verdicts) if review['state'] == 'APPROVED'), default=-1)
    return [review['id'] for review in verdicts[approved + 1:] if review['state'] == 'CHANGES_REQUESTED']


def approval_state(login, bot, reviews, comments, moment):
    verdict = blocking_verdict(login, reviews)
    if verdict is None:
        return None
    approval = latest(requests(comments, (bot['approve'],)), 'created_at')
    if approval is None or approval['created_at'] <= (verdict.get('submitted_at') or ''):
        return 'approve'
    if (moment - parse_time(approval['created_at'])).total_seconds() > ASK_EXPIRY_SECONDS:
        return 'approve'
    return 'approving'


def bot_state(login, reviews, comments, check_runs, previous_checks, pushed_at, moment, date_notice):
    if login not in REVIEW_BOTS:
        return dict(login=login, state='untracked', detail='')
    bot = REVIEW_BOTS[login]
    checks = own_checks(bot, check_runs)
    check = latest_check(checks)
    state, detail = check_state(bot, check)
    earlier_review = next((candidate for candidate in checks if reviewed_commit(bot, candidate)), None)
    if state == 'skipped' and earlier_review:
        state, detail = check_state(bot, earlier_review)
    result = dict(login=login, state=state, detail=detail)
    if state == 'reviewed' and bot.get('approve'):
        approval = approval_state(login, bot, reviews, comments, moment)
        if approval == 'approving':
            return {**result, 'state': 'approving'}
        return {**result, 'approve': bot['approve']} if approval else result
    if state not in ('skipped', 'missing'):
        return result
    notices = limit_notices(login, bot, [date_notice(notice) for notice in limit_notices(login, bot, comments)])
    if subscription_lapsed(notices):
        return {**result, 'state': 'unavailable'}
    asks = requests(comments, bot['commands'])
    ask = latest(asks, 'created_at')
    replies = rate_limit_replies(login, [*comments, *limits_edited_in(login, bot, notices)], asks)
    reply = latest(replies, 'created_at')
    asked_since_check = ask is not None and ask['created_at'] > max((check or {}).get('started_at') or '', pushed_at)
    answered = asked_since_check and reply is not None and answers(reply, ask)
    if asked_since_check and not answered and (moment - parse_time(ask['created_at'])).total_seconds() <= ASK_EXPIRY_SECONDS:
        return {**result, 'state': 'asked'}
    if login not in ASK_BOTS and blocking_verdict(login, reviews) is None:
        return {**result, 'state': 'optional'}
    retry = retry_seconds(reply, notices, moment)
    if retry and login not in ASK_BOTS:
        return {**result, 'dismiss': standing_change_requests(login, reviews)}
    if len(spent_asks(asks, replies, asks_since(checks, pushed_at))) >= MAX_ASKS_PER_HEAD:
        return result
    return {**result, 'retry': retry, 'ask': bot['commands'][0]}


def asks_since(head_checks, pushed_at):
    return min((check['started_at'] for check in head_checks), default=pushed_at)


def bot_states(reviews, comments, check_runs, previous_checks, pushed_at, moment, date_notice):
    return [bot_state(login, reviews, comments, check_runs, previous_checks, pushed_at, moment, date_notice)
            for login in review_bots(reviews, comments, check_runs, previous_checks)]


def gh(*args):
    return run(['gh', *args], timeout=READ_TIMEOUT_SECONDS)


def all_pages(path):
    pages = json.loads(gh('api', '--paginate', '--slurp', path))
    return [item for page in pages for item in (page['check_runs'] if isinstance(page, dict) else page)]


def read_pull_request(pr):
    owner, name = pr['slug'].split('/', 1)
    data = json.loads(gh('api', 'graphql', '-f', f'query={PULL_REQUEST_QUERY}',
                         '-F', f'owner={owner}', '-F', f'name={name}', '-F', f"number={pr['number']}"))
    pull = data['data']['repository']['pullRequest']
    commits = [node['commit'] for node in pull['commits']['nodes']]
    return dict(state=pull['state'], head=pull['headRefOid'], previous=commits[-2]['oid'] if len(commits) == 2 else None,
                committed_at=commits[-1]['committedDate'])


def read_notice(comment):
    if not comment.get('node_id'):
        return None
    try:
        return json.loads(gh('api', 'graphql', '-f', f'query={NOTICE_QUERY}', '-f', f"id={comment['node_id']}"))['data']['node']
    except Blocked:
        return None


def edits_of(current):
    history = current['userContentEdits'] or {}
    return [edit for edit in history.get('nodes') or [] if edit is not None]


def dated(notice):
    current = read_notice(notice)
    if current is None:
        return notice
    return {**notice, 'body': current['body'], 'updated_at': current['updatedAt'],
            'bot_edits': bot_edits(notice, edits_of(current))}


def first_check_suite(pr, head):
    return gh('api', f"repos/{pr['slug']}/commits/{head}/check-suites?per_page=100",
              '--jq', '[.check_suites[].created_at] | min // empty').strip()


def read_states(pr, pull):
    head, previous = pull['head'], pull['previous']
    repo, number = f"repos/{pr['slug']}", pr['number']
    reviews = all_pages(f'{repo}/pulls/{number}/reviews?per_page=100')
    comments = all_pages(f'{repo}/issues/{number}/comments?per_page=100')
    check_runs = all_pages(f'{repo}/commits/{head}/check-runs?per_page=100&filter=all')
    previous_checks = all_pages(f'{repo}/commits/{previous}/check-runs?per_page=100') if previous else []
    return bot_states(reviews, comments, check_runs, previous_checks, pull['pushed_at'], now(), dated)


def worth_waiting(states, waited):
    return any(bot['state'] in WAITING_STATES
               or (bot['state'] == 'missing' and not bot.get('dismiss') and waited < MISSING_GRACE_SECONDS)
               for bot in states)


@contextmanager
def marked_as_waiting():
    marker = None
    with suppress(Blocked, OSError):
        marker = Path(run(['git', 'rev-parse', '--path-format=absolute', '--git-path', 'loop-review/waiting'])) / str(os.getpid())
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.touch()
    try:
        yield
    finally:
        if marker:
            with suppress(OSError):
                marker.unlink(missing_ok=True)


def poll(pr, pull, wait_seconds):
    start = time.monotonic()
    states = read_states(pr, pull)
    failures = 0
    while worth_waiting(states, time.monotonic() - start) and time.monotonic() - start < wait_seconds:
        time.sleep(min(POLL_SECONDS, max(0, wait_seconds - (time.monotonic() - start))))
        try:
            states, failures = read_states(pr, pull), 0
        except Blocked:
            failures += 1
            if failures >= READ_ATTEMPTS:
                raise
    return states


def bot_lines(bot):
    yield f"BOT={bot['login']} STATE={bot['state']}" + (f" CHECK={bot['detail']}" if bot['detail'] else '')
    if bot.get('dismiss'):
        yield f"DISMISS={bot['login']} {' '.join(map(str, bot['dismiss']))}"
    elif bot.get('retry'):
        yield f"RETRY={bot['login']} {bot['retry']}"
    elif bot.get('ask'):
        yield f"ASK={bot['login']} {bot['ask']}"
    if bot.get('approve'):
        yield f"APPROVE={bot['login']} {bot['approve']}"


def report(head, states):
    lines = [f'HEAD={head}', *(line for bot in states for line in bot_lines(bot))]
    pending = any(bot['state'] in GATING_STATES or bot.get('approve') for bot in states)
    lines.append(f"STATUS={'pending' if pending else 'reviewed'}")
    return '\n'.join(lines), EXIT_PENDING if pending else 0


def parse_args(argv):
    if len(argv) == 2:
        return argv[1], 0
    if len(argv) == 4 and argv[2] == '--wait' and argv[3].isdigit():
        return argv[1], int(argv[3])
    raise Blocked('usage: bots.py <PR> [--wait <seconds>]')


def require_known(logins):
    unknown = sorted(logins - REVIEW_BOTS.keys())
    if unknown:
        raise Blocked(f"LOOP_REVIEW_ASK_BOTS names an unknown bot: {', '.join(unknown)} (known: {', '.join(REVIEW_BOTS)})")


def main(argv):
    try:
        ref, wait_seconds = parse_args(argv)
        pr = parse_ref(ref)
        if pr['kind'] != 'github':
            print('STATUS=unsupported')
            return 0
        pull = read_pull_request(pr)
        if pull['state'] != 'OPEN':
            print(f"STATE={pull['state']}\nSTATUS=closed")
            return 0
        require_known(ASK_BOTS)
        pull = {**pull, 'pushed_at': first_check_suite(pr, pull['head']) or pull['committed_at']}
        with marked_as_waiting():
            text, code = report(pull['head'], poll(pr, pull, wait_seconds))
        print(text)
        return code
    except Blocked as blocked:
        print(f'STATUS=blocked\nREASON={blocked}')
        return EXIT_BLOCKED


if __name__ == '__main__':
    sys.exit(main(sys.argv))
