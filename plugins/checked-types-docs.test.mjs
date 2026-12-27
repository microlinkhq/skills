import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const ENUM_RULE = /\[['"]enum['"]|type\.0=enum/
const TEXT_ATTR = /`enum` and `pattern` check what `attr` reads, HTML by default: to check the text of an element, (use|set) `(attr: 'text'|attr=text|"attr": "text")`/
const SKIPPED_ATTRS = /attr(: '|=|": ")markdown['"]?`? and `"?attr(: '|=|": ")json['"]?`? skip the check/
const OLD_SERVER_PATTERN = /older than `@microlink\/mcp` 3\.4\.3 refuses the list of `enum`: write it there as `\[['"]pattern['"], ['"]\^\(S\|M\)\$['"]\]`/
const REFUSED_LIST = /list of `enum` is refused|MCP tools refuse the list of `enum`/
const KEYLESS_SEARCH = /Without an API key, a search \(`EINTEGRATION`\) has `reason: "api_key_required"`|`reason: "api_key_required"` means [^.]*a search \(`EINTEGRATION`\) ran without a key/
const WITHOUT_KEY = /without (a|an API) key/i

const saysKeylessSearchNeedsUpgrade = text => text.split(/\.\s/).some(sentence =>
  sentence.includes('`reason: "upgrade_required"`') && sentence.includes('`EINTEGRATION`') && WITHOUT_KEY.test(sentence))

const skillDocs = () => fs.readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'SKILL.md')))
  .flatMap(entry => fs.readdirSync(path.join(root, entry.name), { recursive: true })
    .filter(file => file.endsWith('.md'))
    .map(file => path.join(entry.name, file)))

const enumDocs = () => skillDocs().filter(file => ENUM_RULE.test(read(file)))

test('every doc that shows an enum rule says what enum and pattern check', () => {
  assert.notDeepEqual(enumDocs(), [])
  assert.deepEqual(enumDocs().filter(file => !TEXT_ATTR.test(read(file))), [])
  assert.deepEqual(enumDocs().filter(file => !SKIPPED_ATTRS.test(read(file))), [])
})

test('both skills that cover the MCP tools give the pattern for servers that refuse an enum list', () => {
  for (const file of ['microlink/SKILL.md', 'microlink-mcp/SKILL.md']) {
    assert.match(read(file), OLD_SERVER_PATTERN, file)
    assert.doesNotMatch(read(file), REFUSED_LIST, file)
  }
})

test('every doc that explains upgrade_required says a search without a key answers api_key_required', () => {
  const docs = skillDocs().filter(file => read(file).includes('`reason: "upgrade_required"`') && read(file).includes('`EINTEGRATION`'))
  assert.notDeepEqual(docs, [])
  assert.deepEqual(docs.filter(file => !KEYLESS_SEARCH.test(read(file))), [])
  assert.deepEqual(docs.filter(file => saysKeylessSearchNeedsUpgrade(read(file))), [])
})
