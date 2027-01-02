---
name: autonomous
description: >-
  Works on its own until the job is done: a goal given in words, the unfinished
  work of the chat, or a repository's GitHub or GitLab issues (all of them, or
  the ones named). Fixes one issue per pull request, has another agent review
  each one with the loop-review skill through Orca, which squash-merges it once
  every comment is addressed. With a goal and no issues to work on, it files
  them itself, and files more while the goal's check still fails, for up to three more rounds. What needs a
  person's decision is parked with a recommendation and the run moves on. Use
  when the user invokes /autonomous.
disable-model-invocation: true
argument-hint: "[goal | issues [numbers]] [--reviewer <orca agent id>]"
hooks:
  Stop:
    - hooks:
        - type: command
          command: '[ ! -f "$CLAUDE_PLUGIN_ROOT/scripts/stop-hook.mjs" ] || node "$CLAUDE_PLUGIN_ROOT/scripts/stop-hook.mjs"'
          timeout: 10
metadata:
  summary: Work unattended on a goal or on a repo's issues, one issue per reviewed pull request, in Orca.
---

# Autonomous

Keep making progress until the job is done or everything left needs the user. The result is a series of independent pull requests, each closing exactly one issue, each reviewed, each either merged by loop-review, waiting on a person, or a draft that says what the user must decide.

## Usage

```text
/autonomous [goal | issues [numbers]] [--reviewer <orca agent id>]
```

Run it from a checkout of the repository. First set aside the words that name a reviewer (`--reviewer <id>`, or plain words such as `review with grok`): they never decide the row. Then read what is left after the command, and take the first row that fits:

| What is left after the command | The run works on |
| --- | --- |
| Issue numbers or issue URLs, in any words around them (`/autonomous work on #231 and #232`) | those issues |
| `issues` alone (`/autonomous issues`, `/autonomous issues, review with grok`) | every open issue |
| Any other words (`/autonomous make the Facebook proxy cheaper`) | that goal |
| Nothing | the unfinished work of this chat, as a goal; with none, the run saved in this checkout |

With nothing left after the command, run `run.mjs goal` first. It prints the run saved in this checkout: a `goal`, the issues in `scope`, or `unfinished: true` for a run over every open issue that has not ended. When the chat's unfinished work is that saved run, continue it as saved: setting its goal again in other words drops its units. With no unfinished work in the chat and no saved run, say `Nothing to work on here. /autonomous issues works the open issues.` and stop. Never invent a goal. The agent that reviews every pull request is `claude` unless the user names another. A saved run keeps the one it was given: `run.mjs reviewer` prints it. `orca agent installed --json` lists the ids.

`<skill-dir>` is the directory this `SKILL.md` was read from. `run.mjs` means `node <skill-dir>/scripts/run.mjs`, which prints JSON on success, and one `autonomous: <reason>` line with exit code 1 on failure. It keeps the goal, the scope, the reviewer, the reviews in progress, and how many times each pull request was reviewed, in `autonomous/state.json` under the checkout's git directory (`git rev-parse --git-path autonomous/state.json`), so none of it is lost when the conversation is compacted.

## Before the first unit

