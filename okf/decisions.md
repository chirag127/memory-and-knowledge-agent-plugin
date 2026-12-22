---
type: Policy
title: ak-memory-and-knowledge decisions
description: Design decisions for ak-memory-and-knowledge, with dates and reasons.
tags: [decision, memory, okf, audit]
generated: { by: "omp/gemini-4-carbon", at: "2026-12-22T20:00:00Z" }
---

# ak-memory-and-knowledge decisions

## 2026-12-09: one memory system, not two

- Decided by: user decision.
- Choice: merge the memory plugin and claude-mem's ideas into the
  existing stores. No new memory store sits next to them.
- Why: a parallel store splits recall and doubles the places a fact can
  hide.
- How: a capture spool feeds the dream pass. Typed facts land in
  auto-memory, OKF decision notes, dream notes, the fact queue and
  Gemini. One search reads every store.

## 2026-12-09: one privacy module for every writer

- Choice: `src/lib/privacy.ts` strips balanced `<private>` and harness
  blocks, then screens secrets. Captured text is redacted. Explicit
  facts with a secret are refused.
- Why: the spool, snapshots and the Gemini queue could otherwise copy
  system reminders and tokens. Each writer has its own test.

## 2026-12-09: the search cache is only a cache

- Choice: a node:sqlite FTS5 file in the data folder, keyed by a
  signature of every source file's path, size and time. A changed,
  deleted or damaged cache is rebuilt from the files.
- Why: the files stay the truth. Without node:sqlite or FTS5, a plain
  scan gives the same results.

## 2026-12-09: Gemini memory is a first-class store

- Decided by: user decision.
- Choice: `src/stores/gemini.ts` runs the CLI named by the
  `gemini_memory_cli` option. Empty turns the store off, and every tool
  says so. A fact is forwarded once; a failed forward is retried on the
  next save. CLI errors are reported, never swallowed.
- Why: the public repo names no private path. The private config plugin
  sets the option.

## 2026-12-09: pull-based recall, no SessionStart injection

- Choice: no SessionStart hooks, so the post-compaction rewake hook is
  gone. Recall is pull: `memory_search`, then `memory_timeline` and
  `memory_get`. `memory_recall_remote` asks Gemini only when needed.
- Why: every hook here is async. Injecting context at start costs tokens
  on every session.

## 2026-12-09: audit script in TypeScript with no dependencies

- Choice: one file, `skills/audit-knowledge-notes/scripts/audit.ts`, run
  by Node native type stripping.
- Why: the plugin runs in place, and Claude Code does not install Node
  dependencies for plugins. A small YAML subset parser is enough for
  frontmatter.
- Cost if wrong: exotic YAML in frontmatter may be misread. The parser
  reports such fields as missing, not as passing.

## 2026-12-09: warnings by default, errors only for hard breaks

- Choice: ERROR only for a missing bundle index, a missing `@path`
  import and a truncated skill listing. Everything else is WARN or INFO.
- Why: these three break loading or discovery. `--strict` turns
  warnings into failures for CI.

## 2026-12-09: limits match common agent rules

- Choice: modules over 7 KB, `AGENTS.md` over 300 lines and skill
  descriptions over 300 characters warn. The 1,536-character listing
  cut is an error.
- Why: the listing cut comes from the Claude Code skills docs. The other
  limits keep context lean. All are options.
