# Microlink API Parameter Reference

Use this file as the deep reference.

- For quick task-oriented guidance, start in SKILL.md
- For practical examples, use common-workflows/README.md
- For exact parameter behavior, defaults, and edge cases, use this file.
- Parameter names accept both `camelCase` and `snake_case`.

## url (required)

- Type: `<string>`
- Must include protocol (`http://` or `https://`)
- Must be publicly reachable
- Must follow WHATWG URL standard
- If the target URL has its own query string, encode the `url` value so those parameters are not read as Microlink parameters
- Protocol affects relative URL resolution inside the target page

## meta

- Type: `<boolean>` | `<object>`
- Default: `true`

Enable/disable normalized metadata detection. When `true` (default), extracts: `title`, `description`, `author`, `publisher`, `date`, `lang`, `url`, `image`, `video`, `logo`.

Configurable detection:

- Include specific fields: `meta.author=true&meta.title=true` (only those fields)
- Exclude specific fields: `meta.image=false&meta.logo=false` (all except those)
- Square logo: `meta.logo.square=true`
- Disable entirely: `meta=false` (speeds up screenshot/video-only requests)

Reflected as `x-fetch-mode: skipped` in response headers when disabled.

## data

- Type: `<object>`

Custom data extraction using CSS selectors. Each key defines a field name, value is a rule object:

| Property    | Type                        | Description                                                                                                                                                                                          |
| ----------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| selector    | string \| string[]          | CSS selector (`querySelector`). A list is `selector.0`, `selector.1`                                                                                                                                 |
| selectorAll | string \| string[]          | CSS selector for collections (`querySelectorAll`). Same list form                                                                                                                                    |
| attr        | string \| string[] \| object | HTML attribute, or `'html'`, `'outerHTML'`, `'text'`, `'markdown'`, `'val'`. A list reads several attributes. An object nests more rules                                                             |
| type        | string \| [type, options]   | A function as text (see below), or `'auto'`, `'string'`, `'number'`, `'boolean'`, `'date'`, `'url'`, `'image'`, `'audio'`, `'video'`, `'email'`, `'phone'`, `'price'`, `'enum'`, `'range'`, `'pattern'`, `'ip'`, `'lang'`, `'logo'`, `'object'`, `'regexp'`, `'author'`, `'description'`, `'publisher'`, `'title'` |
| evaluate    | string                      | JavaScript to evaluate in browser context                                                                                                                                                            |

`type=url` returns a URL string. `type=image`, `audio`, `video`, and `logo` return an asset (`url`, `type`, `size`, `size_pretty`, `width`, `height`).

`type.0=image` with `type.1.dedupe=true` keeps the largest copy of each image in a list and returns URL strings, not assets, as does `type.1.dedupe=false`. Dedupe needs an API key (`EDEDUPE` without one; the free one works), `selectorAll` without `evaluate`, and an `attr` that reads the URL. `selector` in place of `selectorAll`, `attr=markdown`, nested rules as `attr`, and `page.extract` inside a function are `EINVALQUERY`; the rule itself can be a field of a nested rule. A request compares 50 images at most: the rest stay, and so does an image it cannot compare, such as an SVG or an animation.

`type=phone` returns a list of phone numbers in international format, or `null`. Numbers written without `+` need a country: `type.0=phone` with `type.1.country=US`, or up to 5 as `type.1.country.0=US`, `type.1.country.1=ES`. The first country that accepts a number wins.

Types with options go as `type.0` and `type.1`:

| Type | Query | Answers |
| --- | --- | --- |
| `price` | `type=price` | `{ amount, currency, symbol }`. `currency` is `null` when several share the symbol, such as `$` |
| `enum` | `type.0=enum`, `type.1.0=S`, `type.1.1=M` | The listed text the page shows |
| `range` | `type.0=range`, `type.1.min=0`, `type.1.max=5` | A number within the limits. One limit is enough |
| `pattern` | `type.0=pattern`, `type.1=^SKU-\d+$` (URL-encoded) | The text, when the RE2 regular expression matches |

