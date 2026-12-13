---
description: Screenshot a web page with Microlink
argument-hint: <url> [full page, dark mode, device, png or jpeg]
disable-model-invocation: true
---

Take a screenshot with Microlink of: $ARGUMENTS

Follow the `microlink` skill: call the `microlink_screenshot` tool when it is loaded, otherwise send the skill's raw HTTP request. Turn plain-word options such as full page, dark mode or a device name into the screenshot options the skill lists. Reply with the image URL, its size and the options used.
