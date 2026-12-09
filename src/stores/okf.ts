// OKF store writes: dated decision notes in <okf>/decisions.md, plus the index links that keep notes
// findable. Every write goes through the privacy module.
import fs from 'node:fs';
import path from 'node:path';
import { sanitize, screenFact } from '../lib/privacy.ts';
import { clip, normText, oneLine } from '../lib/util.ts';

export function hasBundle(okfDir: string): boolean {
  return fs.existsSync(path.join(okfDir, 'index.md'));
}

export function requireBundle(okfDir: string): void {
  if (!hasBundle(okfDir)) {
    throw new Error(`no OKF bundle at ${okfDir} (index.md is missing); create it with write-knowledge-notes`);
  }
}

/** Adds `line` to an index file unless it already links `target`. Creates the file with `header` if needed. */
export function ensureIndexLink(indexFile: string, target: string, line: string, header: string): boolean {
  if (!fs.existsSync(indexFile)) {
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.writeFileSync(indexFile, `${header}\n${line}\n`);
    return true;
  }
  const text = fs.readFileSync(indexFile, 'utf8');
  if (text.includes(`](${target})`)) return false;
  fs.appendFileSync(indexFile, `${text.endsWith('\n') ? '' : '\n'}${line}\n`);
  return true;
}

export interface DecisionInput {
  text: string;
  title?: string;
  why?: string;
  date: string;
}

export interface WriteResult {
  file: string;
  added: boolean;
}

const DECISIONS_HEADER = (date: string) => `---
type: Decision
description: Dated decisions recorded by the memory and knowledge tools.
tags: [decision]
generated: { by: memory-and-knowledge, at: ${date} }
---

# Decisions
`;

/** Appends a dated decision section to <okf>/decisions.md. A decision already there is not added twice. */
export function writeDecision(okfDir: string, d: DecisionInput): WriteResult {
  requireBundle(okfDir);
  const s = screenFact(d.text, 600);
  if (!s.ok) throw new Error(`Not written: ${s.reason}.`);
  const file = path.join(okfDir, 'decisions.md');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (existing !== null && normText(existing).includes(normText(s.text))) return { file, added: false };
  const title = clip(oneLine(sanitize(d.title ?? s.text)), 80);
  const why = d.why ? clip(oneLine(sanitize(d.why)), 400) : '';
  const section = `\n## ${d.date}: ${title}\n\n- Choice: ${s.text}\n${why ? `- Why: ${why}\n` : ''}`;
  if (existing === null) fs.writeFileSync(file, `${DECISIONS_HEADER(d.date)}${section}`);
  else fs.appendFileSync(file, `${existing.endsWith('\n') ? '' : '\n'}${section}`);
  ensureIndexLink(path.join(okfDir, 'index.md'), 'decisions.md', '- [Decisions](decisions.md): dated decisions.', '');
  return { file, added: true };
}
