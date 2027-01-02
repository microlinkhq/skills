#!/usr/bin/env python3
"""Break the code on purpose, one mutation at a time, and see whether a test notices.

    mutate.py <plan.json> [--full | --recheck] [--jobs <n>] [--seconds <n>]

Run it from the pull request's tree, with everything committed. The plan is a
JSON list, one object per mutation:

  name   what it breaks, unique in the plan
  file   the file to change, from the root of the tree
  old    the text to replace; it occurs exactly once in the file
  new    the text to put there
  test   the command that should fail: a list of arguments, or a line for bash
  reads  the files that hold the catching test: its own, its helpers, its fixtures

Each mutation runs in a copy of the tree, several at a time, and never in the
tree itself. A copy holds the committed files and links to the installed
node_modules, without the caches in it; no other ignored file. Between mutations
it is cleaned of what a test left behind. Tests run on the Node.js setup.py
chose, as under run.sh. Every test command first runs on the code as it is, and
beside itself when several mutations share it: one that fails there proves
nothing, so the run stops.

A mutation a test caught is not run again while nothing it depends on changed:
the mutation itself, the top-level block of code around it, and the files in
`reads`, which may gain lines. They may lose or change one only in a JavaScript
test file, where the test that caught it is a top-level `test`, `it` or
`describe` that did not change and uses, by name, no function that did. Any
other changed line runs it again. A last `RECHECK=<n>` line counts the ones carried
past a changed line: `--recheck` runs those again, and once it has, they count as
caught now. `--full` forgets what was caught and runs them all; when it ends with
3, go on without `--full`.

It prints one line per mutation and a MUTATIONS line, and exits 0 when every one
is caught, 1 when one is green, 2 when it could not run or `--seconds` (default
540) ended before any mutation did, and 3 when it ended before the last one: run
it again to go on with the ones left.
"""

import argparse
import contextlib
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import PurePath

from setup import NODE_BIN_FILE, Blocked, git

TEXT_FIELDS = ('name', 'file', 'old', 'new')
FIELDS = (*TEXT_FIELDS, 'test', 'reads')
MAX_JOBS = 4
CORES_PER_JOB = 3
DEFAULT_SECONDS = 540
MIN_TEST_SECONDS = float(os.environ.get('LOOP_REVIEW_MIN_TEST_SECONDS') or 60)
SLOWDOWN = 5
TAIL_LINES = 30
UNCHANGED = 'unchanged'
OUT_OF_REACH = 'out of reach'
COMMENT_STARTS = ('#', '//', '/*', '*')
COMMENTS = (r'(?:^|\s)#.*', r'(?:^|\s)//.*', r'/\*.*?\*/')
MULTILINE_QUOTES = ('`', '"""', "'''")
DOUBLE_QUOTED = r'"(?:\\.|[^"\\])*"'
SINGLE_QUOTED = r"'(?:\\.|[^'\\])*'"
ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
FAILURE_MARK = re.compile(r'^\s*(?:[✖✘×]|not ok \d+ -|FAIL)\s+(?P<ava>\[fail\]: )?')
PASS_MARK = re.compile(r'^\s*(?:✔|ok \d+ -)\s+')
DURATION = re.compile(r'\s+(?:\([\d.]+m?s\)|\d+m?s)$')
TITLE_PARTS = re.compile(r' [›>] ')
TITLE = rf'({DOUBLE_QUOTED}|{SINGLE_QUOTED}|`[^`$\\]*`)'
TEST_MODIFIERS = r'(?:\.(?:skip|todo|serial|failing|concurrent))*'
TITLED_TEST = rf'(?:test|it|describe)(?:\.\w+)*\(\s*{TITLE}'
TEST_TITLE = re.compile(rf'(?:await )?{TITLED_TEST}')
TITLE_AT_ANY_DEPTH = re.compile(TITLED_TEST)
JAVASCRIPT = re.compile(r'\.[cm]?[jt]sx?$')
FUNCTION = re.compile(
    r'(?:(?:async )?function\b\s*\*?\s*(\w+)|const (\w+) = (?:async )?(?:\((?:[^()]|\([^()]*\))*\)|\w+) =>)')
