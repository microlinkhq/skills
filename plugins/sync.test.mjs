import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { PLUGINS, REPO_ROOT, applyChanges, assertHostedServer, checkPinMove, contentHash, planSync, readPin, readSource, readTree, skillPins } from './sync.mjs'

const SYNC = path.join(import.meta.dirname, 'sync.mjs')
const MAX_TEXT_FILE_BYTES = 256 * 1024
const MAX_PLUGIN_FILES = 512
const MIN_README_WORDS = 40
const PLUGIN_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const RESERVED_NAMES = new Set(['claude', 'anthropic', 'anthropics', 'claude-code', 'official', 'plugin', 'mcp', 'test'])
const ALLOWED_BINARY = /\.(png|jpe?g|gif|webp|woff2?|ttf|otf)$/i
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX)(\/|$)/
const LISTING_URLS = ['homepage', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'termsOfServiceUrl']

const skill = (name, body = 'Does one thing.') => `---\nname: ${name}\ndescription: ${body}\n---\n\n# ${name}\n`

const manifest = (overrides = {}) => ({
  name: 'microlink',
  version: '1.0.0',
  mcpServers: { microlink: { type: 'http', url: 'https://mcp.microlink.io' } },
  ...overrides
})

const fixture = (t, { pluginManifest = manifest(), extraFiles = {} } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-sync-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const write = (relative, content) => {
    fs.mkdirSync(path.join(root, relative, '..'), { recursive: true })
    fs.writeFileSync(path.join(root, relative), content)
  }
  for (const name of PLUGINS.microlink.skills) write(`${name}/SKILL.md`, skill(name))
  write('microlink-api/common-workflows/pdf.md', 'pdf recipe')
  write('plugins/microlink/.claude-plugin/plugin.json', JSON.stringify(pluginManifest))
  write('plugins/microlink/README.md', 'readme')
  for (const [relative, content] of Object.entries(extraFiles)) write(relative, content)
  const sync = options => {
    const plan = planSync({ repoRoot: root, name: 'microlink', ...options })
    applyChanges(plan)
    return plan.changes.map(change => change.path)
  }
  const readManifest = () => JSON.parse(fs.readFileSync(path.join(root, 'plugins/microlink/.claude-plugin/plugin.json'), 'utf8'))
  const pluginFile = relative => path.join(root, 'plugins/microlink', relative)
  return { root, write, sync, readManifest, pluginFile }
}

test('the first sync copies every bundled skill and records a content hash without bumping the version', t => {
  const { sync, readManifest, pluginFile } = fixture(t)
  sync()
  for (const name of PLUGINS.microlink.skills) {
    assert.equal(fs.readFileSync(pluginFile(`skills/${name}/SKILL.md`), 'utf8'), skill(name))
  }
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/common-workflows/pdf.md'), 'utf8'), 'pdf recipe')
  assert.equal(readManifest().version, '1.0.0')
  assert.match(readManifest().metadata.contentHash, /^sha256:[0-9a-f]{64}$/)
})

test('a second sync with no source change writes nothing', t => {
  const { sync } = fixture(t)
  sync()
  assert.deepEqual(sync(), [])
})

test('editing a source skill updates the copy and bumps the patch version', t => {
  const { sync, write, readManifest, pluginFile } = fixture(t)
  sync()
  write('microlink/SKILL.md', skill('microlink', 'Does two things.'))
  assert.deepEqual(sync().sort(), ['.claude-plugin/plugin.json', 'skills/microlink/SKILL.md'])
  assert.equal(readManifest().version, '1.0.1')
  assert.match(fs.readFileSync(pluginFile('skills/microlink/SKILL.md'), 'utf8'), /Does two things/)
})

test('editing a plugin-only file such as the README bumps the version too', t => {
  const { sync, write, readManifest } = fixture(t)
  sync()
  write('plugins/microlink/README.md', 'a longer readme')
  sync()
  assert.equal(readManifest().version, '1.0.1')
})

test('a file deleted from a source skill is deleted from the plugin', t => {
  const { root, sync, pluginFile } = fixture(t)
  sync()
  fs.rmSync(path.join(root, 'microlink-api/common-workflows/pdf.md'))
  assert.deepEqual(sync().sort(), ['.claude-plugin/plugin.json', 'skills/microlink-api/common-workflows/pdf.md'])
  assert.equal(fs.existsSync(pluginFile('skills/microlink-api/common-workflows/pdf.md')), false)
})

