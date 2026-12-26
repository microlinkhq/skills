---
name: resolve-issues
description: >-
  Works through a repository's open GitHub or GitLab issues on its own, most
  urgent first, or only the issues named after the command: fixes one issue
  per pull request, has another agent review each pull request with the
  loop-review skill through Orca, which squash-merges each one once every
  comment is addressed. An issue that needs a person's decision becomes a
  draft pull request, or a labeled issue comment when there is no code yet,
  saying what is done, what remains and what to decide, and the run moves
  on. Bugs found on the way become new issues, not extra changes. Use when
  the user invokes /resolve-issues.
disable-model-invocation: true
metadata:
  summary: Fix a repo's open GitHub or GitLab issues, or the ones you name, one pull request at a time, most urgent first, each reviewed by another agent in Orca.
---

# Resolve Issues

Keep making progress until no actionable issue is left or everything left needs the user. The result is a series of independent pull requests, each closing exactly one issue, each reviewed, each either merged by loop-review, waiting on a person, or a draft that says what the user must decide.

## Usage

```text
/resolve-issues [issues] [--reviewer <orca agent id>]
```

Run it from a checkout of the repository. `issues` limits the run to the issues the user names, in any words around them: `/resolve-issues work on #231 and #232`, or issue URLs of this repository. With none named, the run works on every open issue. `--reviewer` picks the agent that reviews every pull request (`claude` by default); `orca agent installed --json` lists the ids.

`<skill-dir>` is the directory this `SKILL.md` was read from. `resolve.mjs` means `node <skill-dir>/scripts/resolve.mjs`, which prints JSON on success, and one `resolve-issues: <reason>` line with exit code 1 on failure. It keeps the review in progress, and how many times each pull request was reviewed, in `resolve-issues/state.json` under the checkout's git directory (`git rev-parse --git-path resolve-issues/state.json`), so neither is lost when the conversation is compacted.

## Before the first issue

1. `git status --porcelain` is empty. If not, stop and say so: the run starts every issue from a clean checkout.
2. `gh auth status` or `glab auth status` passes for the forge of `origin`.
3. `orca status` reports a reachable runtime, and the reviewer is in `orca agent installed --json`.
4. The loop-review skill and the three skills it runs (code-review-and-quality, code-simplification, autopilot) are installed for the reviewer: `npx -y skills add microlinkhq/skills/loop-review`. `resolve.mjs review` finds loop-review under any name prefix in `~/.<reviewer>/skills`, `~/.agents/skills` or `~/.claude/skills`. Pass `--command` when it lives elsewhere.
5. The reviewer can work without a person: its permission settings let it edit files, run tests, and commit and push. A reviewer stopped at a permission prompt is escalated (step 4), which costs that issue. A grok reviewer would also stop at grok's folder-trust question, so `resolve.mjs review` trusts the pull request's workspace for grok first (`grok --trust --cwd <workspace> models`, which starts no session).
6. Read the repo's `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` for how to test, lint, and name branches and commits there.
7. `node <skill-dir>/scripts/resolve.mjs preflight` passes (it needs git 2.36 or newer), and prints the `style` command that invokes poteto-mode here. Every run works in pstack's poteto-mode, so pstack must be installed: in Claude Code, `/plugin marketplace add michael-denyer/pstack-claude`, then `/plugin install pstack@pstack-claude`.
8. Set the run's scope. When the user named issues, pass every one, as numbers or issue URLs: `node <skill-dir>/scripts/resolve.mjs scope 231 232`. When they named none, run `node <skill-dir>/scripts/resolve.mjs scope --all`, so a scope left by an earlier run does not narrow this one. The scope lives in the run's state, so it survives a compaction. It refuses a reference that is not an issue of this repository: fix the list, or ask nothing and drop that reference, saying so in the final report.

If a check fails, stop and report which one.

## The loop

### 1. Pick the next issue

