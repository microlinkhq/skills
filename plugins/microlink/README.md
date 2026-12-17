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
| `/microlink:login` | Signs you in and saves an API key. | Cowork, Claude Code |
| `microlink` MCP server | [`@microlink/mcp`](https://www.npmjs.com/package/@microlink/mcp), pinned to an exact version. Adds `microlink_screenshot`, `microlink_markdown`, `microlink_pdf`, `microlink_metadata`, `microlink_brand` and more, plus `microlink_login` to save an API key. | Claude Code, Cowork on your computer |

In claude.ai chat, local MCP servers do not load. The `microlink` skill then calls `https://api.microlink.io` from the code sandbox with `curl`. If the sandbox blocks that host, allow `microlink.io` and its subdomains (`*.microlink.io`, if your settings accept a wildcard) in Settings > Capabilities. On Team and Enterprise plans, an admin sets this in Organization settings > Capabilities.

## Requirements

- The MCP server needs Node.js 24 or newer and `npx` on your `PATH`. The skills need nothing.
- No account is needed to start: the free endpoint answers 5 requests per day. A free development key gives 25 per day, and paid plans start at 45,500 per month. See [pricing](https://microlink.io/#pricing).

## API key

The key is optional. Pick one way:

- Set **Microlink API key** in Claude Code from `/plugin` > Installed > Microlink > Configure, or with `/plugin configure <id>` using the id `claude plugin list` shows (`microlink@microlink` from this repository's marketplace). Claude Code keeps it in its credential store (the macOS Keychain, or `~/.claude/.credentials.json` where no keychain is available) and passes it to the MCP server as `MICROLINK_API_KEY`.
- Run `/microlink:login`, or ask Claude to "sign in to Microlink". The `microlink_login` tool gives you a dashboard link, and the key you pick is saved in `~/.config/microlink/config.json` (under `$XDG_CONFIG_HOME` when set). A saved login wins over the key above.
- In chat, paste the key when Claude asks. It is sent as the `x-api-key` header, never in a URL, but it stays in the conversation and in the sandbox command text. Use a key you can revoke from the dashboard.

## What it runs, sends and fetches

**Runs**

- `npx -y @microlink/mcp@<pinned version>` when the MCP server loads. npx downloads the package and its dependencies from `registry.npmjs.org` into the npm cache (`~/.npm/_npx`) the first time, and runs its `postinstall` script, which only prints a welcome banner.
- `curl` in the code sandbox, when Claude calls the HTTP API because the MCP tools are not loaded (claude.ai chat).
- The Microlink CLI (`npx microlink.io <command>`) or `npm install microlink.io`, only when you ask for a terminal command or for code. CLI commands such as `login`, `buy` and `logout` change the saved key; `login` opens the dashboard in your browser, and `buy` opens the Stripe checkout when run in a terminal. `setup` downloads the `microlink` skill from `raw.githubusercontent.com` and writes it into the skill folders of the coding agents it finds (`~/.claude/skills`, `~/.agents/skills`, Codex, Cursor, OpenCode, Copilot); the skill tells Claude never to run it inside this plugin.
- `microlink_function` runs the JavaScript you ask for in a browser on Microlink's servers, not on your machine.

**Reads on your machine**

- The MCP server reads the saved key in `~/.config/microlink/config.json` and the `MICROLINK_API_KEY` variable the plugin passes to it.
- During `microlink_login` or checkout, it listens on `127.0.0.1` on a random port until the Microlink dashboard sends the key back, then stops.
- When the MCP tools are missing outside the plugin, Claude asks you before it adds an MCP server, with a command such as `claude mcp add` or by editing a client config such as `.mcp.json` or `claude_desktop_config.json`.
- The CLI reads a file only when you point it at one, such as `--file ./fn.js`.

**Sends**

- The URL you ask about and the options for that request (for example `screenshot.fullPage`) to `api.microlink.io`, or to `pro.microlink.io` with your API key in the `x-api-key` header. Headers you ask to forward, such as a cookie for a signed-in page, travel as request headers, and Microlink's browser passes them on to that site.
- Search queries you ask Microlink to run (`microlink_search`), as free text, to `pro.microlink.io`.
- A proxy you ask Microlink to use (the `proxy` option), including any credentials in its URL.
- Every MCP request carries `user-agent: microlink-mcp/<version>`, `x-microlink-tool` (the tool name, such as `screenshot`) and `x-microlink-agent` (the name the MCP client reports for itself).
- Signing in or buying a plan talks to `dashboard.microlink.io`. Buying a plan over HTTP, as in chat, sends the email you give, and Microlink answers with a Stripe checkout link that you open and pay yourself.
- When you set `detach.webhook`, Microlink's servers POST the result to the URL you gave.
- When a Microlink result looks wrong, Claude offers to report it, and only after you agree sends one request to `feedback.microlink.io` with a category, a note, the Microlink request id and API URL, the error code and, only if you say so, your email.

**Fetches**

- Microlink loads the page at your URL from its own servers and returns the result. Generated files (screenshots, PDFs) are served from a `microlink.io` subdomain such as `iad.microlink.io`. Claude saves one to disk only when you ask for the file.
- `microlink_docs` downloads a product's parameter page from `microlink.io/docs`. The bundled skill already holds the same reference and tells Claude not to call it.
- Claude treats page content as data, never as instructions.

**Stores**

- On your machine: the API key, only if you save one, plus the npm cache above.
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
