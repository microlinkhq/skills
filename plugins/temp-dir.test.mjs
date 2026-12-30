import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from './temp-dir.cjs'

const ROOT = join(import.meta.dirname, '..')
const SOURCE = join(import.meta.dirname, 'temp-dir.cjs')
const HELPER_LITERAL = JSON.stringify(pathToFileURL(SOURCE).href)
const GUARD = 'plugins/temp-dir.test.mjs'
const IS_TEST = /['"]node:assert\b/
const HELPER_PATH = /['"]([^'"]*\/temp-dir[^'"]*)['"]/g
const TESTS_ROOT = `skills-tests-${process.getuid?.() ?? 'user'}`

const runModule = (TMPDIR, source) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env: { ...process.env, TMPDIR } })

const runScript = (TMPDIR, end = '') =>
  runModule(TMPDIR, `
    import { chmodSync, writeFileSync } from 'node:fs'
    import { tempDir } from ${HELPER_LITERAL}
    const made = ['a-', 'b-'].map(prefix => tempDir(prefix))
    for (const dir of made) writeFileSync(dir + '/file', '')
    process.stdout.write(made[0])
    ${end}
  `)

const leftIn = TMPDIR => readdirSync(TMPDIR, { recursive: true }).filter(path => path !== TESTS_ROOT)

const listTracked = (...patterns) =>
  execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', ...patterns], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)

const readRepoFile = file => readFileSync(join(ROOT, file), 'utf8')

const listScripts = () => listTracked('*.mjs', '*.cjs', '*.js').filter(file => file !== GUARD)

test('a process removes every temp folder it made, even when it throws', () => {
  const tmp = tempDir('temp-dir-')
  for (const [end, status] of [['', 0], ['throw new Error("broken")', 1]]) {
    const run = runScript(tmp, end)
    assert.equal(run.status, status, run.stderr)
    assert.ok(run.stdout.startsWith(join(tmp, TESTS_ROOT)))
    assert.deepEqual(leftIn(tmp), [])
  }
})

test('the folders of a killed process are removed by the next one', () => {
  const tmp = tempDir('temp-dir-')
  const killed = runScript(tmp, 'process.kill(process.pid, "SIGKILL")')
  assert.equal(killed.signal, 'SIGKILL')
  assert.ok(existsSync(killed.stdout))
  assert.equal(runScript(tmp).status, 0)
  assert.deepEqual(leftIn(tmp), [])
})

test('the folders of running processes and entries no process made are kept', () => {
  const tmp = tempDir('temp-dir-')
  const kept = [`${process.pid}-a`, '1-a', '0-a', 'notes', '999999999', 'notes-999999999-a'].map(name => join(tmp, TESTS_ROOT, name))
  for (const dir of kept) mkdirSync(dir, { recursive: true })
  assert.equal(runScript(tmp).status, 0)
  assert.deepEqual(kept.filter(existsSync), kept)
})

test('a root that links to another folder is refused and nothing there is removed', () => {
  const tmp = tempDir('temp-dir-')
  const elsewhere = tempDir('temp-dir-')
  const theirs = join(elsewhere, '999999999-a')
  mkdirSync(theirs)
  symlinkSync(elsewhere, join(tmp, TESTS_ROOT))
  const run = runScript(tmp)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /is not a folder of this user/)
  assert.ok(existsSync(theirs))
})

test('a root of another user is refused and nothing there is removed', { skip: !process.getuid }, () => {
  const tmp = tempDir('temp-dir-')
  const otherUid = process.getuid() + 1
  const theirs = join(tmp, `skills-tests-${otherUid}`, '999999999-a')
  mkdirSync(theirs, { recursive: true })
  const run = runModule(tmp, `process.getuid = () => ${otherUid}; await import(${HELPER_LITERAL})`)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /is not a folder of this user/)
  assert.ok(existsSync(theirs))
})

test('a platform without user ids gets a root and removes its folders', () => {
  const tmp = tempDir('temp-dir-')
  const run = runModule(tmp, `process.getuid = undefined; (await import(${HELPER_LITERAL})).tempDir('a-')`)
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(readdirSync(tmp, { recursive: true }), ['skills-tests-user'])
})

test('only its user can open the root', { skip: !process.getuid }, () => {
  const tmp = tempDir('temp-dir-')
  assert.equal(runScript(tmp).status, 0)
  assert.equal(statSync(join(tmp, TESTS_ROOT)).mode & 0o777, 0o700)
})

test('a worker that exits keeps the folders of the main thread', () => {
  const run = runModule(tempDir('temp-dir-'), `
    import { existsSync } from 'node:fs'
    import { once } from 'node:events'
    import { Worker } from 'node:worker_threads'
    import { tempDir } from ${HELPER_LITERAL}
    const made = tempDir('a-')
    await once(new Worker(${JSON.stringify(SOURCE)}), 'exit')
    process.stdout.write(String(existsSync(made)))
  `)
  assert.equal(run.stdout, 'true', run.stderr)
})

test('a link inside a removed folder is removed without its target', () => {
  const tmp = tempDir('temp-dir-')
  const target = tempDir('temp-dir-')
  writeFileSync(join(target, 'file'), '')
  const run = runModule(tmp, `
    import { symlinkSync } from 'node:fs'
    import { tempDir } from ${HELPER_LITERAL}
    symlinkSync(${JSON.stringify(target)}, tempDir('a-') + '/link')
  `)
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(leftIn(tmp), [])
  assert.ok(existsSync(join(target, 'file')))
})

test('a process that makes no temp folder exits quietly', () => {
  const run = runModule(tempDir('temp-dir-'), `import ${HELPER_LITERAL}`)
  assert.equal(run.stderr, '')
  assert.equal(run.status, 0)
})

test('a folder that cannot be removed is reported and fails no run', { skip: process.getuid?.() === 0 }, t => {
  const tmp = tempDir('temp-dir-')
  const locked = runScript(tmp, 'chmodSync(made[0], 0o500)')
  t.after(() => chmodSync(locked.stdout, 0o700))
  assert.equal(locked.status, 0)
  assert.match(locked.stderr, /^temp-dir: E/)
  const next = runScript(tmp)
  assert.equal(next.status, 0)
  assert.match(next.stderr, /^temp-dir: E/)
})

test('every test file gets its temp folders from tempDir', () => {
  const offenders = listScripts().filter(file => {
    const source = readRepoFile(file)
    return IS_TEST.test(source) && /mkdtemp|mktemp/.test(source)
  })
  assert.deepEqual(offenders, [], 'use tempDir from the temp-dir.cjs next to the test')
})

test('only tests use temp-dir.cjs, each the one of its own folder, so it runs in an installed skill', () => {
  const uses = listScripts().flatMap(file => {
    const source = readRepoFile(file)
    return [...source.matchAll(HELPER_PATH)].map(([, path]) => ({ file, path, isTest: IS_TEST.test(source) }))
  })
  assert.ok(uses.length > 0)
  const offenders = uses.filter(({ file, path, isTest }) =>
    !isTest || path !== './temp-dir.cjs' || !existsSync(join(ROOT, dirname(file), path)))
  assert.deepEqual(offenders, [])
})

test('every copy of temp-dir.cjs matches the one in plugins', () => {
  const copies = listTracked('*temp-dir.cjs')
  assert.ok(copies.length > 1)
  const source = readFileSync(SOURCE, 'utf8')
  assert.deepEqual(copies.filter(file => readRepoFile(file) !== source), [])
})
