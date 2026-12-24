// Shared helpers for the hooks, the command line and the MCP server. No runtime dependencies.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type Rec = Record<string, unknown>;

export interface Out {
  code: number;
  stdout: string;
  stderr: string;
}

export const ok = (stdout: string): Out => ({ code: 0, stdout, stderr: '' });
export const fail = (code: number, stderr: string): Out => ({ code, stdout: '', stderr });

export const LOG_FILE = 'memory-and-knowledge.log';

/** Appends one line to the plugin log in the data folder. Never throws: logging must not break a hook. */
export function appendLog(data: string, line: string): void {
  try {
    fs.mkdirSync(data, { recursive: true });
    fs.appendFileSync(path.join(data, LOG_FILE), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // The log is diagnostic only.
  }
}

export function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** A short, safe description of an error: its errno code when there is one, else its message. */
export function errText(e: unknown): string {
  if (isRec(e) && typeof e.code === 'string') return e.code;
  return e instanceof Error ? e.message : String(e);
}

export const MAX_STDIN = 4 * 1024 * 1024;

export async function readStdin(max = MAX_STDIN): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const b: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += b.length;
    if (bytes > max) throw new Error('stdin is too large');
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Hook input arrives as one JSON object on stdin. Empty input is an empty object. */
export async function readStdinJson(): Promise<unknown> {
  const text = await readStdin();
  return text.trim() ? JSON.parse(text) : {};
}

export interface Args {
  positional: string[];
  flags: Map<string, string | true>;
}

/** Parses `cmd --flag value --flag=value --switch` style arguments. */
export function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 2) {
      flags.set(a.slice(2, eq), a.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(a.slice(2), next);
      i++;
    } else {
      flags.set(a.slice(2), true);
    }
  }
  return { positional, flags };
}

export function flag(args: Args, name: string): string | undefined {
  const v = args.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

/** YYYY-MM-DD in UTC. */
export function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The form used to dedupe facts: one line, lower case, no trailing punctuation. */
export function normText(text: string): string {
  return oneLine(text)
    .toLowerCase()
    .replace(/[\s.!?;:]+$/u, '');
}

export function shortHash(text: string, size = 12): string {
  return createHash('sha256').update(text).digest('hex').slice(0, size);
}

/** A kebab-case file name part from the first words of a text. */
export function slug(text: string, words = 6): string {
  const parts = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return parts.slice(0, words).join('-').slice(0, 60).replace(/-+$/, '') || 'note';
}

export function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export interface Frontmatter {
  data: Record<string, string>;
  body: string;
}

function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Not JSON: drop the quotes only.
    }
    return v.slice(1, -1);
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/** Top-level `key: value` pairs of YAML frontmatter, and the body after it. */
export function readFrontmatter(text: string): Frontmatter {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text.replace(/^﻿/, '') };
  const data: Record<string, string> = {};
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv?.[1]) data[kv[1]] = unquote((kv[2] ?? '').trim());
  }
  return { data, body: text.slice(m[0].length) };
}
