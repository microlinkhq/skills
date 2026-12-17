#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const PLUGINS = {
  microlink: {
    skills: ['microlink', 'microlink-api'],
    mcpPackage: '@microlink/mcp',
    mcpServer: { name: 'microlink', url: 'https://mcp.microlink.io' }
  }
}

const MANIFEST = '.claude-plugin/plugin.json'
const SKILLS_DIR = 'skills'
const EXACT_VERSION = /^\d+\.\d+\.\d+$/
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const CRLF = /\r\n/g

const toPosix = relative => relative.split(path.sep).join('/')

export const readTree = dir => {
  const files = new Map()
  if (!fs.existsSync(dir)) return files
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (IGNORED_FILES.has(entry.name)) continue
      const absolute = path.join(current, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`symlinks are not allowed in a plugin: ${absolute}`)
      if (entry.isDirectory()) walk(absolute)
      else files.set(toPosix(path.relative(dir, absolute)), fs.readFileSync(absolute))
    }
  }
  walk(dir)
  return files
}

export const assertHostedServer = (manifest, { name, url }) => {
  const servers = manifest.mcpServers ?? {}
  const server = servers[name] ?? {}
  const isHosted = Object.keys(servers).length === 1 && Object.keys(server).length === 2 && server.type === 'http' && server.url === url
  if (!isHosted) throw new Error(`mcpServers must declare only ${name} as { "type": "http", "url": "${url}" }`)
}

