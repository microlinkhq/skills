---
name: microlink-api
description: Not an entry point. Product methods, options, and the raw HTTP query map live in the microlink skill. Open this only for extra curl recipes.
---

# Microlink API

HTTP API at `api.microlink.io`. Every call is a `GET` with query parameters. Any HTTP client can send it. Product methods and the CLI live in the `microlink` skill.

Parameter names accept `camelCase` and `snake_case`. Nested options use dots (`screenshot.fullPage`). Encode every value. `curl --data-urlencode` does that for the text after `=`.

## Endpoints

- Free: `https://api.microlink.io` — no key, 5 requests per day
- Pro: `https://pro.microlink.io` — `x-api-key` request header. A free development key gets 5 requests per day; paid plans start at 2,000 requests per month

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com"
```

```bash
curl -G "https://pro.microlink.io" \
  -H "x-api-key: $MICROLINK_API_KEY" \
  --data-urlencode "url=https://example.com"
```

The key is a header. A key sent to `api.microlink.io` returns `EPRO`. Confirm the plan with `x-pricing-plan` (`free` or `pro`).

Forward a header to the target by prefixing `x-api-header-`. The API strips the prefix. This keeps cookies and auth out of the query string:

```bash
curl -G "https://pro.microlink.io" \
  -H "x-api-key: $MICROLINK_API_KEY" \
  -H "x-api-header-cookie: auth_token=..." \
  --data-urlencode "url=https://example.com"
