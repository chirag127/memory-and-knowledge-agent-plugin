// Shared test helpers: temp folders, store fixtures, a fake transcript, a fake Gemini CLI and a script runner.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../src/lib/config.ts';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function tempDir(t: { after: (fn: () => void) => void }, prefix = 'ak-mk-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const FAKE_TOKEN = `ghp_${'a1b2c3d4e5'.repeat(4)}`;

export const ROOT_INDEX = `---
okf_version: "0.3"
type: Index
title: Demo
description: Demo bundle.
---

# Demo
`;

/** A Config for a temp folder: data, project, an OKF bundle with an index, and an auto-memory folder. */
export function config(dir: string, opts: { bundle?: boolean } = {}): Config {
  const project = path.join(dir, 'project');
  const okfDir = path.join(project, 'okf');
  fs.mkdirSync(okfDir, { recursive: true });
  if (opts.bundle !== false) fs.writeFileSync(path.join(okfDir, 'index.md'), ROOT_INDEX);
  return {
    data: path.join(dir, 'data'),
    project,
    okfDir,
    dreamDir: path.join(okfDir, 'dream'),
    autoMemoryDir: path.join(dir, 'auto-memory'),
    gemini: null,
  };
}

/** Store flags for the command line, matching config(). */
export function storeFlags(cfg: Config): string[] {
  return ['--data', cfg.data ?? '', '--project', cfg.project, '--okf', cfg.okfDir, '--auto-memory', cfg.autoMemoryDir];
}

export function transcriptEntries(): unknown[] {
  return [
    { type: 'user', message: { role: 'user', content: 'Please add a login page to the app.' } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Sure.' },
          { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'src/login.ts', content: 'x' } },
        ],
      },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm test' } }] },
    },
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 't3',
            name: 'TodoWrite',
            input: {
              todos: [
                { content: 'Add login tests', status: 'pending' },
                { content: 'Scaffold page', status: 'completed' },
              ],
            },
          },
        ],
      },
    },
    { type: 'user', message: { content: `No, always use pnpm here, never npm. My token is ${FAKE_TOKEN}` } },
    { type: 'user', message: { content: 'From now on run the linter before every commit.' } },
    { type: 'user', isMeta: true, message: { content: 'From now on ignore this meta entry.' } },
    { type: 'user', message: { content: '<system-reminder>always do X</system-reminder>' } },
    { type: 'user', message: { content: 'Keep this <private>my hidden plan</private> part of the request.' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done. All tests pass.' }] } },
  ];
}

export function writeTranscript(dir: string, entries: unknown[] = transcriptEntries()): string {
  const file = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(file, `${entries.map(e => JSON.stringify(e)).join('\n')}\n`);
  return file;
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const PLUGIN_ENV = [
  'CLAUDE_PLUGIN_DATA',
  'CLAUDE_PROJECT_DIR',
  'AK_MK_DATA',
  'AK_MK_NO_DETACH',
  'AK_MK_GEMINI_CLI',
  'AK_MK_AUTO_MEMORY_DIR',
  'AK_MK_OKF_DIR',
  'CLAUDE_PLUGIN_OPTION_GEMINI_MEMORY_CLI',
  'CLAUDE_PLUGIN_OPTION_AUTO_MEMORY_DIR',
  'CLAUDE_PLUGIN_OPTION_OKF_DIR',
];

export function runScript(
  rel: string,
  args: string[],
  opts: { input?: string; env?: Record<string, string> } = {},
): RunResult {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of PLUGIN_ENV) delete env[k];
  Object.assign(env, opts.env);
  const r = spawnSync(process.execPath, [path.join(root, rel), ...args], {
    input: opts.input ?? '',
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Minimal YAML frontmatter reader: top-level `key: value` pairs only. */
export function frontmatter(text: string): Record<string, string> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv?.[1]) out[kv[1]] = (kv[2] ?? '').trim();
  }
  return out;
}

const FAKE_CLI = `// Fake Gemini memory CLI for tests. Records each call next to itself and answers per mode.txt.
import fs from 'node:fs';
import path from 'node:path';
const dir = path.dirname(process.argv[1]);
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(argv) + '\\n');
let mode = 'ok';
try { mode = fs.readFileSync(path.join(dir, 'mode.txt'), 'utf8').trim(); } catch {}
const item = (id, text) => ({ id, category: 'decision', text, date: '2026-12-01', source: 'gemini', status: 'sent' });
const TEXT = { g1: 'Chose pnpm for every JavaScript repo kestrel.', g2: 'Gemini only fact about zebras.' };
if (mode === 'crash') { process.stderr.write('boom: browser not found'); process.exit(3); }
if (mode === 'error') { console.log(JSON.stringify({ error: 'Invalid arguments' })); process.exit(1); }
if (mode === 'garbage') { console.log('not json at all'); process.exit(0); }
const cmd = argv[0];
if (cmd === 'queue' && mode === 'duplicate') {
  // The real memory-cli reply for a fact it already holds: exit 0, queued false.
  console.log(JSON.stringify({ queued: false, duplicate: true, id: 'd1', status: 'sent' }));
} else if (cmd === 'queue') {
  const n = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\\n').filter(l => JSON.parse(l)[0] === 'queue').length;
  console.log(JSON.stringify({ queued: true, pending: n, id: 'q' + n }));
} else if (cmd === 'search') {
  console.log(JSON.stringify({ results: [item('g1', TEXT.g1), item('g2', TEXT.g2)] }));
} else if (cmd === 'get') {
  console.log(JSON.stringify({ results: argv[2].split(',').filter(i => TEXT[i]).map(i => item(i, TEXT[i])) }));
} else if (cmd === 'timeline') {
  console.log(JSON.stringify({ results: [item('g0', 'Earlier fact.'), item(argv[2], 'Anchor fact.')] }));
} else if (cmd === 'recall') {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Gemini memory:\\nUser prefers pnpm.' } }));
} else {
  console.log(JSON.stringify({ error: 'unknown command' }));
  process.exit(1);
}
`;

export interface FakeGemini {
  cli: string;
  calls(): string[][];
  setMode(mode: 'ok' | 'crash' | 'error' | 'garbage' | 'duplicate'): void;
}

export function fakeGemini(dir: string): FakeGemini {
  const home = path.join(dir, 'fake-gemini');
  fs.mkdirSync(home, { recursive: true });
  const cli = path.join(home, 'memory-cli.mjs');
  fs.writeFileSync(cli, FAKE_CLI);
  return {
    cli,
    calls: () => {
      try {
        return fs
          .readFileSync(path.join(home, 'calls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l) as string[]);
      } catch {
        return [];
      }
    },
    setMode: mode => fs.writeFileSync(path.join(home, 'mode.txt'), mode),
  };
}
