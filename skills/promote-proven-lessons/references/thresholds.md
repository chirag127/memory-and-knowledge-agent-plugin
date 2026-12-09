# Learn-eval thresholds

`promote.ts gate` reads `aggregate-result.json` (schemaVersion 1) from
`claude plugin eval` and passes a lesson only when every check holds.

| Check | Default | Flag | Why |
| --- | --- | --- | --- |
| With-arm score (`cases[].aggregates.score`) | at least 0.8 | `--threshold`, in (0, 1] | The draft must work most of the time. |
| Baseline delta (`cases[].aggregates.delta`) | at least +0.10 | `--min-delta`, above 0 | The draft must add something Claude does not do alone. |
| Gated case | `--case <name>` | `--case` | In a batched run, only the lesson's own case decides. Without `--case`, the suite aggregates (`overallScore`, `meanDelta`) and every case must pass. |
| Both arms ran | at least one run per arm | none | A single-arm run proves nothing about the plugin. |
| Not partial | `partial` is `false` | none | A cost ceiling or interruption leaves scores incomparable. A missing field fails too. |
| No run errors or aborts | required | none | An API error scores 0 without grading. An aborted run (`aborted` set, `error: null`) also scores 0 and inflates the delta. |
| No skipped judge graders | required | none | Skipped paid graders make the score incomparable. |
| Decision log | `--log` required | `--log` | Every winner and loser is recorded in `okf/decisions.md`. |

## Notes

- Runs: keep the default of 3 per arm. One run is noise.
- `tool_used: Skill` graders are unscored in two-arm runs. Pair each with an
  outcome grader (`regex`, `llm` or `file_exists`).
- A negative delta with a passing skill grader often means a strict judge.
  Re-run with `--judge-model sonnet` and tighten the rubric before you drop.
- Change a threshold only with a written reason in the decision log.

Source: [Test plugins with evals](https://code.claude.com/docs/en/plugin-evals),
checked 2026-12-09.
