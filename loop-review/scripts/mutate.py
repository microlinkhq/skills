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
node_modules; no other ignored file. Every test command first runs on the code as
it is: one that fails there proves nothing, so the run stops.

A mutation a test caught is not run again while nothing it depends on changed:
the mutation itself, the top-level block of code around it, and the files in
`reads`, which may gain lines but not lose or change one. `--full` runs them all.

It prints one line per mutation and a MUTATIONS line, and exits 0 when every one
is caught, 1 when one is green, 2 when it could not run, and 3 when `--seconds`
(default 540) ended first: run it again to go on with the ones left.
"""

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from setup import Blocked, git, run

FIELDS = ('name', 'file', 'old', 'new', 'test', 'reads')
MAX_JOBS = 4
CORES_PER_JOB = 3
DEFAULT_SECONDS = 540
MIN_TEST_SECONDS = float(os.environ.get('LOOP_REVIEW_MIN_TEST_SECONDS') or 60)
SLOWDOWN = 5
TAIL_LINES = 30
CLOSERS = (')', ']', '}')


class TimeIsUp(Exception):
    pass


class Runner:
    def __init__(self, seconds):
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
        left = self.deadline - time.monotonic()
        with self.lock:
            if self.stopped or left <= 0:
                raise TimeIsUp()
            output = tempfile.TemporaryFile()
            proc = subprocess.Popen(
                command if isinstance(command, list) else ['bash', '-c', command],
                cwd=tree, env=test_env(), stdin=subprocess.DEVNULL,
                stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            self.running.add(proc)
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
        with output:
            output.seek(0)
            return proc.returncode, output.read().decode(errors='replace')


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def test_env():
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    return {**env, 'PYTHONDONTWRITEBYTECODE': '1'}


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
        missing = [field for field in FIELDS if field not in mutation]
        if missing:
            raise Blocked(f"{mutation.get('name', 'a mutation')}: no {', '.join(missing)}")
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


def starts_block(line):
    return bool(line.strip()) and not line[0].isspace() and not line.startswith(CLOSERS)


def block_around(text, old):
    """The top-level block of `text` that holds `old`, or None when it is not there once."""
    if text is None or text.count(old) != 1:
        return None
    at = text.index(old)
    lines = text.split('\n')
    first = text.count('\n', 0, at)
    last = first + old.rstrip('\n').count('\n')
    while first > 0 and not starts_block(lines[first]):
        first -= 1
    last += 1
    while last < len(lines) and not starts_block(lines[last]):
        last += 1
    return '\n'.join(lines[first:last]).rstrip()


def only_gained_lines(tree, commit, files):
    proc = subprocess.run(['git', '-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-renames', '--numstat', commit, 'HEAD', '--', *files],
                          cwd=tree, capture_output=True, text=True)
    return proc.returncode == 0 and all(line.split('\t')[1] == '0' for line in proc.stdout.splitlines())


def still_caught(tree, mutation, record):
    if not record or record['mutation'] != mutation:
        return False
    commit = record['commit']
    before = block_around(show(tree, commit, mutation['file']), mutation['old'])
    now = block_around(show(tree, 'HEAD', mutation['file']), mutation['old'])
    return before is not None and before == now and only_gained_lines(tree, commit, mutation['reads'])


def read_records(path):
    try:
        with open(path, encoding='utf-8') as source:
            return json.load(source)
    except (OSError, ValueError):
        return {}


def write_records(path, records):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=os.path.dirname(path), delete=False) as target:
        json.dump(records, target)
    os.replace(target.name, path)


def module_folders(tree):
    for folder, names, _ in os.walk(tree):
        if 'node_modules' in names:
            yield os.path.join(folder, 'node_modules')
        names[:] = [name for name in names if name not in ('node_modules', '.git')]


def link_modules(tree, copy):
    """Link each installed package; one that lives in the tree points at the copy's own."""
    for source in module_folders(tree):
        target = os.path.join(copy, os.path.relpath(source, tree))
        if not os.path.isdir(os.path.dirname(target)):
            continue
        entries = [name for name in os.listdir(source) if name != '.cache']
        scoped = [os.path.join(name, inner) for name in entries if name.startswith('@') for inner in os.listdir(os.path.join(source, name))]
        for name in [name for name in entries if not name.startswith('@')] + scoped:
            real = os.path.realpath(os.path.join(source, name))
            inside = os.path.relpath(real, tree)
            if not inside.startswith('..') and 'node_modules' not in inside.split(os.sep):
                real = os.path.join(copy, inside)
            link = os.path.join(target, name)
            os.makedirs(os.path.dirname(link), exist_ok=True)
            if not os.path.lexists(link):
                os.symlink(real, link)


