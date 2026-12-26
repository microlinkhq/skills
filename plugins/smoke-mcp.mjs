#!/usr/bin/env node

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

import { PLUGINS, REPO_ROOT, assertHostedServer, invokedDirectly, readPin } from './sync.mjs'

const PLUGIN = 'microlink'
const STARTUP_TIMEOUT_MS = 180_000
const HOSTED_METADATA_TIMEOUT_MS = 15_000
const TOOL_NAME = /\bmicrolink_[a-z_]*[a-z]\b/g
const PROTOCOL_VERSION = '2025-06-18'
const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource'

const pluginDir = path.join(REPO_ROOT, 'plugins', PLUGIN)
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin/plugin.json'), 'utf8'))

export const documentedTools = () => {
  const names = new Set()
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else for (const [name] of fs.readFileSync(absolute, 'utf8').matchAll(TOOL_NAME)) names.add(name)
    }
  }
  walk(path.join(pluginDir, 'skills'))
  walk(path.join(pluginDir, 'commands'))
  return names
}

const parseMessage = line => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

export const listTools = ({ command, args, env = {} }) =>
  new Promise((resolve, reject) => {
    const unresolvedEnv = Object.fromEntries(Object.keys(env).map(key => [key, '']))
    const label = `${command} ${args.join(' ')}`
    const server = spawn(command, args, { env: { ...process.env, ...unresolvedEnv }, stdio: ['pipe', 'pipe', 'inherit'] })
    const settle = (callback, value) => {
      clearTimeout(timer)
      server.kill()
      callback(value)
    }
    const timer = setTimeout(() => settle(reject, new Error(`${label} did not answer tools/list within ${STARTUP_TIMEOUT_MS / 1000}s`)), STARTUP_TIMEOUT_MS)
    server.stdin.on('error', () => {})
    const send = message => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    readline.createInterface({ input: server.stdout }).on('line', line => {
      const message = parseMessage(line)
      if (message?.error) return settle(reject, new Error(`${label} answered request ${message.id} with an error: ${message.error.message}`))
      if (message?.id === 1) {
        send({ method: 'notifications/initialized' })
        send({ id: 2, method: 'tools/list' })
      }
      if (message?.id === 2) settle(resolve, message.result.tools.map(tool => tool.name))
    })
    server.on('error', error => settle(reject, error))
    server.on('exit', code => settle(reject, new Error(`${label} exited with code ${code} before answering tools/list`)))
    send({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'plugin-smoke-test', version: '1.0.0' } } })
  })

export const verifyServer = async server => {
  const tools = new Set(await listTools(server))
  const missing = [...documentedTools()].filter(tool => !tools.has(tool))
  if (missing.length > 0) throw new Error(`the skills name tools the server does not have: ${missing.join(', ')}`)
  return tools.size
}

export const verifyHostedServer = async (url, { timeoutMs = HOSTED_METADATA_TIMEOUT_MS } = {}) => {
  const metadataUrl = `${url}${PROTECTED_RESOURCE_PATH}`
  const signal = AbortSignal.timeout(timeoutMs)
  const response = await fetch(metadataUrl, { signal })
  if (!response.ok) throw new Error(`${metadataUrl} answered ${response.status}`)
  const parsed = response.json()
  const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  const { resource, authorization_servers: authorizationServers = [] } = await Promise.race([parsed, aborted])
  if (resource !== url) throw new Error(`${metadataUrl} names the resource ${resource}, not ${url}`)
  if (authorizationServers.length === 0) throw new Error(`${metadataUrl} names no authorization server`)
  return authorizationServers
}

const main = async () => {
  const { mcpPackage, mcpServer } = PLUGINS[PLUGIN]
  assertHostedServer(manifest, mcpServer)
  console.log(`${mcpServer.name}: ${mcpServer.url} signs in through ${(await verifyHostedServer(mcpServer.url)).join(', ')}`)
  const pinned = `${mcpPackage}@${readPin({ name: PLUGIN })}`
  console.log(`${pinned}: lists ${await verifyServer({ command: 'npx', args: ['-y', pinned] })} tools`)
}

if (invokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error(error.message)
    process.exit(1)
  })
}