No match is `null`. `enum`, `range` and `pattern` without their options are `EINVALQUERY`. `enum` and `pattern` check what `attr` reads, HTML by default: to check the text of an element, use `attr=text`. `attr=markdown` and `attr=json` skip the check, so the value comes back as it is.

`type` also takes your own function as text, such as `data.price.attr=text` with `data.price.type=value => Number(value.slice(1))` (URL-encoded). It gets what `attr` reads as a string, HTML by default, once per match with `selectorAll`, and returns the final one, or `null` to reject it. It needs an API key (`ETYPE` without one; the free one works), and it must be an arrow or a function expression, `async` or not, that uses nothing from outside. It has plain JavaScript only, with no `fetch`, `require` or `process`. A request takes 4,096 characters of code over all its functions (`EINVALQUERY` over that). At run time each value gets 500ms and all of them 2s (less when the request is short of time), with 64MB of memory, up to 1,000 values and 2MB of them, and results of up to 100KB of JSON and 100 nested levels each, 2MB in total: past a limit, the value fails. When it fails, the field is `null`, a list leaves out the values that failed, and the body says why in `warnings`, next to `data`, by query parameter. It is `EINVALQUERY` next to `evaluate`, with `attr=markdown`, on a rule with nested rules and in `page.extract` inside a function; `attr=json` answers `null`. It travels as plain text: the API firewall blocks `catch (error) {`, so write `catch {` with no binding, which works only when the handler does not read the error.

Supports:

- **Fallback rules**: Pass array of rule objects; first truthy result wins
- **Nested rules**: Use `attr` as object with sub-rules
- **Collections**: Use `selectorAll` instead of `selector`
- **Whole-page serialization**: Omit `selector` and set `attr` to `markdown`, `html`, or `text`. Name the field the same way: `data.markdown.attr=markdown`. Scope with `data.markdown.selector`
- **Chunks for embeddings**: `data.markdown.chunk=true` answers a list of `{ text, tokens, headings }` instead of one string (512 tokens, 64 of overlap). Set `data.markdown.chunk.tokens` (256 to 8192) and `data.markdown.chunk.overlap` (0 to 1024, at most half of `tokens`); either one alone turns chunking on. No match answers `[]`, and `selectorAll` answers one list per match. `toc=true` with `chunk` answers `EINVALDATA`

## screenshot

- Type: `<boolean>`
- Default: `false`

Generates screenshot, returned as `data.screenshot` with `url`, `width`, `height`, `type`, `size`, `size_pretty`.

Sub-parameters:

- `screenshot.element` (string): CSS selector to capture specific DOM element
- `screenshot.fullPage` (boolean, default `false`): Full scrollable page capture
- `screenshot.type` (string, default `'png'`): `'png'`, `'jpeg'` or `'webp'`
- `screenshot.omitBackground` (boolean, default `false`): Transparent background (png, webp)
- `screenshot.overlay.browser` (string): `'light'` or `'dark'` browser chrome overlay
- `screenshot.overlay.background` (string): Hex color, CSS gradient, or image URL
- `screenshot.codeScheme` (string, default `'atom-dark'`): Syntax highlighting for JSON/HTML content. Accepts prism-themes identifier or remote CSS URL
- `screenshot.optimizeForSpeed` (boolean): Faster encode, larger file
- `screenshot.animated` (boolean): MP4 instead of a still
- `screenshot.palette` (boolean): Dominant colors for this capture
- `screenshot.quality` (number, `0`–`100`): JPEG or WebP quality

## pdf

- Type: `<boolean>`
- Default: `false`

Generates PDF. Default `mediaType` becomes `'print'`.

Sub-parameters:

