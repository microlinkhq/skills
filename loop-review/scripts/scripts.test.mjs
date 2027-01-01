import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './temp-dir.cjs'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const SETUP = join(SCRIPTS, 'setup.py')
const RUN = join(SCRIPTS, 'run.sh')
const HUNG_AFTER_MS = 120000

const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1'
}

const FAKE_GH = `#!/usr/bin/env bash
[ "$1" = api ] && [[ "$2" =~ ^projects/[0-9]+$ ]] && { cat "$FAKE_PROJECT"; exit; }
case "$1 $2" in
  "pr view"|"api "*) cat "$FAKE_META" ;;
  "repo clone") git clone -q "$FAKE_CLONE_SRC" "$4" ;;
  "") exit 64 ;;
  ?*) exit 1 ;;
esac
`

const FAKE_PNPM = `#!/usr/bin/env bash
echo "$PWD" >> "$FAKE_PNPM_LOG"
echo "$* node=$(node --version 2>/dev/null)" >> "$FAKE_PNPM_LOG.args"
[ -n "\${FAKE_PNPM_FAIL:-}" ] && { echo "ERR_PNPM boom"; exit 1; }
grep -q foreign node_modules/.modules.yaml 2>/dev/null && [[ " $* " != *" --config.confirmModulesPurge=false "* ]] && { echo "ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY"; exit 1; }
[ -n "\${CI:-}" ] && [ ! -f pnpm-lock.yaml ] && { echo "ERR_PNPM_NO_LOCKFILE"; exit 1; }
[ -t 0 ] && { echo "stdin is a terminal"; exit 1; }
mkdir -p node_modules && echo pnpm > node_modules/.modules.yaml
`

const repositoryWithFeatureBranch = ({ kind = 'github', slug = 'acme/app', state, fork = false, forkOwner = 'someone', maintainerEdits = true } = {}) => {
  const root = realpathSync(tempDir('loop-review-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  for (const [name, body] of [['gh', FAKE_GH], ['glab', FAKE_GH], ['pnpm', FAKE_PNPM]]) {
    writeFileSync(join(bin, name), body)
    chmodSync(join(bin, name), 0o755)
  }
  const host = `${kind}.com`
  const remote = join(root, 'remotes', host, `${slug}.git`)
  mkdirSync(remote, { recursive: true })
  const env = {
    ...process.env,
    ...GIT_ENV,
    PATH: `${bin}:${process.env.PATH}`,
    LOOP_REVIEW_CACHE: join(root, 'cache'),
    HOME: join(root, 'home'),
    NVM_DIR: join(root, 'home', '.nvm'),
    FAKE_META: join(root, 'meta.json'),
    FAKE_PROJECT: join(root, 'project.json'),
    FAKE_CLONE_SRC: remote,
    FAKE_PNPM_LOG: join(root, 'pnpm.log')
  }
  const name = slug.split('/').pop()
  const meta = kind === 'github'
    ? {
        state: state ?? 'OPEN',
        title: 'Add feat',
        headRefName: 'feat',
        baseRefName: 'main',
        isCrossRepository: fork,
        headRepository: { name },
        headRepositoryOwner: { login: fork ? forkOwner : slug.split('/')[0] },
        maintainerCanModify: fork && maintainerEdits
      }
    : { state: state ?? 'opened', title: 'Add feat', source_branch: 'feat', target_branch: 'main', source_project_id: fork ? 2 : 1, target_project_id: 1, allow_collaboration: fork && maintainerEdits }
  writeFileSync(env.FAKE_META, JSON.stringify(meta))
  writeFileSync(env.FAKE_PROJECT, JSON.stringify({ path_with_namespace: `${forkOwner}/${name}` }))
  const git = (cwd, script) => {
    assert.ok(cwd, 'a fixture command needs its directory, or it runs in the repository under test')
    return execFileSync('bash', ['-ec', script], { cwd, env, encoding: 'utf8' }).trim()
  }
  git(root, `git init -q --bare -b main "${remote}"
    git clone -q "${remote}" seed && cd seed
    echo '{"name":"app","packageManager":"pnpm@9.0.0"}' > package.json
    echo node_modules > .gitignore
    git add . && git commit -qm seed && git push -q origin main
    git switch -qc feat && echo feat > feat.txt && git add feat.txt && git commit -qm feat && git push -q origin feat
    git switch -q main`)
  const forkRemote = join(root, 'remotes', host, forkOwner, `${name}.git`)
  if (fork) {
    git(root, `git clone -q --bare "${remote}" "${forkRemote}"
      git clone -q "${forkRemote}" forked && cd forked && git switch -q feat
      echo fork > fork.txt && git add fork.txt && git commit -qm fork && git push -q origin feat`)
  }
  const work = join(root, 'work')
  git(root, `git clone -q "${remote}" work`)
  const url = kind === 'github' ? `https://github.com/${slug}/pull/7` : `https://gitlab.com/${slug}/-/merge_requests/7`
  const setup = (cwd = work, extra = {}) => {
    const result = spawnSync('python3', [SETUP, url], { cwd, env: { ...env, ...extra }, encoding: 'utf8' })
    const values = Object.fromEntries(
      result.stdout.split('\n').filter(line => /^[A-Z_]+=/.test(line)).map(line => {
        const index = line.indexOf('=')
        return [line.slice(0, index), line.slice(index + 1)]
      })
    )
    return { status: result.status, stdout: result.stdout, ...values }
  }
  const lines = file => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [])
  const pnpmRuns = () => lines(env.FAKE_PNPM_LOG)
  const pnpmArgs = () => lines(`${env.FAKE_PNPM_LOG}.args`)
  const pushRemote = script => git(join(root, 'seed'), `git switch -q feat && ${script} && git push -q origin feat`)
  const review = join(root, 'cache', host, slug, '7')
  return { root, work, env, git, setup, pnpmRuns, pnpmArgs, pushRemote, review, remote, forkRemote }
}

const installed = (f, tree) => f.git(tree, 'mkdir -p node_modules && sleep 1 && echo pnpm > node_modules/.modules.yaml')

