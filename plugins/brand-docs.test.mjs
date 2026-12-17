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

const brandSection = () => between(read('microlink/SKILL.md'), '### brand(url, options)', '### embed')

test('brand docs name every group, the prerender allow, and the MCP tool', () => {
  const skill = read('microlink/SKILL.md')
  const brand = brandSection()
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
  assert.match(
    brand,
    /`microlink_brand` takes the same options, except `detach` is a boolean \(`\{ webhook \}` uses \[raw HTTP\]\(#raw-http\)\) and it does not take `ping`, `palette`, or `signal`\./
  )
  assert.match(brand, /A server older than `@microlink\/mcp` 2\.20\.0 has no `microlink_brand`: update the pin, or use \[raw HTTP\]\(#raw-http\)/)
  assert.match(brand, /`metadata\(url, \{ brand: true \}\)` returns the same object as `brand`/)
  assert.match(brand, /A group set to `false` \(`\{ components: false \}`\) is left out of the response/)
  assert.match(skill, /\| Design: logo variants, colors, fonts, layout, components \| `brand\(url\)` \|/)
  assert.match(skill, /npx microlink\.io brand https:\/\/stripe\.com --colorScheme=dark --no-components/)
  assert.match(skill, /npx microlink\.io https:\/\/stripe\.com --brand --brand\.components=false/)

  const [toolRow] = read('microlink-mcp/SKILL.md').match(/^\| `microlink_brand` \| `brand\(url\)` \|.*$/m)
  const returnedKeys = ['colorScheme', ...GROUPS].map(key => `\`${key}\``).join(', ')
  assert.ok(toolRow.includes(`| ${returnedKeys}; a group set to \`false\` is skipped`))
  assert.match(toolRow, /An image, a video, or a PDF returns `null`, except a logo-only brand, which returns `colorScheme` and `logo`/)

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
  const description = skill.match(/^description: (.+)$/m)[1]
  assert.ok(readme.includes(description))
})

test('a pin bump leaves the first version with microlink_brand alone', () => {
  assert.doesNotMatch(brandSection(), /@microlink\/mcp@\d/)
})
