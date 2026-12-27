import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.join(import.meta.dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

const DEDUPE_RULE = /dedupe"?: true|dedupe=true/

const FACTS = {
  'dedupe false also answers URL strings': /URL strings, not assets, (and so|as) does `[^`]*dedupe(: |=)false/,
  'only dedupe true needs a key, and the free one works': /Dedupe needs an (`apiKey`|API key) \(`EDEDUPE` without one; the free one works\)/,
  'selector is refused only in place of selectorAll': /`selector` in place of `selectorAll`/,
  'the rule can be a field of a nested rule': /can be a field of a nested rule/,
  'images past the limit stay': /compares 50 images at most: the rest stay/
}

const dedupeDocs = () => fs.readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'SKILL.md')))
  .flatMap(entry => fs.readdirSync(path.join(root, entry.name), { recursive: true })
    .filter(file => file.endsWith('.md'))
    .map(file => path.join(entry.name, file)))
  .filter(file => DEDUPE_RULE.test(read(file)))

test('the SDK and HTTP references both document image dedupe', () => {
  const docs = dedupeDocs()
  for (const file of ['microlink-api/api-reference.md', 'microlink/SKILL.md']) assert.ok(docs.includes(file), file)
})

for (const [fact, pattern] of Object.entries(FACTS)) {
  test(`every doc on image dedupe says ${fact}`, () => {
    assert.deepEqual(dedupeDocs().filter(file => !pattern.test(read(file))), [])
  })
}

test('the SDK reference gives the TypeScript form, since the types do not list the option', () => {
  assert.match(read('microlink/SKILL.md'), /\['image', \{ dedupe: true \}\] as any/)
})
