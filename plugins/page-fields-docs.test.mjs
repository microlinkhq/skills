import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const REMOVED_TOOL_COUNT = 12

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

test('the bundled skill names no removed tool, which would fail the smoke test of a 3.0.0 pin', () => {
  const skill = read('microlink/SKILL.md')
  const named = removedTools().filter(tool => new RegExp(`\\b${tool}\\b`).test(skill))
  assert.deepEqual(named, [])
})

test('the bundled skill names the field that replaces each removed tool', () => {
  const [, fields] = read('microlink/SKILL.md').match(/ask `microlink_extract` for all of them in one call, each as `true`: (.*?) for the technologies\./)
  const missing = removedTools()
    .map(tool => tool.replace('microlink_', ''))
    .filter(field => !new RegExp(`\\b${field}\\b`).test(fields))
  assert.deepEqual(missing, [])
})
