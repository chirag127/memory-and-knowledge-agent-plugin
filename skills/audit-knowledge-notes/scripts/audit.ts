#!/usr/bin/env node
// OKF audit (audit-knowledge-notes skill): checks an OKF v0.3 bundle and the agent instruction files around it.
// No dependencies. Runs on Node 22.18+ or 23.6+ through native type stripping.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type Severity = 'ERROR' | 'WARN' | 'INFO';

export interface Finding {
  severity: Severity;
  rule: string;
  file: string;
  line?: number;
  message: string;
}

export interface AuditOptions {
  okfDir: string;
  maxModuleKb: number;
  maxDescription: number;
  maxListing: number;
  maxAgentsLines: number;
  today: string;
  ignore: string[];
  maxFiles: number;
}

export interface AuditResult {
  root: string;
  files: number;
  truncated: boolean;
  findings: Finding[];
  counts: Record<Severity, number>;
}

export type FmMap = Record<string, string>;
export type FmValue = string | string[] | FmMap | FmMap[];

export interface Frontmatter {
  present: boolean;
  data: Record<string, FmValue>;
  bodyStart: number;
}

export class UsageError extends Error {}

export function defaultOptions(): AuditOptions {
  return {
    okfDir: 'okf',
    maxModuleKb: 7,
    maxDescription: 300,
    maxListing: 1536,
    maxAgentsLines: 300,
    today: new Date().toISOString().slice(0, 10),
    ignore: [],
    maxFiles: 20000,
  };
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '.next',
  '.cache',
  '.worktrees',
]);
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];
const STATUSES = new Set(['stable', 'draft', 'deprecated']);
const SEVERITY_ORDER: Record<Severity, number> = { ERROR: 0, WARN: 1, INFO: 2 };
const LINK = /!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const IMPORT = /(?:^|[\s(])@([^\s)`'"<>]+\.md)\b/g;
const DOMAIN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const KEY = /^([A-Za-z0-9_$][\w$.-]*):(?:\s+(.*))?$/;

// ---------- frontmatter ----------

const indentOf = (line: string): number => line.length - line.trimStart().length;

function unquote(value: string): string {
  const t = value.trim();
  const q = t[0];
  if (t.length >= 2 && (q === '"' || q === "'") && t.at(-1) === q) {
    const inner = t.slice(1, -1);
    return q === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  return t.replace(/\s+#.*$/, '');
}

function inlineValue(value: string): FmValue {
  const t = value.trim();
  if (t.startsWith('[') && t.endsWith(']')) {
    return t
      .slice(1, -1)
      .split(',')
      .map(unquote)
      .filter(s => s !== '');
  }
  if (t.startsWith('{') && t.endsWith('}')) {
    const map: FmMap = {};
    for (const part of t.slice(1, -1).split(',')) {
      const i = part.indexOf(':');
      if (i > 0) map[part.slice(0, i).trim()] = unquote(part.slice(i + 1));
      else if (part.trim()) map[part.trim()] = '';
    }
    return map;
  }
  return unquote(t);
}

function parseBlock(child: string[]): FmValue {
  const items = child.filter(l => l.trim() !== '');
  if (items.length === 0) return '';
  const first = items[0] ?? '';
  if (!first.trimStart().startsWith('-')) {
    const map: FmMap = {};
    for (const l of items) {
      const kv = KEY.exec(l.trim());
      if (kv?.[1]) map[kv[1]] = unquote(kv[2] ?? '');
    }
    return map;
  }
  const base = indentOf(first);
  const list: string[] = [];
  const maps: FmMap[] = [];
  let current: FmMap | null = null;
  for (const l of items) {
    const t = l.trimStart();
    if (t.startsWith('-') && indentOf(l) === base) {
      const body = t.replace(/^-\s*/, '');
      const kv = /^["']/.test(body) ? null : KEY.exec(body);
      if (kv?.[1]) {
        current = { [kv[1]]: unquote(kv[2] ?? '') };
        maps.push(current);
      } else {
        current = null;
        list.push(unquote(body));
      }
    } else if (current) {
      const kv = KEY.exec(t);
      if (kv?.[1]) current[kv[1]] = unquote(kv[2] ?? '');
    }
  }
  return maps.length > 0 ? maps : list;
}

/** Parses the small YAML subset OKF notes and skills use: scalars, block scalars, lists, maps. */
export function parseFrontmatter(text: string): Frontmatter {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { present: false, data: {}, bodyStart: 0 };
  const end = lines.findIndex((l, i) => i > 0 && (l.trim() === '---' || l.trim() === '...'));
  if (end < 0) return { present: false, data: {}, bodyStart: 0 };
  const yaml = lines.slice(1, end);
  const data: Record<string, FmValue> = {};
  let i = 0;
  while (i < yaml.length) {
    const line = yaml[i] ?? '';
    i++;
    if (!line.trim() || line.trimStart().startsWith('#') || indentOf(line) > 0) continue;
    const m = KEY.exec(line);
    if (!m?.[1]) continue;
    const key = m[1];
    const rest = (m[2] ?? '').trim();
    const child: string[] = [];
    while (i < yaml.length) {
      const next = yaml[i] ?? '';
      if (next.trim() !== '' && indentOf(next) === 0 && !next.startsWith('-')) break;
      child.push(next);
      i++;
    }
    if (/^[|>][+-]?$/.test(rest)) {
      const parts = child.map(l => l.trim());
      data[key] = (rest.startsWith('>') ? parts.filter(Boolean).join(' ') : parts.join('\n')).trim();
    } else if (rest !== '') {
      const value = inlineValue(rest);
      const more = child.map(l => l.trim()).filter(Boolean);
      data[key] = typeof value === 'string' && more.length > 0 ? [value, ...more].join(' ') : value;
    } else {
      data[key] = parseBlock(child);
    }
  }
  return { present: true, data, bodyStart: end + 1 };
}

const str = (value: FmValue | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

function keyLine(text: string, key: string): number | undefined {
  const i = text.split(/\r?\n/).findIndex(l => l.startsWith(`${key}:`));
  return i >= 0 ? i + 1 : undefined;
}

// ---------- markdown ----------

export interface Ref {
  target: string;
  line: number;
}

export interface Scan {
  links: Ref[];
  codes: Ref[];
  imports: Ref[];
  footnotes: Set<string>;
}

/** Collects links, inline code, @imports and footnote definitions outside fenced code blocks. */
export function scanMarkdown(text: string, bodyStart = 0): Scan {
  const lines = text.split(/\r?\n/);
  const scan: Scan = { links: [], codes: [], imports: [], footnotes: new Set() };
  let fence: { ch: string; len: number } | null = null;
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      const ch = marker[0] ?? '`';
      if (fence === null) fence = { ch, len: marker.length };
      else if (fence.ch === ch && marker.length >= fence.len) fence = null;
      continue;
    }
    if (fence) continue;
    const n = i + 1;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) scan.codes.push({ target: (m[1] ?? '').trim(), line: n });
    const plain = line.replace(/`[^`\n]*`/g, ' ');
    for (const m of plain.matchAll(LINK)) scan.links.push({ target: m[1] ?? '', line: n });
    const def = /^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/.exec(plain);
    if (def?.[1]) {
      if (def[1].startsWith('^')) scan.footnotes.add(def[1].slice(1));
      else scan.links.push({ target: def[2] ?? '', line: n });
    }
    for (const m of plain.matchAll(IMPORT)) scan.imports.push({ target: m[1] ?? '', line: n });
  }
  return scan;
}

/** Returns a local link target without anchor or query, or null for external and templated links. */
export function localTarget(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.startsWith('#') || t.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(t) || /[{}$<>*]/.test(t)) {
    return null;
  }
  const bare = t.replace(/[#?].*$/, '');
  if (!bare) return null;
  try {
    return decodeURIComponent(bare);
  } catch (error) {
    if (error instanceof URIError) return bare;
    throw error;
  }
}

/** Returns the path inside an inline code span when it looks like a repo file path, else null. */
export function pathToken(token: string): string | null {
  const t = token.trim().replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  if (!t.includes('/') || /\s/.test(t) || /[*?<>{}$|[\]()"'`=,;!]/.test(t)) return null;
  if (t.includes('://') || /^[/~@\\]/.test(t) || /^[a-z]:/i.test(t)) return null;
  const segments = t.split('/');
  const last = segments.at(-1) ?? '';
  if (!/^[\w@.+-]*[\w-]\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(last)) return null;
  if (!segments.every(s => /^[\w@.+-]+$/.test(s))) return null;
  return t;
}