PLAIN_CONSTANT = re.compile(r'''const (\w+) = (?!new |await |delete |[^=]*(?:\+\+|--))[\w\s.+*/'"-]+$''')
TEST_LOOP_START = re.compile(r'for \(const .* of .*')
TEST_CALL = re.compile(rf'(?:await )?(?:test|it){TEST_MODIFIERS}\(')
CLOSING_LINE = re.compile(r'[)\]}]+(?: \{|;)?$')
SEPARATOR_TOKEN = re.compile('|'.join(['`', DOUBLE_QUOTED, SINGLE_QUOTED, r'//.*', r'/\*.*?\*/', r'[()\[\]{},;]']))
WORD = re.compile(r'[\w$]+')
TOKEN = re.compile('|'.join([*MULTILINE_QUOTES, DOUBLE_QUOTED, SINGLE_QUOTED, *COMMENTS, r'[()\[\]{}]']))


class TimeIsUp(Exception):
    pass


class Runner:
    def __init__(self, seconds, env):
        self.env = env
        self.deadline = time.monotonic() + seconds
        self.lock = threading.Lock()
        self.running = set()
        self.stopped = False

    def stop(self):
        with self.lock:
            self.stopped = True
            for proc in self.running:
                kill_group(proc)

    def test(self, command, tree, limit=None):
        """Run one test command; the exit code, or None when it ran past its own limit."""
        with tempfile.TemporaryFile() as output:
            left = self.deadline - time.monotonic()
            proc = self.start(command, tree, output, left)
            try:
                proc.wait(timeout=min(left, limit or left))
            except subprocess.TimeoutExpired:
                if limit is None or left <= limit:
                    raise TimeIsUp()
                return None, ''
            finally:
                kill_group(proc)
                proc.wait()
                with self.lock:
                    self.running.discard(proc)
            if self.stopped:
                raise TimeIsUp()
            output.seek(0)
            return proc.returncode, output.read().decode(errors='replace')

    def start(self, command, tree, output, left):
        with self.lock:
            if self.stopped or left <= 0:
                raise TimeIsUp()
            try:
                proc = subprocess.Popen(
                    command if isinstance(command, list) else ['bash', '-c', command],
                    cwd=tree, env=self.env, stdin=subprocess.DEVNULL,
                    stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            except OSError as error:
                raise Blocked(f'cannot start the test: {error}')
            self.running.add(proc)
            return proc


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def test_env(logs):
    """The environment run.sh gives a test, without Python bytecode."""
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'}
    try:
        with open(os.path.join(logs, NODE_BIN_FILE), encoding='utf-8') as saved:
            env['PATH'] = saved.read() + os.pathsep + env.get('PATH', '')
    except FileNotFoundError:
        pass
    return env


def is_text_list(value):
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def wrong_fields(mutation):
    wrong = [field for field in TEXT_FIELDS if not isinstance(mutation[field], str)]
    if not (isinstance(mutation['test'], str) or is_text_list(mutation['test'])) or not mutation['test']:
        wrong.append('test')
    if not is_text_list(mutation['reads']):
        wrong.append('reads')
    return wrong


def read_plan(path, tree):
    try:
        with open(path, encoding='utf-8') as source:
            plan = json.load(source)
    except (OSError, ValueError) as error:
        raise Blocked(f'cannot read the plan: {error}')
    if not isinstance(plan, list) or not plan:
        raise Blocked('the plan is not a list of mutations')
    names = set()
    for mutation in plan:
        if not isinstance(mutation, dict):
            raise Blocked(f'{json.dumps(mutation)} is not a mutation')
        missing = [field for field in FIELDS if field not in mutation]
        if missing:
            raise Blocked(f"{mutation.get('name', 'a mutation')}: no {', '.join(missing)}")
        wrong = wrong_fields(mutation)
        if wrong:
            raise Blocked(f"{mutation['name']}: wrong value for {', '.join(wrong)}")
        name = mutation['name']
        if name in names:
            raise Blocked(f'{name}: the name is used twice')
        names.add(name)
        mutation.update(file=os.path.normpath(mutation['file']), reads=[*map(os.path.normpath, mutation['reads'])])
        if mutation['old'] == mutation['new']:
            raise Blocked(f'{name}: old and new are the same')
        if not mutation['reads']:
            raise Blocked(f'{name}: reads names no file')
        for file in mutation['reads']:
            if show(tree, 'HEAD', file) is None:
                raise Blocked(f'{name}: {file} is not committed')
        found = (show(tree, 'HEAD', mutation['file']) or '').count(mutation['old'])
        if found != 1:
            raise Blocked(f"{name}: old occurs {found} times in {mutation['file']}, not once")
    return plan


def show(tree, commit, file):
    proc = subprocess.run(['git', 'show', f'{commit}:{file}'], cwd=tree, capture_output=True)
    return proc.stdout.decode(errors='surrogateescape') if proc.returncode == 0 else None


def block_starts(lines):
    """The first line of each top-level block. In doubt, it makes a block larger, which only repeats a mutation.

    A block starts after a blank line, where no bracket or multiline string is open and no decorator
    waits for its function, when the first line that is not a comment has no indentation.
    """
    after_blank = True
    previous = ''
    depth = 0
    quote = None
    for number, line in enumerate(lines):
        if not line.strip():
            after_blank = depth == 0 and not quote and not previous.startswith('@')
            continue
        previous = line
        if after_blank and not line.lstrip().startswith(COMMENT_STARTS):
            if not line[0].isspace():
                yield number
            after_blank = False
        for token in TOKEN.findall(line):
            if token in MULTILINE_QUOTES and quote in (None, token):
                quote = None if quote else token
            elif not quote and not token.startswith(('"', "'")):
                opened = sum(map(token.count, '([{')) - sum(map(token.count, ')]}'))
                is_comment = len(token) > 1
                depth = depth + max(0, opened) if is_comment else max(0, depth + opened)


def block_around(text, old):
    """The top-level block of `text` that holds `old`, or None when there is no text."""
    if text is None:
        return None
    lines = text.split('\n')
    first = text.count('\n', 0, text.index(old))
    last = first + old.rstrip('\n').count('\n')
    starts = list(block_starts(lines))
    start = max((number for number in starts if number <= first), default=0)
    end = min((number for number in starts if number > last), default=len(lines))
    return '\n'.join(lines[start:end]).rstrip()


def split_blocks(text):
    """The top-level blocks of `text`, with each line of a list of plain constants as its own."""
    lines = text.split('\n')
    starts = [0, *(number for number in block_starts(lines) if number), len(lines)]
    blocks = ['\n'.join(lines[start:end]).strip() for start, end in zip(starts, starts[1:])]
    return [part for block in blocks
            for part in (block.split('\n') if all(map(PLAIN_CONSTANT.match, block.split('\n'))) else [block])]


def goes_on(line):
    """Whether a comma or a semicolon stands outside every bracket and string of `line`, where a second statement may follow."""
    depth = 0
    in_template = False
    for token in SEPARATOR_TOKEN.findall(line.rstrip().removesuffix(';')):
        if token == '`':
            in_template = not in_template
        elif in_template or len(token) > 1:
            continue
        elif token in '([{':
            depth += 1
        elif token in ')]}':
            depth -= 1
        elif depth == 0:
            return True
    return False


def is_one_statement(block):
    """Whether nothing runs beside it: no second statement on its first line, and each later one is empty, indented, a comment or closes brackets."""
    first, *rest = block.split('\n')
    return not goes_on(first) and all(
        not line.strip() or line[0].isspace() or line.startswith(COMMENT_STARTS) or CLOSING_LINE.match(line) for line in rest)


def unquoted(literal):
    return re.sub(r'\\(.)', r'\1', literal[1:-1])


def title_of(block):
    found = TEST_TITLE.match(block)
    return unquoted(found[1]) if found else None


def indentation(line):
    return len(line) - len(line.lstrip())


def is_test_loop(block):
    """Whether every line of its own makes a test, whose names nobody can know without running it."""
    lines = block.split('\n')
    opening = next((number for number, line in enumerate(lines) if line.endswith(' {')), None)
    if opening is None or not TEST_LOOP_START.match(block):
        return False
    body = [line for line in lines[opening + 1:] if line.strip()]
    depth = min(filter(None, map(indentation, body)), default=0)
    own = [line.lstrip() for line in body if indentation(line) <= depth]
    return all(line.startswith(COMMENT_STARTS) or CLOSING_LINE.match(line) or TEST_CALL.match(line) and not goes_on(line) for line in own)


def only_makes_tests(block):
    """Whether it is a test or a loop of them and nothing else. A `describe` is not: what it holds runs as the file loads."""
    return is_one_statement(block) and (bool(TEST_CALL.match(block)) or is_test_loop(block))


def name_defined_by(block):
    """The name of the one function or plain constant that is all there is in `block`: defining it does nothing else."""
    constant = PLAIN_CONSTANT.match(block)
    found = constant or is_one_statement(block) and FUNCTION.match(block)
    return next(filter(None, found.groups())) if found else None


def statements(blocks):
    """The blocks that run when the file loads, in their order: neither tests nor one definition."""
    return [block for block in blocks if block and not only_makes_tests(block) and not name_defined_by(block)]


def titles_marked(mark, lines):
    """What the lines with `mark` name, without the files before it. ava adds the error: there it is the longest line alone that starts it."""
    alone = {line.strip() for line in lines}
    titles = set()
    for line, found in zip(lines, map(mark.match, lines)):
        if found:
            text = DURATION.sub('', line[found.end():]).strip()
            if found.groupdict().get('ava'):
                text = max(filter(text.startswith, alone), key=len, default='')
            titles.add(TITLE_PARTS.split(text)[-1])
    return titles


def failed_titles(output):
    """The titles on a line marked as a failure, without one that a line marked as passed has too."""
    lines = ANSI.sub('', output).splitlines()
    return titles_marked(FAILURE_MARK, lines) - titles_marked(PASS_MARK, lines)


def failed_tests(output, tree, reads):
    """The top-level tests of `reads` that failed, as [file, title], without a title that two tests, at any depth, end with."""
    texts = {file: show(tree, 'HEAD', file) or '' for file in reads}
    titles = [unquoted(found[1]) for text in texts.values() for found in TITLE_AT_ANY_DEPTH.finditer(text)]
    uses = Counter(TITLE_PARTS.split(title)[-1] for title in titles)
    failed = failed_titles(output)
    return [[file, title] for file, text in texts.items() for title in map(title_of, split_blocks(text))
            if title and uses[title] == 1 and title in failed]


def names_reached_by(definitions, changed):
    """The changed names, and every one defined from them, directly or through others."""
    reached = set(changed)
    while True:
        more = {name for name, words in definitions if words & reached} - reached
        if not more:
            return reached
        reached |= more


def names_kept(blocks, others):
    """The names `blocks` define that `others` define too, in the order of `blocks`: one that moved may be read before it is there."""
    kept = set(map(name_defined_by, others)) - {None}
    return [name for name in map(name_defined_by, blocks) if name in kept]


def words_of(block):
    return set(WORD.findall(block))


def unaffected_tests(before, now):
    """The titles of the tests that a change of their file cannot reach; None when it may reach any test, of any file."""
    old, new = split_blocks(before), split_blocks(now)
    if not any(map(title_of, new)) or statements(old) != statements(new) or names_kept(old, new) != names_kept(new, old):
        return None
    changed = set(map(name_defined_by, set(old) ^ set(new))) - {None}
    definitions = [(name_defined_by(block), words_of(block)) for block in new if name_defined_by(block)]
    reached = names_reached_by(definitions, changed)
    if any(words_of(block) & reached for block in statements(new)):
        return None
    return {title_of(block) for block in new if title_of(block) and block in old and not words_of(block) & reached}


def catching_test_is_unaffected(tree, record, changed):
    """Whether one of the tests that caught it is in a file of `changed`, or beside them, and out of reach of every change."""
    commit = record['commit']
    unaffected = {file: unaffected_tests(show(tree, commit, file), show(tree, 'HEAD', file)) if JAVASCRIPT.search(file) else None
                  for file in changed}
    if None in unaffected.values():
        return False
    return any(file not in unaffected or title in unaffected[file] for file, title in record.get('tests', []))


def reads_that_lost_lines(tree, commit, mutation):
    """The files in `reads` that lost a line since `commit`, or None when a file changed its mode."""
    file, reads = mutation['file'], mutation['reads']
    changes = git(tree, 'diff', '--no-ext-diff', '--no-renames', '--numstat', '--summary', commit, 'HEAD', '--', file, *reads)
    lost_lines = []
    for line in changes.splitlines():
        is_mode_change = '\t' not in line
        if is_mode_change:
            return None
        _, lost, changed = line.split('\t')
        if lost != '0' and (changed != file or file in reads):
            lost_lines.append(changed)
    return lost_lines


def why_still_caught(tree, mutation, record):
    """UNCHANGED when nothing a caught mutation depends on changed, OUT_OF_REACH when its catching test is past what did, else None."""
    if not record or record['mutation'] != mutation:
        return None
    commit = record['commit']
    before = block_around(show(tree, commit, mutation['file']), mutation['old'])
    now = block_around(show(tree, 'HEAD', mutation['file']), mutation['old'])
    if before != now:
        return None
    changed = reads_that_lost_lines(tree, commit, mutation)
    if changed == []:
        return UNCHANGED
    return OUT_OF_REACH if changed and catching_test_is_unaffected(tree, record, changed) else None


def read_records(path):
    try:
        with open(path, encoding='utf-8') as source:
            return json.load(source)
    except (OSError, ValueError):
        return {}


def write_records(path, records):
    with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=os.path.dirname(path), delete=False) as target:
        json.dump(records, target)
    os.replace(target.name, path)


