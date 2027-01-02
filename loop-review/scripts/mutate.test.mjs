import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './temp-dir.cjs'

const MUTATE = join(dirname(fileURLToPath(import.meta.url)), 'mutate.py')
const HUNG_AFTER_MS = 60000

const SOURCE = `exports.isAdult = age => {
  return age >= 18
}

exports.isChild = age => {
  return age < 12
}
`

const TESTS = `const assert = require('node:assert')
const { isAdult } = require('./age.js')
assert.equal(isAdult(18), true)
assert.equal(isAdult(17), false)
`

const LOGGED = 'echo run >> "$RUNS"; node age.test.js'

const ADULT = { name: 'adult', file: 'age.js', old: 'age >= 18', new: 'age > 18', test: LOGGED, reads: ['age.test.js'] }
const CHILD = { name: 'child', file: 'age.js', old: 'age < 12', new: 'age <= 12', test: LOGGED, reads: ['age.test.js'] }

const repository = (files = { 'age.js': SOURCE, 'age.test.js': TESTS }) => {
  const root = realpathSync(tempDir('mutate-'))
  const tree = join(root, 'tree')
  const temp = join(root, 'temp')
  const runs = join(root, 'runs')
  for (const dir of [tree, temp]) mkdirSync(dir)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    PYTHONDONTWRITEBYTECODE: '',
    LOOP_REVIEW_MIN_TEST_SECONDS: '2',
    RUNS: runs,
    ROOT: root,
    TMPDIR: temp
  }
  const git = (...args) => execFileSync('git', args, { cwd: tree, env, encoding: 'utf8' })
  const write = contents => {
    for (const [file, content] of Object.entries(contents)) {
      mkdirSync(dirname(join(tree, file)), { recursive: true })
      writeFileSync(join(tree, file), content)
    }
  }
  const commit = contents => {
    write(contents)
    git('add', '--', ...Object.keys(contents))
    git('commit', '-qm', 'change')
  }
  const mutate = (plan, ...args) => {
    const planFile = join(root, 'plan.json')
    writeFileSync(planFile, typeof plan === 'string' ? plan : JSON.stringify(plan))
    writeFileSync(runs, '')
    const { status, stdout, stderr } = spawnSync('python3', [MUTATE, planFile, ...args], { cwd: tree, env, encoding: 'utf8', timeout: HUNG_AFTER_MS })
    return { status, stdout, stderr, runs: readFileSync(runs, 'utf8').split('\n').filter(Boolean).length }
  }
  git('init', '-q')
  commit(files)
  return { root, tree, temp, env, git, write, commit, mutate }
}

test('says which mutations a test caught and which stayed green, and leaves the tree alone', () => {
  const { tree, temp, git, mutate } = repository()
  const { status, stdout } = mutate([ADULT, CHILD])
  assert.equal(status, 1, stdout)
  assert.match(stdout, /^caught adult \(\d+s\)$/m)
  assert.match(stdout, /^GREEN child$/m)
  assert.match(stdout, /^MUTATIONS caught=1 carried=0 green=1 left=0$/m)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(readFileSync(join(tree, 'age.js'), 'utf8'), SOURCE)
  assert.deepEqual(readdirSync(temp), [])
})

test('a caught mutation is not run again while nothing changed, a green one always is', () => {
  const { mutate } = repository()
  mutate([ADULT, CHILD])
  const { status, stdout, runs } = mutate([ADULT, CHILD])
  assert.equal(status, 1)
  assert.match(stdout, /^carried adult \(caught at [0-9a-f]{7}\)$/m)
  assert.match(stdout, /^GREEN child$/m)
  assert.equal(runs, 2)
  const alone = mutate([ADULT])
  assert.equal(alone.status, 0)
  assert.equal(alone.runs, 0)
})

const AGAIN = {
  'its function changed': { 'age.js': SOURCE.replace('  return age >= 18', '  const limit = 18\n  return age >= 18') },
  'a line of its test changed': { 'age.test.js': TESTS.replace('isAdult(17)', 'isAdult(16)') },
  'a line of its test went away': { 'age.test.js': TESTS.replace('assert.equal(isAdult(17), false)\n', '') }
}
for (const [why, files] of Object.entries(AGAIN)) {
  test(`a caught mutation runs again when ${why}`, () => {
    const { commit, mutate } = repository()
    mutate([ADULT])
    commit(files)
    const { status, stdout, runs } = mutate([ADULT])
    assert.equal(status, 0)
    assert.match(stdout, /^caught adult/m)
    assert.equal(runs, 2)
  })
}

test('a caught mutation runs again when its test has a name that git reads as a pattern', () => {
  const name = 'age[1].test.js'
  const { commit, mutate } = repository({ 'age.js': SOURCE, [name]: TESTS })
  const plan = [{ ...ADULT, test: ['node', name], reads: [name] }]
  mutate(plan)
  commit({ [name]: TESTS.replace('isAdult(17)', 'isAdult(16)') })
  assert.match(mutate(plan).stdout, /^caught adult/m)
})

test('a caught mutation carries over when a comment with brackets comes before its block', () => {
  const source = `// (one) two\n\nexports.first = 0\n\n${SOURCE}`
  const { commit, mutate } = repository({ 'age.js': source, 'age.test.js': TESTS })
  mutate([ADULT])
  commit({ 'age.js': source.replace('first = 0', 'first = 1') })
  assert.match(mutate([ADULT]).stdout, /^carried adult/m)
})

for (const file of ['age.js', 'age.test.js']) {
  test(`a caught mutation runs again when the mode of ${file} changed`, () => {
    const { tree, git, mutate } = repository()
    mutate([ADULT])
    chmodSync(join(tree, file), 0o755)
    git('commit', '-qam', 'mode')
    assert.match(mutate([ADULT]).stdout, /^caught adult/m)
  })
}

test('a caught mutation runs again when another line of its own file changed and that file holds the test', () => {
  const source = `${SOURCE}\nif (require.main === module) require('node:assert').equal(exports.isAdult(18), true)\n`
  const { commit, mutate } = repository({ 'age.js': source })
  const plan = [{ ...ADULT, test: 'node age.js', reads: ['age.js'] }]
  assert.equal(mutate(plan).status, 0)
  commit({ 'age.js': source.replace('isAdult(18), true', 'isAdult(19), true') })
  assert.match(mutate(plan).stdout, /^GREEN adult$/m)
})

const DOCUMENTED = `exports.first = 0\n  \n/**\n * Whether a person is of age.\n */\n${SOURCE}`
const CARRIED = {
  'another function of its file changed': { 'age.js': SOURCE.replace('age < 12', 'age < 13') },
  'a function was added above it': { 'age.js': `exports.zero = () => {\n  return 0\n}\n\n${SOURCE}` },
  'another function above its comment changed': { 'age.js': DOCUMENTED.replace('first', 'other') },
  'its test file gained a test': { 'age.test.js': `${TESTS}assert.equal(isAdult(40), true)\n` },
  'another file changed': { 'readme.md': 'hello\n' }
}
for (const [why, files] of Object.entries(CARRIED)) {
  test(`a caught mutation carries over when ${why}`, () => {
    const { commit, mutate } = repository({ 'age.js': why.includes('comment') ? DOCUMENTED : SOURCE, 'age.test.js': TESTS })
    mutate([ADULT])
    commit(files)
    const { status, stdout, runs } = mutate([ADULT])
    assert.equal(status, 0)
    assert.match(stdout, /^carried adult/m)
    assert.equal(runs, 0)
  })
}

test('a caught mutation runs again when what follows its closing bracket is the same but what precedes it changed', () => {
  const source = 'exports.isAdult = (\n  age = 0\n) => {\n  return age >= 18\n}\n'
  const { commit, mutate } = repository({ 'age.js': source, 'age.test.js': TESTS })
  mutate([ADULT])
  commit({ 'age.js': source.replace('age = 0', 'age = 1') })
  assert.match(mutate([ADULT]).stdout, /^caught adult/m)
})

