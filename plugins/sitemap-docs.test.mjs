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

const SECTIONS = [
  ['microlink-api/api-reference.md', '## sitemap'],
  ['microlink/SKILL.md', '### sitemap(url, options)'],
  ['microlink-mcp/SKILL.md', '### Pages of a site']
]

const sections = () => SECTIONS.map(([file, heading]) => ({ file, text: section(file, heading) }))

const skillLine = marker => read('microlink/SKILL.md').split('\n').find(line => line.includes(marker))

const httpRow = () => skillLine('| `sitemap` | `sitemap=true`')

test('every sitemap section says what the url covers', () => {
  for (const { file, text } of sections()) {
    assert.match(text, /A `url` with a path lists only that page and the ones under it/, file)
    assert.match(text, /ends in `\.xml` or `\.txt`, with or without `\.gz`, is read as the only sitemap/, file)
    assert.match(text, /Pages of another host are never listed/, file)
  }
})

test('every sitemap section gives the limits of include and exclude', () => {
  for (const { file, text } of sections()) {
    assert.match(text, /up to 20/, file)
    assert.match(text, /no `\?` or `#`/, file)
  }
})

test('the sitemap sources are read in order, not all of them', () => {
  assert.match(sections()[0].text, /`robots\.txt` names, else `\/sitemap\.xml`, else `\/sitemap-index\.xml`/)
})

test('the SDK does not promise a request count, or a timeout code for a blocked list', () => {
  const [, { text: sdk }] = sections()
  assert.match(sdk, /about 8 MB, so 120,000 pages cost 3 requests or more/)
  assert.match(sdk, /when the time ran out/)
  assert.match(sdk, /Next to `function`, `sitemap` is an argument of your function/)
})

test('the SDK loop example warns when the list ends short without an error', () => {
  assert.match(sections()[1].text, /read\+\+[^]*if \(list\.errors\.length > 0 \|\| read < list\.total\) console\.warn/)
})

test('every raw HTTP retry of a sitemap says what to do with detach', () => {
  assert.match(sections()[0].text, /repeat it once, fresh as above \(`force=true`, or another `sitemap\.limit` with `detach`\)/)
  assert.match(httpRow(), /With `detach`, which refuses `force`, change `\.limit`/)
})

test('every place that documents a sitemap answer says that errors mean missing pages', () => {
  const texts = [...sections().map(({ text }) => text), httpRow(), skillLine('call `microlink_sitemap`')]
  for (const text of texts) {
    assert.match(text, /pages can be missing/)
    assert.match(text, /ends? in `TIMEOUT`/)
  }
})

test('both MCP texts report a cut answer that cannot be read whole', () => {
  for (const text of [sections()[2].text, skillLine('call `microlink_sitemap`')]) {
    assert.match(text, /If you can do neither, say that pages are missing/)
  }
})

test('the MCP skill lists microlink_sitemap among its tools', () => {
  assert.match(section('microlink-mcp/SKILL.md', '## Tools'), /^\| `microlink_sitemap` \|/m)
  assert.match(read('microlink-mcp/SKILL.md'), /`microlink_sitemap` and the site tools take only `force`/)
})

test('the microlink skill is found when the task is to list the pages of a site', () => {
  assert.match(read('microlink/SKILL.md'), /^description: .*list of pages of a site \(sitemap\)/m)
})

const answerDocs = () => [
  ...sections().map(({ text }) => text),
  httpRow(),
  skillLine('call `microlink_sitemap`')
]

test('every place that documents a sitemap answer says that links mean a part of the site', () => {
  for (const text of answerDocs()) {
    assert.match(text, /`source` is[^\n]*only the links of (`url`|the page)/)
    assert.match(text, /the site can have more, even when `errors` is empty/)
  }
})

test('every sitemap section says that a failed sitemap does not make the source links', () => {
  for (const { file, text } of sections()) {
    assert.match(text, /Otherwise it is `'?sitemap'?`, also when `errors` says that a sitemap could not be read/, file)
  }
})

test('the SDK says which versions lack list.source, and how to read it after a loop', () => {
  const [, { text: sdk }] = sections()
  assert.match(sdk, /Before `microlink\.io` 2\.1\.0 there is no `list\.source`/)
  assert.match(sdk, /After a `for await` loop, read `list\.source`/)
})

test('every shape of a sitemap answer names source', () => {
  assert.match(read('microlink-api/SKILL.md'), /`data\.sitemap` \(`source`, /)
  assert.match(sections()[0].text, /^ {2}"source": "sitemap",$/m)
  assert.match(sections()[1].text, /const \{ pages, total, errors, source \} = await microlink\.sitemap/)
  assert.match(sections()[2].text, /`\{ total, source\?, hint\?, cursor, errors, pages \}`/)
  assert.match(section('microlink-mcp/SKILL.md', '## Tools'), /^\| `microlink_sitemap` \|.*`\{ total, source, /m)
})
