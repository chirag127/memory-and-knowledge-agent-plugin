// Lesson commands: list candidates, record triage, and gate promotion on an eval result.
// `claude plugin eval` exits on --threshold only and never on the baseline delta, so this reads
// aggregate-result.json and decides. Pass --data "${CLAUDE_PLUGIN_DATA}".
import fs from 'node:fs';
import path from 'node:path';
import { captureFromTranscript } from '../lessons.ts';
import { sanitize } from '../lib/privacy.ts';
import {
  type LessonStatus,
  lessonsDir,
  readCandidates,
  resolveDataDir,
  STATUSES,
  validSid,
  writeCandidates,
} from '../lib/store.ts';
import { clip, day, errText, fail, flag, isRec, type Out, ok, oneLine, parseArgs } from '../lib/util.ts';

export const DEFAULT_THRESHOLD = 0.8;
export const DEFAULT_MIN_DELTA = 0.1;

export const USAGE = `Usage: node cli.ts lesson <command> --data <dir> [options]
  list [--status pending]                         list lesson candidates
  set --id <id> --status <status> [--note <text>] record triage (pending, absorbed, dropped)
  gate --id <id> --result <aggregate-result.json> --log <okf/decisions.md> [--case <name>]
       [--threshold 0.8] [--min-delta 0.1] [--target <what was drafted>]
                                                  promote or drop a lesson on eval evidence
                                                  (--case: gate on that case of a batched run;
                                                  threshold in (0,1], min-delta above 0)
  scan --transcript <file.jsonl> [--session <id>] [--cwd <dir>]
                                                  find candidates in a transcript by hand
`;