// ---------- audit ----------

function walk(root: string, opts: AuditOptions): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  const ignore = opts.ignore.map(p => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));
  const stack = [''];
  let truncated = false;
  while (stack.length > 0 && !truncated) {
    const rel = stack.pop() ?? '';
    const entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (ignore.some(p => childRel === p || childRel.startsWith(`${p}/`))) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || (entry.name === 'results' && path.posix.basename(rel) === 'evals')) continue;
        stack.push(childRel);
      } else if (entry.isFile()) {
        if (files.length >= opts.maxFiles) {
          truncated = true;
          break;
        }
        files.push(childRel);
      }
    }
  }
  return { files: files.sort(), truncated };
}

export function audit(rootArg: string, partial: Partial<AuditOptions> = {}): AuditResult {
  const opts: AuditOptions = { ...defaultOptions(), ...partial };
  const root = path.resolve(rootArg);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`not a directory: ${rootArg}`);
  const { files, truncated } = walk(root, opts);
  const fileSet = new Set(files);
  const findings: Finding[] = [];
  const add = (severity: Severity, rule: string, file: string, message: string, line?: number): void => {
    findings.push(line === undefined ? { severity, rule, file, message } : { severity, rule, file, line, message });
  };
  const texts = new Map<string, string>();
  const read = (rel: string): string => {
    let text = texts.get(rel);
    if (text === undefined) {
      text = fs.readFileSync(path.join(root, rel), 'utf8');
      texts.set(rel, text);
    }
    return text;
  };
  const toRel = (abs: string): string => path.relative(root, abs).split(path.sep).join('/');
  const resolveFrom = (fileRel: string, target: string): string =>
    target.startsWith('/') ? path.join(root, target) : path.join(root, path.posix.dirname(fileRel), target);

  const okf = opts.okfDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const rootIndex = `${okf}/index.md`;
  const okfFiles = files.filter(f => f.startsWith(`${okf}/`) && f.toLowerCase().endsWith('.md'));
  const skillFiles = files.filter(f => path.posix.basename(f) === 'SKILL.md');
  const agentFiles = files.filter(f => /^(?:\.claude\/)?agents\/.+\.md$/.test(f));

  // Instruction files and the modules they import with @path (up to 5 hops, as Claude Code does).
  const modules = new Set<string>();
  const queue: Array<{ rel: string; depth: number }> = INSTRUCTION_FILES.filter(f => fileSet.has(f)).map(rel => ({
    rel,
    depth: 0,
  }));
  const scans = new Map<string, Scan>();
  const scanOf = (rel: string): Scan => {
    let scan = scans.get(rel);
    if (!scan) {
      const text = read(rel);
      scan = scanMarkdown(text, parseFrontmatter(text).bodyStart);
      scans.set(rel, scan);
    }
    return scan;
  };
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item || modules.has(item.rel)) continue;
    modules.add(item.rel);
    for (const imp of scanOf(item.rel).imports) {
      if (imp.target.startsWith('~') || path.isAbsolute(imp.target)) continue;
      const abs = resolveFrom(item.rel, imp.target);
      if (!fs.existsSync(abs)) {
        add('ERROR', 'missing-import', item.rel, `@${imp.target} does not exist; fix or drop the import`, imp.line);
        continue;
      }
      const rel = toRel(abs);
      if (!rel.startsWith('..') && item.depth < 5) queue.push({ rel, depth: item.depth + 1 });
    }
  }
  for (const rel of modules) {
    const text = read(rel);
    const kb = Buffer.byteLength(text, 'utf8') / 1024;
    if (kb > opts.maxModuleKb) {
      add('WARN', 'module-size', rel, `${kb.toFixed(1)} KB, over ${opts.maxModuleKb} KB; split it by topic`);
    }
    const lineCount = text.split(/\r?\n/).length;
    if (INSTRUCTION_FILES.includes(rel) && lineCount > opts.maxAgentsLines) {
      add(
        'WARN',
        'agents-length',
        rel,
        `${lineCount} lines, over ${opts.maxAgentsLines}; move topics into imported modules`,
      );
    }
  }

  // Broken links and stale paths in every documentation file in scope.
  const scope = new Set([
    ...modules,
    ...(fileSet.has('README.md') ? ['README.md'] : []),
    ...okfFiles,
    ...skillFiles,
    ...agentFiles,
  ]);
  for (const rel of scope) {
    const scan = scanOf(rel);
    for (const link of scan.links) {
      const target = localTarget(link.target);
      if (target && !fs.existsSync(resolveFrom(rel, target))) {
        add('WARN', 'broken-link', rel, `link target ${target} not found`, link.line);
      }
    }
    for (const code of scan.codes) {
      const token = pathToken(code.target);
      if (!token) continue;
      if (fs.existsSync(resolveFrom(rel, token)) || fs.existsSync(path.join(root, token))) continue;
      if (DOMAIN.test(token.split('/')[0] ?? '')) continue;
      add('WARN', 'stale-path', rel, `\`${token}\` not found; update or remove the path`, code.line);
    }
  }

  // OKF bundle structure.
  if (!fileSet.has(rootIndex)) {
    add(
      'ERROR',
      'missing-okf-index',
      rootIndex,
      'no bundle index; create it with okf_version "0.3", title and description',
    );
  } else {
    const fm = parseFrontmatter(read(rootIndex));
    if (!fm.present) {
      add('WARN', 'index-frontmatter', rootIndex, 'no frontmatter; add okf_version "0.3", title and description', 1);
    } else {
      const version = str(fm.data.okf_version);
      if (version !== '0.3')
        add('WARN', 'index-frontmatter', rootIndex, `okf_version is ${version ?? 'missing'}, expected "0.3"`, 1);
      if (!str(fm.data.title)) add('WARN', 'index-frontmatter', rootIndex, 'title is missing', 1);
      if (!str(fm.data.description)) add('WARN', 'index-frontmatter', rootIndex, 'description is missing', 1);
    }
  }
  const indexed = new Set<string>();
  for (const rel of okfFiles) {
    if (path.posix.basename(rel).toLowerCase() !== 'index.md') continue;
    for (const link of scanOf(rel).links) {
      const target = localTarget(link.target);
      if (!target) continue;
      const abs = resolveFrom(rel, target);
      const isDir = fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory() ?? false;
      indexed.add((isDir ? `${toRel(abs)}/index.md` : toRel(abs)).toLowerCase());
    }
  }
  for (const rel of okfFiles) {
    const base = path.posix.basename(rel).toLowerCase();
    const text = read(rel);
    const fm = parseFrontmatter(text);
    if (base === 'log.md') {
      add('WARN', 'log-file', rel, 'Git holds history; fold durable facts into notes and delete log.md');
      continue;
    }
    if (rel !== rootIndex && !indexed.has(rel.toLowerCase())) {
      add('WARN', 'unindexed-note', rel, 'not linked from any okf index.md');
    }
    if (base === 'index.md') {
      if (rel !== rootIndex && fm.present) {
        add('WARN', 'subindex-frontmatter', rel, 'only the bundle-root index.md carries frontmatter', 1);
      }
      continue;
    }
    const type = str(fm.data.type);
    if (!type) {
      add('INFO', 'not-a-concept', rel, 'no frontmatter type; a plain note, not an OKF concept');
      continue;
    }
    if (!str(fm.data.description)) add('INFO', 'missing-description', rel, 'add a one-sentence description');
    const status = str(fm.data.status);
    if (status && !STATUSES.has(status)) {
      add('WARN', 'bad-status', rel, `status "${status}" is not stable, draft or deprecated`, keyLine(text, 'status'));
    }
    if (status === 'deprecated' && !str(fm.data.superseded_by)) {
      add('WARN', 'deprecated-without-successor', rel, 'deprecated notes need superseded_by', keyLine(text, 'status'));
    }
    const staleAfter = str(fm.data.stale_after);
    if (staleAfter) {
      const line = keyLine(text, 'stale_after');
      if (!/^\d{4}-\d{2}-\d{2}/.test(staleAfter))
        add('WARN', 'stale-after', rel, 'stale_after is not a YYYY-MM-DD date', line);
      else if (staleAfter.slice(0, 10) < opts.today) {
        add('WARN', 'stale-after', rel, `stale_after ${staleAfter} has passed; re-verify and move the date`, line);
      }
    }
    const sources = fm.data.sources;
    if (Array.isArray(sources)) {
      const footnotes = scanOf(rel).footnotes;
      for (const source of sources) {
        if (typeof source !== 'object') continue;
        const id = source.id?.trim();
        if (!id) add('WARN', 'source-footnote', rel, 'a source has no id', keyLine(text, 'sources'));
        else if (!footnotes.has(id)) add('WARN', 'source-footnote', rel, `source "${id}" has no [^${id}] footnote`);
      }
    }
  }

  // Skill frontmatter and listing length.
  for (const rel of skillFiles) {
    const text = read(rel);
    const fm = parseFrontmatter(text);
    if (!fm.present) {
      add('WARN', 'skill-frontmatter', rel, 'no frontmatter; add name and description', 1);
      continue;
    }
    if (!str(fm.data.name)) add('INFO', 'skill-frontmatter', rel, 'no name; the directory name is used', 1);
    const description = str(fm.data.description);
    if (!description) {
      add('WARN', 'skill-frontmatter', rel, 'no description; Claude cannot tell when to use the skill', 1);
      continue;
    }
    const line = keyLine(text, 'description');
    if (description.length > opts.maxDescription) {
      add(
        'WARN',
        'skill-description-length',
        rel,
        `description is ${description.length} characters, over ${opts.maxDescription}; lead with the trigger`,
        line,
      );
    }
    const listing = description.length + (str(fm.data.when_to_use)?.length ?? 0);
    if (listing > opts.maxListing) {
      add(
        'ERROR',
        'skill-listing-truncated',
        rel,
        `description plus when_to_use is ${listing} characters; the listing cuts at ${opts.maxListing}`,
        line,
      );
    }
  }

  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.rule.localeCompare(b.rule),
  );
  const counts: Record<Severity, number> = { ERROR: 0, WARN: 0, INFO: 0 };
  for (const f of findings) counts[f.severity]++;
  return { root, files: files.length, truncated, findings, counts };
}

