---
name: promote-proven-lessons
description: Promote a learned lesson to a skill or OKF note only when an eval proves it helps. Use to triage lesson candidates, or before turning a lesson into a permanent skill.
---

# Promote proven lessons

A lesson becomes a skill or an OKF note only on evidence. A draft must pass
`claude plugin eval` at the threshold and beat the no-plugin baseline.
Losers are dropped and logged. This keeps unproven rules out of every
session.

Below, `L` stands for:

```text
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" lesson
```

Every command needs `--data "${CLAUDE_PLUGIN_DATA}"`.

## 1. Collect candidates

At session end, the capture hook stores rules and corrections the user
stated. It reads them from the capture spool. List them:

```text
L list --data "${CLAUDE_PLUGIN_DATA}" --status pending
```

To scan a transcript by hand: `L scan --data ... --transcript <file.jsonl>`.

## 2. Triage each candidate

- Drop: a one-off, noise, or a guess. `L set --id <id> --status dropped --note "<why>"`
- Absorb: an existing skill, note or `AGENTS.md` rule already says it.
  `L set --id <id> --status absorbed --note "<where>"`
- Keep: a new, durable rule. Go to step 3.

Search first with the `recall-past-work` skill, so you absorb instead of
duplicating.

## 3. Draft and test

1. Start the `ak-memory-and-knowledge:learning-curator` agent. Give it the
   lesson text, the target plugin or repository, and the owned paths.
2. It drafts the skill or note and one eval case under `evals/<case>/`.
3. Run the eval in the default two-arm mode, with the plugin path first:

   ```text
   claude plugin eval <plugin-dir> --case <case> --threshold 0.8 --json <out>.json
   ```

## 4. Gate

```text
L gate --data "${CLAUDE_PLUGIN_DATA}" --id <id> --case <case> --result <out>.json --target "<skill or note path>" --log <repo>/okf/decisions.md
```

- `--case` names the eval case of this lesson. In a batched run, only that
  case decides. Without `--case`, every case must pass.
- `--log` is required. Every verdict goes into the OKF decision note.
- Exit 0 (PASS): keep the draft and commit it.
- Exit 1 (FAIL): remove the draft. The loser is logged with its reason.
- `claude plugin eval` exits on `--threshold` only. It never checks the
  baseline delta, so always run the gate.

Thresholds and why: `references/thresholds.md`.

## Rules

- Never promote without a gate PASS. Never edit graders to make a lesson pass.
- Do not ask the user about each candidate. The gate decides.
- Eval runs are real model calls. Batch candidates into one run when you can,
  then gate each lesson with its own `--case`.
