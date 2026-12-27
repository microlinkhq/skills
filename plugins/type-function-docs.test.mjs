import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { skillDocs } from './skill-docs.mjs'
import { REPO_ROOT } from './sync.mjs'

const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

const TYPE_RULE = /\[['"]enum['"]|type\.0=enum/

const KNOWN_DOCS = [
  'microlink/SKILL.md',
  'microlink-api/SKILL.md',
  'microlink-api/api-reference.md',
  'microlink-mcp/SKILL.md'
]

const typeRuleDocs = () => [...new Set([...KNOWN_DOCS, ...skillDocs().filter(file => TYPE_RULE.test(read(file)))])]

const FACTS = {
  'the function gets what attr reads, HTML by default': /gets what `attr` reads as a string, HTML by default/,
  'once per match with selectorAll': /once per match with `selectorAll`/,
  'the function uses nothing from outside': /uses? nothing from (outside|it)/,
  'the sandbox has plain JavaScript only': /plain JavaScript only, with no `fetch`, `require` or `process`/,
  'the free key works': /the free one works/,
  'the code limit': /4,096 characters of code over all its functions \(`EINVALQUERY` over that\)/,
  'the run limits': /500ms and all of them 2s \(less when the request is short of time\), with 64MB of memory, up to 1,000 values and 2MB of them, and results of up to 100KB of JSON and 100 nested levels each, 2MB in total/,
  'a list leaves out the failed values': /a list leaves out the values that failed/,
  'when a catch can drop its binding': /write `catch \{` with no binding, which works only when the handler does not read the error/,
  'attr json answers null': /`"?attr(=|: '|": ")json['"]?` answers `null`/
}

const TYPE_FUNCTION_LINE = /takes your own function|^It runs on the API, not in your process/

const typeFunctionText = file => read(file).split('\n')
  .filter(line => TYPE_FUNCTION_LINE.test(line))
  .join('\n')

for (const [fact, pattern] of Object.entries(FACTS)) {
  test(`every doc on a type function says ${fact}`, () => {
    assert.deepEqual(typeRuleDocs().filter(file => !pattern.test(typeFunctionText(file))), [])
  })
}

const DATA_RULE_CODES = ['ETYPE', 'EDEDUPE', 'EEVALUATE']

test('the SDK error table names every data rule that needs a key', () => {
  const row = read('microlink/SKILL.md').split('\n').find(line => line.startsWith('| `ETYPE`'))
  assert.deepEqual(DATA_RULE_CODES.filter(code => !row?.includes(`\`${code}\``)), [])
})

test('the HTTP error table has a row for each data rule code', () => {
  const reference = read('microlink-api/api-reference.md')
  const codes = [...DATA_RULE_CODES, 'EINVALQUERY']
  assert.deepEqual(codes.filter(code => !new RegExp(`^\\| ${code} +\\|`, 'm').test(reference)), [])
})

test('both MCP skills say a type function without a key has no reason', () => {
  for (const file of ['microlink/SKILL.md', 'microlink-mcp/SKILL.md']) {
    assert.match(read(file), /a `type` function \(`ETYPE`\) or image dedupe \(`EDEDUPE`\) sent without a key has no `reason`/, file)
  }
})

const KEYED_TYPE = /type: (?:(?:async )?\(?\w+\)? =>|\['image', \{ dedupe: true)/
const KEYLESS_CLIENT = /\bmicrolink\.\w+\(/

test('every SDK example with a type that needs a key uses the keyed client', () => {
  const examples = [...read('microlink/SKILL.md').matchAll(/```js\n([\s\S]*?)```/g)]
    .map(([, code]) => code)
    .filter(code => KEYED_TYPE.test(code))
  assert.ok(examples.length >= 2)
  assert.deepEqual(examples.filter(code => KEYLESS_CLIENT.test(code)), [])
})
