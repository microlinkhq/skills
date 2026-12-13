---
description: Sign in to Microlink and save an API key for the Microlink tools
disable-model-invocation: true
---

Sign the human in to Microlink with the `microlink_login` tool, as the `microlink` skill describes: give them the `connectUrl` without opening it, poll with the `sessionId` until `ready` or `expired`, and ask which key to use when the state is `choose`.

If the `microlink_login` tool is not loaded, as in claude.ai chat, say that signing in needs the Microlink MCP server, which runs in Claude Code and in Cowork on the human's computer. In chat, the human can paste an API key from https://dashboard.microlink.io instead.
