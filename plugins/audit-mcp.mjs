#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PLUGINS, REPO_ROOT, readPin } from './sync.mjs'

const AUDIT_LEVEL = 'high'

const npm = (cwd, args) => spawnSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

let failed = false
for (const [name, { mcpPackage }] of Object.entries(PLUGINS)) {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', name, '.claude-plugin/plugin.json'), 'utf8'))
  const pinned = `${mcpPackage}@${readPin(manifest, mcpPackage)}`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-audit-'))
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}')
  const install = npm(dir, ['install', pinned, '--ignore-scripts', '--no-audit', '--no-fund', '--silent'])
  const audit = install.status === 0 ? npm(dir, ['audit', '--omit=dev', `--audit-level=${AUDIT_LEVEL}`]) : null
  fs.rmSync(dir, { recursive: true })
  if (!audit) throw new Error(`npm install ${pinned} failed`)
  console.log(`${pinned}: ${audit.status === 0 ? `no ${AUDIT_LEVEL} or critical advisories` : 'advisories found'}`)
  if (audit.status !== 0) {
    console.log(audit.stdout)
    failed = true
  }
}
if (failed) {
  console.error(`Publish a ${PLUGINS.microlink.mcpPackage} release with fixed dependencies, then run: node plugins/sync.mjs --mcp-version <version>`)
  process.exit(1)
}
