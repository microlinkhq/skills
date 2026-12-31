import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const section = (file, heading) => {
  const text = read(file)
  const start = text.indexOf(`\n${heading}`)
  assert.notEqual(start, -1, `${file} has no ${heading}`)
  const level = heading.split(' ')[0]
  const end = text.indexOf(`\n${level} `, start + 1)
  return text.slice(start, end === -1 ? undefined : end)
}

const lineWith = marker => read('microlink/SKILL.md').split('\n').find(line => line.includes(marker))

const texts = () => ({
  sdk: section('microlink/SKILL.md', '### crawl(url, options)'),
  http: section('microlink-api/api-reference.md', '## crawl'),
  mcp: section('microlink-mcp/SKILL.md', '### Many pages of a site'),
  httpRow: lineWith('| `crawl` | `crawl.limit`'),
  mcpLine: lineWith('call `microlink_crawl`')
})

test('every text on crawl says that limit is required and that start=false never pays', () => {
  for (const [name, text] of Object.entries(texts())) {
    assert.match(text, /required/, name)
    assert.match(text, /start(: |=)false/, name)
    assert.match(text, /never (starts|pays)/, name)
  }
})

test('every section says that a changed option pays for another crawl', () => {
  const { sdk, http, mcp } = texts()
  assert.match(sdk, /any other change pays for a new crawl/)
  assert.match(http, /Any other change starts another crawl, which pays for every page/)
  assert.match(mcp, /Change no other argument: that starts another crawl/)
})

test('no section promises that a crawl waits until the quota resets', () => {
  const { sdk, http, mcp } = texts()
  for (const text of [sdk, http, mcp]) {
    const line = text.split('\n').find(line => /can expire before the quota resets/.test(line))
    assert.match(line, /start(: |=)false/)
    assert.match(line, /pays for every page/)
  }
})

test('the SDK and HTTP sections give the same number of days that a crawl is kept', () => {
  const { sdk, http } = texts()
  const daysIn = text => text.match(/up to (\d+) days after the end/)[1]
  assert.equal(daysIn(sdk), daysIn(http))
})

test('every section says what can be missing from an ended crawl', () => {
  const { sdk, http, mcp } = texts()
  for (const text of [sdk, http, mcp]) {
    assert.match(text, /`stopped`/)
    assert.match(text, /`truncated`/)
    assert.match(text, /ECRAWLNOTFOUND/)
  }
})

test('no text sends start=false before the crawl started', () => {
  const { http, httpRow, mcp, mcpLine } = texts()
  assert.match(http, /When `started` was `false`, send it without `crawl\.start`/)
  assert.match(httpRow, /When `data\.crawl\.started` was `false`, send it without `crawl\.start`/)
  assert.match(mcp, /the crawl is not started yet, repeat the same call without `start: false`/)
  assert.match(mcpLine, /While `hint` says that the crawl is not started yet, repeat it as it was/)
})

test('every text on the cost of a page excepts the edge cache', () => {
  const { sdk, http, mcp, mcpLine } = texts()
  for (const text of [sdk, http, mcp, mcpLine]) assert.match(text, /except pages served from the edge cache/)
})

test('the SDK and MCP sections name both codes of a spent quota', () => {
  const { sdk, mcp } = texts()
  for (const text of [sdk, mcp]) assert.match(text, /`ERATE` or `ECREDITS`/)
})

test('the SDK and HTTP sections say that a crawl with no page that worked is kept 24 hours', () => {
  const { sdk, http } = texts()
  for (const text of [sdk, http]) assert.match(text, /A crawl where no page worked is kept 24 hours after its end/)
})

test('the MCP section tells a cut page from cut pages by the cursor field', () => {
  const { mcp } = texts()
  assert.match(mcp, /`pagesTruncated: true` with no `cursor` field/)
  assert.match(mcp, /With a `cursor` field, `null` too, one page was too long/)
})

test('the microlink skill is found when the task is to read all the pages of a site', () => {
  assert.match(read('microlink/SKILL.md'), /^description: .*all of them \(crawl\)/m)
})
