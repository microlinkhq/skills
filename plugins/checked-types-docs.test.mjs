import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const ENUM_RULE = /\[['"]enum['"]|type\.0=enum/
const TEXT_ATTR = /`enum` and `pattern`[^\n]*`(attr: 'text'|attr=text|"attr": "text")`/
const KEYLESS_SEARCH = /a search \(`EINTEGRATION`\)[^.]*`reason: "api_key_required"`|`reason: "api_key_required"`[^.]*a search \(`EINTEGRATION`\)/

const skillDocs = () => fs.readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'SKILL.md')))
  .flatMap(entry => fs.readdirSync(path.join(root, entry.name), { recursive: true })
    .filter(file => file.endsWith('.md'))
    .map(file => path.join(entry.name, file)))

test('every doc that shows an enum rule says to read enum and pattern as text', () => {
  const docs = skillDocs().filter(file => ENUM_RULE.test(read(file)))
  assert.notDeepEqual(docs, [])
  assert.deepEqual(docs.filter(file => !TEXT_ATTR.test(read(file))), [])
})

test('every doc that explains upgrade_required says a search without a key answers api_key_required', () => {
  const docs = skillDocs().filter(file => read(file).includes('`reason: "upgrade_required"`') && read(file).includes('`EINTEGRATION`'))
  assert.notDeepEqual(docs, [])
  assert.deepEqual(docs.filter(file => !KEYLESS_SEARCH.test(read(file))), [])
})