export interface Verdict {
  pass: boolean;
  score: number | null;
  delta: number | null;
  reasons: string[];
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

const fmt = (n: number) => n.toFixed(2);
const signed = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;

/** Checks one case: its own score and delta, and that both arms ran cleanly. */
function judgeCase(c: Record<string, unknown>, threshold: number, minDelta: number, reasons: string[]) {
  const name = typeof c.name === 'string' ? c.name : '?';
  const ca = isRec(c.aggregates) ? c.aggregates : {};
  const score = num(ca.score);
  const delta = num(ca.delta);
  if (score === null) reasons.push(`case ${name} has no score`);
  else if (score < threshold)
    reasons.push(`case ${name}: score ${fmt(score)} is below the threshold ${fmt(threshold)}`);
  if (delta === null) reasons.push(`case ${name} has no delta`);
  else if (delta < minDelta)
    reasons.push(`case ${name}: delta ${signed(delta)} is below the required ${signed(minDelta)}`);
  const arms = isRec(c.arms) ? c.arms : {};
  for (const arm of ['with', 'without']) {
    const value = arms[arm];
    const runs = Array.isArray(value) ? value.filter(isRec) : [];
    if (runs.length === 0) reasons.push(`case ${name}: no ${arm}-arm runs`);
    if (runs.some(r => r.skippedPaidGraders === true))
      reasons.push(`case ${name}: judge graders skipped in the ${arm}-arm`);
    if (runs.some(r => r.error !== null && r.error !== undefined)) {
      reasons.push(`case ${name}: a ${arm}-arm run ended with an error`);
    }
    const aborted = runs.find(r => r.aborted !== null && r.aborted !== undefined && r.aborted !== false);
    if (aborted) {
      const why =
        isRec(aborted.aborted) && typeof aborted.aborted.reason === 'string' ? aborted.aborted.reason : 'unknown';
      reasons.push(`case ${name}: a ${arm}-arm run was aborted (${why})`);
    }
  }
  return { score, delta };
}

/**
 * Pass only when the gated case meets the threshold and beats the no-plugin baseline by minDelta.
 * With caseName, only that case of a batched run decides. Without it, the suite aggregates and every case must pass.
 */
export function judge(
  result: unknown,
  threshold = DEFAULT_THRESHOLD,
  minDelta = DEFAULT_MIN_DELTA,
  caseName?: string,
): Verdict {
  if (!isRec(result)) return { pass: false, score: null, delta: null, reasons: ['not an eval result object'] };
  const reasons: string[] = [];
  if (result.schemaVersion !== 1) reasons.push(`unknown schemaVersion ${String(result.schemaVersion)}`);
  if (result.partial === true) reasons.push(`partial run (${String(result.partialReason ?? 'unknown')})`);
  else if (result.partial !== false) reasons.push('no partial field: cannot tell whether the run finished');
  const cases = Array.isArray(result.cases) ? result.cases.filter(isRec) : [];
  if (caseName !== undefined) {
    const c = cases.find(x => x.name === caseName);
    if (!c) return { pass: false, score: null, delta: null, reasons: [...reasons, `no case named ${caseName}`] };
    const { score, delta } = judgeCase(c, threshold, minDelta, reasons);
    return { pass: reasons.length === 0, score, delta, reasons };
  }
  const agg = isRec(result.aggregates) ? result.aggregates : {};
  const score = num(agg.overallScore);
  const delta = num(agg.meanDelta);
  if (score === null) reasons.push('no overallScore');
  else if (score < threshold) reasons.push(`score ${fmt(score)} is below the threshold ${fmt(threshold)}`);
  if (delta === null) reasons.push('no baseline delta: run the default two-arm mode, not --ablation none');
  else if (delta < minDelta) reasons.push(`delta ${signed(delta)} is below the required ${signed(minDelta)}`);
  if (cases.length === 0) reasons.push('no cases');
  for (const c of cases) judgeCase(c, threshold, minDelta, reasons);
  return { pass: reasons.length === 0, score, delta, reasons };
}

const LOG_HEADER = `---
type: Reference
title: Lesson decisions
description: Eval gate verdicts for lessons proposed as skills or OKF notes.
tags: [memory, lessons, decisions]
---

# Lesson decisions
`;

/** Appends one verdict line to the OKF decision log, through the privacy module. */
export function appendDecisionLog(file: string, line: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prefix = '';
  if (!fs.existsSync(file)) prefix = `${LOG_HEADER}\n`;
  else if (!fs.readFileSync(file, 'utf8').endsWith('\n')) prefix = '\n';
  fs.appendFileSync(file, `${prefix}${sanitize(line)}\n`);
}

function numFlag(v: string | undefined, fallback: number): number | null {
  if (v === undefined) return fallback;
  const n = Number(v);
  return v.trim() !== '' && Number.isFinite(n) ? n : null;
}

function gate(data: string, args: ReturnType<typeof parseArgs>): Out {
  const id = flag(args, 'id');
  const resultPath = flag(args, 'result');
  const threshold = numFlag(flag(args, 'threshold'), DEFAULT_THRESHOLD);
  const minDelta = numFlag(flag(args, 'min-delta'), DEFAULT_MIN_DELTA);
  if (!id || !resultPath || threshold === null || minDelta === null) return fail(2, USAGE);
  if (threshold <= 0 || threshold > 1) return fail(2, `--threshold must be above 0 and at most 1, got ${threshold}\n`);
  if (minDelta <= 0) return fail(2, `--min-delta must be above 0 so the lesson beats the baseline, got ${minDelta}\n`);
  const log = flag(args, 'log');
  if (!log) return fail(2, 'gate needs --log <repo>/okf/decisions.md so every verdict is recorded\n');
  const caseName = flag(args, 'case');
  const all = readCandidates(data);
  const c = all.find(x => x.id === id);
  if (!c) return fail(2, `no lesson candidate with id ${id}\n`);
  let result: unknown;
  try {
    result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  } catch (e) {
    return fail(2, `cannot read ${resultPath}: ${errText(e)}\n`);
  }
  const v = judge(result, threshold, minDelta, caseName);
  const status: LessonStatus = v.pass ? 'promoted' : 'dropped';
  const target = flag(args, 'target') ?? 'a new skill or note';
  const date = day(new Date());
  const scoreText = v.score === null ? 'n/a' : fmt(v.score);
  const deltaText = v.delta === null ? 'n/a' : signed(v.delta);
  c.status = status;
  c.note = v.pass ? `promoted to ${target}` : v.reasons.join('; ');
  writeCandidates(data, all);
  fs.mkdirSync(lessonsDir(data), { recursive: true });
  fs.appendFileSync(
    path.join(lessonsDir(data), 'decisions.jsonl'),
    `${JSON.stringify({ id, date, status, target, case: caseName ?? null, score: v.score, delta: v.delta, threshold, minDelta, reasons: v.reasons })}\n`,
  );
  const scope = caseName ? `case ${caseName}` : 'all cases';
  const line = `- ${date}: ${v.pass ? 'Promoted' : 'Dropped'} lesson ${id} ("${clip(oneLine(c.text), 160)}") as ${target}. Gated on ${scope}. Score ${scoreText}, delta ${deltaText} (needs ${fmt(threshold)} and ${signed(minDelta)}).${v.pass ? '' : ` Why: ${v.reasons.join('; ')}.`}`;
  appendDecisionLog(log, line);
  const head = v.pass ? 'PASS: promote this lesson.' : 'FAIL: drop this lesson.';
  return { code: v.pass ? 0 : 1, stdout: `${head}\n${line}\n`, stderr: '' };
}

export async function run(argv: string[]): Promise<Out> {
  const args = parseArgs(argv);
  const cmd = args.positional[0];
  const data = resolveDataDir(flag(args, 'data'));
  if (!cmd || !data) return fail(2, USAGE);
  try {
    switch (cmd) {
      case 'list': {
        const status = flag(args, 'status');
        const rows = readCandidates(data).filter(c => !status || c.status === status);
        if (rows.length === 0) return ok('No lesson candidates.\n');
        return ok(`${rows.map(c => `${c.id}  ${c.status}  ${c.kind}  ${c.date}  ${c.text}`).join('\n')}\n`);
      }
      case 'set': {
        const id = flag(args, 'id');
        const status = STATUSES.find(s => s === flag(args, 'status'));
        if (!id || !status || status === 'promoted') {
          return fail(2, 'set needs --id and --status pending, absorbed or dropped\n');
        }
        const all = readCandidates(data);
        const c = all.find(x => x.id === id);
        if (!c) return fail(2, `no lesson candidate with id ${id}\n`);
        c.status = status;
        const note = flag(args, 'note');
        if (note) c.note = sanitize(note);
        writeCandidates(data, all);
        return ok(`Lesson ${id} is now ${status}.\n`);
      }
      case 'gate':
        return gate(data, args);
      case 'scan': {
        const transcript = flag(args, 'transcript');
        if (!transcript) return fail(2, USAGE);
        const sid = validSid(flag(args, 'session')) ?? 'manual';
        const r = captureFromTranscript(data, sid, transcript, flag(args, 'cwd') ?? '');
        return ok(`found ${r.found} lesson candidates, added ${r.added} new\n`);
      }
      default:
        return fail(2, USAGE);
    }
  } catch (e) {
    return fail(1, `lesson ${cmd} failed: ${errText(e)}\n`);
  }
}
