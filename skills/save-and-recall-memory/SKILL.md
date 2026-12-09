---
name: save-and-recall-memory
description: Save a durable fact the user states (a preference, decision, correction or finished work) to auto-memory, OKF notes and Gemini memory. Use on "remember this" or a lasting rule.
---

# Save a durable fact

One memory system holds every store. One command saves a fact to the right
stores, after the shared privacy filter. Save facts as they happen. Do not
wait for the end of the session.

## Save

1. Pick one type. See `references/categories.md`.
2. Write the fact as one short, plain sentence. Name the subject. Add a date
   when the fact can change.
3. Run:

   ```text
   node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" remember --type <type> --text "<fact>" --session "${CLAUDE_SESSION_ID}" --data "${CLAUDE_PLUGIN_DATA}" --project "${CLAUDE_PROJECT_DIR}" --okf "${user_config.okf_dir}" --auto-memory "${user_config.auto_memory_dir}" --gemini "${user_config.gemini_memory_cli}"
   ```

4. When the fact replaces an older one, add `--replaces "<old fact>"`.
   For a decision, add `--why "<reason>"`.
5. Tell the user in one line what was saved and where.

Where each type goes:

| Type | Stores |
| --- | --- |
| `preference` | Auto-memory (`user`), the fact queue, Gemini |
| `correction` | Auto-memory (`feedback`), the fact queue, Gemini |
| `decision` | The OKF decision note (auto-memory `project` with no bundle), the fact queue, Gemini |
| `work` | The fact queue, Gemini |
| `note` | Auto-memory (`reference`), the fact queue, Gemini |
| `lesson` | A dated dream lesson note |

- The same fact is saved once. A repeat prints "already".
- When the Gemini store is off, the output says so. That is fine.
- A non-zero exit means a store failed. Report the error line. Do not retry
  in a loop.

## Never save

- Guesses, or anything the user did not state or confirm.
- Code, file contents, logs or tool output.
- Keys, tokens, passwords or other secrets. The privacy filter refuses them.
  Suggest a credential store or an environment variable instead.
- Temporary task status. Use the `save-and-resume-session` skill.

## Recall

Do not recall at session start. When the user or the task needs past
context, use the `recall-past-work` skill. It searches every store,
Gemini included.
