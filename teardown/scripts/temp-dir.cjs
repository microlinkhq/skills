'use strict'

const { randomUUID } = require('node:crypto')
const { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const UID = process.getuid?.()
const ROOT = join(tmpdir(), `skills-tests-${UID ?? 'user'}`)
const OWN = join(ROOT, `${process.pid}-${randomUUID().slice(0, 8)}`)
const OWNER_PID = /^(\d+)-/

const isRunning = pid => {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    return error.code === 'EPERM'
  }
}

const remove = dir => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    process.stderr.write(`temp-dir: ${error.message}\n`)
  }
}

const assertOwnFolder = dir => {
  const stats = lstatSync(dir)
  if (!stats.isDirectory() || (UID !== undefined && stats.uid !== UID)) {
    throw new Error(`temp-dir: ${dir} is not a folder of this user`)
  }
}

mkdirSync(ROOT, { recursive: true, mode: 0o700 })
assertOwnFolder(ROOT)
for (const name of readdirSync(ROOT)) {
  const pid = name.match(OWNER_PID)?.[1]
  if (pid && !isRunning(Number(pid))) remove(join(ROOT, name))
}
process.on('exit', () => remove(OWN))

exports.tempDir = prefix => {
  mkdirSync(OWN, { recursive: true })
  return mkdtempSync(join(OWN, prefix))
}