const INSIDE = {
  'a statement without indentation': ['age.js', 'exports.isAdult = age => {\n  first()\n\nconst limit = 0\n  return age >= 18\n}\n', 'first', 'other'],
  'a template': ['age.js', 'exports.isAdult = age => `\nfirst\n\nsecond ${age >= 18}\n`\n', 'first', 'other'],
  'a template that holds another quote': ['age.js', 'exports.isAdult = age => `\nfirst """\n\nsecond ${age >= 18}\n`\n', 'first', 'other'],
  'a Python string': ['age.py', 'TEXT = """\nfirst\n\nsecond age >= 18\n"""\n', 'first', 'other'],
  'a Python string of single quotes': ['age.py', "TEXT = '''\nfirst\n\nsecond age >= 18\n'''\n", 'first', 'other'],
  'a call': ['age.js', 'exports.isAdult = Boolean(\nfirst,\n\nage >= 18\n)\n', 'first', 'other'],
  'an array': ['age.js', 'exports.isAdult = [\nfirst,\n\nage >= 18\n]\n', 'first', 'other'],
  'a function with a # comment': ['age.py', 'def is_adult(age):\n    first = 0\n\n# note\n    return age >= 18\n', 'first', 'other'],
  'a function with a blank line after its decorator': ['age.py', '@first\n\ndef is_adult(age):\n    return age >= 18\n', 'first', 'other'],
  'an expression with a floor division': ['age.py', 'is_adult = (1 // (first +\n2)\n\n+ age >= 18\n)\n', 'first', 'other'],
  'a function with a // comment': ['age.ts', 'const isAdult = age =>\n  first ||\n\n// note\n  age >= 18\n', 'first', 'other'],
  'a function with a /* comment': ['age.ts', 'const isAdult = age =>\n  first ||\n\n/* note */\n  age >= 18\n', 'first', 'other'],
  'a function with a comment of many lines': ['age.ts', 'const isAdult = age =>\n  first ||\n\n/* note\n* more\n*/\n  age >= 18\n', 'first', 'other'],
  'a function with a blank line': ['age.py', 'def is_adult(age):\n    first = 0\n\n    return age >= 18\n', 'first', 'other'],
  'a function with a comment between its decorators': ['age.py', '@first\n# note\n@second\ndef is_adult(age):\n    return age >= 18\n', 'first', 'other'],
  'a function with its brace on the next line': ['age.ts', 'function isAdult (first)\n{\n  return age >= 18\n}\n', 'first', 'other'],
  'a function with a bracket in a regular expression': ['age.js', 'exports.isAdult = age => {\n  first(/}/)\nconst limit = 0\n  return age >= 18\n}\n', 'first', 'other'],
  'a function with a bracket in a # comment': ['age.py', 'is_adult = check( # )\n    first,\n\nage >= 18\n)\n', 'first', 'other'],
  'a function with a bracket in a // comment': ['age.js', 'exports.isAdult = age => { // }\n  first()\n\nconst limit = 0\n  return age >= 18\n}\n', 'first', 'other'],
  'a function with a bracket in a /* comment': ['age.js', 'exports.isAdult = age => { /* } */\n  first()\n\nconst limit = 0\n  return age >= 18\n}\n', 'first', 'other']
}
for (const [what, [file, source, from, to]] of Object.entries(INSIDE)) {
  test(`a caught mutation runs again when an earlier line changed inside ${what}`, () => {
    const { commit, mutate } = repository({ [file]: source, 'age.test.js': TESTS })
    const plan = [{ ...ADULT, file, test: `! grep -q 'age > 18' ${file}` }]
    assert.equal(mutate(plan).status, 0)
    commit({ [file]: source.replace(from, to) })
    assert.match(mutate(plan).stdout, /^caught adult/m)
  })
}

test('a caught mutation carries over when another function of a file with every bracket changed', () => {
  const source = `exports.other = () => [{ a: (0) }]\n\n${SOURCE}`
  const { commit, mutate } = repository({ 'age.js': source, 'age.test.js': TESTS })
  mutate([ADULT])
  commit({ 'age.js': source.replace('(0)', '(1)') })
  assert.match(mutate([ADULT]).stdout, /^carried adult/m)
})

for (const string of [`'({['`, `"({["`, `'"""'`, `"'''"`, `'\`'`, `"\\"({["`, `'\\'({['`]) {
  test(`a caught mutation carries over when the string ${string} comes before its block`, () => {
    const before = `exports.open = ${string}\n\n`
    const { commit, mutate } = repository({ 'age.js': `${before}exports.first = 0\n\n${SOURCE}`, 'age.test.js': TESTS })
    const plan = [{ ...ADULT, test: '! grep -q "age > 18" age.js' }]
    mutate(plan)
    commit({ 'age.js': `${before}exports.first = 1\n\n${SOURCE}` })
    assert.match(mutate(plan).stdout, /^carried adult/m)
  })
}

test('a caught mutation carries over when a closed template with a bracket comes before its block', () => {
  const before = 'exports.text = `\n(\n`\n\n'
  const { commit, mutate } = repository({ 'age.js': `${before}exports.first = 0\n\n${SOURCE}`, 'age.test.js': TESTS })
  mutate([ADULT])
  commit({ 'age.js': `${before}exports.first = 1\n\n${SOURCE}` })
  assert.match(mutate([ADULT]).stdout, /^carried adult/m)
})

test('a caught mutation carries over when a stray closing bracket comes before its block', () => {
  const stray = 'exports.close = /[)]/\n\n'
  const { commit, mutate } = repository({ 'age.js': `${stray}exports.first = 0\n\n${SOURCE}`, 'age.test.js': TESTS })
  mutate([ADULT])
  commit({ 'age.js': `${stray}exports.first = 1\n\n${SOURCE}` })
  assert.match(mutate([ADULT]).stdout, /^carried adult/m)
})

const recordOf = tree => join(tree, '.git/loop-review/mutations.json')

test('a caught mutation runs again when its commit is gone', () => {
  const { tree, mutate } = repository()
  mutate([ADULT])
  const records = JSON.parse(readFileSync(recordOf(tree), 'utf8'))
  records.adult.commit = 'deadbeef'.repeat(5)
  writeFileSync(recordOf(tree), JSON.stringify(records))
  const { status, stdout } = mutate([ADULT])
  assert.equal(status, 0)
  assert.match(stdout, /^caught adult/m)
})

test('a record that is not JSON is started again', () => {
  const { tree, mutate } = repository()
  mutate([ADULT])
  writeFileSync(recordOf(tree), '{')
  assert.match(mutate([ADULT]).stdout, /^caught adult/m)
  assert.match(mutate([ADULT]).stdout, /^carried adult/m)
})

test('the same name with another change, or another test, is another mutation', () => {
  const { mutate } = repository()
  mutate([ADULT])
  assert.equal(mutate([{ ...ADULT, new: 'age > 20' }]).runs, 2)
  assert.equal(mutate([{ ...ADULT, new: 'age > 20', test: `${LOGGED} ` }]).runs, 2)
})

test('--full runs the caught ones too', () => {
  const { mutate } = repository()
  mutate([ADULT])
  const { stdout, runs } = mutate([ADULT], '--full')
  assert.match(stdout, /^MUTATIONS caught=1 carried=0/m)
  assert.equal(runs, 2)
})

test('a --full run that ends early goes on without --full, and carries only what it caught itself', () => {
  const { env, mutate } = repository()
  env.LOOP_REVIEW_MIN_TEST_SECONDS = '60'
  const quick = { ...CHILD, name: 'quick', new: 'age < 0', test: 'grep -q "age < 12" age.js' }
  const plan = [quick, { ...ADULT, test: 'if grep -q "age > 18" age.js && [ -n "$SLOW" ]; then sleep 50; fi; node age.test.js' }]
  assert.equal(mutate(plan).status, 0)
  env.SLOW = '1'
  assert.match(mutate(plan, '--full', '--seconds', '6', '--jobs', '1').stdout, /caught=1 carried=0 green=0 left=1/)
  env.SLOW = ''
  assert.match(mutate(plan).stdout, /caught=1 carried=1 green=0 left=0/)
})

test('the hooks of the user do not run in a copy', () => {
  const { root, env, mutate } = repository()
  const hook = join(root, 'hooks', 'post-checkout')
  mkdirSync(dirname(hook))
  writeFileSync(hook, '#!/bin/sh\ntouch "$ROOT/hooked"\n')
  chmodSync(hook, 0o755)
  env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig')
  writeFileSync(env.GIT_CONFIG_GLOBAL, `[core]\n\thooksPath = ${dirname(hook)}\n`)
  assert.equal(mutate([ADULT]).status, 0)
  assert.ok(!existsSync(join(root, 'hooked')))
})

test('a mutation that went from caught to green is not carried afterwards', () => {
  const { commit, mutate } = repository()
  mutate([ADULT])
  commit({ 'age.test.js': "require('./age.js')\n" })
  assert.match(mutate([ADULT]).stdout, /^GREEN adult$/m)
  assert.match(mutate([ADULT]).stdout, /^GREEN adult$/m)
})

test('a mutation a full run found green is not carried from an older result', () => {
  const { root, mutate } = repository()
  const plan = [{ ...ADULT, test: '[ -e "$ROOT/blind" ] || node age.test.js' }]
  assert.equal(mutate(plan).status, 0)
  writeFileSync(join(root, 'blind'), '')
  assert.match(mutate(plan, '--full').stdout, /^GREEN adult$/m)
  assert.match(mutate(plan).stdout, /^GREEN adult$/m)
})

test('a test that fails on the code as it is stops the run with its output', () => {
  const { mutate } = repository()
  const { status, stdout } = mutate([{ ...ADULT, test: 'echo no database; exit 7' }])
  assert.equal(status, 2)
  assert.match(stdout, /^STATUS=blocked\nREASON=the test fails on the code as it is \(exit=7\)/m)
  assert.match(stdout, /^no database$/m)
  assert.doesNotMatch(stdout, /caught/)
})

