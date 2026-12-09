// The durable-fact queue. Each fact is kept once in <data>/memory/queue.jsonl and forwarded once to the
// Gemini store when it is on. <data>/memory/forwarded.jsonl records what Gemini has, so a fact that is
// saved twice is queued once, and a failed forward is retried on the next save.
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfig } from '../lib/config.ts';
import { screenFact } from '../lib/privacy.ts';
import { validSid } from '../lib/store.ts';
import { day, errText, fail, flag, isRec, normText, type Out, parseArgs, str } from '../lib/util.ts';
import { GEMINI_CATEGORIES, GEMINI_OFF, type GeminiStore, geminiStore } from './gemini.ts';

export { rejectReason } from '../lib/privacy.ts';

export const CATEGORIES = GEMINI_CATEGORIES;
export type Category = (typeof CATEGORIES)[number];

export const USAGE = `Usage: node cli.ts <command> --data <dir> [--gemini <cli>] [options]
  queue --category <${CATEGORIES.join('|')}> --text "<fact>" [--replaces "<old fact>"] [--session <id>]
  list [--category <category>]
`;

export interface Fact {
  date: string;
  category: Category;
  text: string;
  replaces?: string;
  session_id?: string;
}

export function queueFile(data: string): string {
  return path.join(data, 'memory', 'queue.jsonl');
}

function forwardFile(data: string): string {
  return path.join(data, 'memory', 'forwarded.jsonl');
}

function readLines(file: string): unknown[] {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: unknown[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // Skip a damaged line.
    }
  }
  return out;
}

export function readQueue(data: string): Fact[] {
  const out: Fact[] = [];
  for (const v of readLines(queueFile(data))) {
    if (!isRec(v)) continue;
    const category = CATEGORIES.find(c => c === v.category);
    const text = str(v.text);
    if (category && text) out.push({ date: str(v.date) ?? '', category, text, replaces: str(v.replaces) });
  }
  return out;
}

/** Normalized fact text to the id Gemini gave it. */
export function readForwarded(data: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of readLines(forwardFile(data))) {
    if (isRec(v) && typeof v.key === 'string') out.set(v.key, str(v.id) ?? '');
  }
  return out;
}

export class RejectError extends Error {}

export type GeminiOutcome =
  | { state: 'off' }
  | { state: 'queued'; id: string; pending: number }
  | { state: 'already'; id: string }
  | { state: 'error'; message: string };

export interface QueueOutcome {
  local: 'added' | 'exists';
  category: Category;
  text: string;
  gemini: GeminiOutcome;
}

export interface QueueInput {
  category: Category;
  text: string;
  replaces?: string;
  session?: string;
}

/** Screens, stores and forwards one fact. Throws RejectError when the privacy module refuses it. */
export function queueFact(data: string, input: QueueInput, gemini: GeminiStore | null, now = new Date()): QueueOutcome {
  const s = screenFact(input.text);
  if (!s.ok) throw new RejectError(s.reason);
  let replaces: string | undefined;
  if (input.replaces) {
    const old = screenFact(input.replaces);
    if (!old.ok) throw new RejectError(`the replaced fact is unsafe: ${old.reason}`);
    replaces = old.text;
  }
  const key = normText(s.text);
  let local: QueueOutcome['local'] = 'exists';
  if (!readQueue(data).some(f => normText(f.text) === key)) {
    const fact: Fact = { date: day(now), category: input.category, text: s.text };
    if (replaces) fact.replaces = replaces;
    const sid = validSid(input.session);
    if (sid) fact.session_id = sid;
    fs.mkdirSync(path.dirname(queueFile(data)), { recursive: true });
    fs.appendFileSync(queueFile(data), `${JSON.stringify(fact)}\n`);
    local = 'added';
  }
  let outcome: GeminiOutcome = { state: 'off' };
  if (gemini) {
    const known = readForwarded(data).get(key);
    if (known !== undefined) {
      outcome = { state: 'already', id: known };
    } else {
      try {
        const r = gemini.queue({ category: input.category, text: s.text, replaces, session: input.session });
        fs.mkdirSync(path.dirname(forwardFile(data)), { recursive: true });
        fs.appendFileSync(forwardFile(data), `${JSON.stringify({ key, id: r.id, date: day(now) })}\n`);
        // A CLI duplicate means Gemini already holds the fact: record it and count it as already queued.
        outcome = r.queued ? { state: 'queued', id: r.id, pending: r.pending } : { state: 'already', id: r.id };
      } catch (e) {
        outcome = { state: 'error', message: errText(e) };
      }
    }
  }
  return { local, category: input.category, text: s.text, gemini: outcome };
}

export function describeQueue(o: QueueOutcome): { lines: string[]; errors: string[] } {
  const lines = [o.local === 'added' ? `Queued ${o.category}: ${o.text}` : 'Already queued; nothing added.'];
  const errors: string[] = [];
  if (o.gemini.state === 'off') lines.push(GEMINI_OFF);
  else if (o.gemini.state === 'queued') lines.push(`Gemini: queued as ${o.gemini.id} (${o.gemini.pending} pending).`);
  else if (o.gemini.state === 'already') lines.push(`Gemini: already queued as ${o.gemini.id}.`);
  else errors.push(`Gemini queue failed: ${o.gemini.message}`);
  return { lines, errors };
}

export function run(argv: string[], now = new Date(), env: NodeJS.ProcessEnv = process.env): Out {
  const args = parseArgs(argv);
  const cmd = args.positional[0];
  const cfg = resolveConfig(args, env);
  const data = cfg.data;
  if (!cmd || !data) return fail(2, USAGE);
  try {
    if (cmd === 'list') {
      const only = flag(args, 'category');
      const rows = readQueue(data).filter(f => !only || f.category === only);
      const lines = rows.map(
        f => `${f.date}  ${f.category}  ${f.text}${f.replaces ? ` (replaces: ${f.replaces})` : ''}`,
      );
      return { code: 0, stdout: rows.length ? `${lines.join('\n')}\n` : 'The fact queue is empty.\n', stderr: '' };
    }
    if (cmd !== 'queue') return fail(2, USAGE);
    const category = CATEGORIES.find(c => c === flag(args, 'category'));
    if (!category) return fail(2, `--category must be one of ${CATEGORIES.join(', ')}\n`);
    const o = queueFact(
      data,
      { category, text: flag(args, 'text') ?? '', replaces: flag(args, 'replaces'), session: flag(args, 'session') },
      geminiStore(cfg.gemini),
      now,
    );
    const { lines, errors } = describeQueue(o);
    return {
      code: errors.length ? 1 : 0,
      stdout: `${lines.join('\n')}\n`,
      stderr: errors.length ? `${errors.join('\n')}\n` : '',
    };
  } catch (e) {
    if (e instanceof RejectError) return { code: 1, stdout: '', stderr: `Not queued: ${e.message}.\n` };
    return fail(1, `${cmd} failed: ${errText(e)}\n`);
  }
}
