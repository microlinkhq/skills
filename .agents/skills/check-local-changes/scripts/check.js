#!/usr/bin/env node
'use strict'

/**
 * Validates every skill in the microlinkhq/skills repo, its README entry, and
 * the uncommitted changes.
 */

const { execSync, spawnSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim()
const README = path.join(ROOT, 'README.md')

const IGNORED_DIRS = new Set(['node_modules', '.git', '.agents', '.claude', 'plugins'])
const PLUGIN_SYNC = path.join(ROOT, 'plugins', 'sync.mjs')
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

const unquote = value => {
  const match = value.match(QUOTED)
  if (!match) return value
  const [, quote, text] = match
  if (quote === "'") return text.replace(/''/g, "'")
  return text.replace(/\\(["\\n])/g, (_, ch) => (ch === 'n' ? '\n' : ch))
}

const scalar = value => {
  if (QUOTED.test(value)) return unquote(value)
  if (FLOW_COLLECTION.test(value)) return null
  return value
}

const skipString = (text, start) => {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') {
      i += 1
      continue
    }
    if (quote === "'" && text[i] === "'" && text[i + 1] === "'") {
      i += 1
      continue
    }
    if (text[i] === quote) return i
  }
  return -1
}

const opensString = (text, start) => {
  for (let i = start - 1; i >= 0; i--) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n') continue
    return ch === ':' || ch === ',' || ch === '{' || ch === '['
  }
  return true
}

const flowEnd = text => {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if ((ch === '"' || ch === "'") && opensString(text, i)) {
      const end = skipString(text, i)
      if (end === -1) return -1
      i = end
      continue
    }
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

const splitFlow = text => {
  const parts = []
  let start = 0
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if ((ch === '"' || ch === "'") && opensString(text, i)) {
      const end = skipString(text, i)
      if (end === -1) return parts
      i = end
      continue
    }
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts.filter(part => part.trim())
}

const stripTrailingComma = line => {
  const end = line.trimEnd()
  if (!end.endsWith(',')) return line
  for (let i = 0; i < end.length; i++) {
    const ch = end[i]
    if ((ch === '"' || ch === "'") && opensString(end, i)) {
      const close = skipString(end, i)
      if (close === -1) return line
      i = close
    }
  }
  return end.slice(0, -1)
}

const unclosedQuote = line => {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if ((ch === '"' || ch === "'") && opensString(line, i)) {
      const close = skipString(line, i)
      if (close === -1) return ch
      i = close
    }
  }
  return ''
}

const escapedBreak = text => {
  let count = 0
  for (let i = text.length - 1; i >= 0 && text[i] === '\\'; i--) count += 1
  return count % 2 === 1
}

const joinWrappedQuotes = lines => {
  const joined = []
  let pending = null
  for (const line of lines) {
    let current = line
    if (pending !== null) {
      current =
        unclosedQuote(pending) === '"' && escapedBreak(pending)
          ? pending.slice(0, -1) + line.trim()
          : `${pending} ${line.trim()}`
    }
    if (unclosedQuote(current)) pending = current
    else {
      joined.push(current)
      pending = null
    }
  }
  if (pending !== null) joined.push(pending)
  return joined
}

const flowLines = text => {
  const end = flowEnd(text)
  const inner = text.slice(text.indexOf('{') + 1, end === -1 ? text.length : end)
  if (!inner.includes('\n')) return splitFlow(inner).map(part => `  ${part.trim()}`)
  const lines = inner.split('\n')
  const indents = lines.filter(line => line.trim()).map(line => line.match(/^\s*/)[0].length)
  if (indents.length === 0) return []
  const base = Math.min(...indents)
  const pairs = []
  for (const line of joinWrappedQuotes(lines)) {
    if (!line.trim() || line.match(/^\s*/)[0].length !== base) {
      pairs.push(line)
      continue
    }
    for (const part of splitFlow(stripTrailingComma(line))) pairs.push(`  ${part.trim()}`)
  }
  return pairs
}

const parseMap = lines => {
  const entries = {}
  let block = null
  const flushKeep = () => {
    if (!block?.keep || !block.gaps || !entries[block.key]) return
    entries[block.key] += '\n'.repeat(block.gaps)
    block.gaps = 0
  }
  for (const line of joinWrappedQuotes(lines)) {
    const indent = line.match(/^\s*/)[0].length
    if (block && (!line.trim() || indent > block.indent)) {
      if (!line.trim()) {
        block.gaps = (block.gaps || 0) + 1
        continue
      }
      const piece = line.trim()
      const gaps = block.gaps || 0
      let separator = ' '
      if (block.literal) separator = '\n'.repeat(gaps + 1)
      else if (gaps > 0) separator = '\n'.repeat(gaps)
      entries[block.key] = entries[block.key] ? entries[block.key] + separator + piece : (block.literal ? '\n'.repeat(gaps) : '') + piece
      block.gaps = 0
      continue
    }
    flushKeep()
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    const key = line.slice(0, sep).trim()
    const value = line.slice(sep + 1).trim()
    block = BLOCK_SCALAR.test(value) ? { key, indent, literal: value.startsWith('|'), keep: value.endsWith('+') } : null
    entries[key] = block ? '' : scalar(value)
  }
  flushKeep()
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
  let flow = null
  for (const line of match[1].split('\n')) {
    if (flow) {
      flow.push(line)
      if (flowEnd(flow.join('\n')) !== -1) {
        fields.metadata = parseMap(flowLines(flow.join('\n')))
        flow = null
      }
      continue
    }
    if (/^\s/.test(line)) {
      if (block) fields[block] = `${fields[block]} ${line.trim()}`.trim()
      if (inMetadata) metadataLines.push(line)
      continue
    }
    const sep = line.indexOf(':')
    if (sep <= 0) {
      if (inMetadata && !line.trim()) metadataLines.push(line)
      continue
    }
    const key = line.slice(0, sep).trim()
    const value = line.slice(sep + 1).trim()
    block = BLOCK_SCALAR.test(value) ? key : null
    if (key === 'metadata' && value.startsWith('{')) {
      if (flowEnd(value) === -1) flow = [value]
      else fields.metadata = parseMap(flowLines(value))
      inMetadata = false
      continue
    }
    const metadataBlock = key === 'metadata' && !block && (value === '' || value.startsWith('#'))
    inMetadata = metadataBlock
    fields[key] = block || metadataBlock ? '' : value
  }
  if (flow) fields.metadata = { summary: null }
  else if (fields.metadata === '') fields.metadata = parseMap(metadataLines)
  return fields
}

const summaryProblem = summary => {
  if (typeof summary !== 'string') return 'is not a plain string'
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

const checkPluginsInSync = () => {
  if (!fs.existsSync(PLUGIN_SYNC)) return
  const { status, stdout, stderr } = spawnSync(process.execPath, [PLUGIN_SYNC, '--check'], { cwd: ROOT, encoding: 'utf8' })
  if (status === 0) return
  const drifted = (stdout + stderr).trim().split('\n').filter(Boolean).join('; ')
  failures.push(`plugins/ is out of sync with the skills it bundles, run \`node plugins/sync.mjs\`: ${drifted}`)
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

  checkPluginsInSync()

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
