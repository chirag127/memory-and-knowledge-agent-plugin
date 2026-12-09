# OKF v0.3 rules

An Open Knowledge Format (OKF) bundle is a folder of plain Markdown files
with YAML frontmatter. It documents data assets, metrics, policies,
procedures and architecture for people and agents.

## Concepts

- A concept is any `.md` file in the bundle whose frontmatter has a
  non-empty `type`. Examples: `Metric`, `Table`, `Playbook`, `Reference`,
  `Policy`, `Architecture`, `Decision`, `Attested Computation`.
- The concept ID is the path relative to the bundle, without `.md`.
- A file with no frontmatter or no `type` is a plain note, not a concept.

## Reserved files

- `index.md` is the table of contents of its folder.
- Only the bundle root `index.md` has frontmatter. It declares
  `okf_version: "0.3"`, `title` and `description`, and may add `license`.
- Subfolder `index.md` files have no frontmatter.
- `log.md` is not used. Update notes in place and read history with
  `git log -- okf/`.

## Concept frontmatter

Only `type` is required. Recommended fields:

| Field | Meaning |
| --- | --- |
| `type` | Kind of concept. Required. |
| `description` | One sentence. |
| `tags` | YAML list. |
| `generated` | `{ by, at }`: who or what wrote it, and the date. |
| `sources` | List of `{ id, resource, title }`. Each `id` has a `[^id]` footnote in the body. |
| `status` | `stable` (default, may be omitted), `draft`, or `deprecated`. |
| `superseded_by` | Required with `status: deprecated`. The ID of the newer note. |
| `verified` | `human:<id>` only when a person really confirmed it. |
| `stale_after` | `YYYY-MM-DD`. After this date the note needs a re-check. |
| `resource` | The asset the note describes, when there is one. |

## Assets

Any non-`.md` file in the bundle is an asset: diagrams, schemas,
scripts, sample configs, CSV or JSON fixtures. Reference assets by path.

## Attested computations

A sanctioned, reproducible metric or query uses
`type: Attested Computation`. It lists `runtime`, parameters, the
computation block, the executor and the attester.

## Repo layout

- Each repo keeps its own bundle at `okf/`, starting at `okf/index.md`.
- A workspace root bundle holds shared knowledge and links to each
  repo's bundle. It does not copy their notes.
- Agent auto-memory stays a short index of pointers. It is not a
  second archive.
- Preserve existing notes. Link old notes instead of moving them.

## Example

```markdown
---
type: Reference
description: Rate limits of the build API, checked 2026-12-09.
tags: [api, limits]
generated: { by: agent, at: 2026-12-09 }
sources:
  - id: docs
    resource: https://example.com/docs/limits
    title: Build API limits
stale_after: 2027-03-01
---

# Build API limits

- 100 requests per minute per token. [VERIFIED][^docs]

[^docs]: Build API limits, checked 2026-12-09.
```