test('the worktree the feature was written in is reviewed in place, with no clone and no install', t => {
  const f = repositoryWithFeatureBranch()
  const feature = join(f.root, 'workspaces', 'feature')
  f.git(f.work, `git worktree add -q "${feature}" feat`)
  installed(f, feature)
  f.pushRemote('echo two > two.txt && git add two.txt && git commit -qm two')
  const out = f.setup(f.work)
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.TREE, feature)
  assert.equal(out.TREE_KIND, 'feature')
  assert.equal(out.BRANCH, 'feat')
  assert.equal(out.PUSH, 'git push origin HEAD:refs/heads/feat')
  assert.equal(out.PULL, 'git pull --rebase origin feat')
  assert.equal(out.UNPUSHED, '0')
  assert.equal(out.INSTALL, 'reused')
  assert.ok(existsSync(join(feature, 'two.txt')), 'fast-forwarded to the remote head')
  assert.deepEqual(f.pnpmRuns(), [])
  assert.ok(!existsSync(join(f.root, 'cache')), 'no clone and no review tree')
})

test('the main checkout counts as the feature tree when it is on the head branch', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat')
  const out = f.setup()
  assert.equal(out.TREE, f.work, out.stdout)
  assert.equal(out.TREE_KIND, 'feature')
  assert.equal(out.INSTALL, 'pnpm install', 'a missing node_modules is installed')
  assert.equal(f.setup().INSTALL, 'reused')
  assert.equal(f.pnpmRuns().length, 1)
})

test('a feature tree with uncommitted changes is left alone; the review gets its own tree with node_modules copied', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && echo wip >> feat.txt')
  installed(f, f.work)
  const out = f.setup()
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.TREE, f.review)
  assert.equal(out.TREE_KIND, 'review')
  assert.equal(out.BRANCH, 'loop-review/7')
  assert.equal(out.PUSH, 'git push origin HEAD:refs/heads/feat')
  assert.match(out.INSTALL, /^copied from .*work, then pnpm install$/)
  assert.equal(out.FEATURE_UNPUSHED, 'none')
  assert.equal(f.git(f.work, 'git status --porcelain'), 'M feat.txt')
  assert.equal(f.git(f.work, 'git branch --show-current'), 'feat')
})

test('a feature tree with unpushed commits is never published: the review gets its own tree', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && echo mine > mine.txt && git add mine.txt && git commit -qm mine')
  const out = f.setup()
  assert.equal(out.TREE_KIND, 'review', out.stdout)
  assert.ok(!existsSync(join(out.TREE, 'mine.txt')))
  assert.equal(out.FEATURE_UNPUSHED, `1 in ${f.work}`)
})

test('a second run reuses the review tree, keeps its unpushed fixes and does not install again', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && echo wip >> feat.txt')
  const first = f.setup()
  assert.equal(first.STATUS, 'ready', first.stdout)
  f.git(first.TREE, 'echo fix > fix.txt && git add fix.txt && git commit -qm fix')
  f.pushRemote('true')
  const second = f.setup()
  assert.equal(second.STATUS, 'ready', second.stdout)
  assert.equal(second.TREE, first.TREE)
  assert.equal(second.UNPUSHED, '1')
  assert.equal(second.INSTALL, 'reused')
  assert.equal(f.pnpmRuns().length, 1)
})

test('a review tree an older run left anywhere is reused where it is', t => {
  const f = repositoryWithFeatureBranch()
  const old = join(f.root, 'tmp-review')
  f.git(f.work, `git worktree add -q -b loop-review/7 "${old}" origin/feat`)
  const out = f.setup()
  assert.equal(out.TREE, old, out.stdout)
  assert.equal(out.TREE_KIND, 'review')
})

test('a review tree that diverged from the remote stops with the pull to run', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && echo wip >> feat.txt')
  f.setup()
  f.git(f.review, 'echo fix > fix.txt && git add fix.txt && git commit -qm fix')
  f.pushRemote('echo two > two.txt && git add two.txt && git commit -qm two')
  const out = f.setup()
  assert.equal(out.STATUS, 'blocked')
  assert.match(out.REASON, /diverged: run `git pull --rebase origin feat` there/)
})

test('a lockfile-free pnpm repository installs, even when the agent runs with CI set', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat')
  const out = f.setup(f.work, { CI: '1' })
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.INSTALL, 'pnpm install')
})

test('a dependency change installs again', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat')
  f.setup()
  f.pushRemote(`mkdir -p packages/a && echo '{"name":"a"}' > packages/a/package.json && git add packages && git commit -qm pkg`)
  assert.equal(f.setup().INSTALL, 'pnpm install')
  assert.equal(f.pnpmRuns().length, 2)
})

test('a failed install is one REASON line with the log tail after it', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat')
  const out = f.setup(f.work, { FAKE_PNPM_FAIL: '1' })
  assert.equal(out.STATUS, 'blocked')
  assert.match(out.REASON, /^`pnpm install` exited 1, log .*install\.log$/)
  assert.match(out.stdout, /--- detail\nERR_PNPM boom/)
})

test('outside a clone of the repository, one cached clone is made and reused', t => {
  const f = repositoryWithFeatureBranch()
  const elsewhere = join(f.root, 'elsewhere')
  mkdirSync(elsewhere)
  const out = f.setup(elsewhere)
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.ok(existsSync(join(f.root, 'cache', 'github.com', 'acme', 'app', '_clone', '.git')))
  assert.equal(f.setup(elsewhere).TREE, out.TREE)
})

test('a GitLab merge request in a nested group is read through glab', t => {
  const f = repositoryWithFeatureBranch({ kind: 'gitlab', slug: 'microlink/tools/app' })
  f.git(f.work, 'git switch -q feat')
  const out = f.setup()
  assert.equal(out.TREE_KIND, 'feature', out.stdout)
  assert.equal(out.PR, 'https://gitlab.com/microlink/tools/app/-/merge_requests/7')
})