def module_folders(tree):
    """The node_modules next to committed files: the only ones a copy has a folder for."""
    folders = {''}
    for file in git(tree, 'ls-files', '-z').split('\0'):
        folder = os.path.dirname(file)
        while folder not in folders:
            folders.add(folder)
            folder = os.path.dirname(folder)
    modules = [os.path.join(tree, folder, 'node_modules') for folder in folders]
    return [folder for folder in modules if os.path.isdir(folder)]


def module_links(tree):
    """Where each installed package links to, by its path in a copy; one that lives in the tree is the copy's own."""
    links = {}
    for folder in module_folders(tree):
        entries = [name for name in os.listdir(folder) if not name.startswith('.')]
        groups = [name for name in entries if name.startswith('@')]
        if os.path.isdir(os.path.join(folder, '.bin')):
            groups.append('.bin')
        grouped = [os.path.join(group, name) for group in groups for name in os.listdir(os.path.join(folder, group))]
        for name in [name for name in entries if name not in groups] + grouped:
            installed = os.path.join(folder, name)
            real = os.path.realpath(installed)
            inside = os.path.relpath(real, tree)
            in_tree = not inside.startswith('..') and 'node_modules' not in inside.split(os.sep)
            links[os.path.relpath(installed, tree)] = inside if in_tree else real
    return links


