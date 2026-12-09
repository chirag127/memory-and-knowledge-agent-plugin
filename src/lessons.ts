// Lesson candidates: rules and corrections the user stated. They are read from the spool when it has the
// session's prompts, else from the transcript. Nothing is promoted here; the eval gate decides.
import { createHash } from 'node:crypto';
import { sanitize } from './lib/privacy.ts';
import { appendCandidates, type Candidate, type LessonKind } from './lib/store.ts';
import { parseEntries, readTailLines, userPrompts } from './lib/transcript.ts';
import { clip, day, oneLine } from './lib/util.ts';
import { readEvents } from './spool.ts';

const CORRECTION =
  /^(?:no\b|nope\b|wrong\b|not (?:that|what i)|that(?:'s| is) (?:wrong|not)|actually\b|you (?:forgot|missed|broke|didn't|did not|should have)|i (?:said|told you|asked)\b|instead\b)/i;
const RULE =
  /\b(?:from now on|going forward|in future|always|never|remember (?:that|to)|make sure (?:to|you)|i (?:prefer|want you to|like it when)|please don't|do not|don't ever|stop (?:doing|using)|every time)\b/i;

export const MIN_LEN = 8;
export const MAX_LEN = 600;
export const MAX_PER_SESSION = 10;
const TRANSCRIPT_BYTES = 16 * 1024 * 1024;

/** A prompt is a lesson candidate when it states a rule or corrects Claude. Long pasted text is skipped. */
export function classify(prompt: string): LessonKind | null {
  const t = oneLine(prompt);
  if (t.length < MIN_LEN || t.length > MAX_LEN || t.startsWith('/')) return null;
  if (CORRECTION.test(t)) return 'correction';
  if (RULE.test(t)) return 'rule';
  return null;
}

export function lessonId(kind: LessonKind, text: string): string {
  return createHash('sha256').update(`${kind}\n${text.toLowerCase()}`).digest('hex').slice(0, 16);
}

export interface LessonContext {
  sessionId: string;
  cwd: string;
  date: string;
}

export function extractLessons(prompts: string[], ctx: LessonContext, max = MAX_PER_SESSION): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const p of prompts) {
    const clean = oneLine(sanitize(p));
    const kind = classify(clean);
    if (!kind) continue;
    const text = clip(clean, 400);
    const id = lessonId(kind, text);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, session_id: ctx.sessionId, date: ctx.date, cwd: ctx.cwd, kind, text, status: 'pending' });
    if (out.length >= max) break;
  }
  return out;
}

export interface SessionPrompts {
  source: 'spool' | 'transcript' | 'none';
  prompts: string[];
}

/** The session's prompts: compact spool events when present, else the transcript. */
export function sessionPrompts(data: string, sid: string, transcript?: string): SessionPrompts {
  const spooled = readEvents(data, sid)
    .filter(e => e.kind === 'prompt')
    .map(e => e.text);
  if (spooled.length > 0) return { source: 'spool', prompts: spooled };
  if (!transcript) return { source: 'none', prompts: [] };
  return { source: 'transcript', prompts: userPrompts(parseEntries(readTailLines(transcript, TRANSCRIPT_BYTES))) };
}

export interface CaptureResult {
  found: number;
  added: number;
  source: SessionPrompts['source'];
}

export function captureLessons(
  data: string,
  sessionId: string,
  transcript: string | undefined,
  cwd: string,
  now = new Date(),
): CaptureResult {
  const { source, prompts } = sessionPrompts(data, sessionId, transcript);
  const list = extractLessons(prompts, { sessionId, cwd, date: day(now) });
  return { found: list.length, added: appendCandidates(data, list), source };
}

/** Scans one transcript by hand, ignoring the spool. */
export function captureFromTranscript(
  data: string,
  sessionId: string,
  transcript: string,
  cwd: string,
  now = new Date(),
): { found: number; added: number } {
  const prompts = userPrompts(parseEntries(readTailLines(transcript, TRANSCRIPT_BYTES)));
  const list = extractLessons(prompts, { sessionId, cwd, date: day(now) });
  return { found: list.length, added: appendCandidates(data, list) };
}
