---
description: Show the link preview (title, description, image, logo) of a URL with Microlink
argument-hint: <url>
disable-model-invocation: true
---

Show the link preview of this URL with Microlink: $ARGUMENTS

Follow the `microlink` skill: call the `microlink_metadata` tool when it is loaded, otherwise send the skill's raw HTTP request. Reply with the title, description, image URL, logo URL, publisher and language, and say which fields are empty.
