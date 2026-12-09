// One search over every local store: OKF notes, dream lessons, auto-memory files, the fact queue, session
// snapshots and handoff notes, and the capture spool. The files are the truth. A node:sqlite FTS5 file in
// the data folder is only a cache: it rebuilds when any source file changes, and after it is deleted.
// Without node:sqlite or FTS5, or without a data folder, the search falls back to a plain scan.
// Gemini results are added in recall.ts.
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './lib/config.ts';
import { hasHandoff, listSnapshots, sessionDir, sessionIds } from './lib/store.ts';
import { errText, normText, oneLine, readFrontmatter, shortHash } from './lib/util.ts';
import { readEvents, spoolFile, spoolSessionIds } from './spool.ts';
import { queueFile, readQueue } from './stores/fact-queue.ts';

export const SOURCES = ['okf', 'dream', 'memory', 'queue', 'session', 'spool', 'gemini'] as const;
export type Source = (typeof SOURCES)[number];
export type LocalSource = Exclude<Source, 'gemini'>;

export interface Doc {
  id: string;
  source: LocalSource;
  title: string;
  text: string;
  date: string;
  ts: string;
  session: string;
  path: string;
}

export interface FileStat {
  store: LocalSource;
  path: string;
  mtimeMs: number;
  size: number;
}

const SKIP_DIRS = new Set(['node_modules', '.git']);