- `pdf.format` (string): `'A4'`, `'Letter'`, `'Legal'`, etc.
- `pdf.landscape` (boolean, default `false`)
- `pdf.scale` (number): Scale factor
- `pdf.margin` (string/object): e.g., `'0.4cm'` or `{ top: '1cm', bottom: '1cm' }`
- `pdf.pageRanges` (string): e.g., `'1-3'`
- `pdf.width` (string): Override width
- `pdf.height` (string): Override height
- `pdf.printBackground` (boolean): Include CSS backgrounds

## brand

- Type: `<boolean>` | `<object>`
- Default: `false`

Design of the page, returned as `data.brand`: `colorScheme` (`light` or `dark`) plus `logo`, `colors`, `typography`, `layout` and `components`. `brand=true` reads every group. Set a group to `false` to leave it out (`brand.components=false`). A group name other than those five is `EINVALQUERY`.

With another group on, an image, a video, or a PDF returns `brand: null`. A logo-only brand returns `colorScheme` and `logo` for an image, a video, or a PDF. A field the page does not expose is `null`. Computed sizes are pixels. Role colors and palette hex are uppercase. `colors.variables` keeps the declared value.

`prerender=false` is `EINVALQUERY` when any group but `logo` is on. A logo-only brand accepts it. `colorScheme=dark` reads the dark theme.

## sitemap

The pages of a site, returned as `data.sitemap`. It reads the sitemaps that `robots.txt` names, else `/sitemap.xml`, else `/sitemap-index.xml`. It lists the links of the page when there is no sitemap, or none that `robots.txt` names can be read. It never opens the listed pages. Every plan, the free endpoint included. One request per call.

A `url` with a path lists only that page and the ones under it: `https://shop.com/shoes` covers `/shoes` and `/shoes/*`, not `/shoes-sale`. A `url` that ends in `.xml` or `.txt`, with or without `.gz`, is read as the only sitemap. Pages of another host are never listed, apart from `www` and, with `sitemap.subdomains`, the subdomains.

`sitemap=true` uses every default.

- `sitemap.include` / `sitemap.exclude` (string/string[]): up to 20 paths each, which start with `/` and have no `?` or `#`, where `*` matches anything. For a list, send `sitemap.include.0`, `sitemap.include.1`. `exclude` wins
- `sitemap.subdomains` (boolean, default `false`): also the pages of the subdomains
- `sitemap.limit` (number, default `10000`, at most `50000`): pages in the answer
- `sitemap.cursor` (string): the `cursor` of the last answer, with the same `url` and filters

```json
{
  "source": "sitemap",
  "total": 248,
  "pages": [{ "url": "https://shop.com/shoes/runner-1", "lastmod": "2026-12-01" }],
  "cursor": "eyJhZnRlciI6Imh0dHBzOi8vc2hvcC5jb20vc2hvZXMvcnVubmVyLTEifQ",
  "errors": [{ "url": "https://shop.com/sitemap-old.xml", "code": "ESTATUS", "message": "The sitemap answered 404" }]
}
```

`total` counts every page that matches, not only the ones in this answer. `cursor` is `null` on the last answer; an answer can stop below `limit` at about 8 MB. `errors` lists what could not be read, up to 100 entries: the request still succeeds, and pages can be missing. A `limit` out of range, a `cursor` of another site or an unknown option is `EINVALQUERY`.

