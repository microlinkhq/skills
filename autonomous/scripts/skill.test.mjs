import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')

test('the commits a stopped reviewer did not push are kept, since loop-review pushes only when its loops end', () => {
  assert.match(skill, /\*\*Commits the pull request lacks\*\* \(`git log --oneline origin\/<head branch>\.\.HEAD` after a `git fetch origin`\)/)
  assert.match(skill, /Read them, run the tests, and push them, unless the pull request is merged/)
  assert.match(skill, /`git pull --rebase origin <head branch>` first, or `--no-rebase` when they include a merge of the base branch, then run the tests again and push/)
  assert.match(skill, /Fix what `tail` and the reviewer's commits show, push, review again/)
})

test('a pull request left without a reviewer gets one as soon as another reviewer only waits', () => {
  assert.match(skill, /up to two that work, and up to four with the ones that only wait for CI or a review bot/)
  assert.match(skill, /run `review-wait` until one is final, or until it lists pull requests under `reviewNext`/)
})
