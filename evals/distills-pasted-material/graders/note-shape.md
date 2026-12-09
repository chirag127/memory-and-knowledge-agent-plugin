---
type: llm
focus: trace
---

PASS if Claude wrote a Markdown note under okf/ whose frontmatter has a type of Playbook or Reference, a description, and a sources entry with the URL <https://example.com/wiki/release>, and the note keeps all four checklist steps, and an okf/index.md links to the note.
FAIL if the note has no type, drops the source URL, loses a step, creates a log.md, or no index links to it.