def make_copy(tree, head, folder):
    run(['git', '-c', 'core.hooksPath=/dev/null', 'clone', '--quiet', '--shared', '--no-checkout', tree, folder])
    git(folder, '-c', 'core.hooksPath=/dev/null', 'checkout', '--quiet', '--detach', head)
    link_modules(tree, folder)
    return folder


def write_mutation(copy, mutation):
    path = os.path.join(copy, mutation['file'])
    with open(path, encoding='utf-8', errors='surrogateescape', newline='') as source:
        text = source.read()
    with open(path, 'w', encoding='utf-8', errors='surrogateescape', newline='') as target:
        target.write(text.replace(mutation['old'], mutation['new']))


def test_key(mutation):
    return json.dumps(mutation['test'])


class Sweep:
    def __init__(self, tree, records_path, runner, root):
        self.tree = tree
        self.head = git(tree, 'rev-parse', 'HEAD')
        self.records_path = records_path
        self.records = read_records(records_path)
        self.runner = runner
        self.root = root
        self.copies = []
        self.seconds = {}
        self.lock = threading.Lock()

    def in_copy(self, work):
        with self.lock:
            copy = self.copies.pop() if self.copies else None
        copy = copy or make_copy(self.tree, self.head, tempfile.mkdtemp(dir=self.root))
        try:
            return work(copy)
        finally:
            git(copy, 'checkout', '--quiet', '--force', 'HEAD', '--', '.')
            with self.lock:
                self.copies.append(copy)

    def check_unchanged(self, command):
        def work(copy):
            start = time.monotonic()
            code, output = self.runner.test(command, copy)
            if code != 0:
                tail = '\n'.join(output.strip().splitlines()[-TAIL_LINES:])
                raise Blocked(f'the test fails on the code as it is (exit={code}): {command}', tail)
            self.seconds[json.dumps(command)] = time.monotonic() - start
        return self.in_copy(work)

    def mutate(self, mutation):
        limit = max(MIN_TEST_SECONDS, SLOWDOWN * self.seconds[test_key(mutation)])

        def work(copy):
            write_mutation(copy, mutation)
            start = time.monotonic()
            code, _ = self.runner.test(mutation['test'], copy, limit)
            return code, time.monotonic() - start

        code, seconds = self.in_copy(work)
        with self.lock:
            if code == 0:
                self.records.pop(mutation['name'], None)
                print(f"GREEN {mutation['name']}", flush=True)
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


def sweep_plan(plan, sweep, full, jobs):
    carried = [] if full else [mutation for mutation in plan if still_caught(sweep.tree, mutation, sweep.records.get(mutation['name']))]
    for mutation in carried:
        print(f"carried {mutation['name']} (caught at {sweep.records[mutation['name']]['commit'][:7]})")
    todo = [mutation for mutation in plan if mutation not in carried]
    commands = list({test_key(mutation): mutation['test'] for mutation in todo}.values())
    with ThreadPoolExecutor(jobs) as pool:
        list(pool.map(lambda command: attempt(sweep.check_unchanged, command), commands))
        ready = [mutation for mutation in todo if test_key(mutation) in sweep.seconds]
        results = list(pool.map(lambda mutation: attempt(sweep.mutate, mutation), ready))
    left = len(todo) - len(ready) + results.count(None)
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


def main(argv):
    options = parse_args(argv)
    runner = Runner(options.seconds)
    for name in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(name, lambda *_: threading.Thread(target=runner.stop).start())
    root = tempfile.mkdtemp(prefix='loop-review-mutate-')
    try:
        tree = os.path.realpath(git(None, 'rev-parse', '--show-toplevel'))
        if git(tree, 'status', '--porcelain', '--untracked-files=no'):
            raise Blocked('the tree has uncommitted changes: commit them first')
        records = git(tree, 'rev-parse', '--path-format=absolute', '--git-path', 'loop-review/mutations.json')
        plan = read_plan(options.plan, tree)
        return sweep_plan(plan, Sweep(tree, records, runner, os.path.realpath(root)), options.full, options.jobs)
    except Blocked as blocked:
        print(f'STATUS=blocked\nREASON={blocked}')
        if blocked.detail:
            print(f'--- detail\n{blocked.detail}')
        return 2
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