- `source` is `links` when the pages are only the links of `url`, listed because no sitemap could be read: the site can have more, even when `errors` is empty. Otherwise it is `sitemap`, also when `errors` says that a sitemap could not be read. Each call has its own. An answer cached before the field existed does not have it
- A request reads at most 500 sitemaps. The entry `Only 500 sitemaps are read per request. Not read: N` counts the others, and no call reaches them
- Each entry has a `code`. One that ends in `TIMEOUT` (`ETIMEOUT`, `EROBOTSTIMEOUT`, `ELINKSTIMEOUT`, `ECOUNTTIMEOUT`) means that the answer is partial and its `cursor` can skip pages. Repeat the call with `force=true` before you follow the `cursor`, since the partial answer is cached. With `detach`, which refuses `force`, change `sitemap.limit` a little instead. Keep the new answer, unless its `total` is under half of the other one (the site blocked it) or it is partial too with a lower `total`. Some very large sites are always partial, so stop after a few tries
- When the `total` of a next answer is under half of the highest one so far, the site blocked or failed that call: repeat it once, fresh as above (`force=true`, or another `sitemap.limit` with `detach`), and keep the answer with the higher `total`. The list did not end there, even with a `cursor` of `null`
- `total` can change a little between calls, because the site can answer each one differently
- A very large site can take 90 seconds per request

## crawl

The same request on every page of a site, returned as `data.crawl`. It runs in the background, for up to 24 hours. The call that starts a crawl is 1 request, each call that checks it or reads its pages is 1 request, and each page is 1 request, except pages served from the edge cache.

- `crawl.limit` (number, required, 1 to `10000`): the most pages to request
- `crawl.depth` (whole number, 1 to `5`): also follows links, up to this many levels. Without it, only the listed pages are read. Another value is `EINVALQUERY`
- `crawl.include` / `crawl.exclude` (string/string[]): paths, as in `sitemap`
- `crawl.start` (boolean, default `true`): `false` only checks or reads, so it never starts nor pays for a crawl
- `crawl.pageSize` (number, 1 to `10000`): the most pages in one answer. An answer also stops at about 8 MB
- `crawl.cursor` (string): the `cursor` of the last answer

Every other parameter runs on each page, such as `data.markdown.attr=markdown`. `force`, `embed`, `stream`, `sitemap` and `detach=false` are `EINVALQUERY`.

1. When the crawl is already kept and ended, the first call answers `200` with its pages: go to step 3. Else it answers `202` with `retry-after`: `{ "status": "pending", "data": { "crawl": { "started": true, "total": 120, "completed": 0, "failed": 0 } } }`. `total` is `null` until every page is listed, and with `crawl.depth` it grows until the `200`.
2. Wait `retry-after` seconds, from 5 to 900, then send the same call with `crawl.start=false`. When `started` was `false`, send it without `crawl.start`: the crawl is not there yet.
3. When it ends, the call answers `200`. Send `cursor` back as `crawl.cursor` until it is `null`.

```json
{
  "total": 2,
  "completed": 1,
  "failed": 1,
  "stopped": null,
  "pages": [
    { "url": "https://shop.com/shoes/1", "statusCode": 200, "data": { "title": "Runner" }, "error": null },
    { "url": "https://shop.com/shoes/2", "statusCode": 404, "data": null, "error": { "code": "ENOTFOUND", "message": "The page answered 404" } }
  ],
  "cursor": null,
  "errors": [],
  "truncated": false,
  "disallowed": 0,
  "endedAt": "2026-12-30T04:46:31.615Z",
  "expiresAt": "2026-12-31T04:46:31.615Z"
}
```

