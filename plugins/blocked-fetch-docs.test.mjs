import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { REPO_ROOT } from './sync.mjs'

const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

const SKILL = 'microlink/SKILL.md'
const MCP_SKILL = 'microlink-mcp/SKILL.md'
const API_SKILL = 'microlink-api/SKILL.md'
const API_REFERENCE = 'microlink-api/api-reference.md'
const DOCS = [SKILL, MCP_SKILL, API_SKILL, API_REFERENCE]

const lineStarting = (file, start) => {
  const line = read(file).split('\n').find(candidate => candidate.startsWith(start))
  assert.ok(line, `${file}: ${start}`)
  return line
}

test('the skills that run Microlink call it when a fetcher is blocked, and never past a login or paywall', () => {
  for (const file of [SKILL, MCP_SKILL]) {
    assert.match(read(file), /WebFetch, curl or another fetcher is blocked on a public page/)
    assert.match(read(file), /Never use it to get past a login or paywall/)
  }
  assert.match(lineStarting(SKILL, 'description: '), /a page that blocks WebFetch, curl or another fetcher/)
})

test('no skill asks for a paid plan to get a proxy', () => {
  for (const file of DOCS) {
    assert.doesNotMatch(read(file), /(proxy|EPROXY\w*)[^.|\n]*(needs? a (Pro|paid) plan|requires Pro|Send (it )?with a Pro key)/i, file)
  }
  assert.match(lineStarting(API_REFERENCE, '| EPROXY          |'), /the free one works/)
  assert.match(lineStarting(SKILL, '| `EHEADERS` / `EPROXY`'), /a free development key works/)
})

test('the Pro-only headings say a free key is enough', () => {
  for (const file of [API_SKILL, API_REFERENCE]) {
    assert.match(read(file), /Pro-[Oo]nly[^\n]*\n\nPro means the `pro\.microlink\.io` endpoint: these need an API key, and the free one works\./, file)
  }
})

test('a walled screenshot or PDF is told to set a proxy', () => {
  assert.match(lineStarting(SKILL, '| `EPROXYNEEDED` |'), /A screenshot or PDF does not, so set `proxy\.location` there/)
  assert.match(lineStarting(API_REFERENCE, '| EPROXYNEEDED    |'), /a screenshot or PDF: set `proxy\.location`/)
})

test('a product page goes to the product option, not a pasted rule', () => {
  const bullet = lineStarting(SKILL, '- **Prices, variants or stock on a product page**')
  assert.match(bullet, /`microlink_extract` with `product: true`/)
  assert.match(bullet, /needs an API key; the free one works/)
  assert.doesNotMatch(bullet, /querySelectorAll/)
})

test('the firewall trigger names every code parameter that travels as plain text', () => {
  for (const [file, start] of [
    [SKILL, '| `EFATALCLIENT`'],
    [SKILL, 'Success is `{ data }`'],
    [MCP_SKILL, 'Failure: MCP `isError`'],
    [API_REFERENCE, '| EFATALCLIENT']
  ]) {
    assert.match(lineStarting(file, start), /`evaluate`, a `type` function, `scripts` or `modules`/, `${file}: ${start}`)
  }
})
