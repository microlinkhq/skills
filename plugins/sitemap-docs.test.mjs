import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const METHOD_DOCS = ['microlink-api/api-reference.md', 'microlink/SKILL.md', 'microlink-mcp/SKILL.md']

const section = (file, heading) => {
  const text = read(file)
  const start = text.indexOf(`\n${heading}`)
  assert.notEqual(start, -1, `${file} has no ${heading}`)
  const level = heading.split(' ')[0]
  const end = text.indexOf(`\n${level} `, start + 1)
  return text.slice(start, end === -1 ? undefined : end)
}

const sections = () => [
  section('microlink-api/api-reference.md', '## sitemap'),
  section('microlink/SKILL.md', '### sitemap(url, options)'),
  section('microlink-mcp/SKILL.md', '### Pages of a site')
]

test('every sitemap section says what the url covers', () => {
  for (const [index, text] of sections().entries()) {
    assert.match(text, /A `url` with a path lists only that page and the ones under it/, METHOD_DOCS[index])
    assert.match(text, /ends in `\.xml` or `\.txt`, with or without `\.gz`, is read as the only sitemap/, METHOD_DOCS[index])
    assert.match(text, /Pages of another host are never listed/, METHOD_DOCS[index])
  }
})

test('every sitemap section gives the limits of include and exclude', () => {
  for (const [index, text] of sections().entries()) {
    assert.match(text, /up to 20/, METHOD_DOCS[index])
    assert.match(text, /no `\?` or `#`/, METHOD_DOCS[index])
  }
})

test('the sitemap sources are read in order, not all of them', () => {
  assert.match(sections()[0], /`robots\.txt` names, else `\/sitemap\.xml`, else `\/sitemap-index\.xml`/)
})

test('the SDK does not promise a request count, or a timeout code for a blocked list', () => {
  const [, sdk] = sections()
  assert.match(sdk, /about 8 MB, so 120,000 pages cost 3 requests or more/)
  assert.match(sdk, /when the time ran out/)
  assert.match(sdk, /Next to `function`, `sitemap` is an argument of your function/)
})

test('every raw HTTP retry of a sitemap says what to do with detach', () => {
  assert.match(sections()[0], /repeat it once, fresh as above \(`force=true`, or another `sitemap\.limit` with `detach`\)/)
  const row = read('microlink/SKILL.md').split('\n').find(line => line.startsWith('| `sitemap` |'))
  assert.match(row, /With `detach`, which refuses `force`, change `\.limit`/)
})

test('every place that documents a sitemap answer says that errors mean missing pages', () => {
  const lines = read('microlink/SKILL.md').split('\n')
  const httpRow = lines.find(line => line.startsWith('| `sitemap` |'))
  const assistant = lines.find(line => line.includes('call `microlink_sitemap`'))
  for (const text of [...sections(), httpRow, assistant]) assert.match(text, /pages can be missing/)
  for (const text of [...sections().filter((_, index) => index !== 1), httpRow, assistant]) assert.match(text, /ends? in `TIMEOUT`/)
})

test('the MCP skill lists microlink_sitemap among its tools', () => {
  assert.match(section('microlink-mcp/SKILL.md', '## Tools'), /^\| `microlink_sitemap` \|/m)
  assert.match(read('microlink-mcp/SKILL.md'), /`microlink_sitemap` and the site tools take only `force`/)
})

test('the microlink skill is found when the task is to list the pages of a site', () => {
  assert.match(read('microlink/SKILL.md'), /^description: .*list of pages of a site \(sitemap\)/m)
})