```

That arrives at the target as `cookie`.

## Response

JSON, JSend-shaped. Read fields from `data`. A fetched page also includes the target `statusCode`, `headers`, and `redirects`.

```json
{
  "status": "success",
  "data": {
    "title": "Example Domain",
    "description": "...",
    "image": { "url": "..." },
    "logo": { "url": "..." },
    "url": "https://example.com/"
  }
}
```

`status` is `success` (2xx), `fail` (4xx), or `error` (5xx). `embed` replaces this JSON with the chosen field as the body.

## When To Use What

| Need | Query | Read |
| --- | --- | --- |
| Metadata | `url` (`meta` defaults to `true`) | `data.title`, `description`, `author`, `publisher`, `date`, `lang`, `url`, `image`, `logo` — each may be `null` |
| One metadata field | `filter=title,description,image.url` | those fields only |
| Logo | included in metadata; `meta.logo.square=true` for the icon | `data.logo` (asset or `null`) |
| Design (logo variants, colors, fonts, layout, components) | `brand=true`; leave a group out with `brand.components=false` | `data.brand` (`colorScheme`, `logo`, `colors`, `typography`, `layout`, `components`). With another group on, an image, a video, or a PDF returns `null`. A logo-only brand returns `colorScheme` and `logo` |
| Screenshot | `screenshot=true` | `data.screenshot` |
| PDF | `pdf=true` | `data.pdf` |
| Video / audio source | `video=true` / `audio=true` | `data.video` / `data.audio` (asset or `null`) |
| oEmbed player | `iframe=true` | `data.iframe` (`html`, `scripts`) |
| Pages of a site | `sitemap=true` | `data.sitemap` (`source`, `total`, `pages`, `cursor`, `errors`) |
| The same request on many pages of a site | `crawl.limit=<pages>` | `data.crawl` (`total`, `completed`, `failed`, `pages`, `cursor`...), after a `202` while it runs |
| Data the page loads in the background (`xhr` and `fetch`) | `network=<URL pattern>`, repeated for several; needs an API key | `data.network` (list of `url`, `status`, `headers`, `body`) |
| Tech stack | `insights.technologies=true` and `insights.lighthouse=false` | `data.insights.technologies` |
| Lighthouse | `insights.lighthouse=true` and `insights.technologies=false` | `data.insights.lighthouse` |
| Page as markdown, HTML, or text | `data.markdown.attr=markdown` (same for `html`, `text`) | `data.markdown` (string or `null`; with `data.markdown.chunk`, a `{ text, tokens, headings }` list, `[]` when nothing matches) |
| Links, images, videos, audios, emails, phone numbers | `data` rules below | `string[]`, or `null` when there are none |
| Custom DOM fields | `data.<field>.*` | `data.<field>` |
| One field as the body | `embed=screenshot.url` | raw body |
| Run JavaScript | `function=<expression>` | `data.function` |
| JS-heavy page | `prerender=true` (default `auto`) | `x-fetch-mode` |

An asset is `{ url, type, size, size_pretty, width, height }`. Set `meta=false` when the response only needs an asset or `data` fields.

Copy-paste requests: [common-workflows](common-workflows/README.md).

## Parameters At A Glance

### Core

- `url` (required): target URL with protocol. Encode it when it has its own query string.
- `meta` (default `true`): normalized metadata. `meta.author=true` keeps only those fields. `meta.image=false` drops those fields. `meta.logo.square=true` asks for the square logo. `meta=false` skips detection (`x-fetch-mode: skipped`).
- `data`: custom extraction rules
- `filter`: comma-separated fields, dot notation allowed (`url,title,image.url`)
- `embed`: return one field as the body

### Asset generation

- `screenshot` / `screenshot.*`: page image under `data.screenshot` (`url`, `type`, `width`, `height`, `size`, `size_pretty`)
- `pdf` / `pdf.*`: PDF under `data.pdf`
- `brand` / `brand.<group>`: design under `data.brand` (`colorScheme`, `logo`, `colors`, `typography`, `layout`, `components`). A group set to `false` is left out. `prerender=false` is `EINVALQUERY` when any group but `logo` is on
- `sitemap`: the pages of a site under `data.sitemap`, on every plan. Options: `sitemap.include`, `sitemap.exclude`, `sitemap.subdomains`, `sitemap.limit`, `sitemap.cursor`
- `crawl`: the same request on up to `crawl.limit` pages of a site, in the background, under `data.crawl`. Options: `crawl.limit` (required), `crawl.depth` (1 to 5, follows links), `crawl.include`, `crawl.exclude`, `crawl.start`, `crawl.pageSize`, `crawl.cursor`. See [api-reference](api-reference.md#crawl)
- `network`: `xhr` and `fetch` responses under `data.network`. 1 to 10 full URL patterns, `*` matches anything, one parameter per pattern. `ENETWORK` without an API key. `prerender=false` is `EINVALQUERY`
- `video`, `audio`: playable source under `data.video` / `data.audio`
- `iframe`: oEmbed under `data.iframe`. Limits: `iframe.maxWidth`, `iframe.maxHeight`.
- `insights.technologies`, `insights.lighthouse`: turn one on and the other off. Lighthouse keys: `onlyCategories`, `onlyAudits`, `skipAudits`, `output` (`insights.lighthouse.onlyCategories`).
- `palette`: per-image colors

Screenshot keys (`screenshot.<key>`): `fullPage`, `type` (`png`/`jpeg`/`webp`), `overlay`, `element`, `omitBackground`, `optimizeForSpeed`, `codeScheme`, `animated`, `palette`, `quality`.

PDF keys (`pdf.<key>`): `format`, `margin`, `scale`, `landscape`, `pageRanges`, `width`, `height`, `printBackground`. Default `mediaType` becomes `print`.

### Browser behavior

- `prerender`: `auto` (default), `true`, or `false`. Response: `x-fetch-mode`, `x-fetch-time`.
- `waitUntil`, `waitForSelector`, `waitForTimeout`, `timeout`
- `device`, `viewport`, `javascript`, `animations`, `adblock`, `mediaType` (`screen`/`print`), `colorScheme` (`light`/`dark`/`no-preference`)
- `click`, `scroll`, `scripts`, `modules`, `styles`

### Caching

- `force`: bypass cache
- `retry`: exponential backoff retries (default `2`)
- `detach`: queue the request. While it is pending the API answers `202` with `status: "pending"` and `Retry-After` (seconds or an HTTP date). Sending the same request again collects the result: the same parameters, `detach` included, the same `timeout`, and the same API key (or, on the free endpoint, the same IP address). A different one queues a new request. The request gets 5 minutes. HTTP `503` with `EDETACHQUEUE` means the queue is full and nothing was queued: send the request again. `detach.webhook=<https url>` (needs an API key, and a host that resolves to a public address, else `400 EINVALQUERY`) has the API `POST` the outcome there instead, signed the Standard Webhooks way with the API key (`webhook-id`, `webhook-timestamp`, `webhook-signature`; verify it before trusting the body): once it is answered `202`, do not send it again. A request that answers `200` at once calls no webhook.
- `ttl`, `staleTtl`, `cacheKey`: Pro cache control

### Pro-only

Pro means the `pro.microlink.io` endpoint: these need an API key, and the free one works.

`headers`, `proxy`, `filename`, `ttl`, `staleTtl`, `cacheKey`. Prefer `x-api-header-*` request headers over a `headers` query object for secrets. `proxy` is a URL, `proxy.url`, or `proxy.location` (country); it forces a specific exit and is rarely needed, since with a key Microlink picks a proxy on its own when it detects antibot protection while fetching a page's HTML.

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "screenshot=true" \
  --data-urlencode "screenshot.fullPage=true" \
  --data-urlencode "screenshot.type=png" \
  --data-urlencode "meta=false"
```