def link_modules(links, copy):
    for name, target in links.items():
        link = os.path.join(copy, name)
        os.makedirs(os.path.dirname(link), exist_ok=True)
        if not os.path.lexists(link):
            os.symlink(os.path.join(copy, target), link)


def make_copy(tree, head, folder):
    git(None, 'clone', '--quiet', '--shared', '--no-checkout', '-c', 'core.hooksPath=/dev/null', tree, folder)
    git(folder, 'checkout', '--quiet', '--detach', head)
    return folder


def write_mutation(copy, mutation):
    text = show(copy, 'HEAD', mutation['file'])
    with open(os.path.join(copy, mutation['file']), 'w', encoding='utf-8', errors='surrogateescape', newline='') as target:
        target.write(text.replace(mutation['old'], mutation['new']))


def test_key(command):
    return json.dumps(command)


class Sweep:
    def __init__(self, tree, records_path, runner, root):
        self.tree = tree
        self.head = git(tree, 'rev-parse', 'HEAD')
        self.records_path = records_path
        self.records = read_records(records_path)
        self.runner = runner
        self.root = root
        self.copies = []
        self.links = module_links(tree)
        self.seconds = {}
        self.lock = threading.Lock()

    def forget(self):
        self.records = {}
        write_records(self.records_path, self.records)

    def in_copy(self, work):
        with self.lock:
            copy = self.copies.pop() if self.copies else None
        copy = copy or make_copy(self.tree, self.head, tempfile.mkdtemp(dir=self.root))
        link_modules(self.links, copy)
        try:
            return work(copy)
        finally:
            git(copy, 'checkout', '--quiet', '--force', '--detach', self.head)
            git(copy, 'clean', '-ffdxq')
            with self.lock:
                self.copies.append(copy)

    def doubt(self, file):
        """An installed package finds its imports from where it really is, so it loads the tree's file, not the copy's."""
        for folder in self.links.values():
            if PurePath(file).is_relative_to(folder):
                return f' (unmutated if the test loads {folder} through an installed package: mutate by hand)'
        return ''

    def check_unchanged(self, command):
        def work(copy):
            start = time.monotonic()
            code, output = self.runner.test(command, copy)
            if code != 0:
                self.runner.stop()
                tail = '\n'.join(output.strip().splitlines()[-TAIL_LINES:])
                raise Blocked(f'the test fails on the code as it is (exit={code}): {command}. '
                              'If it passes alone, two tests cannot share something it uses: run with --jobs 1', tail)
            self.seconds[test_key(command)] = time.monotonic() - start
        return self.in_copy(work)

    def mutate(self, mutation):
        limit = max(MIN_TEST_SECONDS, SLOWDOWN * self.seconds[test_key(mutation['test'])])

        def work(copy):
            write_mutation(copy, mutation)
            start = time.monotonic()
            code, output = self.runner.test(mutation['test'], copy, limit)
            return code, output, time.monotonic() - start

        code, output, seconds = self.in_copy(work)
        caught = code != 0
        tests = failed_tests(output, self.tree, mutation['reads']) if caught else []
        with self.lock:
            if caught:
                self.records[mutation['name']] = {'mutation': mutation, 'commit': self.head, 'tests': tests}
                print(f"caught {mutation['name']} ({'timed out after ' if code is None else ''}{seconds:.0f}s)", flush=True)
            else:
                self.records.pop(mutation['name'], None)
                print(f"GREEN {mutation['name']}{self.doubt(mutation['file'])}", flush=True)
            write_records(self.records_path, self.records)
        return caught