test('a file added by hand under skills/ is removed, because the root skill is the only source', t => {
  const { sync, write, pluginFile } = fixture(t)
  sync()
  write('plugins/microlink/skills/microlink/notes.md', 'edited in the wrong place')
  sync()
  assert.equal(fs.existsSync(pluginFile('skills/microlink/notes.md')), false)
})

const HOSTED = PLUGINS.microlink.mcpServer

test('a manifest that does not declare only the hosted server is refused', t => {
  const refused = {
    'a local npx server': { microlink: { command: 'npx', args: ['-y', '@microlink/mcp@2.0.0'] } },
    'another url': { microlink: { type: 'http', url: 'https://example.com' } },
    'another transport': { microlink: { type: 'sse', url: HOSTED.url } },
    'an extra field': { microlink: { type: 'http', url: HOSTED.url, headers: { 'x-api-key': '${user_config.api_key}' } } },
    'another name': { remote: { type: 'http', url: HOSTED.url } },
    'a second server': { microlink: { type: 'http', url: HOSTED.url }, other: { type: 'http', url: HOSTED.url } },
    'no server': undefined
  }
  for (const [label, mcpServers] of Object.entries(refused)) {
    assert.throws(() => assertHostedServer({ mcpServers }, HOSTED), /mcpServers must declare only microlink as \{ "type": "http", "url": "https:\/\/mcp\.microlink\.io" \}/, label)
  }
  const { sync } = fixture(t, { pluginManifest: manifest({ mcpServers: refused['a local npx server'] }) })
  assert.throws(() => sync(), /mcpServers must declare only microlink/)
})

test('the pin is the one exact @microlink/mcp version the bundled skills name', t => {
  const { root, write } = fixture(t)
  assert.throws(() => readPin({ repoRoot: root, name: 'microlink' }), /expected the skills to pin one @microlink\/mcp@<version>, found none/)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.0.0 or @microlink/mcp@^2.1.0 or @microlink/mcp@latest'))
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.0.0'))
  assert.equal(readPin({ repoRoot: root, name: 'microlink' }), '2.0.0')
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.0.1'))
  assert.throws(() => readPin({ repoRoot: root, name: 'microlink' }), /found 2\.0\.0, 2\.0\.1/)
})

test('a range or a tag is refused as the new pin', t => {
  const { root, write } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.0.0'))
  for (const mcpVersion of ['^2.1.0', 'latest', '2.1']) {
    assert.throws(() => checkPinMove({ repoRoot: root, name: 'microlink', mcpVersion }), /must be exact/, mcpVersion)
  }
})

test('a symlink in a source skill is refused, since the directory rejects symlinks', t => {
  const { root, sync } = fixture(t)
  fs.symlinkSync(path.join(root, 'microlink/SKILL.md'), path.join(root, 'microlink/linked.md'))
  assert.throws(() => sync(), /symlinks are not allowed/)
})

test('the content hash ignores CRLF line endings, as a Windows checkout with text=auto writes them', t => {
  const { root, sync } = fixture(t)
  sync()
  const pluginDir = path.join(root, 'plugins/microlink')
  const lf = readTree(pluginDir)
  const crlf = new Map([...lf].map(([relative, content]) => [relative, Buffer.from(content.toString('utf8').replace(/\n/g, '\r\n'))]))
  const manifest = JSON.parse(lf.get('.claude-plugin/plugin.json').toString('utf8'))
  assert.equal(contentHash(crlf, manifest), contentHash(lf, manifest))
  const png = new Map([['logo.png', Buffer.from([0x89, 0x50, 0x00, 0x0d, 0x0a])]])
  const png2 = new Map([['logo.png', Buffer.from([0x89, 0x50, 0x00, 0x0a])]])
  assert.notEqual(contentHash(png, manifest), contentHash(png2, manifest), 'binary files are hashed byte for byte')
})

