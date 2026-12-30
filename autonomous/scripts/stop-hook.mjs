import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { workLeft } from './lib.mjs'

const STATE_FILE = 'autonomous/state.json'

const readJson = path => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

const runIn = dir => {
  try {
    const path = execFileSync('git', ['rev-parse', '--git-path', STATE_FILE], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return { dir, state: readJson(resolve(dir, path)) }
  } catch {
    return null
  }
}

const { session_id: session, cwd } = readJson(0) ?? {}
const owned = session && [cwd, process.env.CLAUDE_PROJECT_DIR].map(runIn).find(run => run?.state?.session === session)
const left = owned ? workLeft(owned.state) : []

if (left.length) {
  const reason = [
    `This autonomous run is not over: ${left.join('; ')}.`,
    'Go on with it in this turn.',
    `If the user told you to stop, or everything left needs them, run \`cd "${owned.dir}" && node "${join(import.meta.dirname, 'run.mjs')}" pause\`, then say where things stand.`
  ].join(' ')
  console.log(JSON.stringify({ decision: 'block', reason }))
}
