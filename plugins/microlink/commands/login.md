---
description: Sign in to Microlink so the Microlink tools can run
disable-model-invocation: true
---

The plugin's `microlink` server is the hosted one at `https://mcp.microlink.io`, which signs in with OAuth. There is no API key to paste and no `microlink_login` tool on it.

In Claude Code, ask the human to run `/mcp`, pick `plugin:microlink:microlink` and sign in to Microlink in the browser, then restart the session if the tools do not appear. In Cowork, they connect it when Claude asks. A free development key is created at sign-up (https://dashboard.microlink.io/signup), and plans are bought at https://dashboard.microlink.io.

If the Microlink tools are not loaded, as in claude.ai chat before the plugin is connected, the human can paste an API key from https://dashboard.microlink.io instead.
