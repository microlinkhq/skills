import fs from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from './sync.mjs'

export const skillDocs = () => fs.readdirSync(REPO_ROOT, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(REPO_ROOT, entry.name, 'SKILL.md')))
  .flatMap(entry => fs.readdirSync(path.join(REPO_ROOT, entry.name), { recursive: true })
    .filter(file => file.endsWith('.md'))
    .map(file => path.join(entry.name, file)))