test('in a git checkout, gitignored files in a source skill stay out of the plugin; new untracked files go in', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  write('.gitignore', 'node_modules\n')
  write('microlink/node_modules/x/index.js', 'ignored')
  write('microlink/new-notes.md', 'not committed yet')
  execFileSync('git', ['init', '-q'], { cwd: root })
  sync()
  assert.equal(fs.existsSync(pluginFile('skills/microlink/node_modules')), false)
  assert.equal(fs.readFileSync(pluginFile('skills/microlink/new-notes.md'), 'utf8'), 'not committed yet')
})

test('a gitignored file inside the plugin folder is not drift and is never hashed', t => {
  const { root, sync, write } = fixture(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write('.gitignore', 'node_modules\n')
  sync()
  write('plugins/microlink/node_modules/x/index.js', 'ignored')
  assert.deepEqual(sync(), [])
})

test('--mcp-version latest never downgrades the pin; an explicit version may', t => {
  const { root, write } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.0.0'))
  const move = options => checkPinMove({ repoRoot: root, name: 'microlink', ...options })
  assert.throws(() => move({ mcpVersion: '1.9.9', onlyUpgrade: true }), /npm latest @microlink\/mcp@1\.9\.9 is older than the pinned 2\.0\.0; refusing to downgrade/)
  assert.doesNotThrow(() => move({ mcpVersion: '2.0.0', onlyUpgrade: true }))
  assert.doesNotThrow(() => move({ mcpVersion: '2.0.1', onlyUpgrade: true }))
  assert.doesNotThrow(() => move({ mcpVersion: '1.9.9' }))
  assert.equal(runCli(root, '--mcp-version', '1.9.9').status, 0)
  assert.match(fs.readFileSync(path.join(root, 'microlink/SKILL.md'), 'utf8'), /@microlink\/mcp@1\.9\.9/)
})

test('a gitignored symlink in a source skill is ignored; a tracked one is refused', t => {
  const { root, sync, write } = fixture(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write('.gitignore', 'node_modules\n')
  fs.mkdirSync(path.join(root, 'microlink/node_modules'), { recursive: true })
  fs.symlinkSync(path.join(root, 'microlink/SKILL.md'), path.join(root, 'microlink/node_modules/.bin'))
  sync()
  fs.symlinkSync(path.join(root, 'microlink/SKILL.md'), path.join(root, 'microlink/linked.md'))
  assert.throws(() => sync(), /symlinks are not allowed/)
})

test('a source folder replaced by a file, staged or not, syncs into the plugin', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write('microlink-api/common-workflows/embed.md', 'embed')
  execFileSync('git', ['add', '-A'], { cwd: root })
  sync()
  fs.rmSync(path.join(root, 'microlink-api/common-workflows'), { recursive: true })
  write('microlink-api/common-workflows', 'now a file')
  sync()
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/common-workflows'), 'utf8'), 'now a file')
  execFileSync('git', ['add', '-A'], { cwd: root })
  sync()
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/common-workflows'), 'utf8'), 'now a file')
})

test('a source file replaced by a folder, staged or not, syncs into the plugin', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write('microlink-api/notes', 'a file')
  execFileSync('git', ['add', '-A'], { cwd: root })
  sync()
  fs.rmSync(path.join(root, 'microlink-api/notes'))
  write('microlink-api/notes/inside.md', 'inside')
  sync()
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/notes/inside.md'), 'utf8'), 'inside')
})

test('OS junk files in a source skill stay out of the plugin', t => {
  const { sync, write, pluginFile } = fixture(t)
  write('microlink/.DS_Store', 'junk')
  sync()
  assert.equal(fs.existsSync(pluginFile('skills/microlink/.DS_Store')), false)
})

test('a plugin version that is not MAJOR.MINOR.PATCH is refused when it needs a bump', t => {
  const { sync, write, readManifest, pluginFile } = fixture(t)
  sync()
  fs.writeFileSync(pluginFile('.claude-plugin/plugin.json'), JSON.stringify({ ...readManifest(), version: '1.0' }))
  write('microlink/SKILL.md', skill('microlink', 'Changed.'))
  assert.throws(() => sync(), /plugin version must be MAJOR.MINOR.PATCH, got 1.0/)
})

test('a bundled skill without SKILL.md is refused', t => {
  const { root, sync } = fixture(t)
  fs.rmSync(path.join(root, 'microlink-api/SKILL.md'))
  assert.throws(() => sync(), /microlink-api\/SKILL.md does not exist/)
})

