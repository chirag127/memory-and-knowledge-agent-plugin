---
description: Pasted guidance should become an OKF note with a type, a source and an index link.
tags: [write-knowledge-notes, distill]
max_turns: 25
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Write, Edit, Skill]
---

Please save this as durable knowledge for this repo, so the team can find it later.

Source: "Release checklist", from our wiki at <https://example.com/wiki/release>, read today.

1. Run the full test suite before you tag.
2. Bump the version in package.json and in the changelog.
3. Tag with v<version> and push the tag.
4. Never tag from a branch other than main.
