---
name: audit-knowledge-notes
description: Audit a repo's OKF bundle and agent instruction files for stale paths, broken links, big modules, unindexed notes, log.md files and long skill descriptions.
---

# OKF audit

Run the bundled checker, then fix what it reports. It needs Node 24.2
or later and has no dependencies.

## Run

```bash
node "${CLAUDE_SKILL_DIR}/scripts/audit.ts" <repo-root>
```

Useful options:

- `--json` prints the result as JSON.
- `--strict` exits 1 on warnings too. Use it in CI.
- `--okf-dir <dir>` sets the bundle folder. The default is `okf`.
- `--max-module-kb <n>` sets the module size limit. The default is 7.
- `--max-description <n>` sets the skill description limit. The default is 300.
- `--ignore <path>` skips a folder, such as a vendored checkout.
- `--today <YYYY-MM-DD>` fixes the date for `stale_after` checks.

Exit codes: 0 clean, 1 errors (or warnings with `--strict`), 2 usage error.

## What it checks

| Rule | Severity | Finding |
| --- | --- | --- |
| `missing-okf-index` | ERROR | No `okf/index.md` |
| `missing-import` | ERROR | An `@path` import in `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` points nowhere |
| `skill-listing-truncated` | ERROR | Description plus `when_to_use` is over 1,536 characters |
| `stale-path` | WARN | An inline code path does not exist |
| `broken-link` | WARN | A local Markdown link points nowhere |
| `module-size` | WARN | An instruction file or imported module is over 7 KB |
| `agents-length` | WARN | `AGENTS.md` or `CLAUDE.md` is over 300 lines |
| `unindexed-note` | WARN | A bundle note is not linked from any `index.md` |
| `index-frontmatter` | WARN | Root index lacks `okf_version: "0.3"`, title or description |
| `subindex-frontmatter` | WARN | A subfolder `index.md` has frontmatter |
| `log-file` | WARN | A `log.md` exists in the bundle |
| `stale-after` | WARN | `stale_after` has passed or is not a date |
| `bad-status` | WARN | `status` is not stable, draft or deprecated |
| `deprecated-without-successor` | WARN | Deprecated note without `superseded_by` |
| `source-footnote` | WARN | A source has no id or no `[^id]` footnote |
| `skill-description-length` | WARN | Skill description over 300 characters |
| `skill-frontmatter` | WARN or INFO | Skill has no frontmatter, description or name |
| `not-a-concept` | INFO | Bundle note without a `type` |
| `missing-description` | INFO | Concept without a description |

It skips `node_modules`, `.git`, build output and eval results.
Paths inside fenced code blocks are not checked.

## Fix

1. Fix every ERROR first, then each WARN.
2. For a stale path, find where the file moved with Glob. Update the
   path, or remove the line if the file is gone for good.
3. Split a big module by topic and import each part with `@path`.
4. Link each unindexed note from the nearest `index.md`.
5. Move `log.md` facts into the right notes, then delete it.
6. For an expired `stale_after`, re-check the claim at its source.
   Then update the note and move the date.
7. Shorten long skill descriptions. Lead with what the skill does and
   when to use it.
8. Run the audit again until it is clean. Report what is left and why.

Use the `write-knowledge-notes` skill when a fix needs a new or rewritten note.
