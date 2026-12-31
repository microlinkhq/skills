import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from './sync.mjs'

export const skillDocs = () => fs.readdirSync(REPO_ROOT, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(REPO_ROOT, entry.name, 'SKILL.md')))
  .flatMap(entry => fs.readdirSync(path.join(REPO_ROOT, entry.name), { recursive: true })
    .filter(file => file.endsWith('.md'))
    .map(file => path.join(entry.name, file)))

export const section = (file, heading) => {
  const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')
  const start = text.indexOf(`\n${heading}`)
  assert.notEqual(start, -1, `${file} has no ${heading}`)
  const level = heading.split(' ')[0]
  const end = text.indexOf(`\n${level} `, start + 1)
  return text.slice(start, end === -1 ? undefined : end)
}