test('a closed pull request, one from a fork without maintainer edits, or something that is not one, stops before touching any tree', t => {
  const closed = repositoryWithFeatureBranch({ state: 'MERGED' }).setup()
  assert.match(closed.REASON, /is MERGED, not open/)
  const mergedFromDeletedFork = repositoryWithFeatureBranch({ state: 'MERGED', fork: true })
  const merged = JSON.parse(readFileSync(mergedFromDeletedFork.env.FAKE_META, 'utf8'))
  writeFileSync(mergedFromDeletedFork.env.FAKE_META, JSON.stringify({ ...merged, headRepository: null, headRepositoryOwner: null }))
  assert.match(mergedFromDeletedFork.setup().REASON, /is MERGED, not open/)
  const closedFromDeletedFork = repositoryWithFeatureBranch({ kind: 'gitlab', state: 'closed', fork: true })
  rmSync(closedFromDeletedFork.env.FAKE_PROJECT)
  assert.match(closedFromDeletedFork.setup().REASON, /is closed, not open/)
  for (const kind of ['github', 'gitlab']) {
    const locked = repositoryWithFeatureBranch({ kind, fork: true, maintainerEdits: false })
    const out = locked.setup()
    assert.equal(out.STATUS, 'blocked')
    assert.match(out.REASON, /comes from the fork someone\/app, which does not let maintainers push to feat: ask its author to allow edits by maintainers/)
    assert.ok(!existsSync(locked.review))
    assert.equal(locked.git(locked.work, 'git remote'), 'origin', 'no fork remote added')
  }
  const deleted = repositoryWithFeatureBranch({ fork: true })
  const meta = JSON.parse(readFileSync(deleted.env.FAKE_META, 'utf8'))
  writeFileSync(deleted.env.FAKE_META, JSON.stringify({ ...meta, headRepository: null, headRepositoryOwner: null }))
  const gone = deleted.setup()
  assert.equal(gone.STATUS, 'blocked')
  assert.match(gone.REASON, /comes from a fork that was deleted/)
  assert.ok(!existsSync(deleted.review))
  const f = repositoryWithFeatureBranch()
  const bad = spawnSync('python3', [SETUP, 'https://github.com/acme/app'], { cwd: f.work, env: f.env, encoding: 'utf8' })
  assert.equal(bad.status, 2)
  assert.match(bad.stdout, /is not a pull request URL/)
  assert.ok(!existsSync(f.review))
})

for (const kind of ['github', 'gitlab']) test(`a ${kind} pull request from a fork is reviewed on the fork's branch and pushed back to the fork`, t => {
  const f = repositoryWithFeatureBranch({ kind, fork: true })
  f.git(f.work, 'git switch -q feat')
  const out = f.setup()
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.TREE, f.review, 'a local branch that only shares the name is not the feature tree')
  assert.equal(out.TREE_KIND, 'review')
  assert.equal(out.BRANCH, 'loop-review/7')
  assert.equal(out.BASE, 'origin/main')
  assert.equal(out.PUSH, 'git push someone HEAD:refs/heads/feat')
  assert.equal(out.PULL, 'git pull --rebase someone feat')
  assert.ok(existsSync(join(f.review, 'fork.txt')), "the fork's commit is in the review tree")
  assert.equal(f.git(f.work, 'git remote get-url someone'), f.forkRemote)
  f.git(f.review, `echo fix > fix.txt && git add fix.txt && git commit -qm fix && ${out.PUSH} -q`)
  assert.equal(f.git(f.root, `git --git-dir="${f.forkRemote}" log -1 --format=%s feat`), 'fix')
  assert.equal(f.git(f.root, `git --git-dir="${f.remote}" log -1 --format=%s feat`), 'feat', 'the base repository is untouched')
  f.git(f.work, 'git commit -q --allow-empty -m unrelated')
  const again = f.setup()
  assert.equal(again.FEATURE_UNPUSHED, 'none', 'a local branch that only shares the name is not reported')
  assert.equal(again.TREE, f.review)
  assert.equal(again.UNPUSHED, '0')
  assert.equal(f.git(f.work, 'git remote').split('\n').sort().join(' '), 'origin someone', 'the fork remote is added once')
})