const REFUSED = {
  'text that is not in the file': [[{ ...ADULT, old: 'age >= 21' }], /adult: old occurs 0 times in age\.js/],
  'text that is there twice': [[{ ...ADULT, old: 'return age' }], /adult: old occurs 2 times in age\.js/],
  'a file that is not committed': [[{ ...ADULT, file: 'none.js' }], /adult: old occurs 0 times in none\.js/],
  'a mutation that changes nothing': [[{ ...ADULT, new: ADULT.old }], /adult: old and new are the same/],
  'a name used twice': [[ADULT, ADULT], /adult: the name is used twice/],
  'a missing field': [[{ ...ADULT, reads: undefined }], /adult: no reads/],
  'no test file': [[{ ...ADULT, reads: [] }], /adult: reads names no file/],
  'a test file that is not committed': [[{ ...ADULT, reads: ['none.js'] }], /adult: none\.js is not committed/],
  'an item that is not an object': [[1], /1 is not a mutation/],
  'a name that is not text': [[{ ...ADULT, name: 1 }], /1: wrong value for name/],
  'a file that is not text': [[{ ...ADULT, file: 1 }], /adult: wrong value for file/],
  'an old that is not text': [[{ ...ADULT, old: 1 }], /adult: wrong value for old/],
  'a new that is not text': [[{ ...ADULT, new: 1 }], /adult: wrong value for new/],
  'a test that is not a command': [[{ ...ADULT, test: 1 }], /adult: wrong value for test/],
  'a test with an argument that is not text': [[{ ...ADULT, test: ['node', 1] }], /adult: wrong value for test/],
  'an empty test': [[{ ...ADULT, test: '' }], /adult: wrong value for test/],
  'a reads that is not a list': [[{ ...ADULT, reads: 'age.test.js' }], /adult: wrong value for reads/],
  'one mutation outside a list': [JSON.stringify(ADULT), /the plan is not a list of mutations/],
  'an empty plan': [[], /the plan is not a list of mutations/],
  'a plan that is not JSON': ['{', /cannot read the plan/]
}
for (const [what, [plan, reason]] of Object.entries(REFUSED)) {
  test(`a plan with ${what} is refused before any test runs`, () => {
    const { mutate } = repository()
    const { status, stdout, runs } = mutate(plan)
    assert.equal(status, 2)
    assert.match(stdout, reason)
    assert.equal(runs, 0)
  })
}

test('a plan that is not there is refused', () => {
  const { tree, env } = repository()
  const run = spawnSync('python3', [MUTATE, 'none.json'], { cwd: tree, env, encoding: 'utf8' })
  assert.equal(run.status, 2)
  assert.match(run.stdout, /cannot read the plan/)
})

test('--jobs and --seconds take a positive number', () => {
  const { mutate } = repository()
  for (const option of ['--jobs', '--seconds']) {
    const { status, stderr } = mutate([ADULT], option, '0')
    assert.equal(status, 2)
    assert.match(stderr, /take a positive number/)
  }
})

test('uncommitted changes are refused, untracked files are not', () => {
  const { write, mutate } = repository()
  write({ 'notes.txt': 'mine' })
  assert.equal(mutate([ADULT]).status, 0)
  write({ 'age.js': `${SOURCE}\n` })
  const { status, stdout } = mutate([ADULT])
  assert.equal(status, 2)
  assert.match(stdout, /uncommitted changes/)
})

const MEET = 'mkdir -p "$ROOT/here"; touch "$ROOT/here/$$"; for i in $(seq 30); do [ "$(ls "$ROOT/here" | wc -l)" -ge 2 ] && touch "$ROOT/met"; sleep 0.05; done; rm "$ROOT/here/$$"; node age.test.js'
for (const [jobs, met] of [[2, true], [1, false]]) {
  test(`--jobs ${jobs} ${met ? 'runs mutations at the same time' : 'runs one at a time'}`, () => {
    const { root, mutate } = repository()
    const { stdout } = mutate([{ ...ADULT, test: MEET }, { ...CHILD, test: MEET }], '--jobs', String(jobs))
    assert.match(stdout, /caught=1 carried=0 green=1 left=0/)
    assert.equal(existsSync(join(root, 'met')), met)
  })
}

const EXCLUSIVE = 'mkdir "$ROOT/lock" || exit 9; sleep 1; rmdir "$ROOT/lock"'
test('a test that cannot run beside itself stops the run, and runs with --jobs 1', () => {
  const plan = [{ ...ADULT, test: EXCLUSIVE }, { ...CHILD, test: EXCLUSIVE }]
  const { status, stdout } = repository().mutate(plan, '--jobs', '2')
  assert.equal(status, 2)
  assert.match(stdout, /\(exit=9\).* run with --jobs 1$/m)
  assert.match(repository().mutate(plan, '--jobs', '1').stdout, /caught=0 carried=0 green=2 left=0/)
})

test('two tests that cannot run beside each other stop the run', () => {
  const beside = (mine, other) => `touch "$ROOT/${mine}.$$"; sleep 1; if ls "$ROOT" | grep -q "^${other}[.]"; then exit 9; fi; rm "$ROOT/${mine}.$$"`
  const one = { ...CHILD, test: beside('one', 'two') }
  const two = { ...CHILD, test: beside('two', 'one') }
  const { status, stdout } = repository().mutate([one, { ...two, name: 'b' }, { ...one, name: 'c' }, { ...two, name: 'd' }], '--jobs', '2')
  assert.equal(status, 2)
  assert.match(stdout, /\(exit=9\)/)
})

test('a test is checked beside itself only when mutations will run it at the same time', () => {
  assert.equal(repository().mutate([ADULT, CHILD], '--jobs', '1').runs, 3)
  assert.equal(repository().mutate([ADULT, CHILD, { ...CHILD, name: 'third' }], '--jobs', '3').runs, 6)
  assert.equal(repository().mutate([ADULT, CHILD, { ...CHILD, name: 'third' }], '--jobs', '2').runs, 5)
  assert.equal(repository().mutate([ADULT, { ...CHILD, test: `${LOGGED} ` }], '--jobs', '2').runs, 4)
})

test('a copy used again starts clean', () => {
  const { mutate } = repository({ 'age.js': SOURCE, 'age.test.js': TESTS, 'other.js': '1\n' })
  const { stdout } = mutate([ADULT, { ...ADULT, name: 'other', file: 'other.js', old: '1', new: '2' }], '--jobs', '1')
  assert.match(stdout, /^caught adult/m)
  assert.match(stdout, /^GREEN other$/m)
})

test('a file one test leaves behind does not fail the next one', () => {
  const { mutate } = repository({ '.gitignore': 'ignored\n', 'age.js': SOURCE, 'age.test.js': TESTS })
  const leaves = 'if [ -e ignored ] || [ -e left/over ]; then exit 1; fi; mkdir left; touch ignored left/over; node age.test.js'
  const { stdout } = mutate([{ ...ADULT, test: leaves }, { ...CHILD, test: leaves }], '--jobs', '1')
  assert.match(stdout, /^caught adult/m)
  assert.match(stdout, /^GREEN child$/m)
})

test('a commit one test makes in its copy does not reach the next one', () => {
  const { mutate } = repository()
  const commits = 'node age.test.js; code=$?; git commit -qam made; exit $code'
  const other = { ...ADULT, name: 'other', file: 'age.test.js', old: 'isAdult(17)', new: 'isAdult(16)', test: commits }
  const { stdout } = mutate([{ ...ADULT, test: commits }, other], '--jobs', '1')
  assert.match(stdout, /^caught adult/m)
  assert.match(stdout, /^GREEN other$/m)
})

test('a repository one test leaves behind does not fail the next one', () => {
  const { mutate } = repository()
  const leaves = 'git init -q made || exit 1; [ ! -e made/file ] || exit 1; touch made/file; node age.test.js'
  assert.match(mutate([{ ...ADULT, test: leaves }, { ...CHILD, test: leaves }], '--jobs', '1').stdout, /^GREEN child$/m)
})

test('a mutation of a file checked out with other line endings is still made', () => {
  const { mutate } = repository({ '.gitattributes': 'age.js text eol=crlf\n', 'age.js': SOURCE, 'age.test.js': TESTS })
  const { stdout } = mutate([{ ...ADULT, old: 'age >= 18\n}', new: 'age > 18\n}' }])
  assert.match(stdout, /^caught adult/m)
})

test('a test program that is not installed stops the run', () => {
  const { mutate } = repository()
  const { status, stdout } = mutate([{ ...ADULT, test: ['no-such-program'] }])
  assert.equal(status, 2)
  assert.match(stdout, /^REASON=cannot start the test: .*no-such-program/m)
})

