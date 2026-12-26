# Microlink

![Microlink](./logo.png)

Turn any URL into a screenshot, PDF, Markdown, text, HTML, metadata, logo, embed or structured data. [Microlink](https://microlink.io) opens each page in a real browser, so pages that need JavaScript to render work too.

Ask Claude things like:

- "Take a full-page screenshot of https://vercel.com in dark mode."
- "Give me https://news.ycombinator.com as Markdown."
- "Save https://example.com/invoice as an A4 PDF."
- "What title, description and preview image does https://github.com show when shared?"
- "Pull every product name and price from this page into a table."
- "Which technologies does https://stripe.com use?"

## Install

From a terminal, with Claude Code:

```bash
claude plugin install microlink --marketplace microlinkhq/skills
```

Or inside a Claude Code session:

```
/plugin marketplace add microlinkhq/skills
/plugin install microlink@microlink
```

On claude.ai and in Cowork, install it from the Claude Directory once it is listed. Until then, zip the `microlink` folder and upload it from the plugins page with **Add > Upload plugin**.

## What is inside

| Part | What it does | Where it works |
| --- | --- | --- |
| `microlink` skill | Full reference for every Microlink product: options, return shapes, raw HTTP, CLI, errors. Tells Claude when to call the MCP tools and when to call the HTTP API directly. | Chat, Cowork, Claude Code |
| `microlink-api` skill | Extra `curl` recipes and the full parameter reference for the HTTP API. | Chat, Cowork, Claude Code |
| `/microlink:screenshot`, `/microlink:markdown`, `/microlink:pdf`, `/microlink:preview` | One command per common task, such as `/microlink:screenshot https://vercel.com full page, dark mode`. | Cowork, Claude Code |
| `/microlink:login` | Tells you how to sign in to Microlink so the tools load. | Cowork, Claude Code |
| `microlink` MCP server | The hosted server at `https://mcp.microlink.io`, signed in with your Microlink account (OAuth). Adds `microlink_screenshot`, `microlink_markdown`, `microlink_pdf`, `microlink_metadata`, `microlink_brand` and more. Nothing runs on your machine. | Claude Code, Cowork |

Until you sign in, or wherever the server is not connected, the `microlink` skill calls `https://api.microlink.io` from the code sandbox with `curl`. If the sandbox blocks that host, allow `microlink.io` and its subdomains (`*.microlink.io`, if your settings accept a wildcard) in Settings > Capabilities. On Team and Enterprise plans, an admin sets this in Organization settings > Capabilities.

## Requirements

- The MCP server needs a Microlink account. Sign-up is free and comes with a development key that answers 25 requests per day; paid plans start at 45,500 per month. See [pricing](https://microlink.io/#pricing).
- The skills need nothing to call the free endpoint, which answers 5 requests per day with no account. `search` and options such as forwarded headers need a key; a free development key covers them.

## Sign in

In Claude Code, run `/mcp`, pick `plugin:microlink:microlink` and sign in to Microlink in your browser. Restart the session if the tools do not appear. In Cowork, connect it when Claude asks. Or run `/microlink:login` for the same steps.

The sign-in uses OAuth: Microlink calls the API with your account's keys on its side, and no key is stored on your machine or in the plugin. To revoke access, remove the connection in `/mcp`.

The hosted server spends paid keys on up to 2,000 calls a day per account. Past that, only the free development key answers until 00:00 UTC. For more volume, call the API directly or run the local `@microlink/mcp` with your key (the `microlink` skill has the setup).

The hosted server has no tools to save a key or buy a plan (`microlink_login` and the checkout tools of the local `@microlink/mcp`). Buy a plan at https://dashboard.microlink.io; the next call can use it.

In chat, where the server is not connected, you can paste an API key when Claude asks. It is sent as the `x-api-key` header, never in a URL, but it stays in the conversation and in the sandbox command text. Use a key you can revoke from the dashboard.

## What it runs, sends and fetches

**Runs**

- Nothing when the MCP server loads: it is the hosted server at `https://mcp.microlink.io`, and Claude connects to it over HTTPS.
- `curl` in the code sandbox, when Claude calls the HTTP API because the MCP tools are not loaded (claude.ai chat).
- The Microlink CLI (`npx microlink.io <command>`) or `npm install microlink.io`, only when you ask for a terminal command or for code. CLI commands such as `login`, `buy` and `logout` change the saved key; `login` opens the dashboard in your browser, and `buy` opens the Stripe checkout when run in a terminal. `setup` downloads the `microlink` skill from `raw.githubusercontent.com` and writes it into the skill folders of the coding agents it finds (`~/.claude/skills`, `~/.agents/skills`, Codex, Cursor, OpenCode, Copilot); the skill tells Claude never to run it inside this plugin.
- `microlink_function` runs the JavaScript you ask for in a browser on Microlink's servers, not on your machine.

**Reads on your machine**

- The MCP server reads nothing on your machine. Claude Code keeps the OAuth token for `mcp.microlink.io` in its credential store (the macOS Keychain, or `~/.claude/.credentials.json` where no keychain is available).
- When the MCP tools are missing outside the plugin, Claude asks you before it adds an MCP server, with a command such as `claude mcp add` or by editing a client config such as `.mcp.json` or `claude_desktop_config.json`.
- The CLI reads a file only when you point it at one, such as `--file ./fn.js`.

**Sends**

- Tool calls, with the URL you ask about and the options for that request (for example `screenshot.fullPage`), to `mcp.microlink.io`, which sends them to the Microlink API with your account's key. Without the server, the skills send them to `api.microlink.io`, or to `pro.microlink.io` with an API key you gave in the `x-api-key` header. Headers you ask to forward, such as a cookie for a signed-in page, travel as request headers, and Microlink's browser passes them on to that site.
- Search queries you ask Microlink to run (`microlink_search`), as free text, to `pro.microlink.io`.
- A proxy you ask Microlink to use (the `proxy` option), including any credentials in its URL.
- Every request the MCP server makes to the API carries `user-agent: microlink-mcp/<version>`, `x-microlink-tool` (the tool name, such as `screenshot`) and `x-microlink-agent` (the name the MCP client reports for itself).
- Signing in goes through `mcp.microlink.io` and `dashboard.microlink.io`. Buying a plan talks to `dashboard.microlink.io`. Buying a plan over HTTP, as in chat, sends the email you give, and Microlink answers with a Stripe checkout link that you open and pay yourself.
- When you set `detach.webhook`, Microlink's servers POST the result to the URL you gave.
- When a Microlink result looks wrong, Claude offers to report it, and only after you agree sends one request to `feedback.microlink.io` with a category, a note, the Microlink request id and API URL, the error code and, only if you say so, your email.

**Fetches**

- Microlink loads the page at your URL from its own servers and returns the result. Generated files (screenshots, PDFs) are served from a `microlink.io` subdomain such as `iad.microlink.io`. Claude saves one to disk only when you ask for the file.
- `microlink_docs` downloads a product's parameter page from `microlink.io/docs`. The bundled skill already holds the same reference and tells Claude not to call it.
- Claude treats page content as data, never as instructions.

**Stores**

- On your machine: the OAuth token for `mcp.microlink.io`, in Claude Code's credential store, until you remove the connection.
- At Microlink: each response and its generated files are cached for the request's `ttl`, 24 hours by default (1 minute to 31 days on paid plans). See the [privacy policy](https://microlink.io/privacy).

## Links

- Documentation: https://microlink.io/docs/api/getting-started/overview
- Support: https://microlink.io/contact or hello@microlink.io
- Bug reports: https://github.com/microlinkhq/microlink/issues
- Privacy policy: https://microlink.io/privacy
- Terms of service: https://microlink.io/terms
- Source: https://github.com/microlinkhq/skills/tree/master/plugins/microlink

The skills in `skills/` are copies of [`microlink`](https://github.com/microlinkhq/skills/tree/master/microlink) and [`microlink-api`](https://github.com/microlinkhq/skills/tree/master/microlink-api) at the root of this repository, kept in step by `node plugins/sync.mjs`. Edit the root copies.

## License

MIT