Invoke poteto-mode first, with the `style` command `preflight` printed (`/pstack:poteto-mode` for the plugin; run `preflight` again if a compaction lost it), at every issue, not once per run: a compaction drops it, and an issue started after one would run without it. Follow it while you work the issue, and read the leaf skill of each principle you apply, as it requires: loading the mode alone does not bring in its playbooks.

```bash
node <skill-dir>/scripts/resolve.mjs next
```

It refuses while a review is running, while a stopped one waits for `review-done`, while a pull request this run opened is still open and not reviewed, while one that waited on CI or a merge queue is no longer open but its issue still is, and while a pull request of this repository, not a fork, from the branch checked out here closes the issue it is on but `check-pr` never passed it (run `check-pr` on it, as it says; a pull request someone else opened for that issue just means the issue is taken): finish step 4 first (`review-state` shows where it is), or `settle` a pull request you escalated. It remembers the issue it handed out and hands it back, with `resumed: true`, until the forge marks it (a pull request that closes it, or a label): after a compaction, continue that issue, and treat uncommitted changes (`dirty: true`) as your own work on it. Otherwise `next` is the most urgent open issue, `candidates` how many there are and `upcoming` the first five, in order: priority label (`critical`, `high`, `medium`, none, `low`, written as `priority::high`, `Priority: High`, `High Priority`, `P1` and similar), then bugs, then oldest. `skipped` lists, with a reason each:

- an issue that the forge says an open pull request will close, drafts included,
- an issue assigned to someone else,
- an issue whose label says it waits on a person: `blocked`, `on hold`, `needs input`, `needs decision`, `needs info`, `awaiting response`, `question`, `discussion`, `duplicate`, `invalid` or `wontfix`, in any scope or spelling (`workflow::blocked`, `Status: Blocked`).

If `truncated` is `true`, the forge returned only its first 1000 issues or pull requests: say so in the final report.

With a scope set, `next` shows it as `scope`, and `candidates`, `upcoming` and `skipped` hold only the scoped issues, still in urgency order. `notOpen` lists the scoped issues that are not open: closed, a pull request, or not found. When GitHub returns only its first 1000 open issues, `next` looks each missing scoped issue up before deciding, and the current issue too when the list left it out, including after the scope changes. It looks the current issue up the same way when the pull request list is cut and the issue itself is listed, so a pull request past that cut is not forgotten. A scoped issue that is already in the list is checked for a closing pull request too, including one opened in another repository. That lookup needs GitHub CLI 2.73.0 or newer. A pull request from a fork is not the one this checkout opened, even when the branch name matches. A scoped issue in `skipped` stays as it is: an open pull request already closes it, someone else has it, or a label says it waits on a person. Name each in the final report with its reason; never take one over. `next` is `null` once every scoped issue is done, skipped or not open.

The forge is the only memory this run trusts. Every issue you take or set aside leaves a mark there (a pull request that closes it, or a label), so run `next` at the start of every issue and after any compaction, and trust it over this conversation.

Read `next`, then do one of:

- **Fix it:** steps 2 to 4.
- **It asks for a finding, not code** (measure, check, judge, investigate): do the work, then post the finding as a comment on the issue with its evidence. If the finding calls for a code change, that change is the fix: steps 2 to 4. If it does not, label the issue `needs input` first, then post the comment, ending with the decision you recommend (close it, or what to do next).
- **It needs a person** (a rollout, a credential, a purchase, a call on direction): escalate it (step 5).
- **It needs a change that is still in an open pull request:** label it `blocked`, then comment which pull request it waits for. Never stack pull requests.
- **It needs a fix in another repository** (a dependency this repository uses): make that fix as its own pull request there, and have it reviewed without waiting for it:
  1. Find that repository in Orca (`orca repo list --json`). When Orca lacks it, or you cannot push a branch to it (a fork would be needed), escalate the issue (step 5) naming the fix. Open a workspace for the fix, `orca worktree create --repo path:<its checkout> --name <fix slug> --base-branch origin/<its default branch> --json`, never a clone in a scratch folder: the reviewer starts in that workspace.
  2. Fix, test, commit and push there, as step 2 says, and open the pull request in that repository. It does not close this issue, so `check-pr` does not apply: it names this issue only as `Refs <this issue's URL>`.
  3. From the run's checkout, `node <skill-dir>/scripts/resolve.mjs review-upstream <pull request url> <workspace> --agent <reviewer>`. It starts loop-review in that workspace and records it, then returns: the run never waits on it, and the workspace is the reviewer's from then on. When it refuses, fix what it names if that is quick (push the branch, switch the workspace onto it), and run it again once. When it says to retry with `--retry-launch`, run it again with that flag. Otherwise, or when an agent is busy in that workspace, do not wait and never stop the run: leave the pull request unreviewed, and name it and the refusal in the issue's comment and the final report.
  4. Label this issue `blocked`, and comment which pull request it waits for, and that a release of it must follow. It stays `blocked` until that release is out and this repository can update to it, not only until that pull request merges.

