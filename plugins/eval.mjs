#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PLUGINS, REPO_ROOT } from './sync.mjs'

const PLUGIN = 'microlink'
const CLAUDE_CODE = '@anthropic-ai/claude-code@2.1.346'
const HTTP_GRANTS = ['Bash(curl *)', 'WebFetch(domain:api.microlink.io)', 'WebFetch(domain:pro.microlink.io)']
const DEFAULTS = ['--ablation', 'none', '--no-publish']

const stage = name => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `plugin-eval-${name}-`))
  fs.cpSync(path.join(REPO_ROOT, 'plugins', name), dir, { recursive: true })
  fs.cpSync(path.join(REPO_ROOT, 'plugins', 'evals', name), path.join(dir, 'evals'), { recursive: true })
  return dir
}

if (!PLUGINS[PLUGIN]) throw new Error(`unknown plugin ${PLUGIN}`)
const dir = stage(PLUGIN)
const args = ['-y', CLAUDE_CODE, 'plugin', 'eval', dir, '--trust-plugin', ...DEFAULTS, '--allow-tools', ...HTTP_GRANTS, ...process.argv.slice(2)]
const { status } = spawnSync('npx', args, { stdio: 'inherit' })
console.log(`\nresults: ${path.join(dir, 'evals', 'results')}`)
process.exit(status ?? 1)