- The same call is the same crawl: the same `url`, parameters, forwarded headers and key. Only `crawl.start`, `crawl.pageSize`, `crawl.cursor`, `detach`, `timeout`, `retry`, `ttl` and `staleTtl` can change. Any other change names another crawl: a call without `crawl.start=false` starts it, and pays for every page
- `total` is what was found up to `limit`. `completed` worked, `failed` did not
- `stopped`: `null`, `quota` (the pages after that are not in `pages`), `time` (24 hours) or `error` (with these two, the pages without a result are in `pages` with `ECRAWLFAILED`)
- `truncated`: the site has, or may have, pages that are not in the crawl. `errors`: what could not be listed. With `EROBOTS`, the robots.txt of that host failed, so none of its pages is read. A `robots.txt` that fails only later, while `crawl.depth` follows links, keeps the pages already read and adds no more of that host. `disallowed`: pages that robots.txt refuses, not in `total`
- Without `crawl.depth`, when no sitemap could be read, only the pages that `url` links to are read, and `truncated` is `true`: the site may have more pages. To read the links of those pages too, send `crawl.depth` of `2` or more, since `1` only adds the page at `url`
- With `crawl.depth`, the crawl starts from the page at `url` and the listed pages, then follows links on the same site, and under the path of `url`, that robots.txt allows and that `crawl.include` and `crawl.exclude` want. It ends at `crawl.limit`, at `crawl.depth`, or when no page adds a link. `crawl.include` and `crawl.exclude` do not leave out the page at `url`. A sitemap file as `url` is not read as a page, and sets no path
- With `crawl.depth`, `total` is final only in the `200`, which has `endedAt`: `completed` plus `failed` can reach it in a `202` with more pages to come. `truncated` is `true` when `crawl.limit` or a limit of the API left a page or a link out, when `errors` names a part that could not be listed, when the links of a page were lost, or when the crawl stopped before it followed them, never because of `crawl.depth`
- With `crawl.depth`, each page is 1 request and its links cost nothing more. A page already cached by an ordinary request is read again. `pages` come by round, then depth, then address
- A site that makes endless addresses that look exactly like its own sections can take most of `crawl.limit`: leave them out with `crawl.exclude`
- The pages can be read until `expiresAt`: the `ttl` of the call that started the crawl, counted from its end, or 24 hours without one. Reading them, a webhook or a later call with another `ttl` does not move it, and it is never later than 30 days and 1 hour after the crawl started. There is no fresh run while one is kept. After that, the same call without `crawl.start=false` starts a new crawl and pays for it
- When the quota runs out, read the crawl with `crawl.start=false` once there is quota again. It can expire before the quota resets: then the same call without `crawl.start=false` starts it again and pays for every page. A `ttl` in the first call that outlasts the wait avoids that, and so does `detach.webhook` for the pages that fit in its post. Both need a key
- `detach.webhook` gets one post when it ends, with a `cursor` when the pages do not fit. It needs a key. A running crawl keeps the webhook it started with: another one is `EINVALQUERY`
- `ECRAWLNOTFOUND` (404): with `crawl.start=false` or a `cursor`, there is no crawl to read, or the `cursor` is of a crawl that expired, even when the same crawl ran again, which you then read from its first page. `ECRAWLQUEUE` (503): send the same call again after `retry-after`

## network

- Type: `<string>` | `<string[]>`

The `xhr` and `fetch` responses of the page whose URL matches a pattern, returned as `data.network`. Requires an API key (`pro.microlink.io` with `x-api-key`; the free key works); without one the API answers `ENETWORK`.

A pattern is a full `http(s)` URL where `*` matches anything. Send 1 to 10, one `network` parameter each (`network=a&network=b`), never joined with commas. Add `meta=false` when only the responses are needed: with metadata the page loads twice. `prerender=false` is `EINVALQUERY`.

Each response is `{ url, status, headers, body }`. `body` is parsed when it is JSON, text otherwise. When a body can't be answered it is `null` and `error` says why: at most 20 bodies, 2 MiB each and 8 MiB together. At most 100 responses are listed. No match returns `[]`.

## embed

- Type: `<string>`

Returns a specific data field directly as the response body with matching content-type headers. Use dot notation: `'screenshot.url'`, `'pdf.url'`, `'image.url'`, `'logo.url'`, `'video.url'`, `'brand.logo.icon.url'`.

Transforms the API from a JSON endpoint into a direct asset server. Useful in `<img>` tags, CSS `background-image`, Markdown, and Open Graph meta tags.

## video

- Type: `<boolean>`
- Default: `false`

Detects browser-friendly video source URL. Adds `data.video` with `url`, `type`, `duration`, `size`, `width`, `height`, `duration_pretty`, `size_pretty`.

## audio

- Type: `<boolean>`
- Default: `false`

