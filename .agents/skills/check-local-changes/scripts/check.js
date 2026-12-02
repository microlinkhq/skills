#!/usr/bin/env node
'use strict'

/**
 * Validates every skill in the microlinkhq/skills repo, its README entry, and
 * the uncommitted changes.
 */

const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim()
const README = path.join(ROOT, 'README.md')

const IGNORED_DIRS = new Set(['node_modules', '.git', '.agents', '.claude'])
const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_DESCRIPTION = 1024
const MIN_SUMMARY = 70
const MAX_SUMMARY = 160

const failures = []
const warnings = []

const changedPaths = () =>
  execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const entry = line.slice(3)
      // renames are reported as "old -> new"; the new path is what gets committed
      const arrow = entry.indexOf(' -> ')
      return arrow === -1 ? entry : entry.slice(arrow + 4)
    })

const BLOCK_SCALAR = /^[>|][+-]?$/
const QUOTED = /^(["'])(.*)\1$/
const FLOW_COLLECTION = /^[[{]/

const unquote = value => value.replace(QUOTED, '$2')

const parseMap = lines => {
  const entries = {}
  let block = null
  for (const line of lines) {
    const indent = line.match(/^\s*/)[0].length
    if (block && indent > block.indent) {
      entries[block.key] = `${entries[block.key]} ${line.trim()}`.trim()
      continue
    }
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    const key = line.slice(0, sep).trim()
    const value = line.slice(sep + 1).trim()
    block = BLOCK_SCALAR.test(value) ? { key, indent } : null
    entries[key] = block ? '' : unquote(value)
  }
  return entries
}

const parseFrontmatter = file => {
  const content = fs.readFileSync(file, 'utf8')
  const match = content.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return null
  const fields = {}
  const metadataLines = []
  let block = null
  let inMetadata = false
  for (const line of match[1].split('\n')) {
    if (/^\s/.test(line)) {
      if (block) fields[block] = `${fields[block]} ${line.trim()}`.trim()
      if (inMetadata) metadataLines.push(line)
      continue
    }
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    const key = line.slice(0, sep).trim()
    const value = line.slice(sep + 1).trim()
    block = BLOCK_SCALAR.test(value) ? key : null
    inMetadata = key === 'metadata' && !block
    fields[key] = block ? '' : value
  }
  if (fields.metadata === '') fields.metadata = parseMap(metadataLines)
  return fields
}

const summaryProblem = summary => {
  if (FLOW_COLLECTION.test(summary)) return 'is not a plain string'
  if (summary.length < MIN_SUMMARY || summary.length > MAX_SUMMARY) {
    return `is ${summary.length} chars (${MIN_SUMMARY} to ${MAX_SUMMARY})`
  }
  return null
}

const skillDirs = () =>
  fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && !IGNORED_DIRS.has(d.name))
    .map(d => d.name)

const readmeSections = () => {
  const content = fs.readFileSync(README, 'utf8')
  return new Map(
    content
      .split(/^### /m)
      .slice(1)
      .map(section => {
        const [name, ...body] = section.split('\n')
        return [name.trim(), body.join('\n')]
      })
  )
}

const hasSkillFile = name => fs.existsSync(path.join(ROOT, name, 'SKILL.md'))

const linksOutside = content =>
  [...content.matchAll(/\]\((?:<([^>\n]+)>|([^)\s]+))/g)]
    .map(([, bracketed, plain]) => bracketed ?? plain)
    .filter(link => !/^[a-z][a-z0-9+.-]*:/i.test(link))
    .filter(link => path.posix.normalize(link).startsWith('../'))

const checkSkill = (name, sections) => {
  const skillFile = path.join(ROOT, name, 'SKILL.md')

  if (!fs.existsSync(skillFile)) {
    failures.push(`${name}/SKILL.md is missing`)
    return
  }

  const fields = parseFrontmatter(skillFile)
  if (!fields) {
    failures.push(`${name}/SKILL.md has no YAML frontmatter`)
    return
  }

  if (!fields.name) failures.push(`${name}/SKILL.md frontmatter is missing \`name\``)
  else if (fields.name !== name) {
    failures.push(`${name}/SKILL.md frontmatter name is \`${fields.name}\`, expected \`${name}\``)
  }
  if (fields.name && !KEBAB_CASE.test(fields.name)) {
    failures.push(`${name}/SKILL.md name \`${fields.name}\` is not kebab-case`)
  }

  if (!fields.description) {
    failures.push(`${name}/SKILL.md frontmatter is missing \`description\``)
  } else if (fields.description.length > MAX_DESCRIPTION) {
    failures.push(
      `${name}/SKILL.md description is ${fields.description.length} chars (max ${MAX_DESCRIPTION})`
    )
  }

  const summary = fields.metadata?.summary
  const problem = summary === undefined ? null : summaryProblem(summary)
  if (problem) failures.push(`${name}/SKILL.md metadata.summary ${problem}`)

  for (const link of linksOutside(fs.readFileSync(skillFile, 'utf8'))) {
    failures.push(`${name}/SKILL.md links outside its folder: ${link} (use the full GitHub URL)`)
  }

  // Companion skills are opened from an entry-point skill. They stay out of
  // README so `npx skills add` is not offered for them.
  if (fields.description?.startsWith('Not an entry point.')) return

  if (!sections.has(name)) {
    failures.push(`README.md has no \`### ${name}\` section`)
  } else if (!sections.get(name).includes(`\`npx -y skills add microlinkhq/skills/${name}\``)) {
    failures.push(`README.md \`### ${name}\` section has no install command`)
  }
}

const main = () => {
  const changed = changedPaths()

  const junk = changed.filter(p => /(^|\/)(\.DS_Store|node_modules(\/|$))/.test(p))
  for (const p of junk) failures.push(`junk file staged for commit: ${p}`)

  const touchedSkills = [
    ...new Set(
      changed
        .map(p => p.split('/')[0].replace(/\/$/, ''))
        .filter(top => !IGNORED_DIRS.has(top) && !top.startsWith('.'))
        .filter(top => {
          try {
            return fs.statSync(path.join(ROOT, top)).isDirectory()
          } catch {
            return false
          }
        })
    )
  ]

  const dirs = skillDirs()
  const sections = readmeSections()
  const skills = [...new Set([...dirs.filter(hasSkillFile), ...touchedSkills])]

  for (const name of skills) checkSkill(name, sections)

  for (const section of sections.keys()) {
    if (hasSkillFile(section)) continue
    failures.push(`README.md lists \`${section}\` but ${section}/SKILL.md does not exist`)
  }

  for (const dir of dirs) {
    if (skills.includes(dir) || sections.has(dir)) continue
    warnings.push(`\`${dir}/\` has no SKILL.md and no README entry — dead directory?`)
  }

  console.log(`checked ${skills.length} skill(s), ${changed.length} changed path(s)`)

  for (const w of warnings) console.log(`⚠ ${w}`)
  for (const f of failures) console.error(`✗ ${f}`)

  if (failures.length > 0) {
    console.error(`\n${failures.length} failure(s)`)
    process.exit(1)
  }

  console.log('✓ all checks passed')
}

main()
