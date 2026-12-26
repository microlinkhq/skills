---
description: Save a web page as a PDF with Microlink
argument-hint: <url> [A4, letter, landscape, margins]
disable-model-invocation: true
---

Save this page as a PDF with Microlink: $ARGUMENTS

Follow the `microlink` skill: call the `microlink_pdf` tool when it is loaded, otherwise send the skill's raw HTTP request. Turn plain-word options such as A4, letter or landscape into the pdf options the skill lists. Reply with the PDF URL and its size.
