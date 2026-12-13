---
name: check-local-changes
description: Validate uncommitted changes in this skills repo before committing. Use when the user invokes /check-local-changes, asks to check, review, or validate local/uncommitted/pending changes, or before committing a new or modified skill.
---

# Check Local Changes

Validate the working tree of this skills repo: every skill must have a well-formed `SKILL.md` and a matching `README.md` entry, and no junk files may land in the commit.

## Workflow

### Step 1: Run the deterministic checks

```bash
node .agents/skills/check-local-changes/scripts/check.js
```

The script checks every skill, changed or not, and the paths in `git status --porcelain`. It reports:

**Failures** (exit 1):

- Changed skill directory without `SKILL.md`
- `SKILL.md` missing frontmatter, `name`, or `description`
- Frontmatter `name` not matching the directory name or not kebab-case
- `description` over 1024 characters
- `metadata.summary`, when present, not a plain string of 70 to 160 characters. It is the short search summary the website uses for meta descriptions, so `description` can stay as long as agents need
- Skill missing its `### <name>` README section or install command (`npx -y skills add microlinkhq/skills/<name>`). Skipped when `description` starts with `Not an entry point.`
- Relative link in `SKILL.md` to a file outside its folder. It breaks when the skill is installed on its own or under another name. Use the full GitHub URL
- README section for a skill that has no `SKILL.md`, such as one that was deleted
- `.DS_Store` or `node_modules` about to be committed
- A plugin under `plugins/` out of sync with the root skills it bundles. Fix it with `node plugins/sync.mjs`, which copies the skills and bumps the plugin version

**Warnings** (informational):

- Directories with no `SKILL.md` and no README section

Tests: `node --test '.agents/skills/check-local-changes/scripts/*.test.mjs' 'plugins/*.test.mjs'`.

### Step 2: Review the diff in latent space

The script cannot judge quality. Read `git diff` plus new files and check:

- The description states what the skill does AND when to use it, with concrete trigger phrases (compare against neighbors in `README.md`)
- The README section text matches the `SKILL.md` frontmatter description
- Instructions are imperative and self-contained — no references to files outside the skill directory

### Step 3: Report

Summarize failures and warnings with file paths. If everything passes, say the changes are ready to commit. Do not commit unless asked.
