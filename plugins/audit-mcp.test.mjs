import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const AUDIT = path.join(import.meta.dirname, 'audit-mcp.mjs')

const FAKE_NPM = `#!/bin/sh
case "$1" in
  install) exit "\${FAKE_INSTALL_STATUS:-0}" ;;
  audit) echo "fake advisory report"; exit "\${FAKE_AUDIT_STATUS:-0}" ;;
esac
exit 2
`

const runAudit = (t, env) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const bin = path.join(root, 'bin')
  const tmp = path.join(root, 'tmp')
  fs.mkdirSync(bin)
  fs.mkdirSync(tmp)
  fs.writeFileSync(path.join(bin, 'npm'), FAKE_NPM, { mode: 0o755 })
  const result = spawnSync(process.execPath, [AUDIT], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TMPDIR: tmp, ...env }
  })
  return { ...result, leftovers: fs.readdirSync(tmp) }
}

test('a clean audit passes and names the pinned package', t => {
  const { status, stdout, leftovers } = runAudit(t, {})
  assert.equal(status, 0)
  assert.match(stdout, /@microlink\/mcp@\d+\.\d+\.\d+: no high or critical advisories/)
  assert.deepEqual(leftovers, [])
})

test('advisories fail the audit, print the report and say how to fix it', t => {
  const { status, stdout, stderr, leftovers } = runAudit(t, { FAKE_AUDIT_STATUS: '1' })
  assert.equal(status, 1)
  assert.match(stdout, /advisories found/)
  assert.match(stdout, /fake advisory report/)
  assert.match(stderr, /node plugins\/sync\.mjs --mcp-version <version>/)
  assert.deepEqual(leftovers, [])
})

test('a failed install fails the audit without leaving its temp folder behind', t => {
  const { status, stderr, leftovers } = runAudit(t, { FAKE_INSTALL_STATUS: '1' })
  assert.equal(status, 1)
  assert.match(stderr, /npm install @microlink\/mcp@\d+\.\d+\.\d+ failed/)
  assert.deepEqual(leftovers, [])
})
