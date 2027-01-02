import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { section, skillDocs } from './skill-docs.mjs'

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000
const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const lineWith = marker => read('microlink/SKILL.md').split('\n').find(line => line.includes(marker))

const texts = () => ({
  sdk: section('microlink/SKILL.md', '### crawl(url, options)'),
  http: section('microlink-api/api-reference.md', '## crawl'),
  mcp: section('microlink-mcp/SKILL.md', '### Many pages of a site'),
  httpRow: lineWith('| `crawl` | `crawl.limit`'),
  mcpLine: lineWith('call `microlink_crawl`')
})

test('each section stops at the next heading of its level', () => {
  const { sdk, http, mcp } = texts()
  assert.equal(sdk.match(/^### /gm).length, 1)
  assert.equal(http.match(/^## /gm).length, 1)
  assert.equal(mcp.match(/^### /gm).length, 1)
})

const assertPhrases = phrases => {
  const all = texts()
  for (const [name, expected] of Object.entries(phrases)) {
    for (const phrase of expected) assert.ok(all[name].includes(phrase), `${name}: ${phrase}`)
  }
}

test('every text on crawl says that limit is required', () => {
  assertPhrases({
    sdk: ['so `limit` is required'],
    http: ['`crawl.limit` (number, required'],
    mcp: ['`limit` (required'],
    httpRow: ['`crawl.limit` (required'],
    mcpLine: ['`limit` is required']
  })
})

test('every text on crawl says that reading with start=false never pays', () => {
  assertPhrases({
    sdk: ['`start: false` only reads: it never starts a crawl'],
    http: ['`false` only checks or reads, so it never starts nor pays for a crawl', 'send the same call with `crawl.start=false`'],
    mcp: ['repeat the call with `start: false`, which never starts nor pays for a crawl'],
    httpRow: ['send the same call with `crawl.start=false`, which never pays for a new crawl'],
    mcpLine: ['repeat the call with `start: false`, which never pays for a new crawl']
  })
})

test('every section says that a changed option names another crawl, which only a starting call pays', () => {
  assertPhrases({
    sdk: ['any other change names another crawl, which a call without `start: false` starts and pays for'],
    http: ['Any other change names another crawl: a call without `crawl.start=false` starts it, and pays for every page'],
    mcp: ['Only `start`, `pageSize`, `cursor` and `ttl` can change: any other change names another crawl, which a call without `start: false` starts and pays for']
  })
})

test('every polling text says that a first call can answer an ended crawl', () => {
  assertPhrases({
    http: ['the first call answers `200` with its pages'],
    mcp: ['On a crawl that already ended it answers `status: "ended"` at once'],
    httpRow: ['A first call on a crawl that already ended answers `200`'],
    mcpLine: ['On a crawl that already ended it answers `status: "ended"` at once']
  })
  assert.match(read('microlink-api/SKILL.md'), /after a `202` while it runs/)
})

test('the MCP line follows the hint on cut pages before the cursor', () => {
  assertPhrases({ mcpLine: ['When an ended answer has `pagesTruncated: true`, do what `hint` says before you follow `cursor`'] })
})

test('no section promises that a crawl waits until the quota resets', () => {
  const { sdk, http, mcp } = texts()
  for (const text of [sdk, http, mcp]) {
    const line = text.split('\n').find(line => /can expire before the quota resets/.test(line))
    assert.match(line, /start(: |=)false/)
    assert.match(line, /pays for every page/)
  }
})

test('every section says that a crawl is kept from its end, never from its first read', () => {
  const kept = 'until `expiresAt`: the `ttl` of the call that started the crawl, counted from its end, or 24 hours without one'
  const setByFirstCall = ['never later than 30 days and 1 hour after the crawl started', 'Reading them, a webhook or a later call with another `ttl` does not move it']
  assertPhrases({
    sdk: [kept, ...setByFirstCall, 'Until then the same call gives the same pages, and there is no way to ask for new ones', 'After that, the same call without `start: false` starts a new crawl and pays for it'],
    http: [kept, ...setByFirstCall, 'There is no fresh run while one is kept', 'After that, the same call without `crawl.start=false` starts a new crawl and pays for it'],
    mcp: ['until `expiresAt`: the `ttl` of the call that started the crawl, counted from its end, or 24 hours without one', 'never later than 30 days and 1 hour after the crawl started', 'Until then the same call gives the same pages', 'this call paid for no page', 'A `ttl` in the first call that outlasts the wait avoids that', '`ttl` (how long the pages are kept, such as `7d`, new in 4.5.0, needs a key)']
  })
  for (const file of skillDocs()) assert.doesNotMatch(read(file), /after the first read|28 days after the end/, file)
  const { sdk, http, mcp } = texts()
  for (const text of [sdk, http, mcp]) assert.doesNotMatch(text, /first read|28 days|no page worked|at least 24 hours/i)
})

test('the HTTP example expires 24 hours after its crawl ended', () => {
  const time = field => Date.parse(texts().http.match(new RegExp(`"${field}": "([^"]+)"`))[1])
  assert.equal(time('expiresAt') - time('endedAt'), DAY_IN_MILLISECONDS)
})

test('the HTTP and MCP sections say that a cursor reads only the crawl that returned it', () => {
  assertPhrases({
    http: ['or the `cursor` is of a crawl that expired, even when the same crawl ran again, which you then read from its first page'],
    mcp: ['the crawl that returned it can also have expired, even when the same crawl ran again, which you then read with `start: false` and no `cursor`']
  })
})

test('every section says what can be missing from an ended crawl', () => {
  assertPhrases({
    sdk: ['When `stopped` or `truncated` is set, say that pages are missing', 'rejects with `ECRAWLNOTFOUND`'],
    http: ['`stopped`: `null`, `quota`', '`truncated`: the site has, or may have, pages that are not in the crawl', '`ECRAWLNOTFOUND` (404)'],
    mcp: ['`stopped` (`quota`, `time` or `error`) and `truncated` mean that pages are missing or can be: say so', '`ECRAWLNOTFOUND`: there is no crawl']
  })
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

test('the SDK and HTTP sections say how to keep the pages when the quota runs out', () => {
  const { sdk, http } = texts()
  for (const text of [sdk, http]) assert.match(text, /A `ttl` in the first call that outlasts the wait avoids that, and so does .*webhook.* for the pages that fit in its post\. Both need a key/)
})

test('the SDK section bounds the wait between checks by the ttl', () => {
  assertPhrases({ sdk: ['never more than half the `ttl`'] })
})

test('the SDK section says that a longer ttl needs a key', () => {
  assertPhrases({ sdk: ["send a longer `ttl` in the first call, with an `apiKey`: `{ limit: 50, ttl: '7d' }`"] })
})

test('the SDK section says what await and a loop do on a crawl with a webhook', () => {
  assert.match(texts().sdk, /A crawl that already ended resolves its pages/)
  assert.match(texts().sdk, /a loop over a crawl that has not ended throws `EDETACHED`/)
})

test('the SDK section does not date a running crawl with expiresAt', () => {
  assert.match(texts().sdk, /the crawl is kept for its `ttl` after it ends, 24 hours without one/)
  assert.doesNotMatch(texts().sdk, /kept until its `expiresAt`/)
})

test('the MCP section tells a cut page from cut pages by the cursor field', () => {
  const { mcp } = texts()
  assert.match(mcp, /`pagesTruncated: true` with no `cursor` field/)
  assert.match(mcp, /With a `cursor` field, `null` too, one page was too long/)
})

test('the microlink skill is found when the task is to read all the pages of a site', () => {
  assert.match(read('microlink/SKILL.md'), /^description: .*all of them \(crawl\)/m)
})

test('every section says where `depth` follows links, and that `total` is final only at the end', () => {
  assertPhrases({
    sdk: ['on the same site and under the path of `url`', 'follows them two levels from `url` and from the pages of the sitemap', 'is final only once it ended'],
    http: ['starts from the page at `url` and the listed pages', 'on the same site, and under the path of `url`', '`total` is final only in the `200`'],
    mcp: ['on the same site and under the path of `url`', 'follows them two levels from `url` and from the pages of the sitemap', 'is final only with `status: "ended"`']
  })
})

test('the SDK and HTTP sections keep the one-page limit of a site without a sitemap to a crawl without `depth`', () => {
  assertPhrases({
    sdk: ['Without `depth`, when no sitemap could be read', 'use `depth` 2 or more', 'Without a sitemap, the pages that `url` links to are the first level, so 1 reads no further'],
    http: ['Without `crawl.depth`, when no sitemap could be read', 'send `crawl.depth` of `2` or more, since `1` only adds the page at `url`'],
    mcp: ['Set it in the first call when the site has no sitemap (2 or more)', 'Without a sitemap, the pages that `url` links to are the first level, so 1 reads no further']
  })
})

test('the MCP texts say how to keep a crawl for longer', () => {
  assertPhrases({
    mcp: [
      'Reading them or a later call with another `ttl` does not move it',
      'When the user will come back to the pages later, set `ttl` in the first call',
      'Some plans allow less than 30 days, so give the user the `expiresAt` of the ended answer',
      'the crawl is kept for its `ttl` after it ends, 24 hours without one'
    ],
    mcpLine: [
      'To read the pages more than 24 hours after the crawl ends, pass `ttl` in the first call (from 4.5.0, with a key)',
      'It does not extend a crawl that already ended, and some plans allow less, so give the user the `expiresAt` of the ended answer'
    ]
  })
  const skill = read('microlink-mcp/SKILL.md')
  assert.ok(skill.includes('`microlink_crawl` only `ttl`'))
  assert.ok(skill.includes('`crawl(url, { limit, depth, ttl })`'))
})

test('every text that lists the options of a crawl has `depth`', () => {
  assertPhrases({
    sdk: ['`depth` (a whole number, 1 to 5'],
    http: ['`crawl.depth` (whole number, 1 to `5`)'],
    mcp: ['`depth` (a whole number, 1 to 5'],
    httpRow: ['`crawl.depth` (a whole number, 1 to 5']
  })
  assert.match(read('microlink/SKILL.md'), /^npx microlink\.io crawl .*--depth=2$/m)
})

const listsCrawlOptions = line =>
  line.includes('crawl(url, {') ||
  [/crawl/, /`(crawl\.)?limit\b/, /`(crawl\.)?include\b/].every(pattern => pattern.test(line))

test('every line of a skill that lists the options of a crawl names `depth`', () => {
  const lines = skillDocs().flatMap(file => read(file).split('\n').filter(listsCrawlOptions))
  for (const shape of ['crawl(url, {', '`crawl.limit`', '`limit`']) assert.ok(lines.some(line => line.includes(shape)), shape)
  for (const line of lines) assert.match(line, /\bdepth\b/)
})

test('every section says what `depth` does with the page at `url`', () => {
  assertPhrases({
    sdk: ['`include` and `exclude` do not leave out the page at `url`', 'A sitemap file as `url` is not read as a page, and sets no path'],
    http: ['`crawl.include` and `crawl.exclude` do not leave out the page at `url`', 'A sitemap file as `url` is not read as a page, and sets no path'],
    mcp: ['`include` and `exclude` do not leave out the page at `url`', 'A sitemap file as `url` is not read as a page, and sets no path']
  })
})

test('the SDK and HTTP sections give every reason for `truncated` with `depth`', () => {
  const reasons = ['left a page or a link out', 'when `errors` names a part that could not be listed', 'when the links of a page were lost', 'when the crawl stopped before it followed them']
  assertPhrases({
    sdk: [...reasons, 'never because of `depth`'],
    http: [...reasons, 'never because of `crawl.depth`']
  })
})

test('the HTTP section keeps the pages read before a `robots.txt` that fails between rounds of links', () => {
  assertPhrases({ http: ['A `robots.txt` that fails only later, while `crawl.depth` follows links, keeps the pages already read and adds no more of that host'] })
})