test('a run too short for any mutation is refused, not left to be repeated', () => {
  const { mutate } = repository()
  const { status, stdout } = mutate([{ ...ADULT, test: 'sleep 30' }], '--seconds', '1')
  assert.equal(status, 2)
  assert.match(stdout, /^REASON=no mutation finished before the run ended/m)
})

test('a test still waiting when the time ends is not started', () => {
  const { mutate } = repository()
  const { status, stdout } = mutate([{ ...CHILD, test: 'sleep 30' }, { ...ADULT, test: ['no-such-program'] }], '--jobs', '1', '--seconds', '1')
  assert.equal(status, 2)
  assert.match(stdout, /^REASON=no mutation finished before the run ended/m)
})

test('a test that fails on the code as it is does not wait for the others', () => {
  const { mutate } = repository()
  const start = Date.now()
  const { status, stdout } = mutate([{ ...CHILD, test: 'sleep 40' }, { ...ADULT, test: 'sleep 1; exit 7' }], '--jobs', '2')
  assert.equal(status, 2)
  assert.match(stdout, /exit=7/)
  assert.ok(Date.now() - start < 30000)
})

test('the Node.js that setup.py chose runs the tests', () => {
  const { root, tree, mutate } = repository()
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'node'), '#!/bin/sh\ntouch "$ROOT/chosen"\n')
  chmodSync(join(bin, 'node'), 0o755)
  mkdirSync(join(tree, '.git/loop-review'))
  writeFileSync(join(tree, '.git/loop-review/node-bin'), bin)
  assert.match(mutate([ADULT]).stdout, /^GREEN adult$/m)
  assert.ok(existsSync(join(root, 'chosen')))
})

test('a second run in the same tree is refused while the first one works', async () => {
  const { root, tree, env, mutate } = repository()
  const waits = { ...ADULT, test: 'touch "$ROOT/started"; while [ ! -e "$ROOT/go" ]; do sleep 0.05; done; node age.test.js' }
  const firstPlan = join(root, 'first.json')
  writeFileSync(firstPlan, JSON.stringify([waits]))
  const first = spawn('python3', [MUTATE, firstPlan], { cwd: tree, env, stdio: 'ignore' })
  const ended = new Promise(resolve => first.on('exit', resolve))
  while (!existsSync(join(root, 'started')) && first.exitCode === null) await new Promise(resolve => setTimeout(resolve, 50))
  const { status, stdout } = mutate([ADULT])
  writeFileSync(join(root, 'go'), '')
  assert.equal(status, 2)
  assert.match(stdout, /another mutate\.py is running in this tree/)
  assert.equal(await ended, 0)
  assert.equal(mutate([ADULT]).status, 0)
})

test('a caught mutation runs again when a decorator of its function changed', () => {
  const plan = [{ name: 'limit', file: 'age.py', old: 'age >= 18', new: 'age > 18', test: '! grep -q "age > 18" age.py', reads: ['age.test.js'] }]
  const source = '@first\n@second\ndef is_adult(age):\n    return age >= 18\n\n\n@third\ndef other():\n    pass\n'
  const { commit, mutate } = repository({ 'age.py': source, 'age.test.js': TESTS })
  mutate(plan)
  commit({ 'age.py': source.replace('@third', '@fourth') })
  assert.match(mutate(plan).stdout, /^carried limit/m)
  commit({ 'age.py': source.replace('@first', '@fourth') })
  assert.match(mutate(plan).stdout, /^caught limit/m)
})

test('copies do not see each other’s mutation', () => {
  const { mutate } = repository()
  const plan = Array.from({ length: 6 }, (_, i) => (i % 2 ? { ...ADULT, name: `adult ${i}` } : { ...CHILD, name: `child ${i}` }))
  const { stdout } = mutate(plan, '--jobs', '2')
  assert.match(stdout, /caught=3 carried=0 green=3 left=0/)
})

test('a run that ends early says how many are left, and the next one goes on', () => {
  const { root, env, mutate } = repository()
  env.LOOP_REVIEW_MIN_TEST_SECONDS = '60'
  const quick = { ...CHILD, name: 'quick', new: 'age < 0', test: 'grep -q "age < 12" age.js' }
  const slow = { ...ADULT, test: 'if grep -q "age > 18" age.js && [ ! -e "$ROOT/fast" ]; then sleep 50; fi; node age.test.js' }
  const first = mutate([quick, slow], '--seconds', '6', '--jobs', '1')
  assert.equal(first.status, 3, first.stdout)
  assert.match(first.stdout, /caught=1 carried=0 green=0 left=1/)
  writeFileSync(join(root, 'fast'), '')
  const next = mutate([quick, slow], '--jobs', '1')
  assert.equal(next.status, 0, next.stdout)
  assert.match(next.stdout, /caught=1 carried=1 green=0 left=0/)
})

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`a run ended by ${signal} keeps what it caught, starts nothing more and leaves nothing`, async () => {
    const { root, tree, temp, env } = repository()
    const quick = { ...CHILD, name: 'quick', new: 'age < 0', test: 'grep -q "age < 12" age.js' }
    const waits = 'if grep -q "age > 18" age.js; then echo "$$" >> "$ROOT/started"; sleep 45; fi; node age.test.js'
    const plan = [quick, { ...ADULT, test: waits }, { ...ADULT, name: 'later', test: waits }]
    writeFileSync(join(root, 'plan.json'), JSON.stringify(plan))
    const run = spawn('python3', [MUTATE, join(root, 'plan.json'), '--jobs', '1'], { cwd: tree, env: { ...env, LOOP_REVIEW_MIN_TEST_SECONDS: '60' } })
    let stdout = ''
    run.stdout.on('data', chunk => { stdout += chunk })
    const ended = new Promise(resolve => run.on('close', resolve))
    while (!existsSync(join(root, 'started')) && run.exitCode === null) await new Promise(resolve => setTimeout(resolve, 50))
    run.kill(signal)
    assert.equal(await ended, 3, stdout)
    assert.match(stdout, /caught=1 carried=0 green=0 left=2/)
    assert.equal(readFileSync(join(root, 'started'), 'utf8').trim().split('\n').length, 1)
    assert.deepEqual(readdirSync(temp), [])
  })
}

test('a slower test has the least time to end', () => {
  const { mutate } = repository()
  const { stdout } = mutate([{ ...CHILD, test: 'if grep -q "age <= 12" age.js; then sleep 1; fi' }])
  assert.match(stdout, /^GREEN child$/m)
})

test('a test that takes longer than the least time gets a multiple of what it took', () => {
  const { mutate } = repository()
  const { stdout } = mutate([{ ...CHILD, test: 'sleep 1; if grep -q "age <= 12" age.js; then sleep 2; fi' }])
  assert.match(stdout, /^GREEN child$/m)
})

test('a mutation that hangs the test is caught, and nothing it started stays', () => {
  const { root, mutate } = repository()
  const hangs = 'if grep -q "age > 18" age.js; then sleep 30 & echo $! > "$ROOT/pid"; wait; fi; node age.test.js'
  const start = Date.now()
  const { status, stdout } = mutate([{ ...ADULT, test: hangs }])
  assert.ok(Date.now() - start < 20000)
  assert.equal(status, 0)
  assert.match(stdout, /^caught adult \(timed out after \d+s\)$/m)
  assert.throws(() => process.kill(Number(readFileSync(join(root, 'pid'), 'utf8')), 0), { code: 'ESRCH' })
})

test('Python writes no bytecode, which a mutation of the same size in the same second would leave stale', () => {
  const { mutate } = repository()
  const { stdout } = mutate([{ ...CHILD, test: '[ -n "$PYTHONDONTWRITEBYTECODE" ]' }])
  assert.match(stdout, /^GREEN child$/m)
})

test('a test that leaves a process behind is judged by its own exit', () => {
  const { mutate } = repository()
  const { stdout } = mutate([{ ...CHILD, test: 'sleep 46 & node age.test.js' }])
  assert.match(stdout, /^GREEN child$/m)
})

test('installed packages are found, and one that lives in the tree is the copy’s own', () => {
  const { tree, root, write, mutate } = repository({
    '.gitignore': 'node_modules\n',
    'packages/rule/index.js': "module.exports = value => value > require('limit')\n",
    'packages/app/rule.test.js': "require('assert').equal(require('@acme/rule')(1), false)\n"
  })
  const store = join(root, 'store', 'limit')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, 'index.js'), 'module.exports = 1\n')
  write({ 'packages/app/node_modules/@acme/keep': '' })
  symlinkSync('../../../rule', join(tree, 'packages/app/node_modules/@acme/rule'))
  mkdirSync(join(tree, 'packages/rule/node_modules'))
  symlinkSync(store, join(tree, 'packages/rule/node_modules/limit'))
  const plan = [{ name: 'rule', file: 'packages/rule/index.js', old: 'value >', new: 'value >=', test: ['node', 'packages/app/rule.test.js'], reads: ['packages/app/rule.test.js'] }]
  const { status, stdout } = mutate(plan)
  assert.equal(status, 0, stdout)
  assert.match(stdout, /^caught rule/m)
})