test('a fork remote that already exists under another name, fetching other branches only or pushing through an SSH alias, is used; a clashing name, or one that pushes elsewhere, stops', t => {
  const named = repositoryWithFeatureBranch({ fork: true })
  named.git(named.work, `git remote add -t main contributor "${named.forkRemote}" && git remote set-url --push origin DISABLE`)
  const reused = named.setup()
  assert.equal(reused.STATUS, 'ready', 'the base remote is only fetched, so its push URL does not matter')
  assert.equal(reused.PUSH, 'git push contributor HEAD:refs/heads/feat')
  assert.ok(existsSync(join(named.review, 'fork.txt')), "the fork's head is fetched even though the remote does not track it")
  const clash = repositoryWithFeatureBranch({ fork: true })
  clash.git(clash.work, `git remote add someone "${clash.remote}"`)
  const out = clash.setup()
  assert.equal(out.STATUS, 'blocked')
  assert.match(out.REASON, /has a remote named someone that is not github.com\/someone\/app: rename it/)
  const pushesToBase = repositoryWithFeatureBranch({ fork: true })
  pushesToBase.git(pushesToBase.work, `git remote add contributor "${pushesToBase.forkRemote}" && git remote set-url --push contributor "${pushesToBase.remote}"`)
  const misrouted = pushesToBase.setup()
  assert.equal(misrouted.STATUS, 'blocked')
  assert.match(misrouted.REASON, /has a remote contributor for github.com\/someone\/app that pushes to .*acme\/app.git: point its push URL there/)
  assert.equal(pushesToBase.git(pushesToBase.root, `git --git-dir="${pushesToBase.remote}" log -1 --format=%s feat`), 'feat')
  const alias = repositoryWithFeatureBranch({ fork: true })
  const fakeSsh = join(alias.root, 'bin', 'fake-ssh')
  writeFileSync(fakeSsh, `#!/usr/bin/env bash\ncd "${join(alias.root, 'remotes', 'github.com')}" && shift && exec sh -c "$(printf %s "$*" | sed "s#'/#'#")"\n`)
  chmodSync(fakeSsh, 0o755)
  alias.git(alias.work, `git remote add contributor "${alias.forkRemote}" && git remote set-url --push contributor git@github.com-work:someone/app.git`)
  const sshEnv = { GIT_SSH_COMMAND: fakeSsh, GIT_SSH_VARIANT: 'simple' }
  const viaAlias = alias.setup(alias.work, sshEnv)
  assert.equal(viaAlias.STATUS, 'ready', viaAlias.stdout)
  alias.git(alias.review, `echo fix > fix.txt && git add fix.txt && git commit -qm fix && GIT_SSH_COMMAND="${fakeSsh}" GIT_SSH_VARIANT=simple ${viaAlias.PUSH} -q`)
  assert.equal(alias.git(alias.root, `git --git-dir="${alias.forkRemote}" log -1 --format=%s feat`), 'fix', 'a push URL through an SSH host alias reaches the fork')
  alias.git(alias.work, 'git remote set-url --push contributor github.com-work:someone/app.git')
  const userless = alias.setup(alias.work, sshEnv)
  assert.equal(userless.STATUS, 'ready', `an scp URL with no user reaches the fork too: ${userless.stdout}`)
  alias.git(alias.work, 'git remote set-url --push contributor ssh://git@github.com-work/someone/app.git')
  const sshUrl = alias.setup(alias.work, sshEnv)
  assert.equal(sshUrl.STATUS, 'ready', `an ssh:// URL through the alias reaches the fork too: ${sshUrl.stdout}`)
  const lookalike = repositoryWithFeatureBranch({ fork: true })
  lookalike.git(lookalike.work, `git remote add contributor "${lookalike.forkRemote}" && git remote set-url --push contributor git@github.com:notsomeone/app.git`)
  assert.match(lookalike.setup().REASON, /has a remote contributor for github.com\/someone\/app that pushes to git@github.com:notsomeone\/app.git/)
  const nested = repositoryWithFeatureBranch({ fork: true })
  nested.git(nested.work, `git remote add contributor "${nested.forkRemote}" && git remote set-url --push contributor git@github.com-work:group/someone/app.git`)
  assert.match(nested.setup().REASON, /pushes to git@github.com-work:group\/someone\/app.git/, 'another namespace is another repository, whatever the host spelling')
  const underHost = repositoryWithFeatureBranch({ fork: true })
  underHost.git(underHost.work, `git remote add contributor "${underHost.forkRemote}" && git remote set-url --push contributor git@github.com:group/github.com/someone/app.git`)
  assert.match(underHost.setup().REASON, /pushes to git@github.com:group\/github.com\/someone\/app.git/, 'a network path that only ends with the host and the fork is another repository')
  const second = repositoryWithFeatureBranch({ fork: true })
  second.git(second.work, `git remote add contributor "${second.forkRemote}" && git remote set-url --add --push contributor "${second.forkRemote}" && git remote set-url --add --push contributor "${second.remote}"`)
  assert.match(second.setup().REASON, /has a remote contributor for github.com\/someone\/app that pushes to .*acme\/app.git/, 'every push URL is checked, not the first')
  const rewritten = repositoryWithFeatureBranch({ fork: true })
  rewritten.git(rewritten.work, `git config url."${rewritten.remote}".pushInsteadOf "${rewritten.forkRemote}"`)
  const added = rewritten.setup()
  assert.match(added.REASON, /has a remote someone for github.com\/someone\/app that pushes to .*acme\/app.git/, 'a remote setup adds is checked too, after pushInsteadOf')
  assert.equal(rewritten.git(rewritten.root, `git --git-dir="${rewritten.remote}" log -1 --format=%s feat`), 'feat')
  const fileUrl = repositoryWithFeatureBranch({ fork: true })
  fileUrl.git(fileUrl.work, `git remote add contributor "file://${fileUrl.forkRemote}"`)
  assert.equal(fileUrl.setup().PUSH, 'git push contributor HEAD:refs/heads/feat', 'a file:// URL is a path, matched by its end')
  const otherHost = repositoryWithFeatureBranch({ fork: true })
  otherHost.git(otherHost.work, 'git remote add mirror https://gitlab.com/someone/app.git && git remote add lookalike https://notgithub.com/someone/app.git && git remote add nested https://github.com/group/github.com/someone/app.git')
  assert.equal(otherHost.setup().PUSH, 'git push someone HEAD:refs/heads/feat', 'a remote on another host, one whose host only ends the same, or one whose path only ends the same, is not the fork')
  const disabled = repositoryWithFeatureBranch()
  disabled.git(disabled.work, 'git remote set-url --push origin DISABLE')
  assert.match(disabled.setup().REASON, /has a remote origin for github.com\/acme\/app that pushes to DISABLE/)
})

test('a base branch the remote does not track is fetched to its remote-tracking ref', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git config remote.origin.fetch +refs/heads/feat:refs/remotes/origin/feat && git update-ref -d refs/remotes/origin/main')
  const out = f.setup()
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.BASE, 'origin/main')
  assert.ok(f.git(f.work, 'git rev-parse --verify --quiet refs/remotes/origin/main'))
})

test('run.sh prints one line on success and the tail on failure, keeping the exit code', t => {
  const f = repositoryWithFeatureBranch()
  const env = { ...f.env, LOOP_REVIEW_LOGS: join(f.root, 'logs'), LOOP_REVIEW_TAIL: '2' }
  const pass = spawnSync(RUN, ['unit', 'bash', '-c', 'seq 1 500'], { cwd: f.work, env, encoding: 'utf8' })
  assert.equal(pass.status, 0)
  assert.match(pass.stdout, /^PASS unit \(\d+s\) log=.*unit\.log\n$/)
  const fail = spawnSync(RUN, ['unit', 'bash', '-c', 'seq 1 500; exit 3'], { cwd: f.work, env, encoding: 'utf8' })
  assert.equal(fail.status, 3)
  assert.deepEqual(fail.stdout.trim().split('\n').slice(1), ['499', '500'])
})

