import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { REPO_ROOT } from './sync.mjs'

const NO_LOCAL_MCP_ADVICE = path.join(REPO_ROOT, 'plugins/evals/microlink/chat-without-mcp-calls-http/graders/no-local-mcp-advice.md')

const graderPattern = file => {
  const [, pattern] = fs.readFileSync(file, 'utf8').match(/^pattern: '(.*)'$/m)
  return new RegExp(pattern)
}

test('no-local-mcp-advice flags local MCP advice', () => {
  const localAdvice = graderPattern(NO_LOCAL_MCP_ADVICE)
  for (const reply of ['Run /mcp to check the server.', 'It needs Node.js 24.', 'Add npx -y @microlink/mcp to your config.']) {
    assert.ok(localAdvice.test(reply), reply)
  }
})

test('no-local-mcp-advice lets a reply name the hosted server', () => {
  const localAdvice = graderPattern(NO_LOCAL_MCP_ADVICE)
  for (const reply of ['Connect https://mcp.microlink.io in your chat app.', 'See https://microlink.io/integrations for each app.']) {
    assert.ok(!localAdvice.test(reply), reply)
  }
})