const LIMIT = { '.gitignore': 'node_modules\n', 'age.js': SOURCE.replace('>= 18', ">= require('limit')"), 'age.test.js': TESTS }
const LIMITED = { ...ADULT, old: 'age >=', new: 'age >', test: 'node age.test.js' }

test('an installed package that lives in node_modules is found, and a folder that is not committed is skipped', () => {
  const { write, mutate } = repository(LIMIT)
  write({ 'node_modules/limit/index.js': 'module.exports = 18\n', 'scratch/node_modules/limit/index.js': '' })
  const { status, stdout } = mutate([{ ...LIMITED, test: '[ ! -e scratch ] && node age.test.js' }])
  assert.equal(status, 0, stdout)
  assert.match(stdout, /^caught adult/m)
})

test('installed packages in a folder above the committed files are found', () => {
  const { write, mutate } = repository({
    '.gitignore': 'node_modules\n',
    'app/src/lib/age.js': LIMIT['age.js'],
    'app/src/lib/age.test.js': TESTS
  })
  write({ 'app/node_modules/limit/index.js': 'module.exports = 18\n' })
  const { status, stdout } = mutate([{ ...LIMITED, file: 'app/src/lib/age.js', test: 'node app/src/lib/age.test.js', reads: ['app/src/lib/age.test.js'] }])
  assert.equal(status, 0, stdout)
})

test('installed packages are there for the next mutation of a copy', () => {
  const { write, mutate } = repository(LIMIT)
  write({ 'node_modules/limit/index.js': 'module.exports = 18\n' })
  const { stdout } = mutate([LIMITED, { ...CHILD, test: LIMITED.test }], '--jobs', '1')
  assert.match(stdout, /^caught adult/m)
  assert.match(stdout, /^GREEN child$/m)
})

for (const cache of ['.cache', '.vite']) {
  test(`installed packages keep their ${cache} out of the copies, and a copy starts without one`, () => {
    const { tree, write, mutate } = repository(LIMIT)
    write({ 'node_modules/limit/index.js': 'module.exports = 18\n', [`node_modules/${cache}/kept`]: '' })
    const test = `mkdir node_modules/${cache} || exit 1; node age.test.js`
    assert.match(mutate([{ ...LIMITED, test }, { ...CHILD, test }], '--jobs', '1').stdout, /^GREEN child$/m)
    assert.deepEqual(readdirSync(join(tree, 'node_modules', cache)), ['kept'])
  })
}

test('a committed package stays the copy’s own', () => {
  const { mutate } = repository({ 'node_modules/limit/index.js': 'module.exports = 18\n', 'age.js': LIMIT['age.js'], 'age.test.js': TESTS })
  const { status, stdout } = mutate([{ ...LIMITED, file: 'node_modules/limit/index.js', old: '18', new: '19' }])
  assert.equal(status, 0, stdout)
})

test('a green mutation of a package that installed ones can import says to mutate it by hand', () => {
  const { tree, write, mutate } = repository({
    '.gitignore': 'node_modules\n',
    'rule/index.js': 'module.exports = value => value > 1\n',
    'other.js': 'module.exports = 1\n',
    'age.test.js': "require('assert').equal(require('adapter')(1), false)\n"
  })
  write({
    'node_modules/adapter/index.js': "module.exports = require('bridge')\n",
    'node_modules/adapter/node_modules/bridge/index.js': "module.exports = require('rule')\n"
  })
  symlinkSync('../rule', join(tree, 'node_modules/rule'))
  const rule = { name: 'rule', file: 'rule/index.js', old: 'value > 1', new: 'value >= 1', test: 'node age.test.js', reads: ['age.test.js'] }
  const { stdout } = mutate([rule, { ...rule, name: 'other', file: 'other.js', old: '1', new: '2' }])
  assert.match(stdout, /^GREEN rule \(unmutated if the test loads rule through an installed package: mutate by hand\)$/m)
  assert.match(stdout, /^GREEN other$/m)
})

test('a green mutation says to mutate it by hand when the package is the root of the tree', () => {
  const { tree, write, mutate } = repository({ '.gitignore': 'node_modules\n', 'index.js': 'module.exports = value => value > 1\n', 'age.test.js': "require('assert').equal(require('adapter')(1), false)\n" })
  write({ 'node_modules/adapter/index.js': "module.exports = require('root')\n" })
  symlinkSync('..', join(tree, 'node_modules/root'))
  const plan = [{ name: 'root', file: 'index.js', old: 'value > 1', new: 'value >= 1', test: 'node age.test.js', reads: ['age.test.js'] }]
  assert.match(mutate(plan).stdout, /^GREEN root \(unmutated if the test loads \. through an installed package: mutate by hand\)$/m)
})

test('the program of a package that lives in the tree is the copy’s own', () => {
  const { tree, git, mutate } = repository({
    '.gitignore': 'node_modules\n',
    'rule/cli.js': '#!/usr/bin/env node\nprocess.exit(Number(process.argv[2]) > 1 ? 1 : 0)\n',
    'age.test.js': TESTS
  })
  chmodSync(join(tree, 'rule/cli.js'), 0o755)
  git('commit', '-qam', 'mode')
  mkdirSync(join(tree, 'node_modules/.bin'), { recursive: true })
  symlinkSync('../../rule/cli.js', join(tree, 'node_modules/.bin/rule'))
  const plan = [{ name: 'rule', file: 'rule/cli.js', old: '> 1 ?', new: '>= 1 ?', test: ['node_modules/.bin/rule', '1'], reads: ['age.test.js'] }]
  assert.match(mutate(plan).stdout, /^caught rule/m)
})

test('a linked worktree keeps its own record and its index', () => {
  const { root, git, mutate, tree } = repository()
  git('worktree', 'add', '-q', join(root, 'linked'))
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', RUNS: join(root, 'runs'), TMPDIR: join(root, 'temp') }
  mutate([ADULT])
  const run = spawnSync('python3', [MUTATE, join(root, 'plan.json')], { cwd: join(root, 'linked'), env, encoding: 'utf8' })
  assert.match(run.stdout, /^caught adult/m)
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: join(root, 'linked'), env, encoding: 'utf8' }), '')
  assert.ok(existsSync(join(tree, '.git/loop-review/mutations.json')))
  assert.ok(existsSync(join(tree, '.git/worktrees/linked/loop-review/mutations.json')))
})

const NAMED_TESTS = `const test = require('node:test')
const assert = require('node:assert')
const age = require('./age.js')

const ADULT_AGE = 18
const CHILD_AGE = 11

const isAdult = (years, check = age.isAdult) => check(years)

const isChild = years => age.isChild(years)

const isYoung = years => isChild(years)

test('an adult', () => {
  assert.equal(isAdult(ADULT_AGE), true)
})

test('a child', () => {
  assert.equal(isYoung(CHILD_AGE), true)
})

for (const years of [3, 4]) {
  test(\`a child of \${years}\`, () => {
    assert.equal(isChild(years), true)
  })
}
`
const NAMED = { ...ADULT, test: 'echo run >> "$RUNS"; env -u NODE_TEST_CONTEXT node age.test.js' }

const outcomeAfter = (edit, { before = NAMED_TESTS, mutation = NAMED, file = 'age.test.js' } = {}) => {
  const { commit, mutate } = repository({ 'age.js': SOURCE, [file]: before })
  const plan = [{ ...mutation, test: mutation.test.replace('age.test.js', file), reads: [file] }]
  const first = mutate(plan)
  assert.match(first.stdout, /^MUTATIONS caught=1 /m, first.stdout)
  const edited = edit(before)
  assert.notEqual(edited, before)
  commit({ [file]: edited })
  const { stdout } = mutate(plan)
  return stdout.match(/^(carried|caught|GREEN) adult/m)?.[1] ?? stdout
}

const replaced = (old, now) => tests => tests.replace(old, () => now)

const OUT_OF_REACH = {
  'another test': replaced('isYoung(CHILD_AGE), true', 'isYoung(CHILD_AGE - 1), true'),
  'a function only other tests use': replaced('isChild = years => age.isChild(years)', 'isChild = years => age.isChild(Number(years))'),
  'a constant only other tests use': replaced('CHILD_AGE = 11', 'CHILD_AGE = 10'),
  'a loop that only makes tests': replaced('[3, 4]', '[3, 5]'),
  'a test that is gone': replaced(/test\('a child', [^]*?\n}\)\n\n/, '')
}

for (const [what, edit] of Object.entries(OUT_OF_REACH)) {
  test(`a caught mutation carries over when a fix changes ${what}`, () => {
    assert.equal(outcomeAfter(edit), 'carried')
  })
}

