# Submitting the microlink plugin to the Claude Directory

Every answer for the form at https://claude.ai/directory/manage, in the order the form asks. The steps follow https://claude.com/docs/plugins/submit.md.

Before you start:

- Submit from a paid plan (Pro, Max, Ultra, Team or Enterprise). On Team and Enterprise, an Owner submits.
- `node --test 'plugins/*.test.mjs'` and `claude plugin validate plugins/microlink --strict` pass on `master`. CI runs both on every pull request.
- The pull request that adds `plugins/microlink` is merged, because the form reads the default branch.
- Create a dedicated API key for Anthropic's reviewers in https://dashboard.microlink.io (Policy 3D asks for a test account). `search` and the Pro options need it. Send it through the channel the form or the reviewer gives, never in the repository.
- **GitHub access:** in claude.ai, signed in to the organization that will own the listing, connect a GitHub account with push access to `microlinkhq/skills` (https://claude.com/docs/plugins/submit.md, "Connect your GitHub account"). **Set up push updates** needs admin on the repository. The first organization to submit a repository folder owns that listing.
- **Test on each surface** (build.md, "Test the plugin on each surface"): upload `plugins/microlink` as a zip with **Add > Upload plugin** on claude.ai. In chat, ask "Take a full-page screenshot of https://example.com" once with network access to `microlink.io` off and once on. Do the same in Cowork. The Claude Code side is covered by the evals and live runs in the pull request.
- **Met: a current `@microlink/mcp` release.** Since 2.18.0, the pinned server depends on `@modelcontextprotocol/sdk@1.32.2` and `zod@~4.6.7` and sets `destructiveHint` on every tool, `microlink_function` included (Policies 5G and 5E). The `audit` job in `.github/workflows/plugin.yml` (`node plugins/audit-mcp.mjs`) checks every future pin for high-severity advisories.
- Run the portal's **Validate** once early: the repository root has `.gitattributes` with `* text=auto`. The checklist stops on attributes that rewrite file contents (it names `filter`); `text=auto` most likely passes, but only the portal can say.
- **Hard precondition:** https://microlink.io/privacy covers the API, MCP and plugin flows and states how long request logs are kept (Policy 3A). https://github.com/microlinkhq/www/pull/2589 adds the 15-day request-log retention; merge and deploy it before you submit. The rest of the flows still need the draft section at the end of this file, after its `[confirm]` items are settled.
- **Settle first:** whether a non-Verified organization may ship a pinned `npx` server. The checklist says "If your organization has Verified status, a plugin can run packages from npm or PyPI", and elsewhere treats a pinned npx server as a reviewer hold without mentioning Verified. Either ask for Verified status first (**Submissions** page > **Help and appeals** > **Request verified**; it needs a paid plan and a proven domain, microlink.io), or confirm with Anthropic that the hold is enough.

Likely reviewer questions. The first row is a documented hold; the others are questions a reviewer may ask, not report titles:

| Possible reviewer question | Why it appears | What to tell the reviewer |
| --- | --- | --- |
| Runs a pinned npx or uvx package | The MCP server starts with `npx -y @microlink/mcp@<exact version>`. Every pinned npx server is held, because its dependencies resolve at install time. | @microlink/mcp is Microlink's own server, published from https://github.com/microlinkhq/microlink. Its only install script, `postinstall` (`scripts/postinstall.js`), prints a welcome banner. |
| Installs code in a way the directory can't check (warning) | The npx server has no lockfile in the plugin folder. | Same as above. You can submit with this warning. |
| Calls a paid third-party API for generic requests (possible, Policy 2C to 2E) | The `microlink` skill fires on generic tasks such as "URL to Markdown" or "link preview metadata", and in chat it sends them to the Microlink API. | The user installed the Microlink plugin to get exactly that. The skill tells Claude to check with the human before it switches to another service, and never blocks other tools. |
| Edits another application's config (possible) | Outside the plugin, when the MCP tools are missing, the skill can add a `microlink` MCP server to the client: the hosted `https://mcp.microlink.io` (`claude mcp add`, `codex mcp add`, `gemini mcp add`, `code --add-mcp`, or `~/.cursor/mcp.json`), or `@microlink/mcp` in a client config (`.mcp.json`, Cursor, Claude Desktop, VS Code) for a key-based setup. | Claude asks the human first. Inside the plugin, the skill says the server is already declared and not to add another. |
| Opens a local port (possible) | `microlink_login` and checkout listen on `127.0.0.1` on a random port until the Microlink dashboard sends the key back. | Loopback only, closed when the session ends. Disclosed in the README. |
| Pulls instructions from an external source (Policy 2F, possible) | The MCP server's own instructions say to call `microlink_docs`, which downloads a product's parameter page from `microlink.io/docs`. The CLI's `setup` downloads the `microlink` skill from `raw.githubusercontent.com`. | Both are read-only references on the publisher's own domain and repository. The bundled skill already holds the same reference, tells Claude not to call `microlink_docs`, and never to run `setup` inside the plugin. |
| Collects email addresses from web pages (Policy 1D, possible) | The `emails` product (`microlink_emails`) returns the email addresses published on a page the user names. | It returns only what the page shows publicly, for a URL the user asked about. |
| Buys something (Policy 4A, possible) | The checkout tools and the HTTP checkout recipe create a Stripe checkout for a Microlink plan. | Claude never opens or pays the checkout link; the human opens it and pays. The CLI's `buy`, run by the human in a terminal, opens that link in their browser. |
| Name matches a known brand (possible) | The plugin is named `microlink`. | Microlink is the publisher: the domain, the npm scope `@microlink` and the GitHub organization `microlinkhq` are all ours. |
| Asks the user to paste a secret in chat (possible) | In chat, where `userConfig` does not apply, the skill accepts a Microlink key the user pastes and sends it as a header from the sandbox. | Only when the user chooses to; the README tells them to use a revocable key. Claude Code and Cowork use the `userConfig` setting instead. |
| Uses a credential from the user's machine (possible) | The skills' `curl` and SDK examples send `$MICROLINK_API_KEY` / `process.env.MICROLINK_API_KEY` to Microlink. The plugin passes its `userConfig` key to the server, and the server also reads the key a user saved with `microlink_login` or the CLI (`~/.config/microlink/config.json`), which wins over the setting. | The examples show how to send the user's own Microlink key to Microlink's API, and keep the key out of the command text. |

## 1. Start

**Submit new** > **What would you like to submit?** > **Plugin bundle**

## 2. Source

| Field | Value |
| --- | --- |
| Repository | `microlinkhq/skills` |
| Plugin path (optional) | `plugins/microlink` |
| Branch or tag (optional) | leave empty, which means `master` |

Click **Validate**. It runs the checks that `claude plugin validate` does not, such as name availability.

A folder link fills both fields at once: https://github.com/microlinkhq/skills/tree/master/plugins/microlink

## 3. Listing details

This step is read-only. It shows what the form read from `plugins/microlink/.claude-plugin/plugin.json` and `plugins/microlink/README.md`:

| Shown as | Value | Source |
| --- | --- | --- |
| Name | `microlink` (shown as **Microlink**) | `name`, `displayName` |
| Description | Turn any URL into a screenshot, PDF, Markdown, text, HTML, metadata, logo or structured data. Microlink renders each page in a real browser, so JavaScript-heavy sites work too. | `description` |
| Publisher | Microlink | `author.name` |
| Icon | `logo.png`, 500 × 500 PNG | `icon` |
| Documentation | https://microlink.io/docs/api/getting-started/overview | `documentationUrl` |
| Support | https://microlink.io/contact | `supportUrl` |
| Privacy policy | https://microlink.io/privacy | `privacyPolicyUrl` |
| Terms of service | https://microlink.io/terms | `termsOfServiceUrl` |

To change any of these, edit `plugin.json` or the README, run `node plugins/sync.mjs`, and merge.

## 4. Data handling

**Does the plugin read or store personal data?**

Yes, a small amount. Answer:

> The plugin sends the URL the user asks about, and the request options for it, to the Microlink API (api.microlink.io, or pro.microlink.io with an API key). When the user asks to forward request headers, such as a cookie for a signed-in page, those headers go with the request and Microlink's browser passes them on to that site. Search queries the user asks Microlink to run go to pro.microlink.io as free text, and a proxy URL the user gives (the proxy option) goes to Microlink with any credentials it holds. Each MCP request also carries the server version, the tool name and the name the MCP client reports for itself (user-agent, x-microlink-tool and x-microlink-agent headers). Buying a plan over HTTP, as in chat, sends the email the user gives to dashboard.microlink.io, which answers with a Stripe checkout link the user opens. When a result looks wrong, Claude offers to report it to feedback.microlink.io and sends the report only after the user agrees; the report holds a category, a note, the Microlink request id and API URL, the error code and, only if the user says so, their email. On the user's machine, the MCP server reads the saved Microlink API key (~/.config/microlink/config.json, or the plugin's API key setting), and the Microlink CLI reads a file only when the user points it at one. Outside the plugin, when the Microlink tools are missing, Claude asks before adding the server to an MCP client config. JavaScript passed to microlink_function runs on Microlink's servers. Microlink logs API requests with anonymized IP addresses to detect errors and improve response times, as described at https://microlink.io/privacy.

**Does it send data to services other than its declared connectors?**

Yes. The plugin declares no remote connector. Its local MCP server and its skills call Microlink's own API, which is the publisher's service. Answer:

> The plugin has no remote connector. Its local MCP server (@microlink/mcp, pinned) and its skills send requests to Microlink, the publisher's own service: api.microlink.io and pro.microlink.io for API calls, dashboard.microlink.io for signing in or buying a plan, feedback.microlink.io for problem reports the user agrees to send, and microlink.io for the parameter pages microlink_docs downloads. Generated files are served from microlink.io subdomains. The first time the MCP server starts, npx downloads @microlink/mcp from registry.npmjs.org. The README lists all of this under "What it runs, sends and fetches".

**How long does it keep data?**

> On the user's machine, the plugin keeps the API key the user saves and the npm cache of @microlink/mcp (~/.npm/_npx). Keys live in two separate places, each kept until the user removes it: the plugin's API key setting, in Claude Code's credential store (cleared from the plugin's settings), and a key saved by microlink_login or the CLI, in $XDG_CONFIG_HOME/microlink/config.json or ~/.config/microlink/config.json when XDG_CONFIG_HOME is unset (removed with microlink logout or by deleting that file). Clearing one leaves the other, and the saved login wins while it exists. In chat, a key the user pastes stays in that conversation and in the sandbox command text for as long as the conversation is kept. On Microlink's side, a response and the files it generated (screenshots, PDFs) are cached for the request's ttl: 24 hours by default, adjustable from 1 minute to 31 days on paid plans. Request logs are kept for 15 days.

Before you submit, update https://microlink.io/privacy (Policy 3A asks it to explain data collection, use and retention). Today it does not mention API request contents, forwarded headers, cached files, feedback reports or client identification. https://github.com/microlinkhq/www/pull/2589 adds the 15-day request-log retention this answer quotes; the draft section at the end of this file covers the rest.

**Is it intended for people under 18?**

No.

## 5. Compliance

| Field | Value |
| --- | --- |
| Contact email | `hello@microlink.io` (the address Anthropic writes to about this submission) |
| Acknowledgements | Read and tick all four. They are not listed in the docs. |

## 6. Review and submit

| Field | Value | Why |
| --- | --- | --- |
| How new versions reach the directory | **GitHub push webhook** | Each merge to `master` that changes `plugins/microlink` becomes a new version. |
| Auto-publish passing versions | Off, for now | `master` has no branch protection today, so a direct push would publish. Protect `master` with a ruleset that has no bypass actors (or branch protection with "Do not allow bypassing the above settings"): require a pull request with at least one approving review, dismiss stale approvals when new commits are pushed, and require the `test` and `audit` checks from `.github/workflows/plugin.yml`. Then turn this on: every version will then have passed review, the plugin tests and `claude plugin validate`, and the directory scans it again. |

Click **Submit for review**. Status meanings: https://claude.com/docs/directory/submission-status.md

## After approval

- Point the "Connect Microlink" menu on microlink.io at the plugin's directory page instead of the pre-filled `claude.ai/new?q=` prompt.
- Add the directory link to `plugins/microlink/README.md` and to the root README.

## Keeping the listing current

- Edit the root skills (`microlink/`, `microlink-api/`), never the copies under `plugins/microlink/skills/`. Run `node plugins/sync.mjs`. It copies them and bumps the plugin's patch version. CI and `check-local-changes` fail when the copies drift.
- `.github/workflows/plugin-mcp-bump.yml` runs every day at 06:17 UTC. When npm tags a new `@microlink/mcp` as `latest`, a read-only job moves the pin (in the manifest and in the `microlink` skill's config example), bumps the plugin version, runs the tests, starts the new server and validates the plugin. A second job opens the pull request from that tested patch. It refuses to move the pin to an older version. Each new pin is a new npx package version, so the directory puts that version in front of a reviewer again before it goes live.
- The bump workflow opens its pull request with a `GH_TOKEN` secret (the microlink repository's workflows use one; this repository has no repo-level secret, so it must come from the organization or be added). Without it, the job prints a warning and opens no pull request.
- Behavior evals: `node plugins/eval.mjs`. See `plugins/evals/microlink/README.md`.

## Known gap

In claude.ai chat the local MCP server does not load, so the skills call the HTTP API from the code sandbox, which depends on the user's network settings. A remote (HTTP) Microlink MCP server would show up under Connectors in chat, as Firecrawl's does. That decision is tracked separately.

## Draft privacy policy section for microlink.io/privacy

Every `[confirm]` and `[or N days]` is a fact this repository cannot check. The 15-day request-log retention is confirmed (https://github.com/microlinkhq/www/pull/2589). Settle each one before publishing.

> **When you use the API, the MCP server or the Claude plugin**
>
> - We receive the URL you ask about, the options of the request, and any headers you ask us to forward to that site, such as a cookie. We use them only to load the page and return the result. Forwarded headers and proxy settings are never stored. [confirm]
> - Each response and the files it generates (screenshots, PDFs) are cached for the request's TTL: 24 hours by default, from 1 minute to 31 days on paid plans. After that they are deleted. [confirm]
> - Requests from the MCP server identify the server version, the tool used and the AI client's name, so we can see which integrations people use.
> - We log each API request with an anonymized IP address to detect errors and improve response times, and keep those logs for 15 days.
> - When you or your AI assistant send a problem report to feedback.microlink.io, we keep the report, and the email address only if you chose to include it, until the issue is resolved [or N days].
> - Code you run with the function product executes in an isolated browser on our servers and is not kept after the request. [confirm]