Detects browser-friendly audio source URL. Adds `data.audio` with `url`, `type`, `duration`, `size`, `duration_pretty`, `size_pretty`.

## iframe

- Type: `<boolean>` | `<object>`
- Default: `false`

Detects oEmbed content. Returns `data.iframe` with `html` and `scripts`. Consumer limits are `iframe.maxWidth` and `iframe.maxHeight`.

## insights

- Type: `<boolean>` | `<object>`
- Default: `false`

Returns `data.insights` with:

- `technologies`: Wappalyzer-powered tech stack detection
- `lighthouse`: Full Lighthouse audit report

Turn one on and the other off: `insights.lighthouse=true&insights.technologies=false`.

Lighthouse keys (`insights.lighthouse.<key>`): `onlyCategories`, `onlyAudits`, `skipAudits`, `output`.

## palette

- Type: `<boolean>`
- Default: `false`

Adds per-image color info: `palette` (hex array, dominant to least), `background_color` (WCAG-compliant), `color`, `alternative_color`.

## filter

- Type: `<string>`

Comma-separated list of fields to return. Supports dot notation. Reduces payload size.

Example: `filter: 'url,title'`

## prerender

- Type: `<boolean>` | `<string>`
- Default: `'auto'`
- Values: `'auto'`, `true`, `false`

Controls fetch method:

- `true`: Headless browser (needed for SPAs)
- `false`: Simple HTTP GET (faster)
- `'auto'`: Service auto-detects

Response headers: `x-fetch-mode` (`'prerender'` or `'fetch'`), `x-fetch-time`.

## function

- Type: `<string>`

Executes JavaScript. Requires an API key (`pro.microlink.io` with `x-api-key`; the free key works); without one the API answers `EFUNCTION`. If the code does not reference `page`, no browser starts. Receives `{ page, response, headers, url }` plus extra query params forwarded into scope.
- `url`: target URL (available without a browser)
- `page`: Puppeteer Page (`metadata()`, `extract(rules)`, plus standard Page methods)
- `response`: HTTP response from the implicit navigation (only when `page` is used)
- `headers`: request headers used to fetch the target

Compression: Prefix with `lz#`, `gz#`, or `br#` for compressed function bodies.

`require()` any npm package (`require('cheerio@1.0.0')` to pin). Free timeout is 10s (paid plans 30s to 90s, by plan, custom on Enterprise).

## device

- Type: `<string>`
- Default: `'macbook pro 13'`

Emulates device viewport, user agent, and screen resolution. Case-insensitive. Supports: iPhone (4-13 series), iPad, iPad Pro, Galaxy series, Pixel series, Macbook Pro (13/15/16), iMac series, and many more.

## viewport

- Type: `<object>`

Custom browser viewport: `width`, `height`, `deviceScaleFactor`, `isMobile`, `hasTouch`, `isLandscape`. Merged with device defaults when partially specified.

## Browser Interaction

- `click` (string/string[]): Click CSS selector(s)
- `scroll` (string): Scroll to CSS selector
- `waitUntil` (string/string[], default `'auto'`): Navigation events: `'load'`, `'domcontentloaded'`, `'networkidle0'`, `'networkidle2'`
- `waitForSelector` (string): Wait for CSS selector to appear
- `waitForTimeout` (string/number): Wait fixed duration (e.g., `'3s'`, `3000`)
- `timeout` (string/number, default the plan maximum: 30s free, 30s to 90s paid, by plan, custom on Enterprise): Max request lifecycle. A `detach` request gets 5 minutes instead

## Content Injection

- `scripts` (string/string[]): Inject `<script>` — inline code or absolute URLs
- `modules` (string/string[]): Inject `<script type="module">`
- `styles` (string/string[]): Inject `<style>` — inline CSS or absolute URLs

## Rendering Options

