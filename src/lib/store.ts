// On-disk state in the plugin data folder (CLAUDE_PLUGIN_DATA), never under the plugin root, which changes
// on every update.
//
// <data>/sessions/<session_id>/<ISO stamp>.md   snapshots, newest last, at most KEEP_SNAPSHOTS
// <data>/sessions/<session_id>/meta.json        { session_id, cwd, updated }
// <data>/sessions/<session_id>/handoff.md       optional note Claude saves with the save-and-resume-session skill
// <data>/lessons/candidates.jsonl               lesson candidates from the SessionEnd capture
// <data>/lessons/decisions.jsonl                eval gate verdicts
// The spool, the fact queue and the search cache have their own modules.
import fs from 'node:fs';
import path from 'node:path';
import { clean } from './config.ts';
import { isRec, str, writeAtomic } from './util.ts';

export const SID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const KEEP_SNAPSHOTS = 5;
export const MAX_AGE_DAYS = 14;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The data folder: an explicit value, else AK_MK_DATA, else CLAUDE_PLUGIN_DATA. */
export function resolveDataDir(explicit?: string): string | null {
  const v = clean(explicit) ?? clean(process.env.AK_MK_DATA) ?? clean(process.env.CLAUDE_PLUGIN_DATA);
  return v ? path.resolve(v) : null;
}

export function validSid(v: unknown): string | null {
  return typeof v === 'string' && SID_RE.test(v) ? v : null;
}

/** A file-name-safe ISO timestamp that sorts in time order. */
export function stamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, '-');
}

export interface Meta {
  session_id: string;
  cwd: string;
  updated: string;
}

export function sessionsRoot(data: string): string {
  return path.join(data, 'sessions');
}

export function sessionDir(data: string, sid: string): string {
  return path.join(sessionsRoot(data), sid);
}

export function readMeta(dir: string): Meta | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (!isRec(raw)) return null;
    const sid = str(raw.session_id);
    if (!sid) return null;
    return { session_id: sid, cwd: str(raw.cwd) ?? '', updated: str(raw.updated) ?? '' };
  } catch {
    return null;
  }
}

export function writeMeta(dir: string, meta: Meta): void {
  writeAtomic(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
}

export const SNAPSHOT_RE = /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.md$/;

export function listSnapshots(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter(f => SNAPSHOT_RE.test(f))
      .sort();
  } catch {
    return [];
  }
}

/** Writes one snapshot, records the session folder in meta.json and keeps the newest `keep` snapshots. */
export function writeSnapshot(
  data: string,
  sid: string,
  cwd: string,
  markdown: string,
  now = new Date(),
  keep = KEEP_SNAPSHOTS,
): string {
  const dir = sessionDir(data, sid);
  fs.mkdirSync(dir, { recursive: true });
  let t = now.getTime();
  let name = `${stamp(new Date(t))}.md`;
  while (fs.existsSync(path.join(dir, name))) {
    t += 1;
    name = `${stamp(new Date(t))}.md`;
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, markdown);
  const prev = readMeta(dir);
  writeMeta(dir, { session_id: sid, cwd: cwd || prev?.cwd || '', updated: now.toISOString() });
  const all = listSnapshots(dir);
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(dir, old), { force: true });
  return file;
}

export interface SnapshotRef {
  path: string;
  name: string;
  dir: string;
  sessionId: string;
  meta: Meta | null;
}

export function latestSnapshot(data: string, sid: string): SnapshotRef | null {
  const dir = sessionDir(data, sid);
  const name = listSnapshots(dir).at(-1);
  if (!name) return null;
  return { path: path.join(dir, name), name, dir, sessionId: sid, meta: readMeta(dir) };
}

export function sessionIds(data: string): string[] {
  try {
    return fs
      .readdirSync(sessionsRoot(data), { withFileTypes: true })
      .filter(d => d.isDirectory() && SID_RE.test(d.name))
      .map(d => d.name);
  } catch {
    return [];
  }
}

