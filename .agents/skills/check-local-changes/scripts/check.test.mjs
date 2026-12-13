import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const CHECK = join(import.meta.dirname, 'check.js')

const skill = (name, description = 'Does one thing.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`

const section = name => `### ${name}\n\n> \`npx -y skills add microlinkhq/skills/${name}\`\n\nDoes one thing.\n`

const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  XDG_CONFIG_HOME: '/dev/null'
}

const setup = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'check-skills-'))
  t.after(() => rmSync(root, { recursive: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], { cwd: root, env })
  const write = (path, content) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  git('init', '-q')
  for (const [path, content] of Object.entries(files)) write(path, content)
  git('add', '-A')
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
  const check = () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CHECK], { cwd: root, env, encoding: 'utf8' })
    return { status, output: stdout + stderr }
  }
  return { check, write }
}

const VALID = { 'README.md': section('one'), 'one/SKILL.md': skill('one') }

test('a valid repo passes, with and without local changes', t => {
  const { check, write } = setup(t, VALID)
  assert.equal(check().status, 0)
  write('one/notes.md', 'notes')
  assert.equal(check().status, 0)
})

test('a README section for a deleted skill fails, even when nothing changed', t => {
  const { check } = setup(t, { ...VALID, 'README.md': section('one') + section('gone') })
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /README\.md lists `gone` but gone\/SKILL\.md does not exist/)
})

test('a README section whose folder has no SKILL.md fails', t => {
  const { check } = setup(t, { ...VALID, 'README.md': section('one') + section('empty'), 'empty/notes.md': 'notes' })
  assert.equal(check().status, 1)
})

test('every skill is checked, not only the changed ones', t => {
  const { check, write } = setup(t, {
    'README.md': section('one') + section('two'),
    'one/SKILL.md': skill('one'),
    'two/SKILL.md': skill('other')
  })
  write('one/notes.md', 'notes')
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /two\/SKILL\.md frontmatter name is `other`, expected `two`/)
})

test('a skill missing from the README fails, also when its name starts another one', t => {
  const { check } = setup(t, { 'README.md': section('one-more'), 'one/SKILL.md': skill('one'), 'one-more/SKILL.md': skill('one-more') })
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /README\.md has no `### one` section/)
})

test('each section needs its own install command', t => {
  const { check } = setup(t, {
    'README.md': `${section('one-more').replace('### one-more', '### one')}\n${section('one-more')}\n${section('one').split('\n')[2]}\n`,
    'one/SKILL.md': skill('one'),
    'one-more/SKILL.md': skill('one-more')
  })
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /`### one` section has no install command/)
})

test('an install command without npx -y fails', t => {
  const { status, output } = setup(t, { ...VALID, 'README.md': section('one').replace('npx -y ', '') }).check()
  assert.equal(status, 1)
  assert.match(output, /`### one` section has no install command/)
})

test('a companion skill stays out of the README, also with a folded description', t => {
  const folded = ['>', '>-', '>+', '|', '|-'].map(style => `${style}\n  Not an entry point.\n  Open it from one.`)
  for (const description of ['Not an entry point. Open it from one.', ...folded]) {
    const { check } = setup(t, { ...VALID, 'two/SKILL.md': skill('two', description) })
    assert.equal(check().status, 0)
  }
})

test('a companion skill cannot link outside its folder either', t => {
  const companion = `${skill('two', 'Not an entry point.')}\n[one](../one/SKILL.md)\n`
  assert.equal(setup(t, { ...VALID, 'two/SKILL.md': companion }).check().status, 1)
})

test('a folded description counts its text toward the limit', t => {
  const fold = length => `>-\n  ${'a'.repeat(length - 2)}\n  b`
  assert.equal(setup(t, { ...VALID, 'one/SKILL.md': skill('one', fold(1024)) }).check().status, 0)
  const { status, output } = setup(t, { ...VALID, 'one/SKILL.md': skill('one', fold(1025)) }).check()
  assert.equal(status, 1)
  assert.match(output, /description is 1025 chars/)
})

test('a field after a folded description is not part of it', t => {
  const folded = `>-\n  ${'a'.repeat(1024)}`
  for (const metadata of ['metadata:\n  internal: true', `metadata: { summary: "${'b'.repeat(70)}" }`, `metadata: {\n  summary: "${'b'.repeat(70)}"\n}`]) {
    assert.equal(setup(t, { ...VALID, 'one/SKILL.md': skill('one', `${folded}\n${metadata}`) }).check().status, 0, metadata)
  }
})