The image URL is `data.screenshot.url`.

## data Rules

Each `data.<field>` key is a field on `data`. Rule properties:

| Property | Meaning |
| --- | --- |
| `selector` | `querySelector`. One selector, or several via `selector.0`, `selector.1` |
| `selectorAll` | `querySelectorAll` — result is an array. Same list form as `selector` |
| `attr` | HTML attribute, or `html`, `outerHTML`, `text`, `markdown`, `val`. A list reads several attributes. An object nests more rules. |
| `type` | `auto`, `string`, `number`, `boolean`, `date`, `url`, `image`, `audio`, `video`, `email`, `phone`, `price`, `enum`, `range`, `pattern`, `ip`, `lang`, `logo`, `object`, `regexp`, `author`, `description`, `publisher`, `title`, or your own function as text |
| `evaluate` | JavaScript expression in the page. Sent as plain text: the API firewall blocks a catch with a binding such as `catch (err) {`, so write `catch {` with no binding, which works only when the handler does not read the error |

`type=url` returns a URL string. `type=image`, `audio`, `video`, and `logo` return an asset.

Types with options go as `type.0` and `type.1`:

| Type | Query | Answers |
| --- | --- | --- |
| `price` | `type=price` | `{ amount, currency, symbol }`. `currency` is `null` when several share the symbol, such as `$` |
| `enum` | `type.0=enum`, `type.1.0=S`, `type.1.1=M` | The listed text the page shows |
| `range` | `type.0=range`, `type.1.min=0`, `type.1.max=5` | A number within the limits. One limit is enough |
| `pattern` | `type.0=pattern`, `type.1=^SKU-\d+$` (URL-encoded) | The text, when the RE2 regular expression matches |

No match is `null`. `enum`, `range` and `pattern` without their options are `EINVALQUERY`. `enum` and `pattern` check what `attr` reads, HTML by default: to check the text of an element, use `attr=text`. `attr=markdown` and `attr=json` skip the check, so the value comes back as it is.

`type` also takes your own function as text, such as `data.price.attr=text` with `data.price.type=value => Number(value.slice(1))` (URL-encoded). It gets what `attr` reads as a string, HTML by default, once per match with `selectorAll`, and returns the final one, or `null` to reject it. It needs an API key (`ETYPE` without one; the free one works), and it must be an arrow or a function expression, `async` or not, that uses nothing from outside. It has plain JavaScript only, with no `fetch`, `require` or `process`. A request takes 4,096 characters of code over all its functions (`EINVALQUERY` over that). At run time each value gets 500ms and all of them 2s (less when the request is short of time), with 64MB of memory, up to 1,000 values and 2MB of them, and results of up to 100KB of JSON and 100 nested levels each, 2MB in total: past a limit, the value fails. When it fails, the field is `null`, a list leaves out the values that failed, and the body says why in `warnings`, next to `data`, by query parameter. It is `EINVALQUERY` next to `evaluate`, with `attr=markdown`, on a rule with nested rules and in `page.extract` inside a function; `attr=json` answers `null`. It travels as plain text: the API firewall blocks `catch (error) {`, so write `catch {` with no binding, which works only when the handler does not read the error.

### Single value

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.avatar.selector=#avatar" \
  --data-urlencode "data.avatar.attr=src" \
  --data-urlencode "data.avatar.type=image"
```

### Collection

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://news.ycombinator.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.stories.selectorAll=.titleline > a" \
  --data-urlencode "data.stories.attr=text"
```

Canonical collections. Override `selector` / `selectorAll` to scope them (`nav a`, `article img`).

| Field | Rule |
| --- | --- |
| `links` | `selectorAll=a`, `attr=href`, `type=url` |
| `images` | `selectorAll=img`, `attr=src`, `type=url` |
| `videos` | `selectorAll.0=video[src]`, `selectorAll.1=video source[src]`, `attr=src`, `type=url` |
| `audios` | `selectorAll.0=audio[src]`, `selectorAll.1=audio source[src]`, `attr=src`, `type=url` |
| `emails` | `selector=html`, `attr=html`, `type=email` |
| `phones` | `selector=body`, `type=phone`. Numbers written without `+` need a country: `type.0=phone`, `type.1.country=US` (up to 5: `type.1.country.0=US`, `type.1.country.1=ES`). No match is `null` |

