#!/usr/bin/env python3
"""Break the code on purpose, one mutation at a time, and see whether a test notices.

    mutate.py <plan.json> [--full] [--jobs <n>] [--seconds <n>]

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
`reads`, which may gain lines but not lose or change one. `--full` forgets what was
caught and runs them all; when it ends with 3, go on without `--full`.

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

from setup import NODE_BIN_FILE, Blocked, git

TEXT_FIELDS = ('name', 'file', 'old', 'new')
FIELDS = (*TEXT_FIELDS, 'test', 'reads')
MAX_JOBS = 4
CORES_PER_JOB = 3
DEFAULT_SECONDS = 540
MIN_TEST_SECONDS = float(os.environ.get('LOOP_REVIEW_MIN_TEST_SECONDS') or 60)
SLOWDOWN = 5
TAIL_LINES = 30
COMMENT_STARTS = ('#', '//', '/*', '*')
COMMENTS = (r'(?:^|\s)#.*', r'(?:^|\s)//.*', r'/\*.*?\*/')
MULTILINE_QUOTES = ('`', '"""', "'''")
DOUBLE_QUOTED = r'"(?:\\.|[^"\\])*"'
SINGLE_QUOTED = r"'(?:\\.|[^'\\])*'"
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


def tests_only_gained_lines(tree, commit, mutation):
    """Whether the files in `reads` lost no line since `commit`, and no file changed its mode."""
    file, reads = mutation['file'], mutation['reads']
    changes = git(tree, 'diff', '--no-ext-diff', '--no-renames', '--numstat', '--summary', commit, 'HEAD', '--', file, *reads)
    for line in changes.splitlines():
        is_mode_change = '\t' not in line
        if is_mode_change:
            return False
        _, lost, changed = line.split('\t')
        if lost != '0' and (changed != file or file in reads):
            return False
    return True


def still_caught(tree, mutation, record):
    if not record or record['mutation'] != mutation:
        return False
    commit = record['commit']
    before = block_around(show(tree, commit, mutation['file']), mutation['old'])
    now = block_around(show(tree, 'HEAD', mutation['file']), mutation['old'])
    return before == now and tests_only_gained_lines(tree, commit, mutation)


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


def dependencies(package):
    try:
        with open(os.path.join(package, 'package.json'), encoding='utf-8') as source:
            manifest = json.load(source)
        return [*manifest.get('dependencies', {}), *manifest.get('peerDependencies', {})]
    except (OSError, ValueError, AttributeError, TypeError):
        return []


def unmutated_imports(links):
    """The folder of each package of the tree that an installed package imports, with that package's name.

    An installed package finds its imports from where it really is, so it gets the tree's own file.
    """
    names = {link: link.split('node_modules' + os.sep)[-1] for link in links}
    own = {names[link]: target for link, target in links.items() if not os.path.isabs(target)}
    installed = [(names[link], target) for link, target in links.items() if os.path.isabs(target)]
    return {own[name]: importer for importer, target in installed for name in dependencies(target) if name in own}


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
        self.unmutated = unmutated_imports(self.links)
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
        for folder, importer in self.unmutated.items():
            if file.startswith(folder + os.sep):
                return f' (the installed {importer} imports {folder} unmutated: mutate by hand)'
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
            code, _ = self.runner.test(mutation['test'], copy, limit)
            return code, time.monotonic() - start

        code, seconds = self.in_copy(work)
        with self.lock:
            if code == 0:
                print(f"GREEN {mutation['name']}{self.doubt(mutation['file'])}", flush=True)
            else:
                self.records[mutation['name']] = {'mutation': mutation, 'commit': self.head}
                print(f"caught {mutation['name']} ({'timed out after ' if code is None else ''}{seconds:.0f}s)", flush=True)
                write_records(self.records_path, self.records)
        return code != 0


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


def sweep_plan(plan, sweep, full, jobs):
    if full:
        sweep.forget()
    carried = [mutation for mutation in plan if still_caught(sweep.tree, mutation, sweep.records.get(mutation['name']))]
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
    return 1 if green else 3 if left else 0


def parse_args(argv):
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('plan')
    parser.add_argument('--full', action='store_true')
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
            return sweep_plan(plan, sweep, options.full, options.jobs)
    except Blocked as blocked:
        print(f'STATUS=blocked\nREASON={blocked}')
        if blocked.detail:
            print(f'--- detail\n{blocked.detail}')
        return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
