---
okf_version: "0.3"
type: Index
title: ak-memory-and-knowledge knowledge
description: Durable knowledge for the ak-memory-and-knowledge plugin, its stores, its audit rules and its design decisions.
tags: [memory, okf, plugin]
license: MIT
---

# ak-memory-and-knowledge knowledge

This bundle holds the plugin's own durable knowledge.

- [Decisions](decisions.md): design choices with dates and reasons.

The OKF rules the plugin applies live in the skill reference
[okf-v0.3.md](../skills/write-knowledge-notes/references/okf-v0.3.md).

## Sources

- Hooks reference: <https://code.claude.com/docs/en/hooks> (checked 2026-12-09)
- Plugin manifest and userConfig: <https://code.claude.com/docs/en/plugins/manifest-reference> (checked 2026-12-09)
- Auto memory: <https://code.claude.com/docs/en/memory> (checked 2026-12-09)
- Plugin evals: <https://code.claude.com/docs/en/plugin-evals> (checked 2026-12-09)
- node:sqlite and its FTS5 build flag: <https://nodejs.org/api/sqlite.html> (checked 2026-12-09)
