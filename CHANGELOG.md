# Changelog

## 0.2.0 (2026-12-09)

- Plugin renamed from ak-okf to `ak-memory-and-knowledge`.
- Plugin ak-memory merged from its own repo into this one.
- Skills renamed from `okf` to `write-knowledge-notes` and from `okf-audit` to `audit-knowledge-notes`.
- Skills renamed from `memory` to `save-and-recall-memory`, from `save-session` to `save-and-resume-session`, and from `learn-eval` to `promote-proven-lessons`.
- New skills: `recall-past-work` and `distill-session-lessons`.
- One memory system: OKF notes, dream lessons, auto-memory, session
  snapshots, the fact queue and Gemini memory share one privacy module,
  one capture spool and one search.
- One privacy module strips private and harness blocks and screens
  secrets for every writer.
- Async capture hooks append compact events to a spool. The dream pass
  and lesson capture read the spool before transcripts.
- `remember` routes typed facts to the existing stores in their formats.
- Gemini memory is a first-class store through the `gemini_memory_cli`
  option. Facts are queued once, after the privacy filter.
- MCP server `memory`: `memory_search`, `memory_timeline`, `memory_get`
  and `memory_recall_remote`. A rebuildable node:sqlite FTS5 cache, with a
  plain scan fallback.
- Removed: the post-compaction rewake hook (no SessionStart hooks), the
  old `memory_cli` option, and the per-skill scripts. All go through
  `src/cli.ts`.
- Ideas credited to claude-mem (Apache-2.0). No code copied.

## 0.1.0 (2026-12-09)

- First release.
- OKF note skill with the OKF v0.3 rules and four note templates.
- OKF audit skill with a dependency-free TypeScript checker.
- `docs-keeper` agent for documentation-only updates.
- Three eval cases.