- `javascript` (boolean, default `true`): Enable/disable JS execution
- `animations` (boolean, default `false`): Enable CSS animations/transitions
- `colorScheme` (string, default `'no-preference'`): `'light'` or `'dark'`
- `mediaType` (string, default `'screen'`): `'screen'` or `'print'`
- `adblock` (boolean, default `true`): Block ads/trackers

## detach

- Type: `<boolean>`, or `detach.webhook=<url>`
- Default: `false`

Queues the request instead of holding the connection open. The request gets 5 minutes on every plan. While it is queued or running the response is HTTP `202` with `status: "pending"` and `Retry-After` (delta-seconds or an HTTP date). Send the same request again to collect the result. Only the first request and the one that gets the result count against the quota: the repeats in between are answered at the edge. HTTP `503` with code `EDETACHQUEUE` means the queue could not take it. It cannot be combined with `force`: that answers HTTP `400` with `EINVALQUERY`.

`detach.webhook` takes an `https` URL whose host resolves to public addresses, and needs an API key. Once the request finishes, the API sends a JSON `POST` there with the body the same request would get, and the answer status in `x-microlink-status-code`. It is signed the Standard Webhooks way with the API key (`webhook-id`, `webhook-timestamp`, `webhook-signature`); verify it before trusting the body. Answer with any `2xx`; anything else is retried for up to 24 hours, and `webhook-id` repeats on every try of one result. A request that answers `200` at once calls no webhook. It cannot be combined with `embed`. The same request with another webhook is another request. See https://microlink.io/docs/api/parameters/detach#webhook.

## Cache & Performance

- `ttl` (string/number, default `'24h'`): Cache lifetime (1m–31d). Aliases: `'min'` (1m), `'max'` (31d). **Pro only.**
- `staleTtl` (string/number/boolean, default `false`): Stale-while-revalidate. Set `staleTtl=0` to always revalidate in background. **Pro only.**
- `cacheKey` (string): Custom cache key. **Pro only.**
- `force` (boolean, default `false`): Bypass cache entirely
- `retry` (number, default `2`): Exponential backoff retries
- `ping` (boolean/object, default `true`): Verify URL reachability. Disable per-type: `ping: { audio: false }`

## Pro-Only Parameters

Pro means the `pro.microlink.io` endpoint: these need an API key, and the free one works.

- `headers` (object): Custom HTTP headers for target URL. Use `x-api-header-*` prefix for sensitive headers (not exposed in URL)
- `proxy` (string/object): Custom proxy URL or `{ url }` / `{ location }` (country). Reflected in `x-fetch-mode: prerender-proxy`. Forces a specific exit, such as `{ location: 'es' }`. Rarely needed: with a key, Microlink picks a proxy on its own when it detects antibot protection while fetching a page's HTML
- `filename` (string): Custom filename for generated assets
- `ttl`, `staleTtl`, `cacheKey`: Cache control

## Compression

Brotli (`br`) and gzip are supported. Send `Accept-Encoding` and check `content-encoding` on the response.

## Rate Limiting