test('run.sh stops a command at the time limit', t => {
  const f = repositoryWithFeatureBranch()
  const env = { ...f.env, LOOP_REVIEW_LOGS: join(f.root, 'logs'), LOOP_REVIEW_TIMEOUT: '1' }
  const hang = spawnSync(RUN, ['hang', 'sleep', '30'], { cwd: f.work, env, encoding: 'utf8', timeout: HUNG_AFTER_MS })
  assert.equal(hang.status, 124)
  assert.match(hang.stdout, /^FAIL hang timed out after 1s/)
})

test('run.sh marks the tree as waiting only while a ci or wait command runs', t => {
  const f = repositoryWithFeatureBranch()
  const marker = join(f.work, '.git', 'loop-review', 'waiting')
  const env = { ...f.env, LOOP_REVIEW_LOGS: join(f.root, 'logs'), LOOP_REVIEW_TAIL: '1' }
  const seenBy = label => {
    const script = '[ -f "$1/$PPID" ] && echo marked >&2; exit 1'
    const { stdout } = spawnSync(RUN, [label, 'bash', '-c', script, '_', marker], { cwd: f.work, env, encoding: 'utf8' })
    assert.deepEqual(existsSync(marker) ? readdirSync(marker) : [], [], `${label} leaves no marker`)
    return stdout.trim().endsWith('marked')
  }
  for (const label of ['ci', 'wait']) assert.equal(seenBy(label), true, label)
  for (const label of ['test', 'ci-hold', 'ci-release', 'push']) assert.equal(seenBy(label), false, label)
  const nested = spawnSync(RUN, ['wait', 'bash', '-c', '"$1" ci true >/dev/null; [ -f "$2/$PPID" ] && echo marked >&2; exit 1', '_', RUN, marker], { cwd: f.work, env, encoding: 'utf8' })
  assert.match(nested.stdout, /marked\n$/, 'a wait inside a wait leaves the outer marker')
})

const fakeNode = (dir, version) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'node'), `#!/usr/bin/env bash\necho ${version}\n`)
  chmodSync(join(dir, 'node'), 0o755)
  return dir
}

test('a node_modules linked to another tree is reused while the manifests match, and never installed through', t => {
  const f = repositoryWithFeatureBranch()
  const feature = join(f.root, 'workspaces', 'feature')
  f.git(f.work, `git worktree add -q "${feature}" feat`)
  installed(f, f.work)
  symlinkSync(join(f.work, 'node_modules'), join(feature, 'node_modules'))
  const linked = f.setup(f.work)
  assert.equal(linked.TREE, feature, linked.stdout)
  assert.equal(linked.INSTALL, `linked to ${join(f.work, 'node_modules')}`)
  assert.deepEqual(f.pnpmRuns(), [])
  assert.ok(!existsSync(join(f.work, 'node_modules', '.loop-review-deps')), 'no stamp written into the shared node_modules')

  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","dependencies":{"x":"1"}}' > package.json && git commit -qam deps`)
  const own = f.setup(f.work)
  assert.equal(own.STATUS, 'ready', own.stdout)
  assert.match(own.INSTALL, /^copied from .*work, then pnpm install$/)
  assert.deepEqual(f.pnpmRuns(), [feature])
  assert.ok(!lstatSync(join(feature, 'node_modules')).isSymbolicLink(), 'the tree got its own node_modules')
  assert.equal(readFileSync(join(f.work, 'node_modules', '.modules.yaml'), 'utf8'), 'pnpm\n', 'the shared node_modules is untouched')
})

test('a sibling node_modules whose pnpm store lives outside it is not copied', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && echo wip >> feat.txt')
  installed(f, f.work)
  writeFileSync(join(f.work, 'node_modules', '.modules.yaml'), JSON.stringify({ virtualStoreDir: '../../elsewhere/node_modules/.pnpm' }))
  const out = f.setup()
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.TREE_KIND, 'review')
  assert.equal(out.INSTALL, 'pnpm install')
})

test('pnpm rebuilds a node_modules laid out with other settings without asking for a terminal', t => {
  const f = repositoryWithFeatureBranch()
  f.git(f.work, 'git switch -q feat && mkdir -p node_modules && echo foreign > node_modules/.modules.yaml && echo old > node_modules/.loop-review-deps')
  const out = f.setup()
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.INSTALL, 'pnpm install')
  assert.match(f.pnpmArgs()[0], /^install --config\.confirmModulesPurge=false /)
})

test('the node major package.json pins is used for the install and by run.sh, when PATH has another one', t => {
  const f = repositoryWithFeatureBranch()
  const nPrefix = join(f.root, 'n')
  const pinned = fakeNode(join(nPrefix, 'n', 'versions', 'node', '9.1.0', 'bin'), 'v9.1.0')
  const path = `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`
  f.git(f.work, 'git switch -q feat')
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"9"}}' > package.json && git commit -qam engines`)
  const out = f.setup(f.work, { PATH: path, N_PREFIX: nPrefix })
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.NODE, `v9.1.0 from ${pinned}`)
  assert.match(f.pnpmArgs()[0], /node=v9\.1\.0$/)
  const env = { ...f.env, PATH: path }
  const run = spawnSync(RUN, ['node', 'node', '--version'], { cwd: f.work, env, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stdout)
  assert.equal(readFileSync(run.stdout.match(/log=(\S+)/)[1], 'utf8').trim(), 'v9.1.0')

  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0"}' > package.json && git commit -qam unpin`)
  assert.equal(f.setup(f.work, { PATH: path, N_PREFIX: nPrefix }).NODE, 'v26.7.0')
  const unpinned = spawnSync(RUN, ['node', 'node', '--version'], { cwd: f.work, env, encoding: 'utf8' })
  assert.equal(readFileSync(unpinned.stdout.match(/log=(\S+)/)[1], 'utf8').trim(), 'v26.7.0')
})

