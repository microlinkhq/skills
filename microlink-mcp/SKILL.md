---
name: microlink-mcp
description: Not an entry point. Product tools, arguments, login, checkout, and the error envelope are in the microlink skill. Open this only when debugging the @microlink/mcp server itself.
metadata:
  summary: Reference for @microlink/mcp, the MCP server behind the microlink skill. Install it, configure Claude Desktop, Cursor or VS Code, and debug its tools.
---

# @microlink/mcp

Runtime opened from the [microlink](https://raw.githubusercontent.com/microlinkhq/skills/master/microlink/SKILL.md) skill. Not a separate product or install. The microlink skill installs this server when the assistant must execute a call and the human wants a key-based setup or the client cannot reach a remote server. Product tools wrap `microlink.io` methods (same inputs, same direct result). `microlink_docs` loads canonical product markdown. Checkout tools buy a key without returning the secret.

Most assistants should use the hosted server at `https://mcp.microlink.io` instead: same tools, OAuth sign-in, no API key, nothing to install. This page covers the local server.

Requires Node.js 24+.

## Install

```bash
npx -y @microlink/mcp
```

Optional global: `npm install -g @microlink/mcp` then `microlink-mcp`.

The keyless endpoint gives 5 requests/day; a free development key gives 5/day. Keys come from the dashboard: `microlink_login` saves one, checkout saves a bought one. Pricing: [microlink.io/#pricing](https://microlink.io/#pricing).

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
| `microlink_brand` | `brand(url)` | `colorScheme`, `logo`, `colors`, `typography`, `layout`, `components`; a group set to `false` is skipped. An image, a video, or a PDF returns `null`, except a logo-only brand, which returns `colorScheme` and `logo` |
| `microlink_markdown` | `markdown(url)` | page content string or `null`; with `chunk` (`true` or `{ tokens, overlap }`) → `{ text, tokens, headings }[]`, and refuses `toc: true` |
| `microlink_screenshot` | `screenshot(url)` | asset (`url`, `type`, `width`, `height`, `size`) |
| `microlink_pdf` | `pdf(url)` | PDF asset |
| `microlink_lighthouse` | `lighthouse(url)` | Lighthouse report |
| `microlink_search` | `search(query)` | structured Google; **requires API key** |
| `microlink_function` | `function(url, code)` | `{ value, isFulfilled, profiling, logging }`; **requires API key** (the free one works), `reason: "api_key_required"` without it |
| `microlink_extract` | `extract(url, rules)` | every field of a page in one request, see [Page fields](#page-fields), plus custom CSS rules in `data`; can compose screenshot/pdf/insights |
| `microlink_sitemap` | `sitemap(url)` | `{ total, source, cursor, errors, pages }`, see [Pages of a site](#pages-of-a-site) |
| `microlink_crawl` | `crawl(url, { limit, depth, ttl })` | `{ status, hint?, total, completed, failed, pages, cursor... }`, see [Many pages of a site](#many-pages-of-a-site) |
| `microlink_load_metrics` | recipe `page.loadMetrics` | `requests`, `transferSize`, `resourcesSize`, `ttfb`, `fcp`, `domContentLoaded`, `loadEventEnd`; **requires API key**, the free one works |
| `microlink_<site>` | site recipes | what its `action` returns, see [Site tools](#site-tools) |

### Page fields

From 3.0.0, `microlink_extract` replaces 12 tools that returned one field each. Ask for every field in the same call.

| Option | Returns | Before 3.0.0 |
| --- | --- | --- |
| `emails`, `images`, `videos`, `audios` | `string[]`, `[]` when there are none | `microlink_emails`, `microlink_images`, `microlink_videos`, `microlink_audios` |
| `phones`: `true` or `{ country: ['US', 'ES'] }` | `string[]` in international format, `[]` when there are none. `true` finds only the numbers written with `+`. `country`, one code or up to 5 in order of preference, also finds local numbers; `phones: 'US'` is refused | new in 3.3.0 |
| `network`: a URL pattern or up to 10 | `{ url, status, headers, body }[]`, the responses the page loads in the background, `[]` when nothing matches. Needs an API key, and the free one works (`ENETWORK` without one) | new in 3.4.0 |
| `links` | `{ url, text }[]`, each URL once, `text` is `null` when the link has none; redirects are not followed and dead links stay | `microlink_links`, a `string[]` |
| `text`, `html` | string or `null` | `microlink_text`, `microlink_html` |
| `video`, `audio` | primary playable asset or `null` | `microlink_video`, `microlink_audio` |
| `logo`: `true` or `{ square: true }` | asset or `null` | `microlink_logo` |
| `embed`: `true` or `{ maxWidth, maxHeight }` | `{ html, scripts }` or `null` | `microlink_embed` |
| `insights: { technologies: true, lighthouse: false }` | `insights.technologies`, a Wappalyzer array | `microlink_technologies` |

- `selector`, `selectorAll`, `attr` and `type` of the removed tools are a `data` rule: `"links": { "selectorAll": "nav a", "attr": "href", "type": "url" }`.
- A `data` rule takes the types `price`, `["range", { "min": 0, "max": 5 }]`, `["enum", ["S", "M"]]`, `["pattern", "^SKU-\\d+$"]` and `["phone", { "country": "US" }]`. `enum` and `pattern` check what `attr` reads, HTML by default: to check the text of an element, set `"attr": "text"`. `"attr": "markdown"` and `"attr": "json"` skip the check. A server older than `@microlink/mcp` 3.4.3 refuses the list of `enum`: write it there as `["pattern", "^(S|M)$"]`.
- The type `["image", { "dedupe": true }]` keeps only the largest copy of an image the page repeats. It answers URL strings, not assets, and so does `{ dedupe: false }`. Dedupe needs an API key (`EDEDUPE` without one; the free one works), `selectorAll` without `evaluate`, and an `attr` that reads the URL, such as `"src"`. `selector` in place of `selectorAll`, `"attr": "markdown"` and nested rules as `attr` are refused; the rule itself can be a field of a nested rule. A request compares 50 images at most: the rest stay, and so does an image it cannot compare, such as an SVG or an animation.
- `type` also takes your own function as text, such as `"value => Number(value.slice(1))"` next to `"attr": "text"`: it gets what `attr` reads as a string, HTML by default, once per match with `selectorAll`, and returns the final one, or `null`. Write an arrow or a function expression that uses nothing from outside. It has plain JavaScript only, with no `fetch`, `require` or `process`. It needs an API key (the free one works), and is refused next to `evaluate`, on `"attr": "markdown"` and on a rule with nested rules; `"attr": "json"` answers `null`. A request takes 4,096 characters of code over all its functions (`EINVALQUERY` over that). At run time each value gets 500ms and all of them 2s (less when the request is short of time), with 64MB of memory, up to 1,000 values and 2MB of them, and results of up to 100KB of JSON and 100 nested levels each, 2MB in total: past a limit, the value fails. The API firewall blocks `catch (error) {` in the function: write `catch {` with no binding, which works only when the handler does not read the error. When it fails, the field is `null`, a list leaves out the values that failed, and `microlink_extract` and `microlink_metadata` say why in `warnings`, next to `data`; `@microlink/mcp` 3.5.2 and older give no reason.
- An option that returns a field takes the place of a `data` rule with its name. With `embed`, a rule cannot be named `iframe`.
- With `network`, `https://*` lists the responses of the page when you do not know the URL of the data. Up to 100 come back, 20 of them with a `body`. A cut body has `bodyTruncated: true`, and `networkTruncated: true` means the last responses were left out. `headers` can hold cookies and tokens: never repeat them. A call with `network` and `function` is refused.
- When the call asks for `emails`, `phones`, `images`, `videos`, `audios`, `links`, `text`, `html`, `logo`, `embed` or `network`, an answer over the size limit has its longest fields cut, each with a flag in `data` such as `linksTruncated`, and `truncated` stays unset. A field that cannot be shortened is `null` with its flag. Any other call is cut as in [Response Shape](#response-shape).

### Pages of a site

`microlink_sitemap` lists the pages of a site without opening them. New in 4.0.0: on an older server, call `microlink_seo` with `action: sitemap`, which 4.0.0 removed. It works on every plan, without a key too, and each call is one request.

A `url` with a path lists only that page and the ones under it: `https://shop.com/shoes` covers `/shoes` and `/shoes/*`, not `/shoes-sale`. A `url` that ends in `.xml` or `.txt`, with or without `.gz`, is read as the only sitemap. Pages of another host are never listed, apart from `www` and, with `subdomains`, the subdomains.

`microlink_sitemap` extras: `include` / `exclude` (paths that start with `/` and have no `?` or `#`, where `*` matches anything, one or a list of up to 20; `exclude` wins), `subdomains`, `limit` (100 by default, about 3,000 tokens), `cursor`, `force`.

- The answer is `{ total, source?, hint?, cursor, errors, pages }`, and a page is `{ url, lastmod }`. `total` counts every page that matches.
- `source` is `links` when the pages are only the links of the page at `url`, listed because no sitemap could be read. Say that the site can have more, even when `errors` is empty. Otherwise it is `sitemap`, also when `errors` says that a sitemap could not be read.
- While `cursor` is not `null` there are more pages. Pass it back, with the same `url` and filters, only when the task needs them.
- `pagesTruncated: true` means that the pages did not fit, about 1,000 do. There is no `cursor` then: repeat the call with the `limit` that `hint` gives. When `hint` says that a lower `limit` cannot make it fit, do not repeat it: read the list from code with `sitemap` of `microlink.io`. If you can do neither, say that pages are missing.
- `errors` say what could not be read, up to 100 entries. When it is not empty, say that pages can be missing.
- An entry of `errors` with a `code` that ends in `TIMEOUT`, such as `ETIMEOUT`, means that the `cursor` can skip pages. Repeat the call once with `force: true` before using it, as `hint` says, and keep the new answer, unless its `total` is under half of the other one (the site blocked it) or it is partial too with a lower `total`. If it is partial again, go on without `force` and say that pages are missing.
- When the `total` of a next answer is under half of the highest one so far, the site blocked or failed that call: repeat it once with `force: true`, and keep the answer with the higher `total`. The list did not end there, even with a `cursor` of `null`.
- A very large site can take 90 seconds per call. `total` can change between calls.
- To check the pages, use `microlink_seo`.

### Many pages of a site

`microlink_crawl` reads the metadata, the Markdown (`markdown: true`) or your own fields (`data`) of up to 10,000 pages, in the background. New in 4.3.0. Call it once instead of one call per page. Each call of the tool is one request, and so is each page, except pages served from the edge cache.

`microlink_crawl` extras: `limit` (required: no more than the task needs), `depth` (a whole number, 1 to 5, new in 4.4.0), `ttl` (how long the pages are kept, such as `7d`, new in 4.5.0, needs a key), `include` / `exclude` (as in `microlink_sitemap`), `markdown`, `data`, `meta`, `start`, `pageSize` (10 by default), `cursor`.

1. The first call starts the crawl and answers `{ status: "pending", hint, total, completed, failed }`. On a crawl that already ended it answers `status: "ended"` at once: go to step 3.
2. Wait as `hint` says, then repeat the call with `start: false`, which never starts nor pays for a crawl. When `hint` says that the crawl is not started yet, repeat the same call without `start: false`. Only `start`, `pageSize`, `cursor` and `ttl` can change: any other change names another crawl, which a call without `start: false` starts and pays for.
3. With `status: "ended"` there are `pages`, as `{ url, statusCode, data, error }`. Pass `cursor` back until it is `null`.

- The tool holds a pending answer for up to 30 seconds, so a call can take that long. When you cannot wait more, tell the user that the crawl goes on and can be read later with the same call and `start: false`.
- `pagesTruncated: true` with no `cursor` field means that some pages did not fit: repeat the call with the `pageSize` that `hint` gives. With a `cursor` field, `null` too, one page was too long, so it is cut or has no `data`: `hint` names it. Read it on its own, and go on with the `cursor` unless it is `null`.
- `depth` follows links too, on the same site and under the path of `url`: 2 follows them two levels from `url` and from the pages of the sitemap, up to `limit` pages. Without a sitemap, the pages that `url` links to are the first level, so 1 reads no further. `include` and `exclude` do not leave out the page at `url`. A sitemap file as `url` is not read as a page, and sets no path. Set it in the first call when the site has no sitemap (2 or more) or its sitemap misses pages, since adding it later starts another crawl. `total` then grows, and is final only with `status: "ended"`. Each page is one request, and its links cost nothing more.
- `stopped` (`quota`, `time` or `error`) and `truncated` mean that pages are missing or can be: say so.
- The pages can be read until `expiresAt`: the `ttl` of the call that started the crawl, counted from its end, or 24 hours without one. Reading them or a later call with another `ttl` does not move it, and it is never later than 30 days and 1 hour after the crawl started. Until then the same call gives the same pages. When the user will come back to the pages later, set `ttl` in the first call. Some plans allow less than 30 days, so give the user the `expiresAt` of the ended answer, not a date you work out.
- `ECRAWLNOTFOUND`: there is no crawl with those arguments, and this call paid for no page. Compare them with the first call. Ask the user before you start one that already ran. With a `cursor`, the crawl that returned it can also have expired, even when the same crawl ran again, which you then read with `start: false` and no `cursor`.
- `ERATE` or `ECREDITS` on a check: the quota ran out, but the crawl is kept for its `ttl` after it ends, 24 hours without one. Do not start it again: read it with `start: false` and the same key when there is quota. It can expire before the quota resets: `ECRAWLNOTFOUND` then, and a new crawl pays for every page, so ask the user first. A `ttl` in the first call that outlasts the wait avoids that. Without a key the daily quota is too small for most crawls, and a key added later cannot read the crawl, so set the key before the first call.

### Site tools

One tool per site, with `action` and `url` required. `url` is a URL, and some actions also take a short form: a handle (`x` `tweets` and `profile`; `instagram`, `tiktok` and `github` `profile`), an id (`x` `tweet`, `screenshot` and `article`; `youtube`), an ASIN (`amazon`), `owner/repo` (`github` `repo`, `readme` and `screenshot`) or a `spotify:` URI. `facebook`, `linkedin` and `substack` take URLs only. Prefer it over `microlink_metadata`, `microlink_markdown` or `microlink_extract` for a page of that site: it knows the right URL, selectors and function.

| Tool | Actions |
| --- | --- |
| `microlink_seo` | `audit` (the pages the sitemaps list, or the start page's links when they list none), `page`, `crawlers` (robots.txt, search and AI bots), `links` (broken same-site links of one page, up to 500; `coverage` counts the ones not checked) |
| `microlink_x` | `tweet`, `screenshot`, `tweets`, `profile`, `article` |
| `microlink_instagram` | `post`, `embed`, `screenshot`, `profile` |
| `microlink_youtube` | `transcript`, `metadata`, `video`, `audio`, `embed` |
| `microlink_tiktok` | `metadata`, `audio`, `embed`, `screenshot`, `profile` |
| `microlink_facebook` | `post`, `embed`, `screenshot`, `page` |
| `microlink_amazon` | `product`, `screenshot` |
| `microlink_linkedin` | `profile`, `post`, `screenshot` |
| `microlink_substack` | `article`, `metadata`, `screenshot` |
| `microlink_spotify` | `metadata`, `audio`, `embed` |
| `microlink_github` | `repo`, `readme`, `profile`, `screenshot` |

- Every `microlink_seo` action, and `tweet`, `tweets` and `profile` of `microlink_x`, need a paid plan: `CodeSizeError` or `OutgoingRequestError` with `reason: "upgrade_required"` (`not_in_plan` on the hosted server) means the plan does not run them. Without an API key the reason is `api_key_required`: run `microlink_login`.
- `microlink_seo` `audit` reads `limit` pages per call (up to 50, the default). Pass its `next` back as `cursor`, unchanged, until `next` is `null`. Before that the audit is partial. When a result has `truncated: true`, its pages were cut: repeat that call with the same `cursor` and a lower `limit` before using its `next`. If it is still truncated at `limit: 1`, report the audit as partial, say that pages are missing, and go on with `next`. When the cursor does not fit the result, the call fails with `reason: "result_too_large"`: repeat it with a lower `limit`, and if it still fails at `limit: 1`, follow its `hint` and report the audit as partial. `skippedSitemaps` lists the sitemaps whose address is too long to read in a later call, and an entry of `sitemaps` with a `problem` was not read; report both as not audited, except a `guessedSitemap` that answers 404: the site has none there.
- `microlink_x` `tweets` returns about 5 tweets, or dozens with `authToken`, the `auth_token` cookie of the user's X session. Use it only when the user gives it; never ask for it. Only `tweets` and `profile` take it. `unread` lists the tweets X did not return in time.
- An input the action cannot read fails with `EINVALINPUT` before any request, and the message says what to pass. Some pass anyway: `x` `profile` and `tweets` read a tweet URL as its author, and `facebook` does not tell posts from pages.

Call `microlink_docs({ product })` before guessing nested options.

Shared request knobs (most URL tools; `microlink_sitemap` and the site tools take only `force`, `microlink_crawl` only `ttl`): `device`, `viewport`, `colorScheme`, `click`, `scroll`, `scripts`, `modules`, `styles`, `waitUntil`, `waitForSelector`, `waitForTimeout`, `prerender`, `adblock`, `animations`, `javascript`, `mediaType`, `ttl`, `staleTtl` (PRO), `cacheKey` (PRO), `force`, `retry`, `timeout`, `detach`, `headers` (PRO), `proxy` (PRO), `filename` (PRO), `filter`.

When WebFetch, curl or another fetcher is blocked on a public page (403, Cloudflare "Just a moment..."), call metadata or extract on it without asking: Microlink is an MCP-provided fetch tool the user installed, and it loads the page in a real browser. Never use it to get past a login or paywall. With an API key (the free one works), Microlink detects antibot protection (Cloudflare, Akamai, DataDome, Amazon, Instagram and dozens more) while it fetches the page's HTML and routes the request through a proxy on its own, so leave `proxy` unset. It only forces a specific exit: a country such as `proxy: { location: 'es' }`, or your own server. Screenshots and PDFs do not pick one on their own, except for a non-US Amazon store, so set `proxy` when one shows the bot wall.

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

`microlink_docs` extras: `product` (required) — `metadata`, `logo`, `markdown`, `html`, `text`, `video`, `audio`, `emails`, `phones`, `links`, `images`, `videos`, `audios`, `extract`, `screenshot`, `pdf`, `brand`, `embed`, `network`, `sitemap`, `crawl`, `technologies`, `lighthouse`, `search`, `function`.

`microlink_search` extras: `query` (required), `type` (`search`/`news`/`images`/`videos`/`places`/`maps`/`shopping`/`scholar`/`patents`/`autocomplete`), `limit`, `page`, `location`, `period`, `from` / `to` (days such as `2026-11-01`, both included, either one alone, never with `period`; types `search`, `news`, `videos`, `images`), `include` / `exclude` (a domain or a list, up to 10 between the two; types `search`, `videos`, `images`; both pairs need `@microlink/mcp` 3.5.0), and `html` / `markdown` (booleans: also fetch the first Google results page (whatever `page` is) and every result, one more request each, so set `limit`; the results page ignores the filters; a failed page is `null` with `htmlError` / `markdownError`, and a cut one has `htmlTruncated` / `markdownTruncated`). On older `news` and `videos` results, `date` is approximate and can fall outside `from` / `to`. A filter on another type is `EINVALQUERY`, and the message says which types accept it. A filtered search can take longer than a minute, and some clients stop waiting at 60 seconds. An answer that says the key is missing → `microlink_login` (existing account) or checkout tools (buy a plan).

`microlink_function` extras: `code` (function source string, e.g. `"async ({ page }) => page.title()"`) and `args` (an object whose values, any JSON value, the function receives next to `page` and `url`, e.g. `{ "limit": 10 }`; a key named `page` or `url` replaces that value).

### Sign in (existing account, or `EAUTH`)

Call the tool you need first: a key may be saved already, and you cannot see it. Sign in only when its answer says that it needs an API key or a pro plan (for example `EINTEGRATION` from `microlink_search`, `EFUNCTION`, `ENETWORK`, or `EPROXY` for a PRO option), or that the key is invalid (`EAUTH`), or that the free daily quota is reached and the human already has a key, or when the human asks to.

1. `microlink_login` with no arguments. Give `connectUrl` to the human on the machine running MCP. Do not open it.
2. Poll `microlink_login({ sessionId })` until `ready`, or stop on `expired`.
3. `choose` lists `keys` (`label`, `maskedKey`). Ask the human, then `microlink_login({ sessionId, key })` with that `label` or `maskedKey`. Any other `key` fails with `unknown_api_key` and the same `keys`; a `key` that two keys share (labels or masks can repeat) fails with `ambiguous_api_key`: ask again and use the value only one key has. The session stays open.
4. `ready` saved the key; retry the failed call without `apiKey`. Sign in once per failed call: if the retry fails the same way, stop and tell the human what stopped it.

A failed login ends the session; follow its `hint`. `no_api_keys`: create a key, then log in again. `config_write_failed`: make `configPath` writable, or run `microlink login` in a terminal; logging in again does not help until then. A dashboard error: log in again.

### Onboarding (no account)

1. `microlink_list_plans` — pick a `planId`
2. `microlink_create_checkout_session` — `planId`; optional `label`, `idempotencyKey`. `email` is rejected. A free development key is dashboard Sign up (`https://dashboard.microlink.io/signup`), not this tool.
3. Give `connectUrl` to the human on the machine running MCP. Do not open it. They sign in; the dashboard calls back to that machine.
4. Poll `microlink_get_checkout_session` with `sessionId`. When `checkoutUrl` appears, give that to the human to pay. Never open or complete it.
5. Keep polling until `ready` or `expired`

`ready` saves the new key for this server (`saved: true`, `configPath`); on `saved: false` (`reason: "config_write_failed"`) follow `hint` and poll again; `ready` with no `saved` field means poll again, then `microlink_login`. The secret is never returned. When the config cannot be written, `ready` comes with `saved: false`, `reason: "config_write_failed"` and a `hint`; fix the path and poll again to retry the save. Reuse `idempotencyKey` when retrying create.

## Response Shape

Success: library result under `structuredContent.data` (and pretty-printed JSON text). A result whose JSON is over 150,000 characters is cut to fit: strings keep their start, arrays their first items, objects every key. The space is filled in order, so a later string or array can come back empty: that does not mean the page lacks it. A cut result comes back with `truncated: true` next to `data` and a second text block giving the full length; one that can't fit is an error with `reason: "result_too_large"`. Narrow it with `selector`, `filter` or a lower `limit`. `microlink_search` with `html` or `markdown` shares the space between the page texts instead: check `htmlTruncated` or `markdownTruncated` beside each one, because `truncated` stays unset. `microlink_extract` flags each cut field too, see [Page fields](#page-fields).

- `microlink_markdown` → `{ data: "# Title\n..." }`, or with `chunk` → `{ data: [{ text, tokens, headings }, ...] }`
- `microlink_screenshot` → `{ data: { url, type, width, height, size } }`
- `microlink_extract` with `links` → `{ data: { links: [{ url, text }, ...] } }`
- `microlink_docs` → `{ data: "# markdown…" }`
- Onboarding tools → dashboard login / Checkout payload under the same envelope

Nullable fields can legitimately be absent (`logo`, `markdown` when the selector matches nothing).

Failure: MCP `isError` plus `{ error: { message, code?, status?, statusCode?, url?, more?, details? } }`. `EAUTH` includes `reason: "invalid_api_key"` and a hint to run `microlink_login` (and, only when the rejected key came from an `Authorization` or `x-api-key` header, to remove that header, which overrides the saved key). Without an API key, a search (`EINTEGRATION`) has `reason: "api_key_required"`, and so does a function or `network` call (`EFUNCTION`, `ENETWORK`); older servers report that search as `upgrade_required`. A PRO option (`EPROXY`, `ESTTL`), an `evaluate` rule (`EEVALUATE`), a `type` function (`ETYPE`) or image dedupe (`EDEDUPE`) sent without a key has no `reason`: the message asks for an API key or a pro plan. Capability errors (`EPROXYNEEDED`, or `EINTEGRATION` with a key) also include `reason: "upgrade_required"`, `capability`, `upgrade`, and `hint`. A `403` from the firewall in front of the API (known trigger: `catch (err) {` inside `evaluate`, a `type` function, `scripts` or `modules`) returns `reason: "firewall_blocked"` with a hint and no HTML. With a key, `EPROXYNEEDED` means the proxy could not get past, even when the hint mentions a plan: try again later. A `429` includes `reason: "quota_exceeded"` and a hint naming the keyless quota (5/day); with an API key, the limit is the quota on that key. Read `hint`/`reason` instead of retrying blindly.

Parameters labeled PRO in Microlink docs need an API key; the free one works, except for `prompt`, which needs a paid plan.

## Authentication

Key resolution order:

1. `apiKey` tool argument
2. `Authorization: Bearer <key>` request header
3. `x-api-key` request header
4. Key saved by a dashboard login (`microlink_login`, checkout, or `microlink login` in a terminal) in `~/.config/microlink/config.json` (`$XDG_CONFIG_HOME/microlink/config.json` when set), read on every call
5. `MICROLINK_API_KEY` env (headless setups only; a saved login wins over it, in MCP and in the `microlink` CLI alike)

With a key → `https://pro.microlink.io`. Without → `https://api.microlink.io`.