test('a folder without SKILL.md or a README section only warns', t => {
  const { status, output } = setup(t, { ...VALID, 'empty/notes.md': 'notes' }).check()
  assert.equal(status, 0)
  assert.match(output, /`empty\/` has no SKILL\.md and no README entry/)
})

test('a relative link out of the skill fails, a link inside it or a full URL passes', t => {
  const withLink = link => setup(t, { ...VALID, 'one/SKILL.md': `${skill('one')}\n[two](${link})\n` }).check()
  for (const link of ['../two/SKILL.md', './../two/SKILL.md', 'docs/../../two/SKILL.md', '<../two/SKILL.md>', '<../two/my file.md>']) {
    const { status, output } = withLink(link)
    assert.equal(status, 1, link)
    assert.match(output, /one\/SKILL\.md links outside its folder/)
  }
  assert.equal(withLink('notes.md) and [three](../three/SKILL.md').status, 1)
  for (const link of ['notes.md', './docs/../notes.md', 'https://example.com/a/../../../../b', '<notes.md>', '<https://example.com/a/../../../../b>']) {
    assert.equal(withLink(link).status, 0, link)
  }
})

test('a changed folder without SKILL.md and a junk file fail', t => {
  const { check, write } = setup(t, VALID)
  write('draft/notes.md', 'notes')
  write('one/.DS_Store', '')
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /draft\/SKILL\.md is missing/)
  assert.match(output, /junk file staged for commit: one\/\.DS_Store/)
})

test('a metadata summary must be 70 to 160 characters when present', t => {
  const withSummary = summary => {
    const description = `Does one thing.\nmetadata:\n  summary: ${summary}`
    return setup(t, { ...VALID, 'one/SKILL.md': skill('one', description) }).check()
  }
  for (const length of [70, 160]) assert.equal(withSummary('a'.repeat(length)).status, 0, length)
  for (const length of [69, 161]) {
    const { status, output } = withSummary('a'.repeat(length))
    assert.equal(status, 1, length)
    assert.match(output, new RegExp(`one/SKILL\\.md metadata\\.summary is ${length} chars \\(70 to 160\\)`))
  }
  assert.equal(setup(t, VALID).check().status, 0)
})

