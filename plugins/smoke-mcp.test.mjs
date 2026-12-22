import assert from 'node:assert/strict'
import { test } from 'node:test'

import { listTools, verifyHostedServer, verifyServer } from './smoke-mcp.mjs'

const fakeServer = script => ({ command: process.execPath, args: ['--input-type=module', '-e', script] })

const answering = respond => fakeServer(`
import readline from 'node:readline'
const reply = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (id === undefined) return
  ;(${respond})({ id, method, reply })
})
`)

test('listTools returns the tool names the server lists', async () => {
  const server = answering(({ id, method, reply }) =>
    reply(method === 'initialize' ? { id, result: {} } : { id, result: { tools: [{ name: 'microlink_screenshot' }, { name: 'microlink_pdf' }] } }))
  assert.deepEqual(await listTools(server), ['microlink_screenshot', 'microlink_pdf'])
})

test('listTools rejects at once when the server answers initialize with an error', async () => {
  const server = answering(({ id, reply }) => reply({ id, error: { code: -32602, message: 'unsupported protocol version' } }))
  await assert.rejects(listTools(server), /answered request 1 with an error: unsupported protocol version/)
})

test('listTools rejects when the server answers tools/list with an error', async () => {
  const server = answering(({ id, method, reply }) =>
    reply(method === 'initialize' ? { id, result: {} } : { id, error: { code: -32601, message: 'method not found' } }))
  await assert.rejects(listTools(server), /answered request 2 with an error: method not found/)
})

test('listTools rejects when the server exits before answering', async () => {
  await assert.rejects(listTools(fakeServer('process.exit(3)')), /exited with code 3 before answering tools\/list/)
})

const listing = names => answering(`({ id, method, reply }) =>
  reply(method === 'initialize' ? { id, result: {} } : { id, result: { tools: ${JSON.stringify(names)}.map(name => ({ name })) } })`)

test('verifyServer fails and names every tool the skills and commands use that the server lacks', async () => {
  await assert.rejects(verifyServer(listing(['microlink_pdf'])), error => {
    assert.match(error.message, /the skills name tools the server does not have: /)
    assert.match(error.message, /microlink_screenshot/)
    assert.match(error.message, /microlink_login/)
    assert.match(error.message, /microlink_x\b/)
    assert.doesNotMatch(error.message, /microlink_pdf\b/)
    return true
  })
})

const HOSTED_URL = 'https://mcp.microlink.io'

const answeringMetadata = (t, respond) => {
  const requested = []
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(url)
    return respond()
  })
  return requested
}

test('verifyHostedServer reads the protected resource metadata and returns its authorization servers', async t => {
  const requested = answeringMetadata(t, () => Response.json({ resource: HOSTED_URL, authorization_servers: [HOSTED_URL] }))
  assert.deepEqual(await verifyHostedServer(HOSTED_URL), [HOSTED_URL])
  assert.deepEqual(requested, [`${HOSTED_URL}/.well-known/oauth-protected-resource`])
})

test('verifyHostedServer aborts a metadata body that never finishes', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    assert.ok(signal instanceof AbortSignal)
    return new Response(new ReadableStream({ start () {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  await assert.rejects(verifyHostedServer(HOSTED_URL, { timeoutMs: 30 }), { name: 'TimeoutError' })
})

for (const [label, respond, message] of [
  ['an error status', () => new Response('nope', { status: 503 }), /oauth-protected-resource answered 503/],
  ['another resource', () => Response.json({ resource: 'https://example.com', authorization_servers: [HOSTED_URL] }), /names the resource https:\/\/example\.com, not https:\/\/mcp\.microlink\.io/],
  ['no authorization server', () => Response.json({ resource: HOSTED_URL }), /names no authorization server/]
]) {
  test(`verifyHostedServer fails on ${label}`, async t => {
    answeringMetadata(t, respond)
    await assert.rejects(verifyHostedServer(HOSTED_URL), message)
  })
}