def attempt(work, item):
    try:
        return work(item)
    except TimeIsUp:
        return None


def unchanged_checks(commands, jobs):
    """The commands in the order of the mutations, so the same ones run side by side; each at most `jobs` times."""
    uses = Counter()
    checks = []
    for command in commands:
        uses[test_key(command)] += 1
        if uses[test_key(command)] <= jobs:
            checks.append(command)
    return checks


def sweep_plan(plan, sweep, full, recheck, jobs):
    if full:
        sweep.forget()
    reasons = {mutation['name']: why_still_caught(sweep.tree, mutation, sweep.records.get(mutation['name'])) for mutation in plan}
    skipped = [mutation for mutation in plan if reasons[mutation['name']] == OUT_OF_REACH and not recheck]
    carried = [mutation for mutation in plan if reasons[mutation['name']] == UNCHANGED or mutation in skipped]
    for mutation in carried:
        print(f"carried {mutation['name']} (caught at {sweep.records[mutation['name']]['commit'][:7]})")
    todo = [mutation for mutation in plan if mutation not in carried]
    checks = unchanged_checks([mutation['test'] for mutation in todo], jobs)
    with ThreadPoolExecutor(jobs) as pool:
        list(pool.map(lambda command: attempt(sweep.check_unchanged, command), checks))
        ready = [mutation for mutation in todo if test_key(mutation['test']) in sweep.seconds]
        results = list(pool.map(lambda mutation: attempt(sweep.mutate, mutation), ready))
    left = len(todo) - len(ready) + results.count(None)
    if left and left == len(todo):
        raise Blocked('no mutation finished before the run ended: name a narrower test, or pass more --seconds')
    green = results.count(False)
    print(f'MUTATIONS caught={results.count(True)} carried={len(carried)} green={green} left={left}')
    if skipped:
        print(f'RECHECK={len(skipped)}')
    return 1 if green else 3 if left else 0