Then run `next` again. If `next` is `null`, the run is over: go to the final report.

Add the label before the comment, so a compaction between the two never leaves an unmarked issue. When `next` returns `setAside`, a label took that issue off the queue while this run was on it: read its comments, and if this run's record is missing, write it now. Labels you add on GitHub must exist first: `gh label create "<name>"` when `gh label list` lacks it. GitLab creates them.

### 2. Fix it on its own branch

If an open pull request already works on the issue without closing it (its description says `Refs #<number>`), do not open a second one: label the issue `blocked`, comment with a link to that pull request, and go to step 1.

- `git fetch origin`, then branch from the default branch's latest commit, never from another pull request's branch. Each pull request must merge on its own, in any order.
- Reproduce first. A bug fix ships with a test that fails without the fix and passes with it. Run the tests that cover what you touched, and the linter.
- Change only what this issue needs. Anything else you find goes to step 6.

### 3. Open the pull request

Commit, push, and open it with `gh pr create` or `glab mr create`. The description starts with `Closes #<number>` on its own line, then says why, what changed, and how it was tested. Then check it:

```bash
node <skill-dir>/scripts/resolve.mjs check-pr <pull request url> <issue number>
```

It checks that the forge links the pull request to the issue (without the link, `next` hands out the issue again), that it targets the default branch, that it closes no other issue, and that its branch shares no commits with another open pull request. If it fails, fix what it names and check again. When it passes, it records the pull request under its canonical URL (give `review` that URL): `next` refuses to move on until it is reviewed or settled.

### 4. Review it

```bash
node <skill-dir>/scripts/resolve.mjs review <pull request url> --agent <reviewer>
```