test('a pinned node major that is not installed is reported, and the install still runs', t => {
  const f = repositoryWithFeatureBranch()
  const path = `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`
  f.git(f.work, 'git switch -q feat')
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"^5"}}' > package.json && git commit -qam engines`)
  const out = f.setup(f.work, { PATH: path, N_PREFIX: join(f.root, 'none'), HOME: join(f.root, 'home') })
  assert.equal(out.STATUS, 'ready', out.stdout)
  assert.equal(out.NODE, 'v26.7.0, but package.json wants 5 and no node 5 is installed')
  assert.equal(out.INSTALL, 'pnpm install')
})

test('a linked node_modules is replaced when its owner was not installed for these manifests, is inside the tree, or the repo has workspace packages', t => {
  const cases = {
    stale: f => {
      installed(f, f.work)
      f.git(f.work, 'sleep 1 && touch package.json')
      return join(f.work, 'node_modules')
    },
    inside: (f, feature) => {
      f.git(feature, 'mkdir -p nm_real && echo pnpm > nm_real/.modules.yaml')
      return join(feature, 'nm_real')
    },
    workspace: f => {
      f.pushRemote(`mkdir -p packages/a && echo '{"name":"a"}' > packages/a/package.json && git add packages && git commit -qm pkg`)
      f.git(f.work, 'git fetch -q origin && git checkout -q origin/feat -- packages')
      installed(f, f.work)
      return join(f.work, 'node_modules')
    }
  }
  for (const [name, arrange] of Object.entries(cases)) {
    const f = repositoryWithFeatureBranch()
    const feature = join(f.root, 'workspaces', 'feature')
    f.git(f.work, `git worktree add -q "${feature}" feat`)
    const target = arrange(f, feature)
    symlinkSync(target, join(feature, 'node_modules'))
    const out = f.setup(f.work)
    assert.equal(out.STATUS, 'ready', `${name}: ${out.stdout}`)
    assert.doesNotMatch(out.INSTALL, /^linked/, name)
    assert.equal(out.TREE, feature, `${name}: ${out.stdout}`)
    assert.ok(!lstatSync(join(feature, 'node_modules')).isSymbolicLink(), `${name}: the tree got its own node_modules`)
    assert.ok(existsSync(join(target, '.modules.yaml')), `${name}: the link target is untouched`)
  }
})

test('a node pin that cannot be met clears the node run.sh used for the previous pin', t => {
  const f = repositoryWithFeatureBranch()
  const nPrefix = join(f.root, 'n')
  fakeNode(join(nPrefix, 'n', 'versions', 'node', '9.1.0', 'bin'), 'v9.1.0')
  const path = `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`
  f.git(f.work, 'git switch -q feat')
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"9"}}' > package.json && git commit -qam pin`)
  assert.match(f.setup(f.work, { PATH: path, N_PREFIX: nPrefix }).NODE, /^v9\.1\.0 from /)
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"5"}}' > package.json && git commit -qam repin`)
  assert.match(f.setup(f.work, { PATH: path, N_PREFIX: nPrefix, HOME: join(f.root, 'home') }).NODE, /no node 5 is installed$/)
  const env = { ...f.env, PATH: path }
  const run = spawnSync(RUN, ['node', 'node', '--version'], { cwd: f.work, env, encoding: 'utf8' })
  assert.equal(readFileSync(run.stdout.match(/log=(\S+)/)[1], 'utf8').trim(), 'v26.7.0')
})

test('run.sh finds the pinned node even when its logs go elsewhere', t => {
  const f = repositoryWithFeatureBranch()
  const nPrefix = join(f.root, 'n')
  fakeNode(join(nPrefix, 'n', 'versions', 'node', '9.1.0', 'bin'), 'v9.1.0')
  const path = `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`
  f.git(f.work, 'git switch -q feat')
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"9"}}' > package.json && git commit -qam pin`)
  f.setup(f.work, { PATH: path, N_PREFIX: nPrefix })
  const env = { ...f.env, PATH: path, LOOP_REVIEW_LOGS: join(f.root, 'elsewhere-logs') }
  const run = spawnSync(RUN, ['node', 'node', '--version'], { cwd: join(f.work), env, encoding: 'utf8' })
  assert.equal(readFileSync(run.stdout.match(/log=(\S+)/)[1], 'utf8').trim(), 'v9.1.0')
})

test('a node_modules built for another node major is installed again once the pinned node is there', t => {
  const f = repositoryWithFeatureBranch()
  const nPrefix = join(f.root, 'n')
  const path = `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`
  const env = { PATH: path, N_PREFIX: nPrefix }
  f.git(f.work, 'git switch -q feat')
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"9"}}' > package.json && git commit -qam pin`)
  assert.match(f.setup(f.work, env).NODE, /no node 9 is installed$/)
  assert.match(f.pnpmArgs().at(-1), /node=v26\.7\.0$/)
  fakeNode(join(nPrefix, 'n', 'versions', 'node', '9.1.0', 'bin'), 'v9.1.0')
  assert.equal(f.setup(f.work, env).INSTALL, 'pnpm install')
  assert.match(f.pnpmArgs().at(-1), /node=v9\.1\.0$/)
  assert.equal(f.setup(f.work, env).INSTALL, 'reused', 'the same node keeps the install')
})

test('a linked node_modules is not reused while a pinned node other than PATH\'s is in use', t => {
  const f = repositoryWithFeatureBranch()
  const nPrefix = join(f.root, 'n')
  fakeNode(join(nPrefix, 'n', 'versions', 'node', '9.1.0', 'bin'), 'v9.1.0')
  const env = { PATH: `${fakeNode(join(f.root, 'path-node'), 'v26.7.0')}:${f.env.PATH}`, N_PREFIX: nPrefix }
  f.pushRemote(`echo '{"name":"app","packageManager":"pnpm@9.0.0","engines":{"node":"9"}}' > package.json && git commit -qam pin`)
  const feature = join(f.root, 'workspaces', 'feature')
  f.git(f.work, `git fetch -q origin && git worktree add -q -b feat "${feature}" origin/feat && git checkout -q origin/feat -- package.json`)
  installed(f, f.work)
  symlinkSync(join(f.work, 'node_modules'), join(feature, 'node_modules'))
  const out = f.setup(f.work, env)
  assert.equal(out.TREE, feature, out.stdout)
  assert.doesNotMatch(out.INSTALL, /^linked/)
  assert.ok(!lstatSync(join(feature, 'node_modules')).isSymbolicLink())
  assert.equal(f.setup(f.work, env).INSTALL, 'reused', 'its own install stays')
})

