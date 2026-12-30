import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from './temp-dir.cjs'

const ROOT = join(import.meta.dirname, '..')
const SOURCE = join(import.meta.dirname, 'temp-dir.cjs')
const HELPER = pathToFileURL(SOURCE).href
const GUARD = 'plugins/temp-dir.test.mjs'
const TEST_FILES = ['*.test.mjs', '*.test.cjs', '*.test.js', '*/test-*.cjs', '*/test-*.mjs']
const IMPORTS_HELPER = /(?:from|require\()\s*['"]([^'"]*temp-dir[^'"]*)['"]/g
const TESTS_ROOT = `skills-tests-${process.getuid?.() ?? 'user'}`

const runModule = (TMPDIR, source) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env: { ...process.env, TMPDIR } })

const runScript = (TMPDIR, end = '') =>
  runModule(TMPDIR, `
    import { chmodSync, writeFileSync } from 'node:fs'
    import { tempDir } from '${HELPER}'
    const made = ['a-', 'b-'].map(prefix => tempDir(prefix))
    for (const dir of made) writeFileSync(dir + '/file', '')
    process.stdout.write(made[0])
    ${end}
  `)

const leftIn = TMPDIR => readdirSync(TMPDIR, { recursive: true }).filter(path => path !== TESTS_ROOT)

const gitFiles = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)

const listTracked = (...patterns) => gitFiles('ls-files', '-co', '--exclude-standard', '--', ...patterns)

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
  const kept = [String(process.pid), '1', 'notes', '0'].map(name => join(tmp, TESTS_ROOT, name))
  for (const dir of kept) mkdirSync(dir, { recursive: true })
  assert.equal(runScript(tmp).status, 0)
  assert.deepEqual(kept.filter(existsSync), kept)
})

test('a root that links to another folder is refused and nothing there is removed', () => {
  const tmp = tempDir('temp-dir-')
  const elsewhere = tempDir('temp-dir-')
  const theirs = join(elsewhere, '999999999')
  mkdirSync(theirs)
  symlinkSync(elsewhere, join(tmp, TESTS_ROOT))
  const run = runScript(tmp)
  assert.equal(run.status, 1)
  assert.match(run.stderr, /is not a folder of this user/)
  assert.ok(existsSync(theirs))
})

test('a link inside a removed folder is removed without its target', () => {
  const tmp = tempDir('temp-dir-')
  const target = tempDir('temp-dir-')
  writeFileSync(join(target, 'file'), '')
  const run = runModule(tmp, `
    import { symlinkSync } from 'node:fs'
    import { tempDir } from '${HELPER}'
    symlinkSync(${JSON.stringify(target)}, tempDir('a-') + '/link')
  `)
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(leftIn(tmp), [])
  assert.ok(existsSync(join(target, 'file')))
})

test('a process that makes no temp folder exits quietly', () => {
  const run = runModule(tempDir('temp-dir-'), `import '${HELPER}'`)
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
  const offenders = listTracked(...TEST_FILES)
    .filter(file => file !== GUARD && /mkdtemp|mktemp/.test(readFileSync(join(ROOT, file), 'utf8')))
  assert.deepEqual(offenders, [], 'use tempDir from the temp-dir.cjs next to the test')
})

test('a test imports only the temp-dir.cjs of its own folder, so it runs in an installed skill', () => {
  const imports = listTracked(...TEST_FILES).filter(file => file !== GUARD).flatMap(file =>
    [...readFileSync(join(ROOT, file), 'utf8').matchAll(IMPORTS_HELPER)].map(([, path]) => ({ file, path })))
  assert.ok(imports.length > 0)
  const offenders = imports.filter(({ file, path }) => path !== './temp-dir.cjs' || !existsSync(join(ROOT, dirname(file), path)))
  assert.deepEqual(offenders, [])
})

test('every copy of temp-dir.cjs matches the one in plugins', () => {
  const copies = listTracked('*temp-dir.cjs')
  assert.ok(copies.length > 1)
  const source = readFileSync(SOURCE, 'utf8')
  assert.deepEqual(copies.filter(file => readFileSync(join(ROOT, file), 'utf8') !== source), [])
})
