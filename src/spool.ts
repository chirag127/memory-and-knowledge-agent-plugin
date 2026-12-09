// The one capture path. Async hooks append compact, privacy-stripped events to
// <data>/spool/<session_id>.jsonl. The spool is not a memory store of its own: it is the input of the dream
// pass and of lesson capture, and the search can read it. No tool output is kept, only short summaries.
// Idea adapted from claude-mem (durable hook spool, Apache-2.0). No code was copied.
import fs from 'node:fs';
import path from 'node:path';
import { sanitize } from './lib/privacy.ts';
import { DAY_MS, MAX_AGE_DAYS, SID_RE, validSid } from './lib/store.ts';
import { EDIT_TOOLS, SHELL_TOOLS } from './lib/transcript.ts';
import { clip, isRec, oneLine, shortHash, str, writeAtomic } from './lib/util.ts';

export const SPOOL_KINDS = ['prompt', 'tool', 'reply', 'end'] as const;
export type SpoolKind = (typeof SPOOL_KINDS)[number];

export interface SpoolEvent {
  id: string;
  ts: string;
  session_id: string;
  kind: SpoolKind;
  text: string;
  tool?: string;
}

export const LIMITS = { prompt: 1200, tool: 300, reply: 1500 };

function compact(text: string, max: number): string {
  return clip(oneLine(sanitize(text)), max);
}

/** One compact event for a hook input, or null when there is nothing worth keeping. */
export function eventFromHook(input: unknown, now = new Date()): SpoolEvent | null {
  if (!isRec(input)) return null;
  const sid = validSid(input.session_id);
  if (!sid) return null;
  const event = str(input.hook_event_name);
  let kind: SpoolKind;
  let text: string;
  let tool: string | undefined;
  if (event === 'UserPromptSubmit') {
    kind = 'prompt';
    text = compact(str(input.prompt) ?? '', LIMITS.prompt);
  } else if (event === 'PostToolUse') {
    kind = 'tool';
    tool = str(input.tool_name);
    const ti = isRec(input.tool_input) ? input.tool_input : {};
    if (tool && EDIT_TOOLS.has(tool)) text = compact(str(ti.file_path) ?? str(ti.notebook_path) ?? '', LIMITS.tool);
    else if (tool && SHELL_TOOLS.has(tool)) text = compact(str(ti.command) ?? '', LIMITS.tool);
    else return null;
  } else if (event === 'Stop') {
    kind = 'reply';
    text = compact(str(input.last_assistant_message) ?? '', LIMITS.reply);
  } else if (event === 'SessionEnd') {
    kind = 'end';
    text = `session ended (${compact(str(input.reason) ?? 'unknown', 40)})`;
  } else {
    return null;
  }
  // A prompt that was entirely private leaves no record.
  if (!text) return null;
  const ts = now.toISOString();
  const id = shortHash(`${sid}\n${ts}\n${kind}\n${text}\n${process.pid}`);
  return tool ? { id, ts, session_id: sid, kind, text, tool } : { id, ts, session_id: sid, kind, text };
}

export function spoolDir(data: string): string {
  return path.join(data, 'spool');
}

export function spoolFile(data: string, sid: string): string {
  return path.join(spoolDir(data), `${sid}.jsonl`);
}

export function appendEvent(data: string, ev: SpoolEvent): void {
  fs.mkdirSync(spoolDir(data), { recursive: true });
  fs.appendFileSync(spoolFile(data, ev.session_id), `${JSON.stringify(ev)}\n`);
}

function toEvent(v: unknown): SpoolEvent | null {
  if (!isRec(v)) return null;
  const id = str(v.id);
  const ts = str(v.ts);
  const sid = validSid(v.session_id);
  const kind = SPOOL_KINDS.find(k => k === v.kind);
  const text = str(v.text);
  if (!id || !ts || !sid || !kind || !text) return null;
  const tool = str(v.tool);
  return tool ? { id, ts, session_id: sid, kind, text, tool } : { id, ts, session_id: sid, kind, text };
}

/** The session's events in time order. Damaged lines are skipped. */
export function readEvents(data: string, sid: string): SpoolEvent[] {
  let raw = '';
  try {
    raw = fs.readFileSync(spoolFile(data, sid), 'utf8');
  } catch {
    return [];
  }
  const out: SpoolEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const ev = toEvent(JSON.parse(line));
      if (ev) out.push(ev);
    } catch {
      // A line cut by a crash is skipped.
    }
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts));
}

export function spoolSessionIds(data: string): string[] {
  try {
    return fs
      .readdirSync(spoolDir(data))
      .filter(f => f.endsWith('.jsonl') && SID_RE.test(f.slice(0, -6)))
      .map(f => f.slice(0, -6))
      .sort();
  } catch {
    return [];
  }
}

export interface SpoolSession {
  sessionId: string;
  count: number;
  first: string;
  last: string;
}

export function listSpoolSessions(data: string): SpoolSession[] {
  const out: SpoolSession[] = [];
  for (const sid of spoolSessionIds(data)) {
    const events = readEvents(data, sid);
    if (events.length === 0) continue;
    out.push({
      sessionId: sid,
      count: events.length,
      first: events[0]?.ts ?? '',
      last: events.at(-1)?.ts ?? '',
    });
  }
  return out.sort((a, b) => a.last.localeCompare(b.last));
}

function distilledFile(data: string): string {
  return path.join(spoolDir(data), 'distilled.json');
}

/** Session id to the last event time the dream pass has already read. */
export function readDistilled(data: string): Record<string, string> {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(distilledFile(data), 'utf8'));
    if (!isRec(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val;
    return out;
  } catch {
    return {};
  }
}

/** Sessions with events the dream pass has not read yet, oldest first. */
export function pendingSessions(data: string): SpoolSession[] {
  const done = readDistilled(data);
  return listSpoolSessions(data).filter(s => s.last > (done[s.sessionId] ?? ''));
}

export function markDistilled(data: string, sid: string): string | null {
  const last = readEvents(data, sid).at(-1)?.ts ?? null;
  if (!last) return null;
  const done = readDistilled(data);
  done[sid] = last;
  writeAtomic(distilledFile(data), `${JSON.stringify(done, null, 2)}\n`);
  return last;
}

/** Removes spool files not touched for `maxAgeDays`. Returns how many were removed. */
export function pruneSpool(data: string, maxAgeDays = MAX_AGE_DAYS, now = new Date()): number {
  const cutoff = now.getTime() - maxAgeDays * DAY_MS;
  let removed = 0;
  for (const sid of spoolSessionIds(data)) {
    const file = spoolFile(data, sid);
    try {
      if (fs.statSync(file).mtimeMs < cutoff) {
        fs.rmSync(file, { force: true });
        removed++;
      }
    } catch {
      // A file removed by a parallel prune is fine.
    }
  }
  return removed;
}
