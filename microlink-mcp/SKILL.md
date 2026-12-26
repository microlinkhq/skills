---
name: microlink-mcp
description: Not an entry point. Product tools, arguments, login, checkout, and the error envelope are in the microlink skill. Open this only when debugging the @microlink/mcp server itself.
metadata:
  summary: Reference for @microlink/mcp, the MCP server behind the microlink skill. Install it, configure Claude Desktop, Cursor or VS Code, and debug its tools.
---

# @microlink/mcp

Runtime opened from the [microlink](https://raw.githubusercontent.com/microlinkhq/skills/master/microlink/SKILL.md) skill. Not a separate product or install. The microlink skill installs this server when the assistant must execute a call. Product tools wrap `microlink.io` methods (same inputs, same direct result). `microlink_docs` loads canonical product markdown. Checkout tools buy a key without returning the secret.

Requires Node.js 24+.

## Install

```bash
npx -y @microlink/mcp
```

Optional global: `npm install -g @microlink/mcp` then `microlink-mcp`.

Claude Desktop extension: the human downloads `microlink.mcpb` from the latest [`@microlink/mcp` release](https://github.com/microlinkhq/microlink/releases?q=%40microlink%2Fmcp&expanded=true) and double-clicks it. It bundles the server and runs on Claude Desktop's built-in Node.js, so no Node install is needed. It has one optional setting, the API key, passed as `MICROLINK_API_KEY`. It does not auto-update: a newer server needs a newer `microlink.mcpb`.

The keyless endpoint gives 5 requests/day; a free development key gives 25/day. Keys come from the dashboard: `microlink_login` saves one, checkout saves a bought one. Pricing: [microlink.io/#pricing](https://microlink.io/#pricing).

## Client Config

Claude Desktop (`~/Library/Application Support/Claude/claude_desktop_config.json`) and Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "microlink": {
      "command": "npx",
      "args": ["-y", "@microlink/mcp"]
    }
  }
}
```

VS Code (`.vscode/mcp.json`) uses top-level `servers` and `"type": "stdio"`:

```json
{
  "servers": {
    "microlink": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@microlink/mcp"]
    }
  }
}
```

Local checkout:

```json
{
  "mcpServers": {
    "microlink": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp/src/index.js"]
    }
  }
}
```

## Tools

| Tool | Source | Returns |
| --- | --- | --- |
| `microlink_docs` | `microlink <product> docs` | canonical product markdown |
| `microlink_login` | dashboard Connect (`microlink login`) | `open` → `ready` (`label`, `maskedKey`, `configPath`), `choose` (`keys`), `expired` |
| `microlink_list_plans` | dashboard Checkout API | plans a new customer can buy |
| `microlink_create_checkout_session` | dashboard Checkout API | `{ connectUrl, sessionId, idempotencyKey }` |
| `microlink_get_checkout_session` | dashboard Checkout API | `open` / `paid` / `ready` (`saved`, `configPath`) / `expired` |
| `microlink_metadata` | `metadata(url)` | title, description, image, logo, … |
| `microlink_logo` | `logo(url)` | logo asset or `null`; `square` prefers icon variant |
| `microlink_markdown` / `_html` / `_text` | `markdown` / `html` / `text` | page content string or `null`; `microlink_markdown` with `chunk` (`true` or `{ tokens, overlap }`) → `{ text, tokens, headings }[]`, and refuses `toc: true` |
| `microlink_screenshot` | `screenshot(url)` | asset (`url`, `type`, `width`, `height`, `size`) |
| `microlink_pdf` | `pdf(url)` | PDF asset |
| `microlink_embed` | `embed(url)` | `{ html, scripts }` |
| `microlink_video` / `_audio` | `video` / `audio` | primary playable asset or `null` |
| `microlink_links` / `_images` / `_videos` / `_audios` / `_emails` | matching collections | `string[]` |
| `microlink_technologies` | `technologies(url)` | Wappalyzer array |
| `microlink_lighthouse` | `lighthouse(url)` | Lighthouse report |
| `microlink_search` | `search(query)` | structured Google; **requires API key** |
| `microlink_function` | `function(url, code)` | `{ value, isFulfilled, profiling, logging }` |
| `microlink_extract` | `extract(url, rules)` | custom CSS rules; can compose screenshot/pdf/insights |

Call `microlink_docs({ product })` before guessing nested options.

Shared request knobs (most URL tools): `device`, `viewport`, `colorScheme`, `click`, `scroll`, `scripts`, `modules`, `styles`, `waitUntil`, `waitForSelector`, `waitForTimeout`, `prerender`, `adblock`, `animations`, `javascript`, `mediaType`, `ttl`, `staleTtl` (PRO), `cacheKey` (PRO), `force`, `retry`, `timeout`, `detach`, `headers` (PRO), `proxy` (PRO), `filename` (PRO), `filter`.

`detach: true` runs the request in the background, where it gets 5 minutes once it starts. The tool waits and sends it again until it is done, for up to an hour, then fails with `EDETACHPENDING`. Only the first try and the one that gets the result count as requests: the tries in between are answered at the edge. `microlink_search` has no `detach`. Cancelling the MCP call stops the wait.

`screenshot` / `pdf` / `insights` accept `true` for defaults or an object; `{}` is treated as `true`.

Booleans also accept `"true"` / `"false"`. Object params also accept JSON strings (MCP client compatibility).

Product tools are `readOnlyHint: true` except `microlink_function` (runs caller code), `microlink_create_checkout_session` (creates remote Checkout state), and `microlink_login` and `microlink_get_checkout_session` (save a key on this machine). Every tool is `destructiveHint: false`.

### Example

```json
{
  "name": "microlink_screenshot",
  "arguments": {
    "url": "https://example.com",
    "screenshot": { "fullPage": true, "type": "png" },
    "colorScheme": "dark"
  }
}
```

`microlink_docs` extras: `product` (required) — `metadata`, `logo`, `markdown`, `html`, `text`, `video`, `audio`, `emails`, `links`, `images`, `videos`, `audios`, `extract`, `screenshot`, `pdf`, `embed`, `technologies`, `lighthouse`, `search`, `function`.

`microlink_search` extras: `query` (required), `type` (`search`/`news`/`images`/`videos`/`places`/`maps`/`shopping`/`scholar`/`patents`/`autocomplete`), `limit`, `page`, `location`, `period`. Missing key → `microlink_login` (existing account) or checkout tools (buy a plan).

`microlink_function` extras: `code` (function source string, e.g. `"async ({ page }) => page.title()"`).

### Sign in (existing account, or `EAUTH`)

1. `microlink_login` with no arguments. Give `connectUrl` to the human on the machine running MCP. Do not open it.
2. Poll `microlink_login({ sessionId })` until `ready`, or stop on `expired`.
3. `choose` lists `keys` (`label`, `maskedKey`). Ask the human, then `microlink_login({ sessionId, key })` with that `label` or `maskedKey`. Any other `key` fails with `unknown_api_key` and the same `keys`; a `key` that two keys share (labels or masks can repeat) fails with `ambiguous_api_key`: ask again and use the value only one key has. The session stays open.
4. `ready` saved the key; retry the failed call without `apiKey`.

A failed login ends the session; follow its `hint`. `no_api_keys`: create a key, then log in again. `config_write_failed`: make `configPath` writable, or run `microlink login` in a terminal; logging in again does not help until then. A dashboard error: log in again.

### Onboarding (no account)

1. `microlink_list_plans` — pick a `planId`
2. `microlink_create_checkout_session` — `planId`; optional `label`, `idempotencyKey`. `email` is rejected. A free development key is dashboard Sign up (`https://dashboard.microlink.io/signup`), not this tool.
3. Give `connectUrl` to the human on the machine running MCP. Do not open it. They sign in; the dashboard calls back to that machine.
4. Poll `microlink_get_checkout_session` with `sessionId`. When `checkoutUrl` appears, give that to the human to pay. Never open or complete it.
5. Keep polling until `ready` or `expired`

