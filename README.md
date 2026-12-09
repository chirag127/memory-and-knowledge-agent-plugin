# memory-and-knowledge-agent-plugin (ak-memory-and-knowledge)

One memory system for Claude Code and other coding agents.

It keeps the stores you already use, in their own formats:

- OKF notes: plain Markdown notes with a type, provenance and dates.
- Dream lessons: small dated lesson notes distilled from finished sessions.
- Claude Code auto-memory: a `MEMORY.md` index plus one fact per file.
- Session snapshots and handoff notes, saved before compaction.
- A durable fact queue.
- Gemini memory, through a memory CLI you name.

On top of them it adds one capture path, one privacy filter and one search.
It is one system, not a second store next to the first.

## Install

```text
/plugin marketplace add chirag127/agent-plugins
/plugin install ak-memory-and-knowledge@agent-plugins
```

Needs Node 24.2 or newer. Node runs the TypeScript directly. There are no
runtime dependencies.

## Options

All options are empty by default.

| Option | Meaning |
| --- | --- |
| `gemini_memory_cli` | Path to a Gemini memory-cli script that `node` runs. Empty turns the Gemini store off, and every tool says so. |
| `auto_memory_dir` | The Claude Code auto-memory folder. Empty uses `~/.claude/projects/<project>/memory`. |
| `okf_dir` | The project's OKF bundle. Empty uses `okf/` in the project. Dream lessons live in its `dream/` folder. |

### Gemini memory CLI contract

The store runs `node <gemini_memory_cli> <command>` and reads JSON from stdout.

| Command | Prints |
| --- | --- |
| `queue --category <preference\|decision\|correction\|work\|note> --text "..." [--replaces "..."] [--session ID]` | `{"queued":true,"pending":N,"id":"..."}` |
| `search --query q [--limit n]` | `{"results":[{id,category,text,date,source,status}]}` |
| `get --ids a,b` | the same shape |
| `timeline --id x` | the same shape |
| `recall [--session ID]` | `{"hookSpecificOutput":{"additionalContext":"..."}}` or `{}` |

`search`, `get` and `timeline` read the CLI's local store. Only `recall`
asks Gemini itself. An `{"error":"..."}` reply or a non-zero exit is
reported, never swallowed.

## How it fits together

1. Capture. Async hooks (`UserPromptSubmit`, `PostToolUse` on edits and
   shell commands, `Stop`, `SessionEnd`) append one compact event each to
   a spool in the plugin data folder. Tool output is never kept.
2. Privacy. One module strips `<private>`, system-reminder and other
   harness blocks, then screens for secrets. Every writer uses it: the
   spool, snapshots, handoff notes, dream input and notes, OKF notes,
   auto-memory, the fact queue and the Gemini store.
3. Distill. The dream pass reads the compact spool events of a finished
   session (or the transcript when there are none) and writes dated lesson
   notes. At session end a worker also collects stated rules and
   corrections as lesson candidates for the eval gate.
4. Save. `remember` sends each typed fact to the existing stores:
   preferences and corrections to auto-memory, decisions to the OKF
   decision note, lessons to dream notes. Preferences, decisions,
   corrections, work and notes also go to the fact queue and to Gemini,
   once each.
5. Recall. One search covers every store. A node:sqlite FTS5 file in the
   data folder is only a cache of the files. Delete it and it rebuilds.
   Without node:sqlite or FTS5 the search falls back to a plain scan.

No daemon, no SessionStart injection, no telemetry and no cloud.

## Components

### Skills

| Skill | Use it |
| --- | --- |
| `save-and-recall-memory` | Save a durable fact to every store it belongs in. |
| `recall-past-work` | Search past work: `memory_search`, then `memory_timeline` and `memory_get`. |
| `save-and-resume-session` | Save a handoff note, or resume from the last snapshot. |
| `distill-session-lessons` | The dream pass: turn finished sessions into dated lesson notes. |
| `promote-proven-lessons` | Triage lesson candidates and gate them on `claude plugin eval`. |
| `write-knowledge-notes` | Write or update OKF v0.3 notes from four templates. |
| `audit-knowledge-notes` | Audit an OKF bundle and agent instruction files. |

### Agents

- `docs-keeper`: updates notes, `AGENTS.md`, modules and READMEs after a
  change. Markdown only, no shell.
- `learning-curator`: drafts an OKF note or a skill plus one eval case from
  a lesson. It never promotes.

### MCP server `memory`

Tools load as names only (no `alwaysLoad`).

| Tool | What it does |
| --- | --- |
| `memory_search` | Compact rows of id, store, date, title and snippet, over every store. |
| `memory_timeline` | What came before and after one result. |
| `memory_get` | Full text of chosen ids. |
| `memory_recall_remote` | Asks Gemini itself. Slow. Only when past context is needed. |

### Hooks (all `async: true`)

| Event | What it does |
| --- | --- |
| `UserPromptSubmit`, `PostToolUse`, `Stop` | Append one compact event to the spool. |
| `PreCompact` | Save a sanitized snapshot. Keeps 5 per session, prunes after 14 days. |
| `SessionEnd` | Append an end event and start a detached lesson worker. |

### Command line

Everything runs through `node src/cli.ts <command>`. Run it with no
command for the list.

## Limits

- Secret screening is pattern based. It catches common token shapes, not
  every secret.
- Async hooks cannot shape the compaction summary. Resume by hand with
  `save-and-resume-session`.

## Develop

```text
npm install
npm run typecheck
npm run lint
npm test
claude plugin validate .
```

Run the evals under WSL2 or Linux:

```bash
claude plugin eval . --scaffold --allow-tools Write Edit "Bash(node *)"
```

Eval runs remove Write, Edit and Bash unless `--allow-tools` grants them.
A Bash grant needs an OS sandbox, and native Windows has none.

The privacy test loads its denylist from outside the repo. Set
`AK_PRIVATE_PATTERNS` (one regex per line) or `AK_PRIVATE_PATTERNS_FILE`,
or create `~/.config/ak-plugins/private-patterns.txt`. Without one, the
test is skipped with a message.

## Credits

- [claude-mem](https://github.com/thedotmack/claude-mem) by thedotmack
  (Apache-2.0): privacy-tag stripping, a durable hook spool, and the
  search, timeline and get flow. Ideas only. No code was copied.
- [claude-md-management](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-md-management)
  in anthropics/claude-plugins-official: auditing agent instruction files.
- The `remember` plugin in
  [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official):
  session save and resume.
- [ctxlint](https://github.com/YawLabs/ctxlint) by YawLabs: checking context
  files for broken paths and size.
- [schliff](https://github.com/Zandereins/schliff) by Zandereins: scoring
  skill and `AGENTS.md` files.
- [affaan-m/ECC](https://github.com/affaan-m/ECC): session hooks and the
  save, absorb or drop lesson idea.
- [garrytan/gstack](https://github.com/garrytan/gstack): the eval-or-cut gate.
- [obra/superpowers](https://github.com/obra/superpowers): evidence before
  claims of done.

## License

[MIT](LICENSE)
