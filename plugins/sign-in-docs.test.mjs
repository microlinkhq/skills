import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { REPO_ROOT } from './sync.mjs'

const SKILLS = ['microlink/SKILL.md', 'microlink-mcp/SKILL.md']

const CALL_FIRST = /(make the call first|Call the tool you need first): a key may be saved already, and you cannot see it/i

const SIGN_IN_TRIGGERS = {
  'only on an answer that asks for a key or a pro plan': /only when (the|its) answer says that it needs an API key or a pro plan/,
  'a search': /\(for example `EINTEGRATION` from `(microlink_)?search`/,
  'a function': /\(for example [^)]*`EFUNCTION`/,
  network: /\(for example [^)]*`ENETWORK`/,
  'a Pro option': /\(for example [^)]*`EPROXY` for a (PRO|Pro) option\)/,
  'a rejected key': /or that the key is invalid \(`EAUTH`\)/,
  'a spent quota with a key at hand': /or that the free daily quota is reached and the human already has a key/,
  'the human asking': /or when the human asks to/
}

const ONCE_PER_FAILURE = /Sign in once per failed call: if the retry fails the same way, stop and tell the human what stopped it\./

const read = file => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

const signInRule = file => {
  const rule = read(file).split('\n').find(line => CALL_FIRST.test(line))
  assert.ok(rule, `${file}: no line says to call a tool before signing in`)
  return rule
}

for (const [trigger, pattern] of Object.entries(SIGN_IN_TRIGGERS)) {
  test(`the sign-in rule of both MCP skills covers ${trigger}`, () => {
    for (const file of SKILLS) assert.match(signInRule(file), pattern, file)
  })
}

test('both MCP skills stop after one sign-in that did not help', () => {
  for (const file of SKILLS) assert.match(read(file), ONCE_PER_FAILURE, file)
})

test('a human with no account is offered a key only after a call asked for one', () => {
  assert.match(read('microlink/SKILL.md'), /no account yet, and a call answered that it needs a key or a pro plan:/)
})