// ---------- CLI ----------

export const HELP = `Usage: node audit.ts [root] [options]

Checks the OKF bundle and instruction files under root (default: current directory).

Options:
  --json                 Print the result as JSON
  --strict               Exit 1 on warnings too
  --okf-dir <dir>        Bundle folder (default: okf)
  --max-module-kb <n>    Size limit for instruction modules (default: 7)
  --max-description <n>  Skill description limit in characters (default: 300)
  --max-agents-lines <n> Line limit for AGENTS.md and CLAUDE.md (default: 300)
  --today <YYYY-MM-DD>   Date used for stale_after checks (default: today)
  --ignore <path>        Skip a folder; repeatable
  -h, --help             Show this help

Exit codes: 0 clean, 1 errors (or warnings with --strict), 2 usage error.`;

export interface CliArgs {
  root: string;
  json: boolean;
  strict: boolean;
  help: boolean;
  opts: Partial<AuditOptions>;
}

export function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { root: '.', json: false, strict: false, help: false, opts: {} };
  const ignore: string[] = [];
  let rootSet = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      i++;
      const v = argv[i];
      if (v === undefined) throw new UsageError(`${flag} needs a value`);
      return v;
    };
    const num = (): number => {
      const v = value();
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${flag} needs a positive number, got "${v}"`);
      return n;
    };
    switch (flag) {
      case '--json':
        out.json = true;
        break;
      case '--strict':
        out.strict = true;
        break;
      case '--okf-dir':
        out.opts.okfDir = value();
        break;
      case '--max-module-kb':
        out.opts.maxModuleKb = num();
        break;
      case '--max-description':
        out.opts.maxDescription = num();
        break;
      case '--max-agents-lines':
        out.opts.maxAgentsLines = num();
        break;
      case '--today': {
        const v = value();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UsageError(`--today needs YYYY-MM-DD, got "${v}"`);
        out.opts.today = v;
        break;
      }
      case '--ignore':
        ignore.push(value());
        break;
      case '-h':
      case '--help':
        out.help = true;
        break;
      default:
        if (flag.startsWith('-')) throw new UsageError(`unknown option ${flag}`);
        if (rootSet) throw new UsageError(`unexpected argument ${flag}`);
        out.root = flag;
        rootSet = true;
    }
  }
  if (ignore.length > 0) out.opts.ignore = ignore;
  return out;
}

export function formatText(result: AuditResult): string {
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
  const lines = result.findings.map(
    f => `${f.severity.padEnd(5)} ${f.file}${f.line ? `:${f.line}` : ''} ${f.rule}: ${f.message}`,
  );
  const limit = result.truncated ? ' File limit reached; pass --ignore to narrow the scan.' : '';
  lines.push(
    `Summary: ${plural(result.counts.ERROR, 'error')}, ${plural(result.counts.WARN, 'warning')}, ` +
      `${result.counts.INFO} info in ${result.files} files.${limit}`,
  );
  return lines.join('\n');
}

export function exitCode(result: AuditResult, strict: boolean): number {
  return result.counts.ERROR > 0 || (strict && result.counts.WARN > 0) ? 1 : 0;
}

export function main(argv: string[]): number {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      console.log(HELP);
      return 0;
    }
    const result = audit(args.root, args.opts);
    console.log(args.json ? JSON.stringify(result, null, 2) : formatText(result));
    return exitCode(result, args.strict);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`audit-knowledge-notes: ${error.message}\n\n${HELP}`);
      return 2;
    }
    throw error;
  }
}

const entry = process.argv[1];
if (entry && pathToFileURL(fs.realpathSync(entry)).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