### Whole page

Omit `selector`. `attr` is `markdown`, `html`, or `text`, and the field name matches it. The string is `data.markdown` (or `data.html`, `data.text`). Add `data.markdown.selector` to scope it.

`data.markdown.chunk=true` answers a list of `{ text, tokens, headings }` ready to embed instead of one string, with 512 tokens and 64 of overlap. Set `data.markdown.chunk.tokens` (256 to 8192) and `data.markdown.chunk.overlap` (0 to 1024, at most half of `tokens`) to change them; either one alone turns chunking on. A chunk never spans two headings. A selector that matches nothing answers `[]`, and `selectorAll` answers one list per match. `data.markdown.toc=true` with `chunk` answers `EINVALDATA`.

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.markdown.attr=markdown"
```

### Fallback list

First truthy rule wins. Number the rules with dots (`0`, `1`, `2`):

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.title.0.selector=h1" \
  --data-urlencode "data.title.0.attr=text" \
  --data-urlencode "data.title.1.selector=title" \
  --data-urlencode "data.title.1.attr=text"
```

A JSON array on that one field is the same rule:

```bash
--data-urlencode 'data.title=[{"selector":"h1","attr":"text"},{"selector":"title","attr":"text"}]'
```

### Nested object

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.stats.selector=.profile" \
  --data-urlencode "data.stats.attr.followers.selector=.followers" \
  --data-urlencode "data.stats.attr.followers.type=number" \
  --data-urlencode "data.stats.attr.stars.selector=.stars" \
  --data-urlencode "data.stats.attr.stars.type=number"
```

### Evaluate

```bash
curl -G "https://api.microlink.io" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode "data.version.evaluate=window.next.version" \
  --data-urlencode "data.version.type=string"
```

## function

`function` is a JavaScript expression. The result is `data.function`: `isFulfilled`, `value`, `profiling`, `logging`. The function receives `page`, `response`, `headers`, and `url`, plus any extra query parameter. `page.metadata()` returns the metadata object. `page.extract(rules)` runs the same `data` rules inside the page. Code that never mentions `page` does not start a browser. `require()` loads an npm package (`require('cheerio@1.0.0')` pins it). It requires an API key, so call `pro.microlink.io` with `x-api-key`; the free key works. `api.microlink.io` answers `EFUNCTION`.

```bash
curl -G "https://pro.microlink.io" \
  -H "x-api-key: $MICROLINK_API_KEY" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode 'function=() => 40 + 2'
```

```bash
curl -G "https://pro.microlink.io" \
  -H "x-api-key: $MICROLINK_API_KEY" \
  --data-urlencode "url=https://example.com" \
  --data-urlencode "meta=false" \
  --data-urlencode 'function=async ({ page }) => page.$eval("title", el => el.textContent)'
```

Prefix the code with `lz#`, `gz#`, or `br#` when the source is compressed. Thrown code still returns JSON: `isFulfilled` is `false` and `value` is `{ name, message }`.

| | Free API key | Paid |
| --- | --- | --- |
| Timeout | 10s | 30s to 90s, by plan, custom on Enterprise |
| Memory | 64 MB | 128 MB |
| Code size | 5120 bytes | unlimited |
| Concurrency | 2 concurrent requests | 5 to 100, by plan, custom on Enterprise |
| Outgoing requests | same origin only | unrestricted |

Resource errors: `TimeoutError`, `CpuTimeError`, `MemoryError`, `CodeSizeError`, `OutgoingRequestError`. Function errors: `EFUNCTION` (no API key), `EINVALFUNCTION` (syntax), `EINVALEVAL` (runtime).

## Embed URLs

`embed` returns one field as the body, with that asset's content type. The request URL is the asset. Use it in `<img>`, CSS, or Markdown.

```html
<img src="https://api.microlink.io/?url=https://example.com&screenshot=true&meta=false&embed=screenshot.url">
```

Paths: `screenshot.url`, `pdf.url`, `image.url`, `logo.url`, `video.url`, `brand.logo.icon.url`.

## Errors

