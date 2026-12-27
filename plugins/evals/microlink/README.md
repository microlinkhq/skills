# microlink plugin evals

Cases for `claude plugin eval`, kept outside `plugins/microlink/` so they do not ship to people who install the plugin.

```bash
node plugins/eval.mjs              # every case, 3 runs each
node plugins/eval.mjs --runs 1     # any other flag goes to claude plugin eval
```

The runner stages the plugin and these cases in a temporary folder, grants `curl`, which the eval sandbox lets reach only the domains granted with `WebFetch(domain:…)` (`api.microlink.io`, `pro.microlink.io`), keeps the report local (`--no-publish`) and runs only the arm with the plugin (`--ablation none`). It prints where the results are.

A run without the plugin would not measure the plugin: on a machine with the standalone `microlink` skill installed (`~/.claude/skills/microlink`), that run loads it anyway, and the MCP cases can only pass with the plugin's tools. Isolating it needs a clean `CLAUDE_CONFIG_DIR`, which has no login. Read the scores as absolute pass rates.

| Case | Checks |
| --- | --- |
| `link-preview-uses-mcp` | A link-preview request calls `microlink_metadata` and answers from its result, without contradicting it (LLM-graded). |
| `screenshot-options-reach-the-tool` | "full-page" and "dark mode" become `screenshot.fullPage` and `colorScheme: dark` on the same `microlink_screenshot` call. |
| `screenshot-command` | `/microlink:screenshot https://vercel.com full page, dark mode` reaches the tool with the same options. |
| `chat-without-mcp-calls-http` | With no MCP server, as in claude.ai chat, a screenshot request that never names Microlink still goes to the HTTP API with `screenshot.fullPage=true`, and the reply reports the outcome honestly, rate limit included. |
| `blocked-page-price` | A price request for a page that blocked WebFetch calls `microlink_extract` with `product: true` without asking, and answers with the price that includes VAT. |
| `free-key-quota` | Asked whether a free key covers 20 product pages in a day, the reply says it allows 5 requests a day, not 25. |

The MCP cases answer from mocks in each case's `mocks/`. The chat case starts no MCP server and reaches the real API, so it passes whether or not the free quota is left.

`chat-without-mcp-calls-http` runs in Claude Code with the plugin loaded and its MCP tools withheld, which is the closest local stand-in for claude.ai chat. Now and then Claude notices it is in Claude Code and suggests checking `/mcp`, which is the right advice there and fails `no-local-mcp-advice`. Treat one such miss in a batch as noise. Treat repeated misses as a regression in the skill's chat-first order.