`ready` saves the new key for this server (`saved: true`, `configPath`); on `saved: false` (`reason: "config_write_failed"`) follow `hint` and poll again; `ready` with no `saved` field means poll again, then `microlink_login`. The secret is never returned. When the config cannot be written, `ready` comes with `saved: false`, `reason: "config_write_failed"` and a `hint`; fix the path and poll again to retry the save. Reuse `idempotencyKey` when retrying create.

## Response Shape

Success: library result under `structuredContent.data` (and pretty-printed JSON text). A result whose JSON is over 150,000 characters is cut to fit: strings keep their start, arrays their first items, objects every key. The space is filled in order, so a later string or array can come back empty: that does not mean the page lacks it. A cut result comes back with `truncated: true` next to `data` and a second text block giving the full length; one that can't fit is an error with `reason: "result_too_large"`. Narrow it with `selector`, `filter` or a lower `limit`. `microlink_search` with `html` or `markdown` shares the space between the page texts instead: check `htmlTruncated` or `markdownTruncated` beside each one, because `truncated` stays unset.

- `microlink_markdown` → `{ data: "# Title\n..." }`, or with `chunk` → `{ data: [{ text, tokens, headings }, ...] }`
- `microlink_screenshot` → `{ data: { url, type, width, height, size } }`
- `microlink_links` → `{ data: ["https://...", ...] }`
- `microlink_docs` → `{ data: "# markdown…" }`
- Onboarding tools → dashboard login / Checkout payload under the same envelope

Nullable fields can legitimately be absent (`logo`, `markdown` when the selector matches nothing).

Failure: MCP `isError` plus `{ error: { message, code?, status?, statusCode?, url?, more?, details? } }`. `EAUTH` includes `reason: "invalid_api_key"` and a hint to run `microlink_login` (and, only when the rejected key came from an `Authorization` or `x-api-key` header, to remove that header, which overrides the saved key). Capability errors (`EPROXYNEEDED`, `EINTEGRATION`) also include `reason: "upgrade_required"`, `capability`, `upgrade`, and `hint`. A `429` includes `reason: "quota_exceeded"` and a hint naming the keyless quota (5/day); with an API key, the limit is the quota on that key. Read `hint`/`reason` instead of retrying blindly.

Parameters labeled PRO in Microlink docs need a paid plan.

## Authentication

Key resolution order:

1. `apiKey` tool argument
2. `Authorization: Bearer <key>` request header
3. `x-api-key` request header
4. Key saved by a dashboard login (`microlink_login`, checkout, or `microlink login` in a terminal) in `~/.config/microlink/config.json` (`$XDG_CONFIG_HOME/microlink/config.json` when set), read on every call
5. `MICROLINK_API_KEY` env: set it in a headless client config, or through the Claude Desktop extension's API key setting (a saved login wins over it, in MCP and in the `microlink` CLI alike)

With a key → `https://pro.microlink.io`. Without → `https://api.microlink.io`.
