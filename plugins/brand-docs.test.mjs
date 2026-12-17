import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const GROUPS = ['logo', 'colors', 'typography', 'layout', 'components']

const between = (text, start, end) => {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from + start.length)
  assert.ok(from !== -1 && to !== -1, `${start} .. ${end}`)
  return text.slice(from, to)
}

test('brand docs name every group, the prerender allow, and the MCP tool', () => {
  const brand = between(read('microlink/SKILL.md'), '### brand(url, options)', '### embed')
  for (const group of GROUPS) assert.match(brand, new RegExp('`' + group + '`'))
  assert.match(
    brand,
    /`prerender: false` fails with `EINVALQUERY` when `colors`, `typography`, `layout`, or `components` is on/
  )
  assert.match(brand, /A logo-only brand accepts it/)
  assert.match(brand, /With another group on, an image, a video, or a PDF returns `null`/)
  assert.match(brand, /A logo-only brand returns `colorScheme` and `logo` for an image, a video, or a PDF/)
  assert.match(brand, /`colors.variables` keeps the declared value/)
  assert.match(brand, /`microlink_metadata` rejects `brand`/)
  assert.match(brand, /microlink\.brand\('https:\/\/stripe\.com', \{\n  logo: false,\n  components: false\n\}\)/)
  assert.match(brand, /`microlink_brand` takes the same options\./)
  assert.doesNotMatch(brand, /no brand tool/)
  assert.match(read('microlink/SKILL.md'), /\| Design: logo variants, colors, fonts, layout, components \| `brand\(url\)` \|/)
  assert.match(read('microlink/SKILL.md'), /npx microlink\.io brand https:\/\/stripe\.com --colorScheme=dark --no-components/)
  assert.match(read('microlink-mcp/SKILL.md'), /\| `microlink_brand` \| `brand\(url\)` \|.*except a logo-only brand, which returns `colorScheme` and `logo`/)
  assert.match(brand, /A server older than `@microlink\/mcp` 2\.20\.0 has no `microlink_brand`: update the pin, or use \[raw HTTP\]\(#raw-http\)/)

  const glance = read('microlink-api/SKILL.md')
  assert.match(glance, /`prerender=false` is `EINVALQUERY` when any group but `logo` is on/)
  assert.match(glance, /With another group on, an image, a video, or a PDF returns `null`/)

  const reference = between(read('microlink-api/api-reference.md'), '## brand', '## embed')
  for (const group of GROUPS) assert.match(reference, new RegExp('`' + group + '`'))
  assert.match(reference, /A group name other than those five is `EINVALQUERY`/)
  assert.match(reference, /A logo-only brand accepts it/)
  assert.match(reference, /With another group on, an image, a video, or a PDF returns `brand: null`/)
  assert.match(reference, /A logo-only brand returns `colorScheme` and `logo` for an image, a video, or a PDF/)
  assert.match(reference, /`colors.variables` keeps the declared value/)
  const readme = read('README.md')
  const description = read('microlink/SKILL.md').match(/^description: (.+)$/m)[1]
  assert.ok(readme.includes(description))
})

test('a pin bump leaves the first version with microlink_brand alone', () => {
  const brand = between(read('microlink/SKILL.md'), '### brand(url, options)', '### embed')
  assert.doesNotMatch(brand, /@microlink\/mcp@\d/)
})
