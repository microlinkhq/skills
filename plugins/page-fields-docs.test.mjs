import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { documentedTools } from './smoke-mcp.mjs'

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

const removedTools = () => pageFieldRows().flatMap(cells => cells.at(-1).match(/microlink_[a-z]+/g) ?? [])

const newFields = () => pageFieldRows()
  .filter(cells => !/microlink_[a-z]+/.test(cells.at(-1)))
  .flatMap(([option]) => option.split(':')[0].match(/[a-z]+/g))

test('the page fields table names each removed tool once', () => {
  const tools = removedTools()
  assert.equal(tools.length, REMOVED_TOOL_COUNT)
  assert.equal(new Set(tools).size, REMOVED_TOOL_COUNT)
})

test('the plugin names no removed tool, which would fail the smoke test of a 3.0.0 pin', () => {
  const documented = documentedTools()
  assert.deepEqual(removedTools().filter(tool => documented.has(tool)), [])
})

test('the bundled skill names every page field', () => {
  const [, fields] = read('microlink/SKILL.md').match(/ask `microlink_extract` for all of them in one call, each as `true`: (.*?) for the technologies\./)
  const missing = [...removedTools().map(tool => tool.replace('microlink_', '')), ...newFields()]
    .filter(field => !new RegExp(`\\b${field}\\b`).test(fields))
  assert.deepEqual(missing, [])
})

test('the skills agree on which page fields get their own truncation flag', () => {
  const names = text => text.match(/`[a-z]+`/g).map(name => name.slice(1, -1))
  const [, flagged] = read('microlink-mcp/SKILL.md').match(/When the call asks for (.*?), an answer over the size limit/)
  const [, unflagged] = read('microlink/SKILL.md').match(/`microlink_extract` with any page field but (.*?) \(`linksTruncated`\)/)
  const options = [...removedTools().map(tool => tool.replace('microlink_', '').replace('technologies', 'insights')), ...newFields()]
  assert.deepEqual([...names(flagged), ...names(unflagged)].sort(), options.sort())
})