export function samePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => {
    const r = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

export function handoffFile(data: string, sid: string): string {
  return path.join(sessionDir(data, sid), 'handoff.md');
}

export function hasHandoff(data: string, sid: string): boolean {
  return fs.existsSync(handoffFile(data, sid));
}

/** The session that ran in `cwd` with the newest saved state (snapshot or handoff note). */
export function latestSessionForCwd(data: string, cwd: string): string | null {
  let best: { sid: string; updated: string } | null = null;
  for (const sid of sessionIds(data)) {
    const dir = sessionDir(data, sid);
    const meta = readMeta(dir);
    if (!meta || !samePath(meta.cwd, cwd)) continue;
    if (listSnapshots(dir).length === 0 && !hasHandoff(data, sid)) continue;
    if (!best || meta.updated > best.updated) best = { sid, updated: meta.updated };
  }
  return best?.sid ?? null;
}

export interface SessionSummary {
  sessionId: string;
  cwd: string;
  count: number;
  latest: string | null;
  hasHandoff: boolean;
}

export function listSessions(data: string): SessionSummary[] {
  return sessionIds(data)
    .map(sid => {
      const dir = sessionDir(data, sid);
      const snaps = listSnapshots(dir);
      return {
        sessionId: sid,
        cwd: readMeta(dir)?.cwd ?? '',
        count: snaps.length,
        latest: snaps.at(-1) ?? null,
        hasHandoff: hasHandoff(data, sid),
      };
    })
    .sort((a, b) => (b.latest ?? '').localeCompare(a.latest ?? ''));
}

/** Removes session folders not touched for `maxAgeDays`. Returns how many were removed. */
export function pruneSessions(data: string, maxAgeDays = MAX_AGE_DAYS, now = new Date()): number {
  const cutoff = now.getTime() - maxAgeDays * DAY_MS;
  let removed = 0;
  for (const sid of sessionIds(data)) {
    const dir = sessionDir(data, sid);
    try {
      if (fs.statSync(dir).mtimeMs < cutoff) {
        fs.rmSync(dir, { recursive: true, force: true });
        removed++;
      }
    } catch {
      // A folder removed by a parallel prune is fine.
    }
  }
  return removed;
}

export type LessonKind = 'rule' | 'correction';
export type LessonStatus = 'pending' | 'promoted' | 'absorbed' | 'dropped';
export const STATUSES: readonly LessonStatus[] = ['pending', 'promoted', 'absorbed', 'dropped'];

export interface Candidate {
  id: string;
  session_id: string;
  date: string;
  cwd: string;
  kind: LessonKind;
  text: string;
  status: LessonStatus;
  note?: string;
}

export function lessonsDir(data: string): string {
  return path.join(data, 'lessons');
}

export function candidatesFile(data: string): string {
  return path.join(lessonsDir(data), 'candidates.jsonl');
}

function toCandidate(v: unknown): Candidate | null {
  if (!isRec(v)) return null;
  const id = str(v.id);
  const text = str(v.text);
  const kind = v.kind === 'rule' || v.kind === 'correction' ? v.kind : null;
  const status = STATUSES.find(s => s === v.status);
  if (!id || !text || !kind || !status) return null;
  const c: Candidate = {
    id,
    session_id: str(v.session_id) ?? '',
    date: str(v.date) ?? '',
    cwd: str(v.cwd) ?? '',
    kind,
    text,
    status,
  };
  const note = str(v.note);
  if (note) c.note = note;
  return c;
}

export function readCandidates(data: string): Candidate[] {
  let raw = '';
  try {
    raw = fs.readFileSync(candidatesFile(data), 'utf8');
  } catch {
    return [];
  }
  const out: Candidate[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const c = toCandidate(JSON.parse(line));
      if (c) out.push(c);
    } catch {
      // Skip a damaged line rather than lose the rest of the file.
    }
  }
  return out;
}

/** Appends candidates whose id is new. Returns how many were added. */
export function appendCandidates(data: string, list: Candidate[]): number {
  const seen = new Set(readCandidates(data).map(c => c.id));
  const fresh: Candidate[] = [];
  for (const c of list) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    fresh.push(c);
  }
  if (fresh.length === 0) return 0;
  fs.mkdirSync(lessonsDir(data), { recursive: true });
  fs.appendFileSync(candidatesFile(data), fresh.map(c => `${JSON.stringify(c)}\n`).join(''));
  return fresh.length;
}

export function writeCandidates(data: string, list: Candidate[]): void {
  writeAtomic(candidatesFile(data), list.map(c => `${JSON.stringify(c)}\n`).join(''));
}
