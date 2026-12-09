// Gemini memory store adapter. Gemini is a first-class store of this one memory system.
// It runs the memory CLI named by the gemini_memory_cli option with node. Empty means the store is off.
//
// CLI contract:
//   queue --category <preference|decision|correction|work|note> --text "..." [--replaces "..."] [--session ID]
//         prints {"queued":true,"pending":N,"id":"..."}
//         or {"queued":false,"duplicate":true,"id":"...","status":"..."} when Gemini already holds the fact
//   search --query q [--limit n]   prints {"results":[{id,category,text,date,source,status}]}
//   get --ids a,b                  prints the same shape
//   timeline --id x                prints the same shape
//   recall [--session ID]          prints {"hookSpecificOutput":{"additionalContext":"..."}} or {}
// search, get and timeline read the CLI's local store (no browser). recall asks Gemini itself (browser).
// Every queued fact passes the privacy module first. CLI errors are thrown, never swallowed.
import { spawnSync } from 'node:child_process';
import { screenFact } from '../lib/privacy.ts';
import { validSid } from '../lib/store.ts';
import { clip, errText, isRec, str } from '../lib/util.ts';

export const GEMINI_CATEGORIES = ['preference', 'decision', 'correction', 'work', 'note'] as const;
export type GeminiCategory = (typeof GEMINI_CATEGORIES)[number];
export const GEMINI_OFF = 'Gemini store is off (gemini_memory_cli is empty).';

export class GeminiError extends Error {}

export interface GeminiItem {
  id: string;
  category: string;
  text: string;
  date: string;
  source: string;
  status: string;
}

/** A new fact ({queued:true}), or one Gemini already holds ({queued:false,duplicate:true}). */
export type QueueReceipt =
  | { queued: true; pending: number; id: string }
  | { queued: false; duplicate: true; id: string; status: string };

export interface GeminiFact {
  category: GeminiCategory;
  text: string;
  replaces?: string;
  session?: string;
}

export interface GeminiStore {
  readonly cli: string;
  queue(fact: GeminiFact): QueueReceipt;
  search(query: string, limit?: number): GeminiItem[];
  get(ids: string[]): GeminiItem[];
  timeline(id: string): GeminiItem[];
  recall(session?: string): string;
}

export interface GeminiOptions {
  timeoutMs?: number;
  recallTimeoutMs?: number;
  node?: string;
}

function parseJson(out: string): unknown {
  try {
    return JSON.parse(out);
  } catch {
    const last = out
      .split(/\r?\n/)
      .filter(l => l.trim() !== '')
      .at(-1);
    if (last === undefined || last === out) throw new Error('not JSON');
    return JSON.parse(last);
  }
}

function items(v: unknown, label: string): GeminiItem[] {
  if (!isRec(v) || !Array.isArray(v.results)) {
    throw new GeminiError(`${label} printed no results array: ${clip(JSON.stringify(v) ?? '', 200)}`);
  }
  return v.results.filter(isRec).map(r => ({
    id: String(r.id ?? ''),
    category: str(r.category) ?? '',
    text: str(r.text) ?? '',
    date: str(r.date) ?? '',
    source: str(r.source) ?? 'gemini',
    status: str(r.status) ?? '',
  }));
}

/** The Gemini store, or null when no CLI is configured. */
export function geminiStore(cli: string | null | undefined, opts: GeminiOptions = {}): GeminiStore | null {
  const script = cli?.trim();
  if (!script || script.includes('${')) return null;
  const node = opts.node ?? process.execPath;
  const timeout = opts.timeoutMs ?? 30_000;
  const recallTimeout = opts.recallTimeoutMs ?? 120_000;

  const call = (args: string[], ms: number): unknown => {
    const label = `gemini_memory_cli ${args[0]}`;
    const r = spawnSync(node, [script, ...args], {
      encoding: 'utf8',
      timeout: ms,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.error) throw new GeminiError(`${label} could not run: ${errText(r.error)}`);
    const out = (r.stdout ?? '').trim();
    const err = clip((r.stderr ?? '').trim(), 500);
    let parsed: unknown;
    let parsedOk = false;
    if (out) {
      try {
        parsed = parseJson(out);
        parsedOk = true;
      } catch {
        parsedOk = false;
      }
    }
    if (parsedOk && isRec(parsed) && typeof parsed.error === 'string') {
      throw new GeminiError(`${label} failed: ${parsed.error}`);
    }
    if (r.status !== 0) {
      throw new GeminiError(
        `${label} exited with code ${r.status ?? r.signal}: ${err || clip(out, 500) || 'no output'}`,
      );
    }
    if (!parsedOk) throw new GeminiError(`${label} printed no JSON: ${clip(out, 200) || 'empty output'}`);
    return parsed;
  };

  return {
    cli: script,
    queue(fact) {
      const s = screenFact(fact.text);
      if (!s.ok) throw new Error(`Not sent to Gemini: ${s.reason}.`);
      const args = ['queue', '--category', fact.category, '--text', s.text];
      if (fact.replaces) {
        const old = screenFact(fact.replaces);
        if (!old.ok) throw new Error(`Not sent to Gemini: the replaced fact is unsafe: ${old.reason}.`);
        args.push('--replaces', old.text);
      }
      const sid = validSid(fact.session);
      if (sid) args.push('--session', sid);
      const v = call(args, timeout);
      if (isRec(v) && v.queued === false && v.duplicate === true) {
        return { queued: false, duplicate: true, id: String(v.id ?? ''), status: str(v.status) ?? '' };
      }
      if (!isRec(v) || v.queued !== true) {
        throw new GeminiError(
          `gemini_memory_cli queue did not confirm the fact: ${clip(JSON.stringify(v) ?? '', 200)}`,
        );
      }
      return { queued: true, pending: typeof v.pending === 'number' ? v.pending : 0, id: String(v.id ?? '') };
    },
    search(query, limit = 10) {
      return items(call(['search', '--query', query, '--limit', String(limit)], timeout), 'gemini_memory_cli search');
    },
    get(ids) {
      if (ids.length === 0) return [];
      return items(call(['get', '--ids', ids.join(',')], timeout), 'gemini_memory_cli get');
    },
    timeline(id) {
      return items(call(['timeline', '--id', id], timeout), 'gemini_memory_cli timeline');
    },
    recall(session) {
      const sid = validSid(session);
      const v = call(sid ? ['recall', '--session', sid] : ['recall'], recallTimeout);
      if (isRec(v) && isRec(v.hookSpecificOutput)) return str(v.hookSpecificOutput.additionalContext) ?? '';
      return '';
    },
  };
}
