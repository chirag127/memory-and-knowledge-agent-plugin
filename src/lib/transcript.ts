// Reads the tail of a Claude Code transcript (JSONL). Used by the snapshot hook, by lesson capture when the
// spool has no prompts for a session, and by the dream input as a fallback.
import fs from 'node:fs';
import { stripPrivateBlocks } from './privacy.ts';
import { isRec, type Rec, str } from './util.ts';

export const TAIL_BYTES = 4 * 1024 * 1024;

/** Complete lines from the last `maxBytes` of the file. The first, partial line of a cut read is dropped. */
export function readTailLines(file: string, maxBytes = TAIL_BYTES): string[] {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').replace(/^﻿/, '').split(/\r?\n/);
    if (start > 0) lines.shift();
    return lines.filter(l => l.trim() !== '');
  } finally {
    fs.closeSync(fd);
  }
}

export function parseEntries(lines: string[]): Rec[] {
  const out: Rec[] = [];
  for (const line of lines) {
    try {
      const v: unknown = JSON.parse(line);
      if (isRec(v)) out.push(v);
    } catch {
      // A partial or invalid line is skipped; the transcript is written while the session runs.
    }
  }
  return out;
}

function blocks(content: unknown): Rec[] {
  return Array.isArray(content) ? content.filter(isRec) : [];
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return blocks(content)
    .filter(b => b.type === 'text')
    .map(b => str(b.text) ?? '')
    .join('\n');
}

function message(entry: Rec): Rec | undefined {
  return isRec(entry.message) ? entry.message : undefined;
}

/** Strips private and harness-added blocks (system reminders, slash-command wrappers) from a prompt. */
export function cleanPrompt(text: string): string {
  return stripPrivateBlocks(text).trim();
}

/** Prompts the user typed, oldest first. Tool results, meta entries and compact summaries are skipped. */
export function userPrompts(entries: Rec[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.type !== 'user' || e.isMeta === true || e.isCompactSummary === true || e.isSidechain === true) continue;
    const m = message(e);
    if (!m) continue;
    if (blocks(m.content).some(b => b.type === 'tool_result')) continue;
    const text = cleanPrompt(textOf(m.content));
    if (text) out.push(text);
  }
  return out;
}

export interface ToolUse {
  name: string;
  input: Rec;
}

export function toolUses(entries: Rec[]): ToolUse[] {
  const out: ToolUse[] = [];
  for (const e of entries) {
    if (e.type !== 'assistant') continue;
    const m = message(e);
    if (!m) continue;
    for (const b of blocks(m.content)) {
      const name = str(b.name);
      if (b.type === 'tool_use' && name) out.push({ name, input: isRec(b.input) ? b.input : {} });
    }
  }
  return out;
}

export function lastAssistantText(entries: Rec[]): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as Rec;
    if (e.type !== 'assistant') continue;
    const m = message(e);
    const text = m ? textOf(m.content).trim() : '';
    if (text) return text;
  }
  return '';
}

export interface Digest {
  prompts: string[];
  files: string[];
  commands: string[];
  todos: string[];
  lastAssistant: string;
}

export interface DigestLimits {
  prompts: number;
  files: number;
  commands: number;
}

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

export function digest(entries: Rec[], limits: DigestLimits = { prompts: 5, files: 30, commands: 10 }): Digest {
  const uses = toolUses(entries);
  const files: string[] = [];
  for (const u of uses) {
    if (!EDIT_TOOLS.has(u.name)) continue;
    const f = str(u.input.file_path) ?? str(u.input.notebook_path);
    if (!f) continue;
    const at = files.indexOf(f);
    if (at >= 0) files.splice(at, 1);
    files.push(f);
  }
  const commands = uses
    .filter(u => SHELL_TOOLS.has(u.name))
    .map(u => str(u.input.command) ?? '')
    .filter(c => c !== '');
  let todos: string[] = [];
  for (const u of uses) {
    if (u.name !== 'TodoWrite' || !Array.isArray(u.input.todos)) continue;
    todos = u.input.todos
      .filter(isRec)
      .filter(t => t.status !== 'completed')
      .map(t => `[${str(t.status) ?? 'pending'}] ${str(t.content) ?? ''}`.trim());
  }
  return {
    prompts: userPrompts(entries).slice(-limits.prompts),
    files: files.slice(-limits.files),
    commands: commands.slice(-limits.commands),
    todos,
    lastAssistant: lastAssistantText(entries),
  };
}