function walkMd(dir: string, out: string[], depth = 0): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && depth < 8) walkMd(abs, out, depth + 1);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      out.push(abs);
    }
  }
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Every source file with its size and time: the cache signature, and what loadDocs reads. */
export function listSourceFiles(cfg: Config): FileStat[] {
  const out: FileStat[] = [];
  const add = (store: LocalSource, file: string) => {
    try {
      const s = fs.statSync(file);
      if (s.isFile()) out.push({ store, path: file, mtimeMs: s.mtimeMs, size: s.size });
    } catch {
      // A missing file is simply not a source.
    }
  };
  const notes: string[] = [];
  walkMd(cfg.okfDir, notes);
  for (const f of notes) add(inside(f, cfg.dreamDir) ? 'dream' : 'okf', f);
  try {
    for (const name of fs.readdirSync(cfg.autoMemoryDir)) {
      if (name.endsWith('.md') && name !== 'MEMORY.md') add('memory', path.join(cfg.autoMemoryDir, name));
    }
  } catch {
    // No auto memory yet.
  }
  if (cfg.data) {
    add('queue', queueFile(cfg.data));
    for (const sid of sessionIds(cfg.data)) {
      const dir = sessionDir(cfg.data, sid);
      for (const name of listSnapshots(dir)) add('session', path.join(dir, name));
      if (hasHandoff(cfg.data, sid)) add('session', path.join(dir, 'handoff.md'));
    }
    for (const sid of spoolSessionIds(cfg.data)) add('spool', spoolFile(cfg.data, sid));
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function signature(files: FileStat[]): string {
  return shortHash(JSON.stringify(files.map(f => [f.store, f.path, f.mtimeMs, f.size])), 32);
}

const DATED = /\((\d{4}-\d{2}-\d{2})\)/g;

function noteDoc(f: FileStat, root: string): Doc {
  const raw = fs.readFileSync(f.path, 'utf8');
  const fm = readFrontmatter(raw);
  const heading = /^#\s+(.+)$/m.exec(fm.body)?.[1]?.trim();
  const title = fm.data.title || fm.data.name || heading || path.basename(f.path, '.md');
  const at = /\bat:\s*["']?(\d{4}-\d{2}-\d{2})/.exec(fm.data.generated ?? '')?.[1];
  const dated = [...fm.body.matchAll(DATED)]
    .map(m => m[1] ?? '')
    .sort()
    .at(-1);
  const date = dated || at || new Date(f.mtimeMs).toISOString().slice(0, 10);
  const rel = path.relative(root, f.path).split(path.sep).join('/');
  const text = [fm.data.description, fm.body.trim()].filter(Boolean).join('\n\n');
  return {
    id: `${f.store}:${rel}`,
    source: f.store,
    title,
    text,
    date,
    ts: `${date}T00:00:00.000Z`,
    session: '',
    path: f.path,
  };
}

function sessionDoc(f: FileStat): Doc {
  const name = path.basename(f.path);
  const sid = path.basename(path.dirname(f.path));
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.md$/.exec(name);
  const ts = m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : new Date(f.mtimeMs).toISOString();
  return {
    id: `session:${sid}/${name}`,
    source: 'session',
    title: name === 'handoff.md' ? `Handoff note, session ${sid}` : `Snapshot, session ${sid}`,
    text: fs.readFileSync(f.path, 'utf8'),
    date: ts.slice(0, 10),
    ts,
    session: sid,
    path: f.path,
  };
}

export function loadDocs(cfg: Config, files: FileStat[]): Doc[] {
  const docs: Doc[] = [];
  for (const f of files) {
    if (f.store === 'okf') docs.push(noteDoc(f, cfg.okfDir));
    else if (f.store === 'dream') docs.push(noteDoc(f, cfg.dreamDir));
    else if (f.store === 'memory') docs.push(noteDoc(f, cfg.autoMemoryDir));
    else if (f.store === 'session') docs.push(sessionDoc(f));
    else if (f.store === 'queue' && cfg.data) {
      for (const q of readQueue(cfg.data)) {
        docs.push({
          id: `queue:${shortHash(normText(q.text))}`,
          source: 'queue',
          title: q.category,
          text: q.replaces ? `${q.text} (replaces: ${q.replaces})` : q.text,
          date: q.date,
          ts: `${q.date}T00:00:00.000Z`,
          session: '',
          path: f.path,
        });
      }
    } else if (f.store === 'spool' && cfg.data) {
      const sid = path.basename(f.path, '.jsonl');
      for (const ev of readEvents(cfg.data, sid)) {
        docs.push({
          id: `spool:${sid}:${ev.id}`,
          source: 'spool',
          title: ev.tool ? `${ev.kind} ${ev.tool}` : ev.kind,
          text: ev.text,
          date: ev.ts.slice(0, 10),
          ts: ev.ts,
          session: sid,
          path: f.path,
        });
      }
    }
  }
  return docs;
}

export function tokens(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];
}

export function snippet(text: string, toks: string[], width = 160): string {
  const flat = oneLine(text);
  const low = flat.toLowerCase();
  let at = -1;
  for (const t of toks) {
    const i = low.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = Math.max(0, at - 40);
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + width)}${start + width < flat.length ? '…' : ''}`;
}

export function scanSearch(docs: Doc[], query: string, limit: number, sources?: readonly string[]): Doc[] {
  const toks = tokens(query);
  if (toks.length === 0) return [];
  const scored: Array<{ d: Doc; all: boolean; score: number }> = [];
  for (const d of docs) {
    if (sources && !sources.includes(d.source)) continue;
    const hay = `${d.title}\n${d.text}`.toLowerCase();
    const hits = toks.filter(t => hay.includes(t)).length;
    if (hits === 0) continue;
    const inTitle = toks.filter(t => d.title.toLowerCase().includes(t)).length;
    scored.push({ d, all: hits === toks.length, score: hits + inTitle * 0.5 });
  }
  const pool = scored.some(s => s.all) ? scored.filter(s => s.all) : scored;
  pool.sort((a, b) => b.score - a.score || b.d.ts.localeCompare(a.d.ts) || a.d.id.localeCompare(b.d.id));
  return pool.slice(0, limit).map(s => s.d);
}

export interface MemoryIndex {
  mode: 'fts5' | 'scan';
  reason: string;
  rebuilt: boolean;
  search(query: string, limit: number, sources?: readonly string[]): Doc[];
  get(id: string): Doc | undefined;
  all(): Doc[];
  close(): void;
}

function byTime(a: Doc, b: Doc): number {
  return a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id);
}

function scanIndex(docs: Doc[], reason: string): MemoryIndex {
  const byId = new Map(docs.map(d => [d.id, d]));
  return {
    mode: 'scan',
    reason,
    rebuilt: false,
    search: (q, limit, sources) => scanSearch(docs, q, limit, sources),
    get: id => byId.get(id),
    all: () => [...docs].sort(byTime),
    close: () => {},
  };
}

export function cacheFile(data: string): string {
  return path.join(data, 'index', 'search.db');
}

type Sqlite = typeof import('node:sqlite');
const COLUMNS = 'id, source, title, text, date, ts, session, path';

function rowDoc(r: Record<string, unknown>): Doc {
  const source = SOURCES.find(s => s === r.source && s !== 'gemini') as LocalSource | undefined;
  return {
    id: String(r.id ?? ''),
    source: source ?? 'okf',
    title: String(r.title ?? ''),
    text: String(r.text ?? ''),
    date: String(r.date ?? ''),
    ts: String(r.ts ?? ''),
    session: String(r.session ?? ''),
    path: String(r.path ?? ''),
  };
}

function ftsIndex(sqlite: Sqlite, file: string, sig: string, load: () => Doc[]): MemoryIndex {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)');
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(id UNINDEXED, source UNINDEXED, title, text, date UNINDEXED, ts UNINDEXED, session UNINDEXED, path UNINDEXED, tokenize='unicode61')`,
    );
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('sig');
    let rebuilt = false;
    if (row?.value !== sig) {
      const docs = load();
      db.exec('BEGIN');
      try {
        db.exec('DELETE FROM docs');
        const insert = db.prepare(`INSERT INTO docs(${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const d of docs) insert.run(d.id, d.source, d.title, d.text, d.date, d.ts, d.session, d.path);
        db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('sig', sig);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      rebuilt = true;
    }
    const match = (toks: string[], op: string, sources?: readonly string[]) => {
      const expr = toks.map(t => `"${t.replace(/"/g, '""')}"*`).join(` ${op} `);
      return db
        .prepare(`SELECT ${COLUMNS} FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 500`)
        .all(expr)
        .map(rowDoc)
        .filter(d => !sources || sources.includes(d.source));
    };
    return {
      mode: 'fts5',
      reason: rebuilt ? 'cache rebuilt from the files' : 'cache is current',
      rebuilt,
      search(q, limit, sources) {
        const toks = tokens(q);
        if (toks.length === 0) return [];
        let hits = match(toks, 'AND', sources);
        if (hits.length === 0 && toks.length > 1) hits = match(toks, 'OR', sources);
        return hits.slice(0, limit);
      },
      get(id) {
        const r = db.prepare(`SELECT ${COLUMNS} FROM docs WHERE id = ?`).get(id);
        return r ? rowDoc(r) : undefined;
      },
      all: () => db.prepare(`SELECT ${COLUMNS} FROM docs`).all().map(rowDoc).sort(byTime),
      close: () => db.close(),
    };
  } catch (e) {
    db.close();
    throw e;
  }
}

