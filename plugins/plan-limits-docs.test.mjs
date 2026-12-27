import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { REPO_ROOT } from './sync.mjs'

const DOCS = execFileSync('git', ['ls-files', '*.md'], { cwd: REPO_ROOT, encoding: 'utf8' })
  .trim()
  .split('\n')

const QUOTES = {
  'free key daily quota': {
    expected: '5',
    patterns: [
      /free (?:development|API) key (?:gets|gives|is) (\d+)/gi,
      /development key that answers (\d+) requests per day/g,
      /Free API key \(development plan\): (\d+)/g,
      /Buy a plan only when its (\d+) requests per day/g,
      /paid plan is only for more than (\d+) requests a day/g
    ]
  },
  'smallest paid plan quota': {
    expected: '2,000',
    patterns: [/(?:paid plans start at|the plan on the API key, from) ([\d,]+)/gi]
  },
  'smallest paid plan in the plan list example': {
    expected: '2000, "price": 1900, "currency": "usd"',
    patterns: [/"limit": (\d+, "price": \d+, "currency": "\w+")/g]
  },
  'plan id in the plan list and checkout examples': {
    expected: '4qhw8f',
    patterns: [/"id": "(\w+)", "limit"/g, /"planId":"(\w+)"/g]
  },
  'price of the plan list example in words': {
    expected: '`1900` + `usd` is $19.00',
    patterns: [/(`\d+` \+ `\w+` is \S\d+\.\d\d)/g]
  },
  'longest plan timeout': {
    expected: '90s',
    patterns: [/`ETIMEOUT` \|[^\n]*up to (\d+s)/g]
  },
  'paid concurrency': {
    expected: '5 to 100',
    patterns: [/\| Concurrency \|[^|]+\| ([^,|]+)/g, /(\d+ to \d+) requests at once/g]
  },
  'function timeouts': {
    expected: '10s | 30s to 90s',
    patterns: [/\| Timeout \| (\d+s \| [^,|]+)/g]
  },
  'function timeouts in prose': {
    expected: '10s (paid plans 30s to 90s',
    patterns: [/Free timeout is (\d+s \(paid plans [^,)]+)/g]
  },
  'default request timeout': {
    expected: 'the plan maximum: 30s free, 30s to 90s paid, by plan, custom on Enterprise',
    patterns: [
      /- `timeout` `<number>` [^\n]*?Defaults? (?:to )?([^.\n]+)/g,
      /- `timeout` \(string\/number, default ([^)\n]+)\)/g
    ]
  }
}

const docs = DOCS.map(file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'))

const quoted = pattern => docs.flatMap(doc => [...doc.matchAll(pattern)].map(match => match[1]))

for (const [name, { expected, patterns }] of Object.entries(QUOTES)) {
  test(`every doc quotes the same ${name}`, () => {
    for (const pattern of patterns) {
      const values = quoted(pattern)
      assert.ok(values.length > 0, `nothing matches ${pattern}`)
      assert.deepEqual([...new Set(values)], [expected], String(pattern))
    }
  })
}

test('paid plans are never described as unlimited in parallel', () => {
  docs.forEach((doc, index) => assert.doesNotMatch(doc, /as many parallel requests|don't throttle/, DOCS[index]))
})

test('every paid limit range says Enterprise is custom', () => {
  docs.forEach((doc, index) => {
    for (const line of doc.split('\n').filter(line => /5 to 100|30s to 90s|up to 90s/.test(line))) {
      assert.ok(line.includes('custom on Enterprise'), `${DOCS[index]}: ${line}`)
    }
  })
})

test('limits that a detached run does not follow say so', () => {
  const qualified = [/5 to 100 requests at once/, /^- `timeout` [`(]/, /`ETIMEOUT` \|/]
  for (const pattern of qualified) {
    const lines = docs.flatMap(doc => doc.split('\n').filter(line => pattern.test(line)))
    assert.ok(lines.length > 0, `nothing matches ${pattern}`)
    for (const line of lines) assert.match(line, /`detach`/)
  }
})
