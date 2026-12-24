// Claude Code auto memory: a MEMORY.md index plus one fact per file, with `type` in the frontmatter
// (user, feedback, project or reference). Writes go through the privacy module and are deduped by text.
import fs from 'node:fs';
import path from 'node:path';
import { sanitize, screenFact } from '../lib/privacy.ts';
import { clip, normText, oneLine, slug } from '../lib/util.ts';
import { ensureIndexLink } from './okf.ts';

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export const INDEX_FILE = 'MEMORY.md';
/** Claude Code loads the first 200 lines of MEMORY.md at session start. */
export const INDEX_LINE_LIMIT = 200;

export function memoryFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter(f => f.endsWith('.md') && f !== INDEX_FILE)
      .sort();
  } catch {
    return [];
  }
}

export interface MemoryInput {
  type: MemoryType;
  text: string;
  title?: string;
}

export interface MemoryWrite {
  file: string;
  added: boolean;
  warning?: string;
}

export function writeMemory(dir: string, m: MemoryInput): MemoryWrite {
  const s = screenFact(m.text);
  if (!s.ok) throw new Error(`Not written: ${s.reason}.`);
  const key = normText(s.text);
  for (const name of memoryFiles(dir)) {
    const file = path.join(dir, name);
    if (normText(fs.readFileSync(file, 'utf8')).includes(key)) return { file, added: false };
  }
  const title = clip(oneLine(sanitize(m.title ?? s.text)), 80);
  const base = `${m.type}_${slug(sanitize(m.title ?? s.text), 5).replace(/-/g, '_')}`;
  let name = `${base}.md`;
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base}_${i}.md`;
  const file = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true });
  const fm = `---\nname: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(clip(s.text, 150))}\ntype: ${m.type}\n---\n`;
  fs.writeFileSync(file, `${fm}\n${s.text}\n`);
  const index = path.join(dir, INDEX_FILE);
  ensureIndexLink(index, name, `- [${title}](${name}) — ${clip(s.text, 120)}`, '# Memory\n');
  const lines = fs.readFileSync(index, 'utf8').split(/\r?\n/).length;
  const warning =
    lines >= INDEX_LINE_LIMIT
      ? `MEMORY.md has ${lines} lines; Claude Code loads only the first ${INDEX_LINE_LIMIT}. Merge or trim entries.`
      : undefined;
  return warning ? { file, added: true, warning } : { file, added: true };
}