test('a metadata summary counts quoted and folded text, not the quotes or the indicator', t => {
  const withSummary = summary => {
    const description = `Does one thing.\nmetadata:\n  internal: true\n  summary: ${summary}\ndisable-model-invocation: true`
    return setup(t, { ...VALID, 'one/SKILL.md': skill('one', description) }).check()
  }
  assert.equal(withSummary(`"${'a'.repeat(160)}"`).status, 0)
  assert.equal(withSummary(`'${'a'.repeat(160)}'`).status, 0)
  assert.equal(withSummary(`"${'a'.repeat(161)}"`).status, 1)
  for (const style of ['>', '>-', '>+', '|', '|-', '|+']) {
    assert.equal(withSummary(`${style}\n    ${'a'.repeat(80)}\n    ${'b'.repeat(79)}`).status, 0, style)
    assert.equal(withSummary(`${style}\n    ${'a'.repeat(80)}\n    ${'b'.repeat(80)}`).status, 1, style)
  }
  for (const quote of ['"', "'"]) {
    for (const opener of ['[', '{']) {
      assert.equal(withSummary(`${quote}${opener}${'a'.repeat(69)}${quote}`).status, 0, `${quote}${opener}`)
    }
  }
  for (const opener of ['[', '{']) {
    assert.equal(withSummary(`>-\n    ${opener}${'a'.repeat(69)}`).status, 0, opener)
  }
  assert.equal(withSummary(`>-\n    ${'a'.repeat(80)}\n\n    ${'b'.repeat(79)}`).status, 0)
  assert.equal(withSummary(`>-\n    ${'a'.repeat(80)}\n\n    ${'b'.repeat(80)}`).status, 1)
  assert.equal(withSummary(`>\n    ${'a'.repeat(80)}\n\n    ${'b'.repeat(79)}`).status, 0)
  assert.equal(withSummary(`|\n    ${'a'.repeat(80)}\n\n    ${'b'.repeat(79)}`).status, 1)
  assert.equal(withSummary(`|\n    ${'a'.repeat(80)}\n\n    ${'b'.repeat(78)}`).status, 0)
  assert.equal(withSummary(`|\n\n    ${'a'.repeat(160)}`).status, 1)
  assert.equal(withSummary(`>\n\n    ${'a'.repeat(160)}`).status, 0)
  for (const style of ['|+', '>+']) {
    assert.equal(withSummary(`${style}\n    ${'a'.repeat(159)}\n\n  later: true`).status, 0, style)
    assert.equal(withSummary(`${style}\n    ${'a'.repeat(160)}\n\n  later: true`).status, 1, style)
  }
  assert.equal(withSummary(`|-\n    ${'a'.repeat(160)}\n\n  later: true`).status, 0)
  assert.equal(withSummary(`>-\n    ${'a'.repeat(80)}\n\n\n    ${'b'.repeat(79)}`).status, 1)
  assert.equal(withSummary(`>-\n    ${'a'.repeat(150)}\n  later: true`).status, 0)
  for (const quote of ['"', "'"]) {
    assert.equal(withSummary(`${quote}${'a'.repeat(80)}\n  ${'a'.repeat(79)}${quote}`).status, 0, quote)
    assert.equal(withSummary(`${quote}${'a'.repeat(80)}\n  ${'a'.repeat(80)}${quote}`).status, 1, quote)
  }
  assert.equal(withSummary(`"${'a'.repeat(80)}\\\n  ${'a'.repeat(80)}"`).status, 0)
  assert.equal(withSummary(`"${'a'.repeat(81)}\\\n  ${'a'.repeat(80)}"`).status, 1)
  assert.equal(withSummary(`"${'a'.repeat(78)}\\\\\n  ${'a'.repeat(80)}"`).status, 0)
  assert.equal(withSummary(`"${'a'.repeat(79)}\\\\\n  ${'a'.repeat(80)}"`).status, 1)
  assert.equal(withSummary(`'${'a'.repeat(79)}\\\n  ${'a'.repeat(80)}'`).status, 1)
  const quoted = 'say \\"hi\\" ' + 'a'.repeat(151)
  assert.equal(quoted.replace(/\\"/g, '"').length, 160)
  assert.equal(withSummary(`"${quoted}"`).status, 0)
  assert.equal(withSummary(`"${quoted}a"`).status, 1)
  assert.equal(withSummary(`"${'a'.repeat(159)}\\n"`).status, 0)
  assert.equal(withSummary(`"${'a'.repeat(160)}\\n"`).status, 1)
  assert.equal(withSummary(`'${'a'.repeat(158)}''s'`).status, 0)
  assert.equal(withSummary(`'${'a'.repeat(159)}''s'`).status, 1)
})

test('a summary inside a flow metadata map is held to the same limits', t => {
  const withFlow = metadata => {
    const description = `Does one thing.\nmetadata: ${metadata}\ndisable-model-invocation: true`
    return setup(t, { ...VALID, 'one/SKILL.md': skill('one', description) }).check()
  }
  const quoted = (inner, quote = '"') => `{ summary: ${quote}${inner}${quote} }`
  assert.equal(withFlow(quoted('a'.repeat(70))).status, 0)
  assert.equal(withFlow(quoted('a'.repeat(69))).status, 1)
  assert.equal(withFlow(quoted('a'.repeat(160))).status, 0)
  assert.equal(withFlow(quoted('a'.repeat(161))).status, 1)
  assert.equal(withFlow(`{ summary: ${'a'.repeat(70)} }`).status, 0)
  assert.equal(withFlow(`{ internal: true, summary: ${'a'.repeat(10)} }`).status, 1)
  assert.equal(withFlow(`{ internal: true, summary: "${'a'.repeat(70)}" }`).status, 0)
  assert.equal(withFlow(`{ summary: "${'a'.repeat(60)}, ${'b'.repeat(8)}" }`).status, 0)
  assert.equal(withFlow(`{ summary: '${'a'.repeat(68)}''s' }`).status, 0)
  assert.equal(withFlow(`{ summary: '${'a'.repeat(68)}''s', internal: true }`).status, 0)
  assert.equal(withFlow(`{ summary: '${'a'.repeat(60)}''s, ${'b'.repeat(6)}' }`).status, 0)
  assert.equal(withFlow(`{ summary: team's ${'a'.repeat(63)} }`).status, 0)
  const escaped = 'say \\" } ' + 'a'.repeat(62)
  assert.equal(escaped.replace(/\\"/g, '"').length, 70)
  assert.equal(withFlow(`{ summary: "${escaped}" }`).status, 0)
  assert.equal(withFlow(`{ summary: "${'a'.repeat(68)} }" }`).status, 0)
  assert.equal(withFlow(`{ summary: "${'a'.repeat(68)} {" }`).status, 0)
  assert.equal(withFlow('{}').status, 0)
  assert.equal(withFlow('{\n}').status, 0)
  assert.equal(withFlow(`{\n  summary: "${'a'.repeat(80)}\n  ${'a'.repeat(79)}",\n  internal: true\n}`).status, 0)
  assert.equal(withFlow('{ internal: true }').status, 0)
  assert.equal(withFlow(`{ summary: [${'a'.repeat(80)}] }`).status, 1)
  assert.equal(withFlow(`{ summary: { ${'a'.repeat(70)} } }`).status, 1)
  assert.equal(withFlow(`{ summary: "${'a'.repeat(70)}"`).status, 1)
  assert.equal(withFlow(`{summary:"${'a'.repeat(70)}"}`).status, 0)
  assert.equal(withFlow(`{\n  summary: "${'a'.repeat(10)}"\n}`).status, 1)
  assert.equal(withFlow('# Website fields\n  summary: Too short.').status, 1)
  assert.equal(withFlow(`# Website fields\n  summary: ${'a'.repeat(70)}`).status, 0)
  assert.equal(withFlow(`{\n  summary: "${'a'.repeat(80)}\n  ${'a'.repeat(80)}"\n}`).status, 1)
  assert.equal(withFlow(`{\n  summary: '${'a'.repeat(80)}\n  ${'a'.repeat(79)}'\n}`).status, 0)
  assert.equal(withFlow(`{\n  summary: "${'a'.repeat(70)}"\n}`).status, 0)
  assert.equal(withFlow(`{\n  summary: >-\n    ${'a'.repeat(80)}\n    ${'b'.repeat(79)}\n}`).status, 0)
  assert.equal(withFlow(`{\n  summary: >-\n    ${'a'.repeat(80)}\n\n\n    ${'b'.repeat(79)}\n}`).status, 1)
  assert.equal(withFlow(`{\n  summary: >-\n    ${'a'.repeat(79)},\n    ${'b'.repeat(80)}\n}`).status, 1)
  assert.equal(withFlow(`{\n  internal: true, summary: "${'a'.repeat(10)}"\n}`).status, 1)
  assert.equal(withFlow(`{\n  internal: true, summary: "${'a'.repeat(70)}"\n}`).status, 0)
  assert.equal(withFlow(`{\n  internal: true, summary: "${'a'.repeat(161)}"\n}`).status, 1)
  assert.equal(withFlow(`{\n  summary: "${'a'.repeat(60)}, ${'b'.repeat(8)}", internal: true\n}`).status, 0)
})

test('a metadata summary that is empty or not a string fails', t => {
  for (const summary of ['', '""', `[${'a'.repeat(80)}]`, `{ text: ${'a'.repeat(80)} }`]) {
    const description = `Does one thing.\nmetadata:\n  summary: ${summary}`
    const { status, output } = setup(t, { ...VALID, 'one/SKILL.md': skill('one', description) }).check()
    assert.equal(status, 1, summary)
    assert.match(output, /one\/SKILL\.md metadata\.summary /)
  }
})

const PLUGIN_SYNC_STUB = `import { existsSync } from 'node:fs'
const drifted = existsSync(new URL('drifted', import.meta.url))
if (process.argv.includes('--check') && drifted) {
  console.log('write  plugins/microlink/skills/microlink/SKILL.md')
  process.exit(1)
}
`

test('a plugins/ folder is not mistaken for a skill directory', t => {
  const { check } = setup(t, { ...VALID, 'plugins/microlink/README.md': 'readme', 'plugins/sync.mjs': PLUGIN_SYNC_STUB })
  const { status, output } = check()
  assert.equal(status, 0, output)
  assert.doesNotMatch(output, /plugins/)
})

test('a plugin out of sync with its bundled skills fails and names the drifted file', t => {
  const { check } = setup(t, { ...VALID, 'plugins/sync.mjs': PLUGIN_SYNC_STUB, 'plugins/drifted': '' })
  const { status, output } = check()
  assert.equal(status, 1)
  assert.match(output, /plugins\/ is out of sync.*node plugins\/sync\.mjs.*skills\/microlink\/SKILL\.md/)
})
