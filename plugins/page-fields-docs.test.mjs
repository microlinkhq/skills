import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const REMOVED_TOOL_COUNT = 12
const SMOKE_TESTED_DIRS = ['plugins/microlink/skills', 'plugins/microlink/commands']

const smokeTestedFiles = () =>
  SMOKE_TESTED_DIRS.flatMap(dir =>
    fs
      .readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
  )

const pageFieldRows = () => {
  const [, section] = read('microlink-mcp/SKILL.md').split('### Page fields\n')
  const [table] = section.split('\n### ')
  return table
    .split('\n')
    .filter(line => line.startsWith('| `'))
    .map(line => line.split(' | '))
}

const removedTools = () => pageFieldRows().flatMap(cells => cells.at(-1).match(/microlink_[a-z]+/g))

test('the page fields table names each removed tool once', () => {
  const tools = removedTools()
  assert.equal(tools.length, REMOVED_TOOL_COUNT)
  assert.equal(new Set(tools).size, REMOVED_TOOL_COUNT)
})

test('the plugin names no removed tool, which would fail the smoke test of a 3.0.0 pin', () => {
  const removed = new RegExp(`\\b(${removedTools().join('|')})\\b`, 'g')
  const named = smokeTestedFiles().flatMap(file => (read(file).match(removed) ?? []).map(tool => `${file}: ${tool}`))
  assert.deepEqual(named, [])
})

test('the bundled skill names the field that replaces each removed tool', () => {
  const [, fields] = read('microlink/SKILL.md').match(/ask `microlink_extract` for all of them in one call, each as `true`: (.*?) for the technologies\./)
  const missing = removedTools()
    .map(tool => tool.replace('microlink_', ''))
    .filter(field => !new RegExp(`\\b${field}\\b`).test(fields))
  assert.deepEqual(missing, [])
})