def parse_args(argv):
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('plan')
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--full', action='store_true')
    scope.add_argument('--recheck', action='store_true')
    parser.add_argument('--jobs', type=int, default=max(1, min(MAX_JOBS, (os.cpu_count() or 1) // CORES_PER_JOB)))
    parser.add_argument('--seconds', type=float, default=DEFAULT_SECONDS)
    options = parser.parse_args(argv)
    if options.jobs < 1 or options.seconds <= 0:
        parser.error('--jobs and --seconds take a positive number')
    return options


@contextlib.contextmanager
def only_run(logs):
    """Two runs in one tree would each write the record without the other's results."""
    os.makedirs(logs, exist_ok=True)
    with open(os.path.join(logs, 'mutations.lock'), 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked('another mutate.py is running in this tree: wait for it to end')
        yield


@contextlib.contextmanager
def temp_root():
    root = tempfile.mkdtemp(prefix='loop-review-mutate-')
    try:
        yield os.path.realpath(root)
    finally:
        shutil.rmtree(root, ignore_errors=True)


def main(argv):
    options = parse_args(argv)
    try:
        tree = os.path.realpath(git(None, 'rev-parse', '--show-toplevel'))
        logs = git(tree, 'rev-parse', '--path-format=absolute', '--git-path', 'loop-review')
        runner = Runner(options.seconds, test_env(logs))
        for name in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(name, lambda *_: threading.Thread(target=runner.stop).start())
        if git(tree, 'status', '--porcelain', '--untracked-files=no'):
            raise Blocked('the tree has uncommitted changes: commit them first')
        with only_run(logs), temp_root() as root:
            plan = read_plan(options.plan, tree)
            sweep = Sweep(tree, os.path.join(logs, 'mutations.json'), runner, root)
            return sweep_plan(plan, sweep, options.full, options.recheck, options.jobs)
    except Blocked as blocked:
        print(f'STATUS=blocked\nREASON={blocked}')
        if blocked.detail:
            print(f'--- detail\n{blocked.detail}')
        return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