export interface IndexOptions {
  /** Skip node:sqlite and use the plain scan. */
  noSqlite?: boolean;
}

export async function openIndex(cfg: Config, opts: IndexOptions = {}): Promise<MemoryIndex> {
  const files = listSourceFiles(cfg);
  const load = () => loadDocs(cfg, files);
  if (!cfg.data) return scanIndex(load(), 'plain scan: no data folder for the cache');
  if (opts.noSqlite) return scanIndex(load(), 'plain scan: sqlite turned off');
  let sqlite: Sqlite;
  try {
    sqlite = await import('node:sqlite');
  } catch (e) {
    return scanIndex(load(), `plain scan: node:sqlite is missing (${errText(e)})`);
  }
  const file = cacheFile(cfg.data);
  const sig = signature(files);
  try {
    return ftsIndex(sqlite, file, sig, load);
  } catch (first) {
    if (/fts5/i.test(errText(first))) return scanIndex(load(), `plain scan: FTS5 is missing (${errText(first)})`);
    // A damaged cache is deleted and built again from the files.
    fs.rmSync(file, { force: true });
    try {
      return ftsIndex(sqlite, file, sig, load);
    } catch (second) {
      return scanIndex(load(), `plain scan: the cache failed (${errText(second)})`);
    }
  }
}