1. `git status --porcelain` is empty. Continuing a saved run is the exception: `next` hands the changes back with its current issue (`resumed: true`) and refuses changes that belong to none. When the goal is this chat's unfinished work and no saved run holds it, first commit your own uncommitted changes to a branch of their own (never the default branch), and move there any commits you had not pushed. Do not push yet: that branch is the first unit, and [Working from a goal](#working-from-a-goal) decides whether it may be public. Changes you did not make stop the run before it starts: say so and end the turn, with nothing to `pause` yet, since every issue starts from a clean checkout.
2. `gh auth status` or `glab auth status` passes for the forge of `origin`, and the repository takes issues (`gh issue list --limit 1` or `glab issue list` exits 0).
3. `orca status` reports a reachable runtime, and the reviewer is in `orca agent installed --json`.
4. The loop-review skill and the three skills it runs (code-review-and-quality, code-simplification, autopilot) are installed for the reviewer: `npx -y skills add microlinkhq/skills/loop-review`. `run.mjs review` finds loop-review under any name prefix in `~/.<reviewer>/skills`, `~/.agents/skills` or `~/.claude/skills`. Pass `--command` when it lives elsewhere.
5. The reviewer can work without a person: its permission settings let it edit files, run tests, and commit and push. A reviewer stopped at a permission prompt is escalated (step 4), which costs that issue. A grok reviewer would also stop at grok's folder-trust question, so `run.mjs review` trusts the pull request's workspace for grok first (`grok --trust --cwd <workspace> models`, which starts no session).
6. Read the repo's `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` for how to test, lint, and name branches and commits there.
7. `node <skill-dir>/scripts/run.mjs preflight` passes (it needs git 2.36 or newer), and prints the `style` command that invokes poteto-mode here. Every run works in pstack's poteto-mode, so pstack must be installed: in Claude Code, `/plugin marketplace add michael-denyer/pstack-claude`, then `/plugin install pstack@pstack-claude`.
8. Set what the run works on, as the table above says:
   - **Named issues:** `node <skill-dir>/scripts/run.mjs scope 231 232`. It refuses a reference that is not an issue of this repository: fix the list, or ask nothing and drop that reference, saying so in the final report.
   - **Every open issue:** `node <skill-dir>/scripts/run.mjs scope --all`, so a scope or goal left by an earlier run does not narrow this one.
   - **A goal:** follow [Working from a goal](#working-from-a-goal).
   - **A saved run:** it is already set.
9. When the user named a reviewer, save it as soon as step 8 has set the goal or scope, before any review starts: `node <skill-dir>/scripts/run.mjs reviewer <id>`. Every review of the run then uses it, also after a compaction or in a new session. A new goal or scope starts again with `claude`; `scope --add` and the same goal keep it.

If a check fails, stop and report which one.

## Working from a goal

There is no queue yet. You make it from the goal, and you refill it from the gap between what is true now and what done means. Each unit is an issue, so the loop below works it like any other, and the forge remembers it across a compaction or a new session.

1. Write "done when" as something you can check on the real thing, stated as the result the user wants: "Facebook requests cost fewer credits and lose no pages", not "the pull request is merged". A goal to fix something is not met by an explanation of it.
2. `node <skill-dir>/scripts/run.mjs goal "<goal>" --done-when "<check>"`. A new goal starts with an empty scope and with `claude` as the reviewer: when the user named another, save it now (step 9 above), since item 4 can already start a review. A goal you read back with `run.mjs goal` is already set: skip items 1 to 3 and do not reword it, which would drop its units.
3. Tell the user the goal and the done-when in two lines, and carry on without waiting.
4. Split the goal into units that each fit one pull request or one finding. Search before filing: reuse an open issue that already covers a unit. Put them in the run with `node <skill-dir>/scripts/run.mjs scope --add <numbers>`. A branch or open pull request this chat already has is a unit too: give it an issue (reuse the one it closes), finish it on that branch with the tests step 2 asks for, push, open its pull request if it has none, start the description with `Closes #<number>`, run `check-pr`, then review it (step 4).
5. An issue is public on a public repository. Never file or open a pull request for a unit that would expose an unfixed security problem, a customer, or anything private there: leave the change committed on a local branch, and put it first among the decisions in the final report.

When `next` returns `next: null` with a `goal` and no `reviewing`, the run is not over. Check `goal.doneWhen` against the real thing. When it does not hold, file the units that close the gap, `scope --add` them in one call, and go on. It is over when the check passes, when only the user can move it, or when `scope --add` refuses because the units ran out too many times: then report what you measured. A finding that does not serve the goal is filed (step 6) and left out of the scope.

`next` shows `goal.refillsLeft`: at 0, work the units left, file no more for the run, and report once `next` returns `next: null` without `reviewing`. When the check passes, run `node <skill-dir>/scripts/run.mjs goal --done`, so the finished goal is not picked up again and `next` has nothing left to hand out. Otherwise leave the goal saved: `/autonomous` in a new session reads it with `run.mjs goal`. Setting the same goal again keeps its units and allows new refills, so do that only when the user asks to go on.

## The loop

Reviews run beside the work, each in its own workspace, while you fix the next issue here. A new one starts only while fewer than two reviewers work and fewer than four run: one that only waits for CI or a review bot does not count as working, and once its wait ends it works again beside the one that took its slot. Start a review, then go straight to step 1. Come back to a review when it finishes:

- Before every `next`, and after each commit, run `review-wait --max-seconds 0`. It answers at once. When it says `final: true` and names a `url`, act on that review first (from `review-stop` in step 4): a finished pull request is worth more than a new one.
- When `review` refuses because too many are running, or `next` returns `next: null` with `reviewing`, there is nothing to start yet: run `review-wait` until one is final, or until it lists pull requests under `reviewNext`. Those have no review and a slot is free for one: run `review` on the first one you have finished.
- "Stop the run", wherever these steps say it, means start nothing new: still wait for the other reviews and act on them, unless Orca is what failed, then report.
- Act on one finished review at a time: `review-stop`, clean its workspace, `review-done`, and only then `review-stop` the next one.
- When an issue would change the same code as a pull request in review, take it as one that needs a change still in an open pull request (step 1).

### 1. Pick the next issue

Invoke poteto-mode first, with the `style` command `preflight` printed (`/pstack:poteto-mode` for the plugin; run `preflight` again if a compaction lost it), at every issue, not once per run: a compaction drops it, and an issue started after one would run without it. Follow it while you work the issue, and read the leaf skill of each principle you apply, as it requires: loading the mode alone does not bring in its playbooks.

```bash
node <skill-dir>/scripts/run.mjs next
```

It works while reviews run, and lists them as `reviewing`; the issues their pull requests close are never handed out. It refuses while the launch of a review is not confirmed (run `review-wait`), while a stopped one waits for `review-done`, while a pull request this run opened is still open and neither reviewed nor in review, while one that waited on CI or a merge queue is no longer open but its issue still is, and while a pull request of this repository, not a fork, from the branch checked out here closes the issue it is on but `check-pr` never passed it (run `check-pr` on it, as it says; a pull request someone else opened for that issue just means the issue is taken): finish step 4 first (`review-state` shows where it is), or `settle` a pull request you escalated. It remembers the issue it handed out and hands it back, with `resumed: true`, until the forge marks it (a pull request that closes it, or a label): after a compaction, continue that issue, and treat uncommitted changes (`dirty: true`) as your own work on it. Otherwise `next` is the most urgent open issue, `candidates` how many there are and `upcoming` the first five, in order: priority label (`critical`, `high`, `medium`, none, `low`, written as `priority::high`, `Priority: High`, `High Priority`, `P1` and similar), then bugs, then oldest. `skipped` lists, with a reason each:

- an issue that the forge says an open pull request will close, drafts included,
- an issue assigned to someone else,
- an issue whose label says it waits on a person: `blocked`, `on hold`, `needs input`, `needs decision`, `needs info`, `awaiting response`, `question`, `discussion`, `duplicate`, `invalid` or `wontfix`, in any scope or spelling (`workflow::blocked`, `Status: Blocked`).

If `truncated` is `true`, the forge returned only its first 1000 issues or pull requests: say so in the final report.

With a goal set, `next` repeats it as `goal`. With a scope set, `next` shows it as `scope`, and `candidates`, `upcoming` and `skipped` hold only the scoped issues, still in urgency order. `notOpen` lists the scoped issues that are not open: closed, a pull request, or not found. When GitHub returns only its first 1000 open issues, `next` looks each missing scoped issue up before deciding, and the current issue too when the list left it out, including after the scope changes. It looks the current issue up the same way when the pull request list is cut and the issue itself is listed, so a pull request past that cut is not forgotten. A scoped issue that is already in the list is checked for a closing pull request too, including one opened in another repository. That lookup needs GitHub CLI 2.73.0 or newer. A pull request from a fork is not the one this checkout opened, even when the branch name matches. A scoped issue in `skipped` stays as it is: an open pull request already closes it, someone else has it, or a label says it waits on a person. Name each in the final report with its reason; never take one over. `next` is `null` once every scoped issue is done, skipped or not open.

The forge is the only memory this run trusts. Every issue you take or set aside leaves a mark there (a pull request that closes it, or a label), so run `next` at the start of every issue and after any compaction, and trust it over this conversation.

Read `next`, then do one of:

- **Fix it:** steps 2 to 4.
- **It asks for a finding, not code** (measure, check, judge, investigate): do the work, then post the finding as a comment on the issue with its evidence. If the finding calls for a code change, that change is the fix: steps 2 to 4. If it does not, label the issue `needs input` first, then post the comment, ending with the decision you recommend (close it, or what to do next).
- **It needs a person** (a rollout, a credential, a purchase, a call on direction): escalate it (step 5).
- **It needs a change that is still in an open pull request:** label it `blocked`, then comment which pull request it waits for. Never stack pull requests.
- **It needs a fix in another repository** (a dependency this repository uses): make that fix as its own pull request there, and have it reviewed without waiting for it:
  1. Find that repository in Orca (`orca repo list --json`). When Orca lacks it, or you cannot push a branch to it (a fork would be needed), escalate the issue (step 5) naming the fix. Open a workspace for the fix, `orca worktree create --repo path:<its checkout> --name <fix slug> --base-branch origin/<its default branch> --json`, never a clone in a scratch folder: the reviewer starts in that workspace.
  2. Fix, test, commit and push there, as step 2 says, and open the pull request in that repository. It does not close this issue, so `check-pr` does not apply: it names this issue only as `Refs <this issue's URL>`.
  3. From the run's checkout, `node <skill-dir>/scripts/run.mjs review-upstream <pull request url> <workspace>`. It starts loop-review in that workspace and records it, then returns: the run never waits on it, and the workspace is the reviewer's from then on. When it refuses, fix what it names if that is quick (push the branch, switch the workspace onto it), and run it again once. When it says to retry with `--retry-launch`, run it again with that flag. Otherwise, or when an agent is busy in that workspace, do not wait and never stop the run: leave the pull request unreviewed, and name it and the refusal in the issue's comment and the final report.
  4. Label this issue `blocked`, and comment which pull request it waits for, and that a release of it must follow. It stays `blocked` until that release is out and this repository can update to it, not only until that pull request merges.

Then run `next` again. If `next` is `null` with `reviewing`, wait for those reviews and act on them, then run it again. If `next` is `null` with neither `reviewing` nor `goal`, the run is over: go to the final report. With a `goal`, see [Working from a goal](#working-from-a-goal).

Add the label before the comment, so a compaction between the two never leaves an unmarked issue. When `next` returns `setAside`, a label took that issue off the queue while this run was on it: read its comments, and if this run's record is missing, write it now. Labels you add on GitHub must exist first: `gh label create "<name>"` when `gh label list` lacks it. GitLab creates them.

### 2. Fix it on its own branch

If an open pull request already works on the issue without closing it (its description says `Refs #<number>`), do not open a second one: label the issue `blocked`, comment with a link to that pull request, and go to step 1.

- `git fetch origin`, then branch from the default branch's latest commit, never from another pull request's branch. Each pull request must merge on its own, in any order.
- Reproduce first. A bug fix ships with a test that fails without the fix and passes with it. Run the tests that cover what you touched, and the linter.
- Change only what this issue needs. Anything else you find goes to step 6.

### 3. Open the pull request

Commit, push, and open it with `gh pr create` or `glab mr create`. The description starts with `Closes #<number>` on its own line, then says why, what changed, and how it was tested. Then check it:

```bash
node <skill-dir>/scripts/run.mjs check-pr <pull request url> <issue number>
```

It checks that the forge links the pull request to the issue (without the link, `next` hands out the issue again), that it targets the default branch, that it closes no other issue, and that its branch shares no commits with another open pull request. If it fails, fix what it names and check again. When it passes, it records the pull request under its canonical URL (give `review` that URL): `next` refuses to move on until it is reviewed or settled.

### 4. Review it

```bash
node <skill-dir>/scripts/run.mjs review <pull request url>
```

Run `run.mjs` from the run's checkout, every time: a pull request's workspace keeps no run state, so the script refuses to run there. It gives the pull request its own Orca workspace (`review-<number>`, on the pull request's branch, nested under the run's checkout in Orca's sidebar) and starts loop-review in a new tab there, so the run's checkout is free for the next issue and the user can open that tab to ask the reviewer about the pull request or change it. The first review lets go of the branch here (the checkout is left detached), has Orca make the workspace from the pull request's branch (Orca always makes a branch of its own, so the script switches the workspace to the pull request's branch and deletes Orca's), and records the workspace on the pull request. Orca knows a repository only by its main checkout, so the script passes that even when the run works in a linked worktree (for a repository whose git directory lives apart from its checkout, git does not know that checkout from a linked worktree: run from the main checkout). If Orca's reply is lost, the next `review` finds the workspace Orca made under the same name and finishes it, instead of making a second one. Later reviews of the same pull request reuse that workspace (nesting it under the run's checkout again if it was moved), and refuse while it is off the pull request's branch. It never reviews in a checkout it did not make: when the branch is checked out somewhere else, it names that checkout and stops (for a locked worktree whose folder is gone, it says to unlock it). It refuses a dirty tree, a git operation in progress, unpushed commits, a pull request `check-pr` never recorded, a pull request already in review, a third working review or a fifth review at once, a stopped review not acted on yet, a fourth review of one pull request, and any agent still working in the pull request's workspace. If the new workspace cannot take the pull request's branch, it removes that workspace and stops, unless the failed switch changed it (a git hook, say): then it keeps it and stops. A workspace left with changes after the switch is kept and recorded, and the next review reuses it once those changes are gone. A workspace that already had the name before Orca was asked is never taken for the new one. Then it records the review with its workspace (`tree`), launches the reviewer, and completes the record with the reviewer's pane.

- **An agent is busy in the pull request's workspace:** the user may be talking to an earlier reviewer or changing the pull request there. Try again every 5 minutes for up to 30 minutes, then stop the run and report it.
- **The launch reply was lost:** the error names an operation id. Run the same command with `--retry-launch <id>`, never a fresh launch.
- **No pane came back:** a reviewer may still have started. Run `review-wait`: it adopts the one agent that turns up working in the pull request's workspace within 5 minutes, and says `launch-failed` (run `review-stop`, `review-done`, then `review` again: a launch that never started does not count as one of the three reviews, but a third in a row stops the run) if none does, or `ambiguous` (stop the run and report it) if several do.

While the reviewer runs it owns the pull request's workspace and branch: neither the run nor the user edits, commits, or switches branches there. Between reviews the workspace is the user's to use, and `review` and `save-leftovers` wait while an agent works there. Never end the turn to wait for a reviewer. Go to step 1 while there is another issue to work on. When there is none, wait in this turn:

```bash
node <skill-dir>/scripts/run.mjs review-wait
```

It polls for up to 60 seconds, short enough to stay in the foreground, and returns `final: false` while every reviewer still works: run it again. With several running it returns the first that is final, by `url`, and names the others under `reviewing`. A finished one comes before an `unreachable`, `ambiguous` or lost-launch (`launching`) one, and while another is not final such a one comes back with `final: false`, so calling again waits for it. A lost launch is retried as its `next` says, whatever `final` says. It returns `final: true` when the reviewer is `done`, `waiting` or `blocked` (Orca's states; `waiting` and `blocked` once they have lasted a minute, since a reviewer can pass through them and go on), `gone` (its tab closed), `stuck` (never started), `stalled` (stopped without a report for 75 minutes, longer than loop-review waits for CI), `launching` with an operation id (a lost launch reply: do what its `next` says), `launch-failed` or `ambiguous` (see above), `timedOut` (8 hours since the launch, room for loop-review to wait out review bot rate limits on several heads, kept in the run's state so retries do not reset it), or `unreachable` once Orca has failed for 5 minutes. An `unreachable` that is not final is a blip: keep waiting. A final one stops the run: no review can run without Orca, and the record stays for the next run.

Then stop that reviewer, whichever final state it is in (with several running, name its pull request). If `review-wait` would no longer call it final (it went back to work), the command refuses: run `review-wait` again. Pass `--force` only to end such a reviewer on purpose:

```bash
node <skill-dir>/scripts/run.mjs review-stop [<pull request url>]
```

It reads the reviewer's pane and keeps the verdict on record. A reviewer that finished keeps its tab open, so the user can ask it about the review, until `review-done` removes the workspace of a merged pull request. Any other reviewer has its tab closed. The record holds `tree` (the pull request's workspace), `forced` (true unless the reviewer finished with a report), `reviewer` (its last state), `status` and `autopilot` (the report's lines), `report`, and `tail` (the pane's last lines). `review-state` shows it again after a compaction, and `next` and `review` refuse until `review-done`.

Clean the pull request's workspace (the `tree` on record). First check that no agent works there (`orca agent list --worktree path:<tree> --json`): the user may be using the reviewer's tab, so wait for them, as `save-leftovers` and `review-done` do. Run the `git` commands below in the workspace, and `run.mjs` from the run's checkout as always:

- Run `git rebase --abort`, `git merge --abort` or `git cherry-pick --abort` if one is in progress. An `index.lock` left by the closed reviewer can be deleted once no `git` process runs in that workspace.
- **After a forced stop**, uncommitted changes are untrusted: the reviewer may have been in the middle of a mutation. Keep them out of every commit: `node <skill-dir>/scripts/run.mjs save-leftovers` saves them on a private ref (`refs/autonomous/leftovers/…`, never pushed) and cleans the workspace (its `staged` ref keeps what was staged, when that differs). Never `git stash` them: every worktree of the repository shares the stash.
- **After a finished review**, uncommitted changes are fixes loop-review left for you. Read them: commit and push the ones that belong to this pull request, `save-leftovers` the rest, and file what they point at (step 6).
- **Commits the pull request lacks** (`git log --oneline origin/<head branch>..HEAD` after a `git fetch origin`) are fixes the reviewer finished: loop-review pushes once, when its loops end, so one that stopped earlier leaves them here. Read them, run the tests, and push them, unless the pull request is merged: a push would bring its deleted branch back. When the push is rejected because the branch moved, `git pull --rebase origin <head branch>` first, or `--no-rebase` when they include a merge of the base branch, then run the tests again and push.
- `git pull --ff-only` there, so the workspace holds everything the reviewer pushed. Skip it when the pull request is merged: the verdict is `merged`, or, after a forced stop, `gh pr view <n> --json state` (`glab mr view <n> -F json` on GitLab) says so, since a reviewer stopped after its merge leaves no report. The pull request is in the base branch, and its branch may be gone from the remote.

Then, with the workspace clean, clear the stopped record. `review` and `settle` both refuse while it is there. When the forge shows the pull request merged, this also removes the review workspace, its tabs and its local branch, and says so in `workspace`. A `kept` answer names why, such as an uncommitted or ignored file that is not build output, commits the pull request lacks, another branch, a pull request from a fork, a busy agent, a forge that did not answer, or a removal Orca refused. Leave a `kept` workspace to the user and name it in the final report.

```bash
node <skill-dir>/scripts/run.mjs review-done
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
| `gone`, `stuck`, `stalled`, `launch-failed` or `timedOut` | Fix what `tail` and the reviewer's commits show, push, review again. |

Reviewing again means going back to the start of this step. When `review` refuses a fourth review, escalate the pull request instead. Then go to step 1.

### 5. Escalate

When an issue needs the user (a decision you cannot safely make, access you do not have, a product call), stop working on it and leave a record that tells the user everything and keeps `next` off the issue:

- **There is code:** make its pull request a draft (`gh pr ready --undo <n>` or `glab mr update <n> --draft`), or open it as one (`--draft`), with `Closes #<number>` first and `check-pr` passing. Write the record below into its description, then `node <skill-dir>/scripts/run.mjs settle <url>`, so `next` stops waiting for its review.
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

A bug, flaky test or improvement that is not the current issue becomes a new issue (with a goal, `scope --add` it only when the goal needs it). Search first (`gh issue list --search "<words>"` or `glab issue list --search "<words>"`) and comment on an existing one instead of filing it twice. A new issue says the symptom, how to reproduce it, where in the code it lives, and the evidence. Do not fix it in the current pull request. It gets fixed when `next` picks it.

## Running unattended

The user is usually away. Do not ask questions during the run: decide what is reversible, name the choice in the pull request, and escalate the rest. Before escalating, finish everything up to the decision (the draft, the command, the branch), so one answer completes it. In Claude Code a stop hook holds the turn open while this run has work left, until `run.mjs pause`; any command that moves the run on takes it up again, while the ones that only look (`goal` alone, `reviewer` alone, `review-state`, `review-wait`, `upstream`) do not. Never end the turn while any review is on record or work is left: an idle agent lets the machine sleep, and nothing runs until morning. On macOS, run `caffeinate -i -t 36000` in the background at the start, and stop it at the end. Wait with loops in this turn, and act on each result as soon as it lands.

A message from the user during the run:

- **Stop, wait, don't move:** run `run.mjs pause`, stop at once, start nothing (no new review, agent or command that changes something), say where things stand, and end the turn. Go on only when the user says so. Reviewers already running own their pull requests and finish on their own, which can merge them: say so.
- **A question or a status request:** answer in a few lines, then carry on in the same turn.
- **Another reviewer from now on:** run `run.mjs reviewer <id>`, then carry on. Reviews already running keep theirs.
- **A new request:** file it as a unit, and `scope --add` it when the run has a scope, or answer it now when it takes a minute.

## Final report

When the run ends with anything left (an unmet goal, a review still on record, a run you had to stop), run `node <skill-dir>/scripts/run.mjs pause` first.

When the run is over, start with plain words: with a goal, whether it is met, how you checked, and what is different now for the people who use the thing. Then the decisions waiting on the user, most urgent first, numbered, each with your recommendation, so the user can answer `1 yes, 2 no`. Then:

| Issue | Pull request | State | Workspace |
| --- | --- | --- | --- |
| #N title | link | ready, ready but waiting on: …, or draft: the decision needed | `review-<number>` (its reviewer's tab is open only if the reviewer finished), or none if `review` never ran on it or `review-done` removed it |

With a scope set, list each scoped issue the run did not work, with why: `notOpen`, or its `skipped` reason. Then list the issues answered with a finding, the issues escalated without code (with the decision each needs), the issues still labeled `blocked` with the pull request each waits for (their pull request is still open: remove the label once a person merges it), each pull request in another repository with its workspace and the state of its reviewer (its issue stays `blocked` until a release ships the fix, even after the pull request merges; `run.mjs upstream` lists them with the state of each pull request, and forgets one once it has listed it closed or merged, unless a lost launch of its reviewer still waits for `--retry-launch`; `orca agent list --worktree path:<workspace> --json` shows whether the reviewer still works), the pull requests `next` lists under `stillWaiting` (settled at the hour, still waiting on CI or the merge queue, as "ready but waiting on: …"), the issues created along the way, and the leftover refs `save-leftovers` made (`git for-each-ref refs/autonomous/leftovers refs/resolve-issues/leftovers`). `review-done` removes the workspace of a pull request that had merged by then; any other stays until the user removes it in Orca once the pull request merges.
