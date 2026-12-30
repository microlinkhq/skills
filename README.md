# skills

## Claude plugin

[`plugins/microlink`](plugins/microlink) bundles the `microlink` and `microlink-api` skills, five `/microlink:` commands and the [`@microlink/mcp`](https://www.npmjs.com/package/@microlink/mcp) server as one Claude plugin, for Claude Code, Cowork and claude.ai chat.

```
/plugin marketplace add microlinkhq/skills
/plugin install microlink@microlink
```

The copies under `plugins/microlink/skills/` come from the root folders. Edit the root folders, then run `node plugins/sync.mjs`.

## Skills

### autonomous

> `npx -y skills add microlinkhq/skills/autonomous`

Works on its own until the job is done: a goal given in words, the unfinished work of the chat, or a repository's GitHub or GitLab issues (all of them, or the ones named). Fixes one issue per pull request, has another agent review each one with the loop-review skill through Orca, which squash-merges it once every comment is addressed. With a goal and no issues to work on, it files them itself, and files more while the goal's check still fails, for up to three more rounds. What needs a person's decision is parked with a recommendation and the run moves on. Use when the user invokes /autonomous.

Renamed from `resolve-issues`: remove the old one with `npx -y skills remove resolve-issues`. A run it left unfinished carries over.

### use-pnpm

> `npx -y skills add microlinkhq/skills/use-pnpm`

Always use `pnpm` as the package manager. Use when installing, adding, or removing dependencies, running scripts, or any npm/yarn/pnpm command. Replaces npm and yarn with pnpm equivalents.

### create-local-skill

> `npx -y skills add microlinkhq/skills/create-local-skill`

Create project-local skills for Cursor and Claude Code when users ask to create, add, or update reusable repo instructions.

### microlink

> `npx -y skills add microlinkhq/skills/microlink`

Turn any URL into a screenshot, PDF, Markdown, text, HTML, metadata, logo, brand design, embed, structured data, the list of pages of a site (sitemap), or the content of all of them (crawl) with the Microlink API, which renders JavaScript-heavy pages in a real browser. Complete reference for return shapes, options, CLI, and when to run a method over HTTP or MCP. Use when the user mentions screenshots or PDFs of web pages, URL to Markdown for LLMs, link preview metadata (title, description, image), a site's design (colors, fonts, layout, DESIGN.md), scraping JavaScript-rendered pages, a page that blocks WebFetch, curl or another fetcher (403, Cloudflare "Just a moment..."), Microlink, microlink.io, api.microlink.io, embed URLs, the microlink CLI, or wiring Microlink into an assistant, or wants to report a Microlink bug or feedback. This file is enough to call any product. Runs products through the Microlink MCP tools when they are loaded, and over HTTP when they are not.

### unavatar-api

> `npx -y skills add microlinkhq/skills/unavatar-api`

Retrieve user avatars from 20+ platforms (GitHub, X/Twitter, Instagram, Gravatar, etc.) via unavatar.io. Use when the user mentions unavatar, avatar retrieval, profile pictures, user avatars, or needs to resolve avatars by email, username, domain, or phone number.

### k8s-hpa-cost-tuning

> `npx -y skills add microlinkhq/skills/k8s-hpa-cost-tuning`

Tune Kubernetes HPA scale-up/down behavior, topology spread, and resource requests to reduce idle cluster capacity and ensure nodes can drain. This skill should be used when auditing cluster costs on a schedule, analyzing post-incident scaling behavior, or investigating why replicas or nodes do not scale down.

### optimo

> `npx -y skills add microlinkhq/skills/optimo`

Optimize and convert images and videos using `optimo` on top of ImageMagick & FFmpeg. Use when the user mentions reducing image/video file size, media compression, batch optimization, converting media formats, or running `optimo` from scripts.

### browserless

> `npx -y skills add microlinkhq/skills/browserless`

Automate websites with `browserless` and Puppeteer for screenshots, PDFs, HTML/text extraction, URL status checks, and Lighthouse audits. Use when the user mentions browserless, `@browserless/cli`, headless Chrome automation, Puppeteer wrappers, website screenshots, PDF generation from URLs, or extracting rendered page content.

### nodejs-performance

> `npx -y skills add microlinkhq/skills/nodejs-performance`

Identify and ship production-safe performance and resource-usage fixes in Node.js codebases. Use when users ask to reduce CPU, memory, event-loop lag, I/O pressure, retry amplification, or to run one-PR-per-improvement optimization workflows with measurable benchmarks.

### metascraper

> `npx -y skills add microlinkhq/skills/metascraper`

Extract unified metadata from website HTML using `metascraper` rule bundles and fallbacks. Use when the user mentions metascraper, metadata extraction from URLs, Open Graph/Twitter Cards/JSON-LD parsing, custom metadata rules, or building link preview pipelines.

### html-get

> `npx -y skills add microlinkhq/skills/html-get`

Retrieve normalized HTML from URLs using fetch or prerender with browserless fallbacks. Use when the user mentions `html-get`, rendered HTML extraction, JS-heavy pages, rewriting relative URLs, or preparing HTML for metascraper and scraping pipelines.

### keyvhq

> `npx -y skills add microlinkhq/skills/keyvhq`

Build and operate Keyv-based caching and key-value storage using `@keyvhq/core` and official adapters. Use when the user mentions Keyv, keyvhq, TTL cache, namespaces, storage adapters (Redis, Mongo, MySQL, PostgreSQL, SQLite, file), or adding cache support to a Node.js module.

### run-skill

> `npx -y skills add microlinkhq/skills/run-skill`

Execute a remote agent skill from a skills.sh or GitHub URL without installing it on the system. Use when the user invokes `/run-skill <url>`, shares a skills.sh link, points to a SKILL.md on GitHub, or asks to run a skill one-off without adding it to their machine.

### difftool

> `npx -y skills add microlinkhq/skills/difftool`

Visual regression diffs between two URLs or two images with microlink difftool, via its CLI, its GitHub Action (sticky PR comment with screenshots), or the web app at difftool.microlink.io. Use when the user mentions difftool, visual diff, visual regression, comparing a preview deploy against production, screenshot diffs on pull requests, or comparing two images side by side, including private local images.

### loop-review

> `npx -y skills add microlinkhq/skills/loop-review`

Drives each pull request it is given to an empty code review and an empty simplification: loops the code-review-and-quality skill, testing every sibling of every condition the diff adds. The sibling list is the names that statement contains, including a name it leaves allowed, plus every member of a set the statement must cover (programs a gate checks, files an image copies). It is not every type or spelling that could be written in its place. Mutate each condition, then the code-simplification skill, and push every fix to the pull request branch. Then runs the autopilot skill on it: review comments, conflicts and CI, until no bot review is pending and every comment is addressed, squash-merges it and tries to delete its branch. Reviews in the tree the feature was written in when it is clean, and keeps one tree per pull request between runs. Use when the user invokes /loop-review with one or more GitHub pull request or GitLab merge request URLs, owner/repo#number or group/project!number references.

### seo-link-building

> `npx -y skills add microlinkhq/skills/seo-link-building`

Improve a site's internal linking from Google Search Console data. Guards every internal link with a test (dead links, links to redirects, absolute self-links), finds striking-distance pages (positions 10.5 to 20.5) and low-CTR first-page pages, counts inbound links, and adds contextual links in existing sentences through exact-once scripted edits, shipped as reviewable PRs. Use when the user mentions internal linking, link building, internal link audit, orphan pages, striking distance, Search Console or GSC exports, pages stuck on page two, or wants to apply an "internal link maxxing" playbook to a repo.

### weekly-summary

> `npx -y skills add microlinkhq/skills/weekly-summary`

Fill your section of the team's weekly meeting page in Notion with what you shipped since the last meeting, built from your git commits across every repo in a workspace folder. Groups work by repo, writes one outcome per bullet, links every public page, pull request and package, verifies each link answers 200, and adds screenshots of visual changes. Use when the user invokes /weekly-summary, asks to fill or write their weekly update, weekly meeting notes, "what I did this week" in Notion, or shares a Weekly Meeting page link.

### teardown

> `npx -y skills add microlinkhq/skills/teardown`

Creates technical illustrations of physical objects and of how things work, such as display pixels or interface layers, with coherent views, fine linework and part fills. Use when the user invokes /teardown, or asks for a technical drawing, an exploded view, an assembly or section drawing, or line-art icons of an object or concept, as a preview page with SVG, PNG and PDF downloads.

Created by [Jakub Krehel](https://github.com/jakubkrehel), MIT licensed.