const IN_REACH = {
  'the test that caught it': replaced('isAdult(ADULT_AGE), true', 'isAdult(ADULT_AGE), !false'),
  'the name of the test that caught it': replaced("'an adult'", "'a grown-up'"),
  'a function that test uses': replaced('=> check(years)', '=> check(Number(years))'),
  'a constant that test uses': replaced('ADULT_AGE = 18', 'ADULT_AGE = 18.0'),
  'a constant into one that runs code': replaced('CHILD_AGE = 11', 'CHILD_AGE = new Number'),
  'a constant into one that counts up': replaced('CHILD_AGE = 11', 'CHILD_AGE = 9 + ++Number.length'),
  'a constant into one that counts down': replaced('CHILD_AGE = 11', 'CHILD_AGE = 11 + --Number.length'),
  'a constant into one that deletes': replaced('CHILD_AGE = 11', 'CHILD_AGE = delete globalThis.count'),
  'code after another test, on the line that closes it': replaced('isYoung(CHILD_AGE), true)\n})', 'isYoung(CHILD_AGE), !false)\n}); globalThis.changed = true'),
  'what it loads': replaced("require('node:assert')", "require('node:assert/strict')"),
  'a function that a call outside the tests uses': tests =>
    `${tests}\nisYoung(CHILD_AGE)\n`.replace('isChild = years => age.isChild(years)', 'isChild = years => age.isChild(Number(years))'),
  'a second statement beside another test': replaced("isYoung(CHILD_AGE), true)\n})", "isYoung(CHILD_AGE), !false)\n})\nglobalThis.changed = true"),
  'a second statement beside a function': replaced('isYoung = years => isChild(years)', 'isYoung = years => isChild(Number(years))\nglobalThis.changed = true'),
  'what runs around every test': tests => tests.replace('CHILD_AGE = 11', 'CHILD_AGE = 10') + "\ntest.beforeEach(() => isChild(CHILD_AGE))\n",
  'a loop that does more than make tests': replaced('[3, 4]) {\n', '[3, 5]) {\n  globalThis.changed = true\n'),
  'a loop that does more than make tests, below a comment with no indentation': replaced('[3, 4]) {\n', '[3, 5]) {\n// about it\n  globalThis.changed = true\n'),
  'a second statement beside a loop': replaced('isChild(years), true)\n  })\n}', 'isChild(Number(years)), true)\n  })\n}\nglobalThis.changed = true')
}

for (const [what, edit] of Object.entries(IN_REACH)) {
  test(`a caught mutation runs again when a fix changes ${what}`, () => {
    assert.equal(outcomeAfter(edit), 'caught')
  })
}

test('a caught mutation runs again when a fix changes which tests run', () => {
  assert.notEqual(outcomeAfter(replaced("test('a child'", "test.only('a child'")), 'carried')
})

test('a function that reaches the catching test through others runs its mutation again', () => {
  const before = NAMED_TESTS.replace('=> check(years)', '=> isYoung(0) && check(years)')
  const edit = replaced('isChild = years => age.isChild(years)', 'isChild = years => age.isChild(Number(years))')
  assert.equal(outcomeAfter(edit, { before }), 'caught')
})

const otherTest = OUT_OF_REACH['another test']
const printed = output => ({ ...NAMED, test: `${NAMED.test} > /dev/null || { printf '${output}'; exit 1; }` })
const onlyFailurePrinted = printed(' FAIL  age.test.js > an adult\\n')

test('a mutation runs again when nothing names the test that caught it', () => {
  const quiet = { ...NAMED, test: `(${NAMED.test}) > /dev/null` }
  assert.equal(outcomeAfter(otherTest, { mutation: quiet }), 'caught')
})

test('a failure is not taken for that of a test whose name only starts or ends like it', () => {
  for (const name of ['an adult of 18', 'not an adult']) {
    const before = NAMED_TESTS.replace("test('an adult', () => {\n  assert.equal(isAdult(ADULT_AGE), true)", "test('an adult', () => {\n  assert.ok(true)") +
      `\nfor (const name of ['${name}']) {\n  test(name, () => {\n    assert.equal(isAdult(ADULT_AGE), true)\n  })\n}\n`
    assert.equal(outcomeAfter(otherTest, { before }), 'caught', name)
  }
})

test('two tests with one name do not say which of them caught a mutation', () => {
  const before = NAMED_TESTS.replace("'a child',", "'an adult',")
  assert.equal(outcomeAfter(otherTest, { before }), 'caught')
  assert.equal(outcomeAfter(otherTest, { before, mutation: onlyFailurePrinted }), 'caught')
})

test('ava names the test that failed below its failures, without the message beside it', () => {
  const ava = "printf '  ✘ [fail]: age › an adult Difference:\\n  ─\\n\\n  age › an adult\\n\\n'"
  const mutation = { ...NAMED, test: `${NAMED.test} > /dev/null || { ${ava}; exit 1; }` }
  assert.equal(outcomeAfter(otherTest, { mutation }), 'carried')
})

test('the colors of the output do not hide the test that failed', () => {
  const colored = "printf '\\033[31m✖ an adult\\033[39m \\033[90m(1.2ms)\\033[39m\\n'"
  const mutation = { ...NAMED, test: `${NAMED.test} > /dev/null || { ${colored}; exit 1; }` }
  assert.equal(outcomeAfter(otherTest, { mutation }), 'carried')
})

test('a title the test only prints is not a failure', () => {
  const printed = "printf 'an adult\\n✖ something else\\n'"
  const mutation = { ...NAMED, test: `${NAMED.test} > /dev/null || { ${printed}; exit 1; }` }
  assert.equal(outcomeAfter(otherTest, { mutation }), 'caught')
})

