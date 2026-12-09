---
name: save-and-resume-session
description: Save a handoff note for this session, or bring back the snapshot taken before compaction. Use when compaction lost detail, or on "resume", "continue where we left off" or "save the session".
---

# Save and resume a session

Before each compaction, an async hook saves a snapshot of the session:
recent requests, open tasks, changed files, recent commands and the last
reply. The privacy filter runs first. Nothing is injected after
compaction, so resume by hand with this skill.

Every command below uses these store flags. Call them `S`:

```text
--data "${CLAUDE_PLUGIN_DATA}" --session "${CLAUDE_SESSION_ID}" --cwd "${CLAUDE_PROJECT_DIR}"
```

## Resume

```text
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" session resume S
```

- It prints this session's newest snapshot and handoff note.
- With no state for this session, it falls back to the newest session that
  ran in the same folder.
- Exit code 1 means nothing was saved. Say so and carry on.

Then:

1. Compare the snapshot with the current state (`git status`, open files).
2. Do not redo finished work.
3. State the next step in one line and continue.

For older context, use the `recall-past-work` skill.

## Save a handoff note

```text
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" session save S <<'EOF'
Goal: <one line>
Done: <what is finished and verified>
Open: <what is left, with file paths>
Next step: <the very next action>
Decisions: <choices made and why>
Checks: <last build, test and lint result>
EOF
```

The privacy filter strips private blocks and secrets. Still keep secrets
and file contents out of the note.

## Other commands

- `session list`: saved sessions, newest first.
- `session prune --days 14`: remove sessions and spool files not touched
  for 14 days. The hooks also prune after 14 days.