Quota depends on the endpoint. See [Rate limit](https://microlink.io/docs/api/basics/rate-limit).

- Free (unauthenticated): 5 requests per day
- Free API key (development plan): 5 requests per day, sign up at https://dashboard.microlink.io/signup
- Pro (authenticated): the plan on the API key, from 2,000 requests per month

HTTP 429 (`ERATE`) when the quota is spent. Wait for reset, or upgrade.

The keyless endpoint and the free API key run up to 2 concurrent requests (per IP without a key, per key with one). Requests above that also get 429 (`ECONCURRENCY`) with quota left: wait a second and retry instead of waiting for the reset. Paid plans have no per-minute rate limit: each key runs 5 to 100 requests at once by plan (custom on Enterprise), and more than that gets the same 429. A `detach` background run takes no slot.

Free responses carry the current window:

| Header                   | Description                                                                  |
| ------------------------ | ---------------------------------------------------------------------------- |
| `x-rate-limit-limit`     | Maximum requests permitted per day                                           |
| `x-rate-limit-remaining` | Requests remaining in the current window                                     |
| `x-rate-limit-reset`     | When the current window resets, as UTC epoch seconds                         |

## Error Codes

| Code            | Message                      | Solution                                        |
| --------------- | ---------------------------- | ----------------------------------------------- |
| EAUTH           | Invalid API key              | Check `x-api-key` header                        |
| ERATE           | Daily rate limit reached     | Wait for reset or upgrade                       |
| EBRWSRTIMEOUT   | Browser work did not finish  | Reduce page complexity or increase timeout      |
| EFATAL          | Generic failure              | Contact support with request `id`               |
| EFATALCLIENT    | Network unreachable, or the API firewall rejected the request | If the body is a Cloudflare block page (403), the firewall rejected the expression: write `catch {` with no binding in `evaluate`, a `type` function, `scripts` or `modules` when the handler does not read the error. Otherwise check connectivity to the endpoint |
| EFORBIDDENURL   | Forbidden IP range           | Only unicast IPs allowed                        |
| EINVALURL       | Invalid URL                  | Must be WHATWG URL with protocol                |
| EINVALPROXY     | Invalid proxy URL            | Must be parseable WHATWG URL                    |
| EINVALTTL       | Invalid TTL                  | Must be between 1m and 31d                      |
| EINVALSTTL      | Invalid staleTtl             | Must be less than current TTL                   |
| EINVALOVERLAYBG | Invalid gradient             | Follow CSS gradient syntax                      |
| EINTEGRATION    | Target needs an integration  | Send with an API key; the free one works        |
| EMAXREDIRECTS   | Too many redirects           | Max 10 hops allowed                             |
| EINVALQUERY     | Invalid query parameter      | Read `data`: it names the parameter and why     |
| ETYPE           | A `type` function requires a key | Send with an API key; the free one works    |
| EDEDUPE         | Image dedupe requires a key  | Send with an API key; the free one works        |
| EEVALUATE       | `evaluate` requires a key    | Send with an API key; the free one works        |
| EPRO            | Auth on free endpoint        | Use pro.microlink.io for authenticated requests |
| ENETWORK        | Network requires a key       | Send with an API key; the free one works        |
| EPROXY          | Proxy requires a key         | Send with an API key; the free one works        |
| EPROXYNEEDED    | Anti-bot protection detected | Without a key, send with one and no `proxy` (a screenshot or PDF: set `proxy.location`); the free one works. With a key, try again later |
| EFILENAME       | Filename requires a key      | Send with an API key; the free one works        |
| EHEADERS        | Headers requires a key       | Send with an API key; the free one works        |
| ETIMEOUT        | Request timeout              | Resolve before timeout limit                    |
| EDETACHQUEUE    | Detach queue is full         | Send the same request again                     |
| ETTL            | TTL requires a key           | Send with an API key; the free one works        |
| ESTTL           | staleTtl requires a key      | Send with an API key; the free one works        |

## Response Headers

| Header                   | Description                                        |
| ------------------------ | -------------------------------------------------- |
| `x-pricing-plan`         | `'free'` or `'pro'`                                |
| `x-cache-status`         | `'HIT'`, `'MISS'`, `'BYPASS'`                      |
| `x-cache-ttl`            | Cache TTL in milliseconds                          |
| `x-fetch-mode`           | `'fetch'`, `'prerender'`, `'skipped'`, `'proxy-*'` |
| `x-fetch-time`           | Time spent fetching                                |
| `x-response-time`        | Total response time                                |
| `x-request-id`           | Unique request identifier                          |
| `x-rate-limit-limit`     | Free plan. Maximum requests permitted per day      |
| `x-rate-limit-remaining` | Free plan. Requests remaining in the current window |
| `x-rate-limit-reset`     | Free plan. Window reset, UTC epoch seconds         |
| `cf-cache-status`        | CloudFlare edge cache status                       |