Run `resolve.mjs` from the run's checkout, every time: a pull request's workspace keeps no run state, so the script refuses to run there. It gives the pull request its own Orca workspace (`review-<number>`, on the pull request's branch, nested under the run's checkout in Orca's sidebar) and starts loop-review in a new tab there, so the run's checkout is free for the next issue and the user can open that tab to ask the reviewer about the pull request or change it. The first review lets go of the branch here (the checkout is left detached), has Orca make the workspace from the pull request's branch (Orca always makes a branch of its own, so the script switches the workspace to the pull request's branch and deletes Orca's), and records the workspace on the pull request. Orca knows a repository only by its main checkout, so the script passes that even when the run works in a linked worktree (for a repository whose git directory lives apart from its checkout, git does not know that checkout from a linked worktree: run from the main checkout). If Orca's reply is lost, the next `review` finds the workspace Orca made under the same name and finishes it, instead of making a second one. Later reviews of the same pull request reuse that workspace (nesting it under the run's checkout again if it was moved), and refuse while it is off the pull request's branch. It never reviews in a checkout it did not make: when the branch is checked out somewhere else, it names that checkout and stops (for a locked worktree whose folder is gone, it says to unlock it). It refuses a dirty tree, a git operation in progress, unpushed commits, a pull request `check-pr` never recorded, a review already on record, a fourth review of one pull request, and any agent still working in the pull request's workspace. If the new workspace cannot take the pull request's branch, it removes that workspace and stops, unless the failed switch changed it (a git hook, say): then it keeps it and stops. A workspace left with changes after the switch is kept and recorded, and the next review reuses it once those changes are gone. A workspace that already had the name before Orca was asked is never taken for the new one. Then it records the review with its workspace (`tree`), launches the reviewer, and completes the record with the reviewer's pane.

- **An agent is busy in the pull request's workspace:** the user may be talking to an earlier reviewer or changing the pull request there. Try again every 5 minutes for up to 30 minutes, then stop the run and report it.
- **The launch reply was lost:** the error names an operation id. Run the same command with `--retry-launch <id>`, never a fresh launch.
- **No pane came back:** a reviewer may still have started. Run `review-wait`: it adopts the one agent that turns up working in the pull request's workspace within 5 minutes, and says `launch-failed` (run `review-stop`, `review-done`, then `review` again: a launch that never started does not count as one of the three reviews, but a third in a row stops the run) if none does, or `ambiguous` (stop the run and report it) if several do.

While the reviewer runs it owns the pull request's workspace and branch: neither the run nor the user edits, commits, or switches branches there. Between reviews the workspace is the user's to use, and `review` and `save-leftovers` wait while an agent works there. Wait for the reviewer in this turn, never by ending the turn:

```bash
node <skill-dir>/scripts/resolve.mjs review-wait
```

It polls for up to 60 seconds, short enough to stay in the foreground, and returns `final: false` while the reviewer still works: run it again. It returns `final: true` when the reviewer is `done`, `waiting` or `blocked` (Orca's states), `gone` (its tab closed), `stuck` (never started), `stalled` (stopped without a report for 75 minutes, longer than loop-review waits for CI), `launching` with an operation id (a lost launch reply: do what its `next` says), `launch-failed` or `ambiguous` (see above), `timedOut` (8 hours since the launch, room for loop-review to wait out review bot rate limits on several heads, kept in the run's state so retries do not reset it), or `unreachable` once Orca has failed for 5 minutes. An `unreachable` that is not final is a blip: keep waiting. A final one stops the run: no review can run without Orca, and the record stays for the next run.

Then stop the reviewer, whatever the state:

```bash
node <skill-dir>/scripts/resolve.mjs review-stop
```

It reads the reviewer's pane and keeps the verdict on record. A reviewer that finished keeps its tab open, so the user can ask it about the review, until `review-done` removes the workspace of a merged pull request. Any other reviewer has its tab closed. The record holds `tree` (the pull request's workspace), `forced` (true unless the reviewer finished with a report), `reviewer` (its last state), `status` and `autopilot` (the report's lines), `report`, and `tail` (the pane's last lines). `review-state` shows it again after a compaction, and `next` and `review` refuse until `review-done`.

Clean the pull request's workspace (the `tree` on record). First check that no agent works there (`orca agent list --worktree path:<tree> --json`): the user may be using the reviewer's tab, so wait for them, as `save-leftovers` and `review-done` do. Run the `git` commands below in the workspace, and `resolve.mjs` from the run's checkout as always:

- Run `git rebase --abort`, `git merge --abort` or `git cherry-pick --abort` if one is in progress. An `index.lock` left by the closed reviewer can be deleted once no `git` process runs in that workspace.
- **After a forced stop**, uncommitted changes are untrusted: the reviewer may have been in the middle of a mutation. Keep them out of every commit: `node <skill-dir>/scripts/resolve.mjs save-leftovers` saves them on a private ref (`refs/resolve-issues/leftovers/…`, never pushed) and cleans the workspace (its `staged` ref keeps what was staged, when that differs). Never `git stash` them: every worktree of the repository shares the stash.
- **After a finished review**, uncommitted changes are fixes loop-review left for you. Read them: commit and push the ones that belong to this pull request, `save-leftovers` the rest, and file what they point at (step 6).
- `git pull --ff-only` there, so the workspace holds everything the reviewer pushed. Skip it when the pull request is merged: the verdict is `merged`, or, after a forced stop, `gh pr view <n> --json state` (`glab mr view <n> -F json` on GitLab) says so, since a reviewer stopped after its merge leaves no report. The pull request is in the base branch, and its branch may be gone from the remote.

Then, with the workspace clean, clear the stopped record. `review` and `settle` both refuse while it is there. When the forge shows the pull request merged, this also removes the review workspace, its tabs and its local branch, and says so in `workspace`. A `kept` answer names why, such as an uncommitted or ignored file that is not build output, commits the pull request lacks, another branch, a pull request from a fork, a busy agent, a forge that did not answer, or a removal Orca refused. Leave a `kept` workspace to the user and name it in the final report.

```bash
node <skill-dir>/scripts/resolve.mjs review-done
```

It marks the pull request reviewed only when the report is a clean DONE that is `merged` (loop-review squash-merges a pull request it finishes), `merge-ready`, or waits on a person. Then act on the verdict. Every fix below happens in the pull request's workspace, where its branch is checked out: the run's checkout holds no branch of it.

| Verdict | Then |
| --- | --- |
| `done`, DONE, `merged`, or any stop on a pull request the forge shows merged | Merged: the issue closes with it. After a stop `review-done` did not mark reviewed (a forced stop), `settle <url>` it. Remove the `blocked` label from every issue that waits on this pull request (its comment names it), so `next` takes them up in this run. |
| `done`, DONE, `merge-ready` | Ready. |
| `done`, DONE, `waiting:` on a person only (an approval, a thread to ask the author about) | Ready for the user. Note what it waits on. |
| `done`, DONE, `waiting:` that mentions a review bot (CodeRabbit, Bugbot, any bot), whatever else it mentions: this row wins over the CI row below, and such a pull request is never settled on green CI | A bot never reviewed the last commit: review again, so loop-review asks it again. When the report says the bot skipped every ask on that commit, it will skip the next run's too: escalate (step 5) instead. |
| `done`, DONE, `waiting:` that mentions CI, checks, a pipeline or a merge queue at all (even "CI is green") | Wait for CI with short polls, a minute apart, never one long blocking command. Each poll reads the checks (`gh pr checks <n>`, or the merge request's `head_pipeline` status) and the pull request's state (`gh pr view <n> --json state`, `glab mr view <n> -F json`): a person can close it while its checks stay pending. Green: review again, so loop-review reads the head once more and merges it; never `settle` it, which marks it reviewed and leaves it unmerged. Red: fix it, push, review again. A merge queue wait (`merge queue still running`) is past its checks: poll the pull request's state and queue entry a minute apart instead (`gh api graphql -f query='query{repository(owner:"<owner>",name:"<name>"){pullRequest(number:<n>){state isInMergeQueue}}}'`; `mergeStateStatus` is mergeability, not the queue). `MERGED`: the Merged row. `OPEN` with `isInMergeQueue` false: the queue dropped it, review again. In either poll, `CLOSED` (`closed`) means a person closed it unmerged: stop polling and escalate it as a closed pull request (step 5), which ends with `settle <url>`. Either poll stops 60 minutes after `review-done` recorded the wait. The run's state keeps that time, so after a compaction `next` says how many minutes are left, or that the hour is up: then `settle <url> --waiting` so the run reaches the next issue (settled is not merged). `--waiting` keeps what it still waits on, and `next` lists it under `stillWaiting` for the final report. A plain `settle`, as every escalation uses, clears any wait, so a draft whose CI turned red is never reported as waiting. `next` also refuses to move on from a waiting or still-waiting pull request that is no longer open while its issue still is: read its state, take step 5 when it was closed, and `settle <url>` when it merged. When GitHub cuts the issue list at 1000, `next` looks up each such issue on its own first. |
| `done`, DONE, `skipped:` | The autopilot skill is missing for the reviewer: stop the run and report it (check 4). |
| `done`, BLOCKED, by a problem outside this pull request (CI broken on the default branch, a flaky test) | File it (step 6), then escalate this pull request naming the new issue (step 5). |
| `done`, BLOCKED, on a decision about this change | Escalate (step 5). |
| `done`, BLOCKED, for any other reason (a pass limit with open findings, a refused push, a setup error) | Fix what the report names, push, review again. |
| `waiting` or `blocked` (a permission prompt, or a turn that ended on a question) | Escalate with what it asked: it is in `tail`. Never type into another agent's terminal. |
| `gone`, `stuck`, `stalled`, `launch-failed` or `timedOut` | Fix what `tail` and the pushed commits show, push, review again. |

Reviewing again means going back to the start of this step. When `review` refuses a fourth review, escalate the pull request instead. Then go to step 1.

### 5. Escalate

When an issue needs the user (a decision you cannot safely make, access you do not have, a product call), stop working on it and leave a record that tells the user everything and keeps `next` off the issue:

- **There is code:** make its pull request a draft (`gh pr ready --undo <n>` or `glab mr update <n> --draft`), or open it as one (`--draft`), with `Closes #<number>` first and `check-pr` passing. Write the record below into its description, then `node <skill-dir>/scripts/resolve.mjs settle <url>`, so `next` stops waiting for its review.
- **There is no code yet:** do not open an empty pull request. Label the issue `needs input`, then comment on it.
- **A person closed its pull request unmerged:** leave the pull request closed, and do not open another. Label the issue `needs input`, comment on it with the record, linking the closed pull request, then `settle <url>`, so `next` neither waits for that pull request nor hands the issue out again.

Either record has these sections:

- **Done so far**
- **Remaining**
- **Decision needed**: the question, the options with their trade-offs, and your recommendation.
- **Context**: findings, evidence, and alternatives considered.
- **How to resume**: the branch, the pull request's workspace when it has one (`review-<number>` in Orca), the commands, and what to do once the user decides.

Then go to step 1. One blocked issue never stops the run.

### 6. Capture what you find

A bug, flaky test or improvement that is not the current issue becomes a new issue. Search first (`gh issue list --search "<words>"` or `glab issue list --search "<words>"`) and comment on an existing one instead of filing it twice. A new issue says the symptom, how to reproduce it, where in the code it lives, and the evidence. Do not fix it in the current pull request. It gets fixed when `next` picks it.

## Running unattended

The user is usually away. Do not ask questions during the run: decide what is reversible, and escalate the rest. Never end the turn while a review is on record or an issue is left: an idle agent lets the machine sleep, and nothing runs until morning. Wait with loops in this turn, and act on each result as soon as it lands.

## Final report

When `next` is `null`, or every remaining issue needs the user, report:

| Issue | Pull request | State | Workspace |
| --- | --- | --- | --- |
| #N title | link | ready, ready but waiting on: …, or draft: the decision needed | `review-<number>` (its reviewer's tab is open only if the reviewer finished), or none if `review` never ran on it or `review-done` removed it |

With a scope set, list each scoped issue the run did not work, with why: `notOpen`, or its `skipped` reason. Then list the issues answered with a finding, the issues escalated without code (with the decision each needs), the issues still labeled `blocked` with the pull request each waits for (their pull request is still open: remove the label once a person merges it), each pull request in another repository with its workspace and the state of its reviewer (its issue stays `blocked` until a release ships the fix, even after the pull request merges; `resolve.mjs upstream` lists them with the state of each pull request, and forgets one once it has listed it closed or merged, unless a lost launch of its reviewer still waits for `--retry-launch`; `orca agent list --worktree path:<workspace> --json` shows whether the reviewer still works), the pull requests `next` lists under `stillWaiting` (settled at the hour, still waiting on CI or the merge queue, as "ready but waiting on: …"), the issues created along the way, and the leftover refs `save-leftovers` made (`git for-each-ref refs/resolve-issues/leftovers`). `review-done` removes the workspace of a pull request that had merged by then; any other stays until the user removes it in Orca once the pull request merges. Put the decisions waiting on the user first, most urgent first.
