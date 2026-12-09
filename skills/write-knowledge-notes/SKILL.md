---
name: write-knowledge-notes
description: Write or update OKF v0.3 knowledge notes in a repo's okf/ folder, with type, provenance and dates. Use to record a decision, gotcha or verified fact, or to distill pasted docs.
---

# OKF notes

Write durable knowledge as plain Markdown notes in the repo's `okf/` bundle.
Each note follows OKF v0.3. The full rules are in
[references/okf-v0.3.md](references/okf-v0.3.md).

## When to use

- A decision was made and should outlive the session.
- You verified a fact, a limit or a gotcha that others will need.
- The user pasted learning material: docs, a course, a guideline.
- A note is now wrong because the code or config changed.

Skip it for temporary task status, transcripts, secrets and code copies.

## Steps

1. Read the repo's `AGENTS.md` and the bundle root `okf/index.md`.
   Search for a note on the same topic with the `recall-past-work` skill.
   Update it in place if one exists. Never create a second note on the
   same topic.
2. Pick the type and start from its template:
   - [concept.md](references/note-templates/concept.md): a term, entity or architecture.
   - [playbook.md](references/note-templates/playbook.md): steps to do a task.
   - [reference.md](references/note-templates/reference.md): facts, limits, tables.
   - [decision.md](references/note-templates/decision.md): a dated choice with options and reasons.
3. Fill the frontmatter. `type` is required. Add a one-sentence
   `description`, `tags`, and `generated: { by, at }` with today's date.
4. Add provenance for every researched claim. List each source under
   `sources` with `id`, `resource` and `title`, and cite it in the body
   with a matching `[^id]` footnote. Keep the date you checked it.
5. Tag uncertain claims `[VERIFIED]`, `[LIKELY]` or `[GUESS]`. Set
   `verified: human:<id>` only when a person really confirmed the note.
6. Set `stale_after` for facts that expire, such as prices, versions
   and limits. Use `status: draft` until the note is checked. Use
   `status: deprecated` with `superseded_by` instead of deleting a note.
7. Link the note from the nearest `index.md`. Only the bundle root
   `index.md` carries frontmatter.
8. Run the shared privacy filter on each note you wrote:

   ```text
   node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" scrub --file <note.md>
   ```

9. Run the `audit-knowledge-notes` skill on the repo and fix what it reports.

A one-line dated decision needs no template. Save it with the
`save-and-recall-memory` skill (`--type decision`). It lands in the
bundle's decision note.

## Distill pasted material

1. Keep what is durable and useful in this repo. Drop filler.
2. Write a `Playbook` for steps or a `Reference` for facts.
3. Put the source title and URL in `sources`. If the user pasted it
   with no URL, set `resource: pasted by user` and the date.
4. Apply the material where it fits, and say which note holds it.

## Rules

- Never create or append to `log.md`. Git holds the history.
- Never store secrets, keys, tokens, personal data or transcripts.
- Use short sentences, plain headings and lists.
- Report the files you changed, one line each.