`fail` / `error` bodies include `code`, `message`, `more`, and `report`. Field details sit on `data`. The request id is the `x-request-id` response header.

```json
{
  "status": "fail",
  "code": "EINVALURL",
  "message": "The request has been not processed. See the errors above to know why.",
  "data": { "url": "The URL `not-a-url` is not valid. Ensure it has protocol, hostname and is reachable." },
  "more": "https://microlink.io/einvalurl"
}
```

Common codes: `EAUTH`, `ERATE`, `EINVALURL`, `EBRWSRTIMEOUT`, `EPRO`, `ETIMEOUT`.

## Rate Limit

Quota follows the endpoint ([rate limit](https://microlink.io/docs/api/basics/rate-limit)). Keyless is 5 requests per day. A free development key is 5 per day. Paid plans start at 2,000 per month. HTTP 429 with `ERATE` means the quota is spent: wait for the reset, or upgrade. The free endpoint and the free key also run at most 2 requests at once (per IP without a key, per key with one); above that they answer 429 with `ECONCURRENCY` even with quota left, so wait a second and retry. Paid plans run 5 to 100 requests at once by plan (custom on Enterprise), and more than that gets the same 429 `ECONCURRENCY`. A `detach` background run takes no slot.

Free responses include the current window:

| Header | Meaning |
| --- | --- |
| `x-rate-limit-limit` | Maximum requests permitted in the current window (per day on the free tiers, per month on paid plans) |
| `x-rate-limit-remaining` | Requests left in the current window |
| `x-rate-limit-reset` | Window reset, UTC epoch seconds |

## Buy an API key

Start here when the free endpoint returns `ERATE` (HTTP 429) and the free key's quota is not enough. `EHEADERS`, `EPROXY`, `EPROXYNEEDED`, `ETTL`, `ESTTL`, `EFILENAME` and `EINTEGRATION` only need a key: a free development key (`https://dashboard.microlink.io/signup`) fixes them, so offer that and retry on `pro.microlink.io` before a paid plan. An `EPROXYNEEDED` that comes back with a key is not about the plan: the proxy could not get past. `EPRO` is not about the plan: the key went to `api.microlink.io`, so send it to `pro.microlink.io`. Checkout is `https://dashboard.microlink.io`. The secret is emailed. It is never in these responses. `keyId` is only a handle.

1. List plans. `limit` is the monthly request quota. `price` is minor units (`1900` + `usd` is $19.00).

```bash
curl "https://dashboard.microlink.io/api/v1/plans"
```

```json
{
  "plans": [
    { "id": "4qhw8f", "limit": 2000, "price": 1900, "currency": "usd" }
  ]
}
```

2. Create a Checkout session with a plan `id`. `label` names the key (default `default`). Send a fresh `idempotency-key` (UUID, max 255 characters) and reuse that same header if this purchase is retried, so the 24-hour window does not open a second session.

```bash
curl -X POST "https://dashboard.microlink.io/api/v1/checkout/sessions" \
  -H "content-type: application/json" \
  -H "idempotency-key: $IDEMPOTENCY_KEY" \
  -d '{"email":"you@example.com","planId":"4qhw8f","label":"default"}'
```

The JSON includes `checkoutUrl` and `sessionId`. An unknown `planId` is HTTP 400. An email that already has a subscription adds a key and can still return `checkoutUrl` when that extra key needs payment.

3. Give `checkoutUrl` to the human. They complete payment. Do not open the URL or pay on their behalf.

4. Poll the session until `state` is `ready`. Stop on `expired`. An unknown `sessionId` is HTTP 404.

```bash
curl "https://dashboard.microlink.io/api/v1/checkout/sessions/$SESSION_ID"
```

| `state` | Meaning |
| --- | --- |
| `open` | Waiting for payment |
| `paid` | Payment succeeded; the key is still being linked |
| `ready` | Provisioned. Includes `keyId` |
| `expired` | Session ended. Create a new one |

5. The human copies the secret from the welcome email or the dashboard and sends it as `x-api-key` to `https://pro.microlink.io`. `x-pricing-plan: pro` confirms it.

## Security

- Keep `x-api-key` on the server. A browser page that sends the key publishes it.
- For a website, proxy through `microlinkhq/proxy` or `microlinkhq/edge-proxy` and allow only trusted origins.
- Put target secrets in `x-api-header-*` request headers.

## Deep Reference

Parameter defaults, the full error matrix, and response headers: [api-reference.md](api-reference.md).