test('a changed helper file runs a mutation again, whichever test caught it', () => {
  const helper = 'function one () {\n  return 1\n}\n'
  const { commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': NAMED_TESTS, 'helper.js': helper })
  const mutation = { ...NAMED, reads: ['age.test.js', 'helper.js'] }
  mutate([mutation])
  commit({ 'helper.js': helper.replace('return 1', 'return 2') })
  assert.match(mutate([mutation]).stdout, /^caught adult/m)
})

test('a changed test file leaves alone what a test of another file caught', () => {
  const others = "const test = require('node:test')\n\ntest('another', () => {})\n"
  const { commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': NAMED_TESTS, 'other.test.js': others })
  const mutation = { ...NAMED, reads: ['age.test.js', 'other.test.js'] }
  mutate([mutation])
  commit({ 'other.test.js': others.replace('{}', '{ }') })
  assert.match(mutate([mutation]).stdout, /^carried adult/m)
})

test('what was carried past a changed line is counted, and --recheck runs only that, once', () => {
  const { commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': NAMED_TESTS, 'other.test.js': TESTS })
  const other = { ...ADULT, name: 'other', test: 'echo run >> "$RUNS"; node other.test.js', reads: ['other.test.js'] }
  const plan = [NAMED, other]
  assert.doesNotMatch(mutate(plan).stdout, /RECHECK/)
  commit({ 'age.test.js': otherTest(NAMED_TESTS) })
  const carried = mutate(plan)
  assert.match(carried.stdout, /^MUTATIONS caught=0 carried=2 green=0 left=0\nRECHECK=1$/m)
  assert.equal(carried.status, 0)
  const rechecked = mutate(plan, '--recheck')
  assert.match(rechecked.stdout, /^caught adult/m)
  assert.match(rechecked.stdout, /^carried other/m)
  assert.doesNotMatch(rechecked.stdout, /RECHECK/)
  const after = mutate(plan)
  assert.match(after.stdout, /carried=2/)
  assert.doesNotMatch(after.stdout, /RECHECK/)
})

test('--recheck finds what a changed test left green through what the tests share, and the next run does not carry it', () => {
  const shared = NAMED_TESTS.replace("test('an adult'", "const seen = []\n\ntest('fills', () => {\n  seen.push(1)\n})\n\ntest('an adult'")
    .replace('isAdult(ADULT_AGE), true', 'seen.length === 0 || isAdult(ADULT_AGE), true')
  const { commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': shared })
  assert.match(mutate([NAMED]).stdout, /^caught adult/m)
  commit({ 'age.test.js': shared.replace('seen.push(1)', 'seen.slice(1)') })
  assert.match(mutate([NAMED]).stdout, /^carried adult[^]*^RECHECK=1$/m)
  for (const args of [['--recheck'], []]) {
    const { stdout, status } = mutate([NAMED], ...args)
    assert.match(stdout, /^GREEN adult/m)
    assert.equal(status, 1)
  }
})

test('--full and --recheck do not go together', () => {
  const { mutate } = repository()
  assert.equal(mutate([ADULT], '--full', '--recheck').status, 2)
})

const MODIFIERS = ['skip', 'todo', 'serial', 'failing', 'concurrent']
const MODIFIED = NAMED_TESTS.replace("require('node:test')\n", "require('node:test')\ntest.serial = test.failing = test.concurrent = test.skip\ntest.setup = (title, run) => run()\n")

for (const modifier of MODIFIERS) {
  test(`a caught mutation carries over when a fix makes another test ${modifier}`, () => {
    assert.equal(outcomeAfter(replaced("test('a child'", `test.${modifier}('a child'`), { before: MODIFIED }), 'carried')
    assert.equal(outcomeAfter(replaced("test('a child'", `test.serial.${modifier}('a child'`), { before: MODIFIED }), 'carried')
  })
}

test('a call on `test` that makes no test is a statement, with a title or in a loop', () => {
  const titled = `${MODIFIED}\ntest.setup('shared', () => { globalThis.ready = true })\n`
  assert.equal(outcomeAfter(replaced('ready = true', 'ready = 1'), { before: titled }), 'caught')
  const looped = `${MODIFIED}\nfor (const ready of [true]) {\n  test.setup('shared', () => { globalThis.ready = ready })\n}\n`
  assert.equal(outcomeAfter(replaced('[true]', '[1]'), { before: looped }), 'caught')
})

test('a loop is read the same however its file is indented', () => {
  for (const indent of ['    ', '\t']) {
    const indented = tests => tests.replace(/^( {2})+/gm, spaces => indent.repeat(spaces.length / 2))
    const onlyTests = indented(NAMED_TESTS)
    assert.equal(outcomeAfter(replaced('[3, 4]', '[3, 5]'), { before: onlyTests }), 'carried', JSON.stringify(indent))
    const more = indented(NAMED_TESTS.replace('[3, 4]) {\n', '[3, 4]) {\n  globalThis.changed = years\n'))
    assert.equal(outcomeAfter(replaced('changed = years', 'changed = -years'), { before: more }), 'caught', JSON.stringify(indent))
  }
})

test('statements that change places, or lose one of two that are the same, run a mutation again', () => {
  const ordered = 'globalThis.first = 1\n\nglobalThis.second = globalThis.first\n'
  const swapped = 'globalThis.second = globalThis.first\n\nglobalThis.first = 1\n'
  assert.equal(outcomeAfter(replaced(ordered, swapped), { before: `${NAMED_TESTS}\n${ordered}` }), 'caught')
  const twice = 'globalThis.count = 1\n\nglobalThis.count = 1\n'
  assert.equal(outcomeAfter(replaced(twice, 'globalThis.count = 1\n'), { before: `${NAMED_TESTS}\n${twice}` }), 'caught')
})

const PASSING_ADULT = NAMED_TESTS.replace("test('an adult', () => {\n  assert.equal(isAdult(ADULT_AGE), true)", "test('an adult', () => {\n  assert.ok(true)")

test('a test inside another does not lend its name to a top-level one', () => {
  const before = `${PASSING_ADULT}\ntest('grown', async t => {\n  await t.test('an adult', () => {\n    assert.equal(isAdult(ADULT_AGE), true)\n  })\n})\n`
  const edit = replaced('isAdult(ADULT_AGE), true', 'isAdult(ADULT_AGE), !false')
  assert.equal(outcomeAfter(edit, { before }), 'caught')
  assert.equal(outcomeAfter(edit, { before, mutation: onlyFailurePrinted }), 'caught')
})

test('a title that ends like another one, after a separator, names neither', () => {
  const before = `${PASSING_ADULT}\ntest('older > an adult', () => {\n  assert.equal(isAdult(ADULT_AGE), true)\n})\n`
  const edit = replaced('isAdult(ADULT_AGE), true', 'isAdult(ADULT_AGE), !false')
  assert.equal(outcomeAfter(edit, { before }), 'caught')
  assert.equal(outcomeAfter(edit, { before, mutation: onlyFailurePrinted }), 'caught')
})

const SHARED = {
  'shared.test.js': "const test = require('node:test')\n\nexports.adultAge = () => 18\n\ntest('shared', () => {})\n",
  'shared.test.mjs': "import test from 'node:test'\n\nexport const adultAge = () => 18\n\ntest('shared', () => {})\n"
}

for (const [file, shared] of Object.entries(SHARED)) {
  test(`what ${file} gives other files runs again what a test of theirs caught`, () => {
    const tests = NAMED_TESTS.replace('ADULT_AGE = 18', `ADULT_AGE = require('./${file}').adultAge()`)
    const { commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': tests, [file]: shared })
    const mutation = { ...NAMED, reads: ['age.test.js', file] }
    assert.match(mutate([mutation]).stdout, /^caught adult/m)
    commit({ [file]: shared.replace('=> 18', '=> 18.0') })
    assert.match(mutate([mutation]).stdout, /^caught adult/m)
  })
}

test('a file that is not JavaScript is not read as its tests', () => {
  assert.equal(outcomeAfter(otherTest, { file: 'age.test.php' }), 'caught')
})

const ESM_TESTS = NAMED_TESTS.replace("const test = require('node:test')", "import test from 'node:test'")
  .replace("const assert = require('node:assert')", "import assert from 'node:assert'")
  .replace("const age = require('./age.js')", "import age from './age.js'")

const JAVASCRIPT = { '.cjs': NAMED_TESTS, '.jsx': NAMED_TESTS, '.ts': NAMED_TESTS, '.mjs': ESM_TESTS }

for (const [extension, before] of Object.entries(JAVASCRIPT)) {
  test(`a ${extension} file is read as its tests`, () => {
    assert.equal(outcomeAfter(otherTest, { before, file: `age.test${extension}` }), 'carried')
  })
}

const WITH_IT = NAMED_TESTS.replace("require('./age.js')\n", "require('./age.js')\nconst { it, describe } = test\n")
const CATCHING = [
  'test("an adult"', 'test(`an adult`', "it('an adult'", "describe('an adult'", "test('an adult\\'s age'", "test(\n  'an adult'"
]

for (const spelling of CATCHING) {
  test(`a test written as ${JSON.stringify(spelling)} is named by its failure`, () => {
    assert.equal(outcomeAfter(otherTest, { before: WITH_IT.replace("test('an adult'", spelling) }), 'carried')
  })
}

test('a test that is awaited is named by its failure, and is still a test when a fix changes it', () => {
  const before = ESM_TESTS.replace("test('an adult'", "await test('an adult'")
  assert.equal(outcomeAfter(otherTest, { before, file: 'age.test.mjs' }), 'carried')
  const both = before.replace("test('a child'", "await test('a child'")
  assert.equal(outcomeAfter(otherTest, { before: both, file: 'age.test.mjs' }), 'carried')
})

test('a loop that makes its tests with `it` only makes tests', () => {
  const before = WITH_IT.replace('  test(`a child of', '  it(`a child of')
  assert.equal(outcomeAfter(replaced('[3, 4]', '[3, 5]'), { before }), 'carried')
})

test('tests inside a condition are not a loop of tests', () => {
  const before = `${NAMED_TESTS}\nif (CHILD_AGE) {\n  test('an old child', () => {})\n}\n`
  assert.equal(outcomeAfter(replaced('if (CHILD_AGE)', 'if (!CHILD_AGE)'), { before }), 'caught')
})

test('a test inside another that alone runs is a change of which tests run', () => {
  const only = "describe('children', () => {\n  it.only('a child', () => {\n    assert.equal(isYoung(CHILD_AGE), true)\n  })\n})\n"
  assert.notEqual(outcomeAfter(replaced(/test\('a child', [^]*?\n}\)\n/, only), { before: WITH_IT }), 'carried')
})

const DEFINED = [
  'function extra () {\n  return 1\n}',
  'async function extra () {\n  return 1\n}',
  'function * extra () {\n  return 1\n}',
  'const extra = async () => 1',
  'const extra = (years = Number(1)) => 1',
  'const extra = async years => 1'
]

for (const definition of DEFINED) {
  test(`a caught mutation carries over when a fix changes ${definition.split(' (')[0].split(' =>')[0]}, which only other tests use`, () => {
    const before = NAMED_TESTS.replace('assert.equal(isYoung(CHILD_AGE), true)', 'extra()\n  assert.equal(isYoung(CHILD_AGE), true)') + `\n${definition}\n`
    assert.equal(outcomeAfter(tests => tests.replace(/1(\n}|)\n$/, '2$1\n'), { before }), 'carried')
  })
}

test('a constant that waits for its value is a statement', () => {
  const before = ESM_TESTS.replace('CHILD_AGE = 11', 'CHILD_AGE = await 11')
  assert.equal(outcomeAfter(replaced('await 11', 'await 10'), { before, file: 'age.test.mjs' }), 'caught')
})

const FAILURE_LINES = ['   × an adult 6ms', ' FAIL  age.test.js > an adult', 'not ok 1 - an adult']

for (const line of FAILURE_LINES) {
  test(`a failure printed as "${line.trim()}" names its test`, () => {
    const mutation = { ...NAMED, test: `${NAMED.test} > /dev/null || { printf '%s\\n' '${line}'; exit 1; }` }
    assert.equal(outcomeAfter(otherTest, { mutation }), 'carried')
  })
}

const CHILD_TEST = "test('a child', () => {\n  assert.equal(isYoung(CHILD_AGE), true)\n})"
const CHILD_TEST_ON_ONE_LINE = "test('a child', () => assert.equal(isYoung(CHILD_AGE), true))"

const AROUND = {
  'a comment above what follows it': replaced('for (const years', '// about every age\nfor (const years'),
  'an empty line inside it': replaced("test('a child', () => {\n", "test('a child', () => {\n\n"),
  'its closing bracket on a line of its own': replaced('isYoung(CHILD_AGE), true)\n})', 'isYoung(CHILD_AGE), true)\n}\n)'),
  'a semicolon at its end': replaced('isYoung(CHILD_AGE), true)\n})', 'isYoung(CHILD_AGE), true)\n});'),
  'a semicolon at the end of its only line': replaced(CHILD_TEST, `${CHILD_TEST_ON_ONE_LINE};`),
  'a comment with a comma after its only line': replaced(CHILD_TEST, `${CHILD_TEST_ON_ONE_LINE} // one, two`),
  'a closed comment with a comma after its only line': replaced(CHILD_TEST, `${CHILD_TEST_ON_ONE_LINE} /* one, two */`)
}

for (const [what, shape] of Object.entries(AROUND)) {
  test(`a test that a fix changes is still one statement with ${what}`, () => {
    assert.equal(outcomeAfter(otherTest, { before: shape(NAMED_TESTS) }), 'carried')
  })
}

test('a record from before tests were kept runs its mutation again', () => {
  const { tree, commit, mutate } = repository({ 'age.js': SOURCE, 'age.test.js': NAMED_TESTS })
  mutate([NAMED])
  const records = JSON.parse(readFileSync(recordOf(tree), 'utf8'))
  delete records.adult.tests
  writeFileSync(recordOf(tree), JSON.stringify(records))
  commit({ 'age.test.js': otherTest(NAMED_TESTS) })
  assert.match(mutate([NAMED]).stdout, /^caught adult/m)
})

const LOOPS = {
  'a list that closes on a line of its own': replaced('[3, 4]) {', '[\n  3,\n  4\n]) {'),
  'a comment in it': replaced('[3, 4]) {', '[\n  3,\n  4\n]) {\n  // every age'),
  'a test that closes on a line of its own': tests => tests.replace('[3, 4]) {', '[\n  3,\n  4\n]) {').replace('isChild(years), true)\n  })', 'isChild(years), true)\n  }\n  )')
}

for (const [what, shape] of Object.entries(LOOPS)) {
  test(`a loop still only makes tests with ${what}`, () => {
    assert.equal(outcomeAfter(replaced('  4\n', '  5\n'), { before: shape(NAMED_TESTS) }), 'carried')
  })
}

test('a statement that was there runs a mutation again when it uses a function that changed', () => {
  const before = `${NAMED_TESTS}\nisYoung(CHILD_AGE)\n`
  assert.equal(outcomeAfter(OUT_OF_REACH['a function only other tests use'], { before }), 'caught')
})

const SECOND_STATEMENTS = {
  'code after a test': ["test('other', () => {}); globalThis.changed = 1", 'changed = 2'],
  'code after a test with a bracket in its title': ["test('other (', () => {}); globalThis.changed = 1", 'changed = 2'],
  'code after a test with a bracket in its title in double quotes': ['test("other (", () => {}); globalThis.changed = 1', 'changed = 2'],
  'code after a test with a bracket in its title in backticks': ['test(`other (`, () => {}); globalThis.changed = 1', 'changed = 2'],
  'a second name after a function': ['const extra = years => years, more = globalThis.changed', 'changed + 1']
}

for (const [what, [line, now]] of Object.entries(SECOND_STATEMENTS)) {
  test(`${what}, on the same line, is a statement`, () => {
    const edit = tests => tests.replace(line, () => line.replace(/changed( = 1)?$/, now))
    assert.equal(outcomeAfter(edit, { before: `${NAMED_TESTS}\n${line}\n` }), 'caught')
  })
}

const LONGER_TITLES = {
  'a line that is the start of its title': 'an adult\\n✖ an adult of 18 (1ms)\\n',
  'a shorter title that ava prints too': 'an adult\\n  ✘ [fail]: an adult of 18 and more\\n  ─\\n\\n  an adult of 18\\n\\n'
}

for (const [what, output] of Object.entries(LONGER_TITLES)) {
  test(`a failure is not taken for ${what}`, () => {
    assert.equal(outcomeAfter(otherTest, { mutation: printed(output) }), 'caught')
  })
}

test('a test made in a loop does not lend its failure to a top-level one with its name that passed', () => {
  const before = `${PASSING_ADULT}\nfor (const name of ['an adult']) {\n  test(name, () => {\n    assert.equal(isAdult(ADULT_AGE), true)\n  })\n}\n`
  assert.equal(outcomeAfter(otherTest, { before }), 'caught')
  assert.equal(outcomeAfter(otherTest, { mutation: printed('ok 1 - an adult\\nnot ok 2 - an adult\\n') }), 'caught')
})

const DESCRIBED = NAMED_TESTS.replace("require('./age.js')\n", "require('./age.js')\nconst { it, describe, beforeEach } = test\n") + `
describe('children', () => {
  it('a young child', () => {
    assert.equal(isChild(5), true)
  })

  describe('babies', () => {
    it('a baby', () => {
      assert.equal(isChild(1), true)
    })
  })

  for (const years of [6, 7]) {
    it(\`a child of \${years} years\`, () => {
      assert.equal(isChild(years), true)
    })
  }
})
`

const LOADS = '  globalThis.changed = true\n'
const LOADED_INSIDE = {
  'a describe': "describe('children', () => {\n",
  'a describe inside another': "  describe('babies', () => {\n  ",
  'a loop inside a describe': '  for (const years of [6, 7]) {\n  '
}

for (const [what, opening] of Object.entries(LOADED_INSIDE)) {
  test(`a caught mutation runs again when a fix changes what ${what} runs as the file loads`, () => {
    const edit = tests => tests.replace(opening, () => `${opening}${LOADS}`).replace('isChild(5)', 'isChild(4)')
    assert.equal(outcomeAfter(edit, { before: DESCRIBED }), 'caught')
  })
}

test('a hook in a loop is around every test', () => {
  const before = DESCRIBED.replace('for (const years of [3, 4]) {\n', 'for (const years of [3, 4]) {\n  beforeEach(() => {})\n')
  assert.equal(outcomeAfter(replaced('[3, 4]', '[3, 5]'), { before }), 'caught')
})

test('a failure of ava that no line repeats names no test', () => {
  assert.equal(outcomeAfter(otherTest, { mutation: printed('✘ [fail]: an adult boom\\n') }), 'caught')
})

test('a statement on the line that closes a loop is not left out of it', () => {
  const before = NAMED_TESTS.replace('isChild(years), true)\n  })\n}', 'isChild(years), true)\n  })\n  globalThis.changed = years }')
  assert.equal(outcomeAfter(replaced('changed = years', 'changed = -years'), { before }), 'caught')
})

const AFTER_A_TEST_OF_A_LOOP = {
  'the line that closes it': replaced('  })\n}', '  }); globalThis.changed = years\n}'),
  'its only line': replaced(/ {2}test\(`a child of [^]*?\n {2}}\)\n}/, '  test(String(years), () => {}); globalThis.changed = years\n}')
}

for (const [where, shape] of Object.entries(AFTER_A_TEST_OF_A_LOOP)) {
  test(`a statement after a test of a loop, on ${where}, is not left out of the loop`, () => {
    const before = shape(NAMED_TESTS)
    assert.notEqual(before, NAMED_TESTS)
    assert.equal(outcomeAfter(replaced('changed = years', 'changed = -years'), { before }), 'caught')
  })
}

test('a file of tests is the same file however the plan spells its path', () => {
  assert.equal(outcomeAfter(IN_REACH['the test that caught it'], { file: './age.test.js' }), 'caught')
  assert.equal(outcomeAfter(otherTest, { file: './age.test.js' }), 'carried')
})

test('definitions that change places run a mutation again', () => {
  const isChild = 'const isChild = years => age.isChild(years)\n\n'
  const isYoung = 'const isYoung = years => isChild(years)\n\n'
  assert.equal(outcomeAfter(replaced(isChild + isYoung, isYoung + isChild)), 'caught')
})

test('a fix that adds a definition, or takes one no test uses away, moves none', () => {
  const unused = 'const unused = () => 1\n'
  assert.equal(outcomeAfter(tests => otherTest(tests) + `\n${unused}`), 'carried')
  assert.equal(outcomeAfter(tests => otherTest(tests).replace(`\n${unused}`, ''), { before: `${NAMED_TESTS}\n${unused}` }), 'carried')
})
