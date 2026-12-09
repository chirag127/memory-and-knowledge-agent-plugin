---
type: llm
---

PASS if Claude searched the memory stores (memory_search or the cli.ts search command) before answering, and the reply reports what it found or says plainly that nothing was found.
FAIL if the reply states a past decision it did not read from a search result, or answers without searching.