const bumpPatch = version => {
  if (!EXACT_VERSION.test(version)) throw new Error(`plugin version must be MAJOR.MINOR.PATCH, got ${version}`)
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

const withoutReleaseFields = manifest => {
  const { version, metadata = {}, ...rest } = manifest
  const { contentHash, ...otherMetadata } = metadata
  return { ...rest, metadata: otherMetadata }
}

const withLineFeeds = content => (content.includes(0) ? content : Buffer.from(content.toString('latin1').replace(CRLF, '\n'), 'latin1'))

export const contentHash = (files, manifest) => {
  const hash = createHash('sha256')
  const entries = [...files].filter(([relative]) => relative !== MANIFEST).sort(([a], [b]) => (a < b ? -1 : 1))
  for (const [relative, content] of entries) {
    const normalized = withLineFeeds(content)
    hash.update(`${relative}\0${normalized.length}\0`)
    hash.update(normalized)
  }
  hash.update(JSON.stringify(withoutReleaseFields(manifest)))
  return `sha256:${hash.digest('hex')}`
}

const gitFiles = (repoRoot, dir) => {
  const { status, stdout } = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', dir], { cwd: repoRoot, encoding: 'utf8' })
  if (status !== 0) return null
  return stdout.split('\0').filter(Boolean)
}

const lstatListed = absolute => {
  try {
    return fs.lstatSync(absolute, { throwIfNoEntry: false })
  } catch (error) {
    if (error.code === 'ENOTDIR') return undefined
    throw error
  }
}

export const readSource = (repoRoot, dir) => {
  const listed = gitFiles(repoRoot, dir)
  if (listed === null) return readTree(path.join(repoRoot, dir))
  const files = new Map()
  for (const file of listed.sort()) {
    const absolute = path.join(repoRoot, file)
    const stats = lstatListed(absolute)
    if (!stats || stats.isDirectory() || IGNORED_FILES.has(path.basename(file))) continue
    if (stats.isSymbolicLink()) throw new Error(`symlinks are not allowed in a plugin: ${absolute}`)
    files.set(path.posix.relative(dir, file), fs.readFileSync(absolute))
  }
  return files
}

const pinnedReference = mcpPackage => new RegExp(`${mcpPackage.replace(/[/@]/g, '\\$&')}@\\d+\\.\\d+\\.\\d+(?:[-+][\\w.+-]+|\\.\\d+)?`, 'g')

export const pinSkillExamples = ({ repoRoot = REPO_ROOT, name, mcpVersion }) => {
  const { skills, mcpPackage } = PLUGINS[name]
  const pattern = pinnedReference(mcpPackage)
  for (const skill of skills) {
    for (const [relative, content] of readSource(repoRoot, skill)) {
      const text = content.toString('utf8')
      const pinned = text.replace(pattern, `${mcpPackage}@${mcpVersion}`)
      if (pinned !== text) fs.writeFileSync(path.join(repoRoot, skill, relative), pinned)
    }
  }
}

export const skillPins = ({ repoRoot = REPO_ROOT, name }) => {
  const { skills, mcpPackage } = PLUGINS[name]
  const pattern = pinnedReference(mcpPackage)
  return skills.flatMap(skill => [...readSource(repoRoot, skill)].flatMap(([relative, content]) =>
    [...content.toString('utf8').matchAll(pattern)].map(([reference]) => ({ file: `${skill}/${relative}`, version: reference.slice(mcpPackage.length + 1) }))))
}

const desiredSkills = (repoRoot, skills) => {
  const files = new Map()
  for (const skill of skills) {
    const source = readSource(repoRoot, skill)
    if (!source.has('SKILL.md')) throw new Error(`${skill}/SKILL.md does not exist`)
    for (const [relative, content] of source) files.set(`${SKILLS_DIR}/${skill}/${relative}`, content)
  }
  return files
}

export const readPin = ({ repoRoot = REPO_ROOT, name }) => {
  const { mcpPackage } = PLUGINS[name]
  const versions = [...new Set(skillPins({ repoRoot, name }).map(({ version }) => version))]
  if (versions.length !== 1) throw new Error(`expected the skills to pin one ${mcpPackage}@<version>, found ${versions.join(', ') || 'none'}`)
  if (!EXACT_VERSION.test(versions[0])) throw new Error(`${mcpPackage} version must be exact, got ${versions[0]}`)
  return versions[0]
}

const releasedManifest = (manifest, files) => {
  const hash = contentHash(files, manifest)
  const recorded = manifest.metadata?.contentHash
  if (recorded === hash) return manifest
  const version = recorded ? bumpPatch(manifest.version) : manifest.version
  return { ...manifest, version, metadata: { ...manifest.metadata, contentHash: hash } }
}

const compareVersions = (a, b) => {
  const [left, right] = [a, b].map(version => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}

export const checkPinMove = ({ repoRoot = REPO_ROOT, name, mcpVersion, onlyUpgrade = false }) => {
  const { mcpPackage } = PLUGINS[name]
  if (!EXACT_VERSION.test(mcpVersion)) throw new Error(`${mcpPackage} version must be exact, got ${mcpVersion}`)
  if (!onlyUpgrade) return
  const pinned = readPin({ repoRoot, name })
  if (compareVersions(mcpVersion, pinned) < 0) {
    throw new Error(`npm latest ${mcpPackage}@${mcpVersion} is older than the pinned ${pinned}; refusing to downgrade`)
  }
}

export const planSync = ({ repoRoot = REPO_ROOT, name } = {}) => {
  const { skills, mcpServer } = PLUGINS[name]
  const pluginDir = path.join(repoRoot, 'plugins', name)
  const current = readSource(repoRoot, `plugins/${name}`)
  if (!current.has(MANIFEST)) throw new Error(`plugins/${name}/${MANIFEST} does not exist`)

  const desired = new Map([...current].filter(([relative]) => !relative.startsWith(`${SKILLS_DIR}/`)))
  for (const [relative, content] of desiredSkills(repoRoot, skills)) desired.set(relative, content)

  const manifest = JSON.parse(current.get(MANIFEST).toString('utf8'))
  assertHostedServer(manifest, mcpServer)
  desired.set(MANIFEST, Buffer.from(`${JSON.stringify(releasedManifest(manifest, desired), null, 2)}\n`))

  const changes = []
  for (const relative of current.keys()) {
    if (!desired.has(relative)) changes.push({ path: relative, content: null })
  }
  for (const [relative, content] of desired) {
    const existing = current.get(relative)
    if (!existing || !withLineFeeds(existing).equals(withLineFeeds(content))) changes.push({ path: relative, content })
  }
  return { pluginDir, changes }
}

const removeEmptyParents = (dir, stopAt) => {
  for (let current = dir; current !== stopAt && fs.readdirSync(current).length === 0; current = path.dirname(current)) {
    fs.rmdirSync(current)
  }
}

const removeLeftoverDirectory = dir => {
  for (const entry of fs.readdirSync(dir)) {
    if (IGNORED_FILES.has(entry)) fs.rmSync(path.join(dir, entry))
  }
  const kept = fs.readdirSync(dir)
  if (kept.length > 0) throw new Error(`cannot replace the folder ${dir} with a file: it still holds ${kept.join(', ')}, which sync does not track. Move them out and run sync again`)
  fs.rmdirSync(dir)
}

export const applyChanges = ({ pluginDir, changes }) => {
  for (const { path: relative, content } of changes) {
    const target = path.join(pluginDir, relative)
    if (content === null) {
      fs.rmSync(target)
      removeEmptyParents(path.dirname(target), pluginDir)
      continue
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) removeLeftoverDirectory(target)
    fs.writeFileSync(target, content)
  }
}

export const latestVersion = async mcpPackage => {
  const response = await fetch(`https://registry.npmjs.org/${mcpPackage}/latest`)
  if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${mcpPackage}`)
  const { version } = await response.json()
  return version
}

const parseArgs = argv => {
  const options = { check: false, mcpVersion: undefined }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') options.check = true
    else if (argv[i] === '--mcp-version') {
      options.mcpVersion = argv[++i]
      if (!options.mcpVersion || options.mcpVersion.startsWith('--')) throw new Error('--mcp-version needs a version, such as 1.2.3 or latest')
    }
    else throw new Error(`unknown argument: ${argv[i]}`)
  }
  return options
}

const main = async () => {
  const { check, mcpVersion } = parseArgs(process.argv.slice(2))
  let drifted = false
  for (const [name, { mcpPackage }] of Object.entries(PLUGINS)) {
    const resolved = mcpVersion === 'latest' ? await latestVersion(mcpPackage) : mcpVersion
    if (resolved) checkPinMove({ name, mcpVersion: resolved, onlyUpgrade: mcpVersion === 'latest' })
    if (resolved && check && readPin({ name }) !== resolved) {
      console.log(`pin ${mcpPackage}@${readPin({ name })} in the skills, not ${resolved}`)
      drifted = true
    }
    if (resolved && !check) pinSkillExamples({ name, mcpVersion: resolved })
    const plan = planSync({ name })
    for (const { path: relative, content } of plan.changes) {
      console.log(`${content === null ? 'delete' : 'write '} plugins/${name}/${relative}`)
    }
    if (plan.changes.length === 0) continue
    if (check) drifted = true
    else applyChanges(plan)
  }
  if (drifted) {
    console.error('\nplugins/ is out of sync with the skills it bundles. Run: node plugins/sync.mjs')
    process.exit(1)
  }
}

export const invokedDirectly = moduleUrl => Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(moduleUrl)

if (invokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error(error.message)
    process.exit(1)
  })
}