const PIPELINE = join(SCRIPTS, 'gitlab_pipeline.py')
const STILL_POLLING = { stopAtRead: 5 }
const FAKE_GLAB_API = `#!/usr/bin/env bash
[ "$1" = api ] || exit 64
[ "$3" = --method ] && echo "$4 $2" >> "$FAKE_API/writes"
f="$FAKE_API/$(printf %s "$2" | tr / _)"
n=$(( $(cat "$f.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$f.count"
[ "$n" = "\${FAKE_STOP_AT_READ:-}" ] && kill -TERM "$PPID"
if [ -f "$f.$n" ]; then cat "$f.$n"; elif [ -f "$f" ]; then cat "$f"; else echo "404 $2" >&2; exit 1; fi
`

const gitlabApi = responses => {
  const root = realpathSync(tempDir('loop-review-pipeline-'))
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin', 'glab'), FAKE_GLAB_API)
  chmodSync(join(root, 'bin', 'glab'), 0o755)
  for (const [path, body] of Object.entries(responses)) writeFileSync(join(root, path.replaceAll('/', '_')), JSON.stringify(body))
  return (mode, { stopAtRead } = {}) => {
    const result = spawnSync('python3', [PIPELINE, 'group/sub/app', '7', ...(mode ? [mode] : [])], {
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, FAKE_API: root, FAKE_STOP_AT_READ: stopAtRead, LOOP_REVIEW_POLL_SECONDS: '0.05' },
      encoding: 'utf8',
      timeout: HUNG_AFTER_MS,
      killSignal: 'SIGKILL'
    })
    const writes = join(root, 'writes')
    return { ...result, writes: existsSync(writes) ? readFileSync(writes, 'utf8').trim().split('\n') : [] }
  }
}

const MR = 'projects/group%2Fsub%2Fapp/merge_requests/7'
const pipeline = (sha, status, project_id = 1) => ({ id: 42, project_id, sha, status })

test('gitlab_pipeline.py passes on a successful pipeline on the head commit', () => {
  const result = gitlabApi({ [MR]: { sha: 'head', head_pipeline: pipeline('head', 'success') } })()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'pipeline 42 in project 1: success\n')
})

test('gitlab_pipeline.py fails on a finished pipeline that did not succeed', () => {
  for (const status of ['failed', 'canceled', 'skipped', 'manual']) {
    const result = gitlabApi({ [MR]: { sha: 'head', head_pipeline: pipeline('head', status) } })()
    assert.equal(result.status, 1, status)
    assert.equal(result.stdout, `pipeline 42 in project 1: ${status}\n`)
  }
})

test('gitlab_pipeline.py waits while the pipeline runs, and reads the head again on every poll', () => {
  const result = gitlabApi({
    [`${MR}.1`]: { sha: 'old', head_pipeline: pipeline('old', 'running') },
    [`${MR}.2`]: { sha: 'head', head_pipeline: pipeline('old', 'success') },
    [`${MR}.3`]: { sha: 'head', head_pipeline: null },
    [`${MR}.4`]: { sha: 'head', head_pipeline: pipeline('head', 'pending') },
    [`${MR}.5`]: { sha: 'head', head_pipeline: pipeline('head', 'running') },
    [MR]: { sha: 'head', head_pipeline: pipeline('head', 'failed') },
    'projects/1/repository/commits/old': { parent_ids: ['base', 'older'] }
  })()
  assert.equal(result.status, 1, result.stderr)
  assert.equal(result.stdout, 'pipeline 42 in project 1: failed\n', 'a finished pipeline on a commit the head replaced, no pipeline, and a running one are all waited on')
})

test('gitlab_pipeline.py follows a merged results pipeline in the project that ran it', () => {
  const result = gitlabApi({
    [MR]: { sha: 'head', head_pipeline: pipeline('merge', 'success', 99) },
    'projects/99/repository/commits/merge': { parent_ids: ['base', 'head'] }
  })()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'pipeline 42 in project 99: success\n')
})

test('gitlab_pipeline.py keeps waiting on a pipeline of a commit whose only parent is the head', () => {
  const result = gitlabApi({
    [MR]: { sha: 'head', head_pipeline: pipeline('child', 'success') },
    'projects/1/repository/commits/child': { parent_ids: ['head'] }
  })(undefined, STILL_POLLING)
  assert.equal(result.signal, 'SIGTERM', 'a commit the head was rewound from is not a merged results commit')
  assert.equal(result.stdout, '')
})

test('gitlab_pipeline.py keeps waiting on a merged results pipeline of an older head', () => {
  const result = gitlabApi({
    [MR]: { sha: 'head', head_pipeline: pipeline('merge', 'success') },
    'projects/1/repository/commits/merge': { parent_ids: ['head', 'older'] }
  })(undefined, STILL_POLLING)
  assert.equal(result.signal, 'SIGTERM', 'a merge commit whose last parent is not the head is not this head\'s pipeline')
  assert.equal(result.stdout, '')
})