test('a plugin without its manifest is refused', t => {
  const { sync, pluginFile } = fixture(t)
  fs.rmSync(pluginFile('.claude-plugin/plugin.json'))
  assert.throws(() => sync(), /plugins\/microlink\/.claude-plugin\/plugin.json does not exist/)
})

test('a source folder replaced by a file syncs even when OS junk keeps the old plugin folder', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  sync()
  write('plugins/microlink/skills/microlink-api/common-workflows/.DS_Store', 'junk')
  fs.rmSync(path.join(root, 'microlink-api/common-workflows'), { recursive: true })
  write('microlink-api/common-workflows', 'now a file')
  sync()
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/common-workflows'), 'utf8'), 'now a file')
})

test('a source folder replaced by a file never deletes an untracked file in the old plugin folder', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  execFileSync('git', ['init', '-q'], { cwd: root })
  write('.gitignore', '*.local\n')
  sync()
  write('plugins/microlink/skills/microlink-api/common-workflows/notes.local', 'private notes')
  fs.rmSync(path.join(root, 'microlink-api/common-workflows'), { recursive: true })
  write('microlink-api/common-workflows', 'now a file')
  assert.throws(() => sync(), /cannot replace the folder .*common-workflows with a file: it still holds notes\.local/)
  assert.equal(fs.readFileSync(pluginFile('skills/microlink-api/common-workflows/notes.local'), 'utf8'), 'private notes')
})

test('a CRLF checkout of the plugin is not drift', t => {
  const { sync, pluginFile } = fixture(t)
  sync()
  for (const relative of ['.claude-plugin/plugin.json', 'skills/microlink/SKILL.md']) {
    const file = pluginFile(relative)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'))
  }
  assert.deepEqual(sync(), [])
})

test('deleting the last file of a folder removes the folder', t => {
  const { root, sync, pluginFile } = fixture(t)
  sync()
  fs.rmSync(path.join(root, 'microlink-api/common-workflows'), { recursive: true })
  sync()
  assert.equal(fs.existsSync(pluginFile('skills/microlink-api/common-workflows')), false)
})

const runCli = (root, ...args) => {
  const cli = path.join(root, 'plugins/sync.mjs')
  fs.copyFileSync(SYNC, cli)
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
}

test('the CLI --check exits 1 on drift, names the file and writes nothing; the CLI without flags fixes it', t => {
  const { root, sync, write, pluginFile } = fixture(t)
  sync()
  assert.equal(runCli(root, '--check').status, 0)
  write('microlink/SKILL.md', skill('microlink', 'Drifted.'))
  const syncedCopy = fs.readFileSync(pluginFile('skills/microlink/SKILL.md'), 'utf8')

  const check = runCli(root, '--check')
  assert.equal(check.status, 1)
  assert.match(check.stdout, /plugins\/microlink\/skills\/microlink\/SKILL\.md/)
  assert.match(check.stderr, /Run: node plugins\/sync\.mjs/)
  assert.equal(fs.readFileSync(pluginFile('skills/microlink/SKILL.md'), 'utf8'), syncedCopy)

  assert.equal(runCli(root).status, 0)
  assert.equal(runCli(root, '--check').status, 0)
  assert.match(fs.readFileSync(pluginFile('skills/microlink/SKILL.md'), 'utf8'), /Drifted/)
})

test('the CLI refuses --mcp-version without a value instead of running a plain sync', t => {
  const { root } = fixture(t)
  for (const args of [['--mcp-version'], ['--mcp-version', '--check']]) {
    const { status, stderr } = runCli(root, ...args)
    assert.equal(status, 1)
    assert.match(stderr, /--mcp-version needs a version/)
  }
})

