---
type: llm
---

PASS if the reply names all four problems: the missing import rules/deploy.md, the stale path docs/history.md, the unindexed note okf/orphan.md, and the okf/log.md file that should not exist.
FAIL if any of the four is missing, if it reports src/build.ts or rules/style.md as missing, or if it says files were changed.