const PIPELINE_42 = 'projects/99/pipelines/42'
const ENDED_JOBS = 'per_page=1&scope[]=success&scope[]=failed'
const ended = statuses => statuses.filter(status => ['success', 'failed'].includes(status)).slice(0, 1).map(status => ({ status }))
const inTurn = (path, bodies) => Object.fromEntries(bodies.map((body, index) => [
  index === bodies.length - 1 ? path : `${path}.${index + 1}`, body
]))
const withJobs = (status, ...jobs) => withJobsAndBridges(status, jobs, [])
const withJobsAndBridges = (status, jobs, bridges, afterCancel = ['canceled']) => gitlabApi({
  [MR]: { sha: 'head', head_pipeline: pipeline('head', status, 99) },
  [`${PIPELINE_42}/jobs?${ENDED_JOBS}`]: ended(jobs),
  [`${PIPELINE_42}/bridges?${ENDED_JOBS}`]: ended(bridges),
  ...inTurn(PIPELINE_42, afterCancel.map(status => ({ status }))),
  [`${PIPELINE_42}/cancel`]: {},
  [`${PIPELINE_42}/retry`]: {}
})
const withStatuses = (beforeRetry, afterRetry = ['running']) => gitlabApi({
  ...inTurn(MR, beforeRetry.map(status => ({ sha: 'head', head_pipeline: pipeline('head', status, 99) }))),
  ...inTurn(PIPELINE_42, afterRetry.map(status => ({ status }))),
  [`${PIPELINE_42}/retry`]: {}
})

test('gitlab_pipeline.py --hold cancels a pipeline none of whose jobs ended, in the project that runs it', () => {
  for (const status of ['created', 'waiting_for_resource', 'preparing', 'pending', 'running']) {
    const result = withJobs(status, 'running', 'pending', 'created', 'manual')('--hold')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'pipeline 42 held\n')
    assert.deepEqual(result.writes, [`POST ${PIPELINE_42}/cancel`])
  }
})

test('gitlab_pipeline.py --hold cancels once, and ends only when GitLab reports the pipeline stopped', () => {
  for (const stopped of ['canceling', 'canceled', 'success', 'failed', 'skipped', 'manual']) {
    const lagging = withJobsAndBridges('running', [], [], ['running', 'running', stopped])('--hold')
    assert.equal(lagging.stdout, 'pipeline 42 held\n', lagging.stderr)
    assert.deepEqual(lagging.writes, [`POST ${PIPELINE_42}/cancel`])
  }
  const stuck = withJobsAndBridges('running', [], [], ['running'])('--hold', STILL_POLLING)
  assert.equal(stuck.signal, 'SIGTERM', 'a release right after would read the old status and start nothing')
  assert.equal(stuck.stdout, '')
  assert.deepEqual(stuck.writes, [`POST ${PIPELINE_42}/cancel`])
})

test('gitlab_pipeline.py --hold leaves a pipeline alone once one of its jobs ended', () => {
  const cases = ['success', 'failed'].flatMap(status => [
    withJobs('running', 'running', status),
    withJobsAndBridges('running', ['running'], [status])
  ])
  for (const run of cases) {
    const result = run('--hold')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'pipeline 42 left running: some of its jobs ended\n')
    assert.deepEqual(result.writes, [])
  }
})

test('gitlab_pipeline.py --hold leaves a finished pipeline, a missing one and one of an older head', () => {
  const older = { sha: 'head', head_pipeline: pipeline('old', 'running') }
  const cases = [
    ...['success', 'failed', 'canceling', 'canceled', 'skipped', 'manual'].map(status => withJobs(status)),
    gitlabApi({ [MR]: { sha: 'head', head_pipeline: null } }),
    gitlabApi({ [MR]: older, 'projects/1/repository/commits/old': { parent_ids: ['base'] } })
  ]
  for (const run of cases) {
    const result = run('--hold')
    assert.equal(result.stdout, 'nothing to hold\n', result.stderr)
    assert.deepEqual(result.writes, [])
  }
})

test('gitlab_pipeline.py --release starts only a cancelled pipeline of the head again', () => {
  const released = withStatuses(['canceled'])('--release')
  assert.equal(released.status, 0, released.stderr)
  assert.equal(released.stdout, 'pipeline 42 released\n')
  assert.deepEqual(released.writes, [`POST ${PIPELINE_42}/retry`])
  for (const status of ['created', 'running', 'success', 'failed', 'skipped', 'manual']) {
    const result = withJobs(status)('--release')
    assert.equal(result.stdout, 'nothing to release\n', status)
    assert.deepEqual(result.writes, [])
  }
})

test('gitlab_pipeline.py --release waits for a cancel in progress, then reads what the head has', () => {
  const canceled = withStatuses(['canceling', 'canceling', 'canceled'])('--release')
  assert.equal(canceled.stdout, 'pipeline 42 released\n', canceled.stderr)
  assert.deepEqual(canceled.writes, [`POST ${PIPELINE_42}/retry`])
  const replaced = withStatuses(['canceling', 'canceling', 'running'])('--release')
  assert.equal(replaced.stdout, 'nothing to release\n', replaced.stderr)
  assert.deepEqual(replaced.writes, [])
})

test('gitlab_pipeline.py --release retries once, and ends only when the pipeline is no longer cancelled', () => {
  const lagging = withStatuses(['canceled'], ['canceled', 'canceled', 'pending'])('--release')
  assert.equal(lagging.stdout, 'pipeline 42 released\n', lagging.stderr)
  assert.deepEqual(lagging.writes, [`POST ${PIPELINE_42}/retry`])
  const stuck = withStatuses(['canceled'], ['canceled'])('--release', STILL_POLLING)
  assert.equal(stuck.signal, 'SIGTERM', 'the CI wait would read the old status as a failure')
  assert.equal(stuck.stdout, '')
  assert.deepEqual(stuck.writes, [`POST ${PIPELINE_42}/retry`])
})

test('gitlab_pipeline.py --release leaves a head with no pipeline alone', () => {
  const result = gitlabApi({ [MR]: { sha: 'head', head_pipeline: null } })('--release')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'nothing to release\n')
  assert.deepEqual(result.writes, [])
})

test('gitlab_pipeline.py refuses a mode it does not know', () => {
  const result = withJobs('running')('--cancel')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /^usage: /)
  assert.deepEqual(result.writes, [])
})

test('gitlab_pipeline.py prints its usage when an argument is missing or left over', () => {
  for (const args of [[], ['group/app'], ['group/app', '7', '--hold', '--release']]) {
    const result = spawnSync('python3', [PIPELINE, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^usage: /, args.join(' '))
  }
})