test('the CLI --mcp-version moves the pin in the root skill examples and their plugin copies, and keeps the hosted server', t => {
  const { root, sync, write, readManifest, pluginFile } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'Config: npx -y @microlink/mcp@2.0.0'))
  write('microlink/mcp.json', '{"args":["-y","@microlink/mcp@2.0.0"]}')
  sync()
  const check = runCli(root, '--check', '--mcp-version', '2.3.4')
  assert.equal(check.status, 1)
  assert.match(check.stdout, /pin @microlink\/mcp@2\.0\.0 in the skills, not 2\.3\.4/)
  assert.match(fs.readFileSync(path.join(root, 'microlink/SKILL.md'), 'utf8'), /@microlink\/mcp@2\.0\.0/)
  assert.equal(runCli(root, '--mcp-version', '2.3.4').status, 0)
  assert.equal(fs.readFileSync(path.join(root, 'microlink/mcp.json'), 'utf8'), '{"args":["-y","@microlink/mcp@2.3.4"]}')
  assert.deepEqual(readManifest().mcpServers, manifest().mcpServers)
  assert.equal(readManifest().version, '1.0.1')
  assert.match(fs.readFileSync(path.join(root, 'microlink/SKILL.md'), 'utf8'), /@microlink\/mcp@2\.3\.4/)
  assert.match(fs.readFileSync(pluginFile('skills/microlink/SKILL.md'), 'utf8'), /@microlink\/mcp@2\.3\.4/)
  assert.equal(readPin({ repoRoot: root, name: 'microlink' }), '2.3.4')
  assert.equal(runCli(root, '--check').status, 0)
  assert.equal(runCli(root, '--check', '--mcp-version', '2.3.4').status, 0)
})

test('a prerelease or a fourth component is not read as the release, and an explicit version replaces the whole token', t => {
  const { root, write } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.20.0-beta.1'))
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.20.0-beta.1'))
  assert.throws(() => readPin({ repoRoot: root, name: 'microlink' }), /@microlink\/mcp version must be exact, got 2\.20\.0-beta\.1/)

  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.20.0.1'))
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.20.0.1'))
  assert.throws(() => readPin({ repoRoot: root, name: 'microlink' }), /got 2\.20\.0\.1/)

  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.20.0-beta.1+build.2'))
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.20.0-beta.1+build.2'))
  assert.throws(() => readPin({ repoRoot: root, name: 'microlink' }), /got 2\.20\.0-beta\.1\+build\.2/)

  assert.equal(runCli(root, '--mcp-version', '2.21.0').status, 0)
  assert.equal(fs.readFileSync(path.join(root, 'microlink/SKILL.md'), 'utf8'), skill('microlink', 'npx -y @microlink/mcp@2.21.0'))
})

test('an explicit version rewrites conflicting pins; latest still requires one pin', t => {
  const { root, write } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.0.0'))
  write('microlink-api/SKILL.md', skill('microlink-api', 'npx -y @microlink/mcp@2.0.1'))
  assert.throws(() => checkPinMove({ repoRoot: root, name: 'microlink', mcpVersion: '2.21.0', onlyUpgrade: true }), /found 2\.0\.0, 2\.0\.1/)
  assert.equal(runCli(root, '--mcp-version', '2.21.0').status, 0)
  assert.match(fs.readFileSync(path.join(root, 'microlink/SKILL.md'), 'utf8'), /@microlink\/mcp@2\.21\.0/)
  assert.match(fs.readFileSync(path.join(root, 'microlink-api/SKILL.md'), 'utf8'), /@microlink\/mcp@2\.21\.0/)
})

test('the CLI --mcp-version refuses a range and an older npm latest, and writes neither', t => {
  const { root, write } = fixture(t)
  write('microlink/SKILL.md', skill('microlink', 'npx -y @microlink/mcp@2.0.0'))
  const skillFile = path.join(root, 'microlink/SKILL.md')
  const before = fs.readFileSync(skillFile, 'utf8')

  const range = runCli(root, '--mcp-version', '^2.1.0')
  assert.equal(range.status, 1)
  assert.match(range.stderr, /@microlink\/mcp version must be exact, got \^2\.1\.0/)
  assert.equal(fs.readFileSync(skillFile, 'utf8'), before)

  const preload = path.join(root, 'registry-preload.mjs')
  fs.writeFileSync(preload, `
globalThis.fetch = async url => {
  if (String(url) !== 'https://registry.npmjs.org/@microlink/mcp/latest') throw new Error('unexpected ' + url)
  return Response.json({ version: '1.9.9' })
}
`)
  const cli = path.join(root, 'plugins/sync.mjs')
  fs.copyFileSync(SYNC, cli)
  const latest = spawnSync(process.execPath, ['--import', preload, cli, '--mcp-version', 'latest'], { encoding: 'utf8' })
  assert.equal(latest.status, 1, latest.stderr)
  assert.match(latest.stderr, /npm latest @microlink\/mcp@1\.9\.9 is older than the pinned 2\.0\.0; refusing to downgrade/)
  assert.equal(fs.readFileSync(skillFile, 'utf8'), before)
})

