// The one privacy module. Every writer runs text through it before the text reaches disk or leaves the
// process: spool capture, dream notes and dream input, session snapshots and handoff notes, OKF notes,
// auto-memory files, lesson candidates, the fact queue and the Gemini store.
//
// Two steps:
// 1. Strip balanced <private>, <system-reminder>, <system-instruction>, <persisted-output> and harness
//    command blocks, nested ones too. An unclosed tag in prose is left alone. Text with no '<' is skipped.
// 2. Screen for secrets: redact them in captured text, and refuse facts that hold one.
// Idea adapted from claude-mem (tag stripping and redaction, Apache-2.0). No code was copied.
import fs from 'node:fs';
import { oneLine } from './util.ts';

const TAG =
  /<(\/?)(private|system-reminder|system-instruction|system_instruction|persisted-output|(?:local-)?command-[a-z-]+)(?:\s[^<>]*)?>/gi;

/** Removes balanced private and harness blocks. Unclosed or stray tags stay as they are. */
export function stripPrivateBlocks(text: string): string {
  if (!text.includes('<')) return text;
  const open: Array<{ name: string; start: number }> = [];
  const cuts: Array<[number, number]> = [];
  for (const m of text.matchAll(TAG)) {
    const name = (m[2] ?? '').toLowerCase();
    const at = m.index ?? 0;
    if (m[1] !== '/') {
      open.push({ name, start: at });
      continue;
    }
    let i = open.length - 1;
    while (i >= 0 && open[i]?.name !== name) i--;
    if (i < 0) continue;
    const start = open[i]?.start ?? at;
    open.length = i;
    cuts.push([start, at + m[0].length]);
  }
  if (cuts.length === 0) return text;
  cuts.sort((a, b) => a[0] - b[0]);
  let out = '';
  let pos = 0;
  for (const [s, e] of cuts) {
    if (e <= pos) continue;
    if (s > pos) out += text.slice(pos, s);
    pos = e;
  }
  out += text.slice(pos);
  return out.replace(/\n{3,}/g, '\n\n');
}

const SECRETS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g, '[REDACTED_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_TOKEN]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_KEY]'],
  [/\bAIza[0-9A-Za-z_-]{35}/g, '[REDACTED_KEY]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[REDACTED_TOKEN]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED_JWT]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [REDACTED]'],
  [
    /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)(\s*[:=]\s*)(["']?)[^\s"']{4,}\3/gi,
    '$1$2[REDACTED]',
  ],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, replacement] of SECRETS) out = out.replace(re, replacement);
  return out;
}

export function hasSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}

/** For captured text: strip private blocks, then redact secrets. */
export function sanitize(text: string): string {
  return redactSecrets(stripPrivateBlocks(text));
}

export const MAX_FACT = 500;

/** Why a fact must not be stored, or null when it is fine. Private blocks are stripped first. */
export function rejectReason(text: string, max = MAX_FACT): string | null {
  const t = stripPrivateBlocks(text).trim();
  if (!t) return 'the fact is empty';
  if (t.length > max) return `the fact is longer than ${max} characters; write one short sentence`;
  if (hasSecret(t)) return 'the fact looks like it holds a secret';
  if (t.includes('```') || t.split(/\r?\n/).length > 3) return 'the fact looks like code or file content';
  if (t.split(/\r?\n/).filter(l => /[;{}]\s*$/.test(l)).length >= 2) return 'the fact looks like code';
  return null;
}

export type Screened = { ok: true; text: string } | { ok: false; reason: string };

/** For explicit facts: strip private blocks and refuse secrets, code and long text. */
export function screenFact(raw: string, max = MAX_FACT): Screened {
  const stripped = stripPrivateBlocks(raw);
  if (raw.trim() !== '' && stripped.trim() === '' && stripped !== raw) {
    return { ok: false, reason: 'the fact is entirely private' };
  }
  const reason = rejectReason(stripped, max);
  return reason ? { ok: false, reason } : { ok: true, text: oneLine(stripped) };
}

/** Applies sanitize() to a note on disk, in place. Returns true when the file changed. */
export function scrubFile(file: string): boolean {
  const text = fs.readFileSync(file, 'utf8');
  const clean = sanitize(text);
  if (clean === text) return false;
  fs.writeFileSync(file, clean);
  return true;
}
