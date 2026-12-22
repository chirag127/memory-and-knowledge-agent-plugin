# Agent instructions (memory-and-knowledge-agent-plugin)

This repo is the `ak-memory-and-knowledge` Claude Code plugin.
Read [repository knowledge](./okf/index.md), [marketplace rules](../../AGENTS.md),
and [workspace rules](C:/ws/AGENTS.md).

## Layout

- `.claude-plugin/plugin.json`: the manifest and the three store options.
- `.mcp.json`: the `memory` MCP server (no `alwaysLoad`).
- `hooks/hooks.json` and `hooks/scripts/`: the async capture and snapshot hooks.
- `src/lib/privacy.ts`: the one privacy module. Every writer uses it.
- `src/lib/`: config, store paths, transcript reading, helpers.
- `src/stores/`: one adapter per store: `okf.ts`, `dream-notes.ts`,
  `auto-memory.ts`, `fact-queue.ts`, `gemini.ts`.
- `src/spool.ts`: the capture spool. `src/dream.ts`: dream pass input.
- `src/observations.ts`: routes typed facts to the stores.
- `src/search.ts` and `src/recall.ts`: one search, timeline and get.
- `src/mcp/server.ts`: the MCP server. `src/cli.ts`: the command line.
- `src/commands/`: session and lesson commands.
- `skills/<name>/`: seven skills. `agents/`: two agents.
- `evals/`: cases for `claude plugin eval`. `tests/`: `node:test` suites.

## Commands

Each command exits non-zero on failure.

| Job | Command |
| --- | --- |
| Install | `npm install` |
| Build | `npm run build` |
| Typecheck | `npm run typecheck` |
| Lint | `npm run lint` |
| Test | `npm test` |
| Self-audit | `npm run audit` |
| Validate | `claude plugin validate .` |

Healthy output:

```text
> npm run typecheck
> tsc --noEmit

> npm run lint
Checked 37 files in 130ms. No fixes applied.

> npm test
ℹ fail 0
ℹ skipped 1

> claude plugin validate .
✔ Validation passed
```

## Evals

```bash
claude plugin eval . --scaffold --allow-tools Write Edit "Bash(node *)"
```

- `--scaffold` builds the broken bundle for `audits-broken-bundle`.
- A Bash grant needs an OS sandbox. Run this under WSL2 or Linux.

## Rules

- One memory system. Add a store adapter, never a parallel store.
- Every writer runs text through `src/lib/privacy.ts`. Add a test per writer.
- The search cache is only a cache. The files are the truth.
- Code is TypeScript, run by Node type stripping. No runtime dependencies.
- Skill names start with a verb. Descriptions are one line under 200 characters.
- Agents use model aliases only: `inherit`, `default`, `opus`, `sonnet`, `haiku`.
- Every hook is `async: true`. No SessionStart injection, no daemon, no telemetry.
- Keep state in `CLAUDE_PLUGIN_DATA`, never in `CLAUDE_PLUGIN_ROOT`.
- Never weaken a test to get a pass.
- This repo is public. Never commit private paths, hosts, names or keys.
  Machine-specific values are options, empty by default.
- The privacy test reads its denylist from outside the repo
  (`AK_PRIVATE_PATTERNS`, `AK_PRIVATE_PATTERNS_FILE` or
  `~/.config/ak-plugins/private-patterns.txt`). Without one, it is skipped.
- Use short sentences in all docs.
