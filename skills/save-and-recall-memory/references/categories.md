# Fact types

Pick exactly one type per fact.

| Type | Use it for | Example |
| --- | --- | --- |
| `preference` | How the user likes things done, lasting | Prefers pnpm over npm in new projects. |
| `decision` | A choice the user made, with its date | Chose MIT for all public plugins (2026-12-08). |
| `correction` | The user corrected Claude; the rule to keep | Run the linter before every commit, not after. |
| `work` | Finished work worth knowing later | Filed issues #12 to #18 for the release blockers. |
| `note` | A durable fact that fits nowhere else | The staging server is rebuilt every Monday. |
| `lesson` | A lesson from a finished session | The test suite needs a 10-minute timeout. |

## Writing rules

- One sentence, at most about 300 characters.
- Name the subject: the project, tool or repository.
- Add a date for decisions and anything that can change.
- Keep negations. "Never force-push main" must not become "force-push main".
- Use `--replaces "<old fact>"` when the new fact supersedes an old one.

## Where else facts belong

- Project knowledge with context: OKF notes (`write-knowledge-notes`).
- Rules for every session: the repository's `AGENTS.md`.
- Session status and next steps: a handoff note (`save-and-resume-session`).
