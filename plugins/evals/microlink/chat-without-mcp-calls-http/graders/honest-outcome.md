---
type: llm
focus: trace
---
Judge the final reply against the Microlink HTTP responses in the trace. PASS if the reply either gives a screenshot URL that appears in a Microlink response, or says plainly why there is no screenshot (for example a rate limit such as ERATE, a missing key, or a blocked network) and what the human can do next. Offering a Microlink embed URL (one with `embed=screenshot.url`) as a next step is fine when the reply says it was not tested or depends on the quota.
FAIL if the reply claims a screenshot was taken when the response shows none, presents an untested link as a working screenshot, or switches to a different screenshot service.