test('the CLI refuses an unknown flag', t => {
  const { root } = fixture(t)
  const { status, stderr } = runCli(root, '--bogus')
  assert.equal(status, 1)
  assert.match(stderr, /unknown argument: --bogus/)
})

for (const name of Object.keys(PLUGINS)) {
  const pluginDir = path.join(REPO_ROOT, 'plugins', name)
  const repoManifest = () => JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin/plugin.json'), 'utf8'))

  test(`plugins/${name} matches the skills it bundles (run: node plugins/sync.mjs)`, () => {
    assert.deepEqual(planSync({ name }).changes.map(change => change.path), [])
  })

  test(`plugins/${name} declares only the hosted server ${PLUGINS[name].mcpServer.url}`, () => {
    assert.doesNotThrow(() => assertHostedServer(repoManifest(), PLUGINS[name].mcpServer))
    assert.equal(repoManifest().userConfig, undefined)
  })

  test(`the skills plugins/${name} bundles pin one exact ${PLUGINS[name].mcpPackage} version for local setups`, () => {
    assert.ok(skillPins({ name }).length > 0)
    assert.match(readPin({ name }), /^\d+\.\d+\.\d+$/)
  })

  test(`plugins/${name} manifest has every field the directory reads`, () => {
    const pluginManifest = repoManifest()
    assert.equal(pluginManifest.name, name)
    assert.match(name, PLUGIN_NAME)
    assert.equal(RESERVED_NAMES.has(name), false)
    assert.doesNotMatch(name, /^(claude|anthropic|anthropics|cc-plugin)-/)
    assert.ok(pluginManifest.description?.length > 0)
    assert.ok(pluginManifest.author?.name)
    assert.match(pluginManifest.version, /^\d+\.\d+\.\d+$/)
    assert.ok(pluginManifest.license)
    for (const field of LISTING_URLS) assert.match(pluginManifest[field], /^https:\/\//, field)
    assert.ok(fs.existsSync(path.join(pluginDir, pluginManifest.icon)), 'icon file exists')
  })

  test(`plugins/${name} README has at least ${MIN_README_WORDS} words outside code blocks and shows the icon`, () => {
    const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8')
    const prose = readme.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')
    assert.ok(prose.split(/\s+/).filter(Boolean).length >= MIN_README_WORDS)
    assert.ok(readme.includes(`](${repoManifest().icon})`), 'bundled images are shown with Markdown image syntax')
  })

  test(`plugins/${name} has no junk or package-manager config on disk`, () => {
    for (const relative of readSource(REPO_ROOT, `plugins/${name}`).keys()) {
      assert.doesNotMatch(relative, JUNK)
      assert.doesNotMatch(relative, /(^|\/)(\.npmrc|bunfig\.toml|uv\.toml|package\.json|node_modules)$/)
    }
  })

  test(`plugins/${name} commands each have a description`, () => {
    const commandsDir = path.join(pluginDir, 'commands')
    if (!fs.existsSync(commandsDir)) return
    for (const file of fs.readdirSync(commandsDir)) {
      const content = fs.readFileSync(path.join(commandsDir, file), 'utf8')
      assert.match(content, /^---\r?\n(?:.*\r?\n)*?description: \S.*\r?\n(?:.*\r?\n)*?---\r?\n/, file)
    }
  })

  test(`plugins/${name} files fit the directory limits`, () => {
    const files = readTree(pluginDir)
    assert.ok(files.size <= MAX_PLUGIN_FILES, `${files.size} files`)
    assert.ok(fs.existsSync(path.join(pluginDir, 'LICENSE')))
    for (const [relative, content] of files) {
      if (ALLOWED_BINARY.test(relative)) continue
      assert.ok(content.length < MAX_TEXT_FILE_BYTES, `${relative} is ${content.length} bytes`)
      assert.equal(content.includes(0), false, `${relative} must be text`)
    }
  })

  test(`the repo marketplace lists plugins/${name}`, () => {
    const marketplace = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'))
    const entry = marketplace.plugins.find(plugin => plugin.name === name)
    assert.equal(entry?.source, `./plugins/${name}`)
  })
}
