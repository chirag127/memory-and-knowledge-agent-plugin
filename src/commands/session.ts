// Session commands: resume, save, list and prune the snapshots and handoff notes in the data folder.
// Pass --data "${CLAUDE_PLUGIN_DATA}", because the Bash tool does not export it.
import fs from 'node:fs';
import path from 'node:path';
import { sanitize } from '../lib/privacy.ts';
import {
  handoffFile,
  hasHandoff,
  latestSessionForCwd,
  latestSnapshot,
  listSessions,
  pruneSessions,
  readMeta,
  resolveDataDir,
  sessionDir,
  validSid,
  writeMeta,
} from '../lib/store.ts';
import { errText, fail, flag, type Out, ok, parseArgs, readStdin, writeAtomic } from '../lib/util.ts';
import { pruneSpool } from '../spool.ts';

export const USAGE = `Usage: node cli.ts session <command> --data <dir> [options]
  resume [--session <id>] [--cwd <dir>]            print the newest snapshot and handoff note
  save --session <id> --cwd <dir> [--file <path>]  save a handoff note from --file or stdin
  list                                             list saved sessions, newest first
  prune [--days 14]                                remove sessions and spool files not touched for N days
`;

function resume(data: string, sid: string | null, cwd: string): Out {
  let target: string | null = null;
  if (sid && (latestSnapshot(data, sid) || hasHandoff(data, sid))) target = sid;
  target ??= latestSessionForCwd(data, cwd);
  if (!target) {
    return { code: 1, stdout: `No saved session found for this session or for folder ${cwd}.\n`, stderr: '' };
  }
  const snap = latestSnapshot(data, target);
  const handoffPath = handoffFile(data, target);
  const handoff = hasHandoff(data, target) ? fs.readFileSync(handoffPath, 'utf8').trim() : '';
  const meta = readMeta(sessionDir(data, target));
  const parts = [
    `Session ${target}${target === sid ? ' (this session)' : ''}, folder ${meta?.cwd || 'unknown'}`,
    `Snapshot: ${snap ? snap.path : 'none'}`,
    `Handoff note: ${handoff ? handoffPath : 'none'}`,
  ];
  if (snap) parts.push('', fs.readFileSync(snap.path, 'utf8').trim());
  if (handoff) parts.push('', '## Handoff note', '', handoff);
  return ok(`${parts.join('\n')}\n`);
}

async function save(
  data: string,
  sid: string | null,
  cwd: string,
  file: string | undefined,
  stdin: () => Promise<string>,
): Promise<Out> {
  if (!sid) return fail(2, 'save needs a valid --session id\n');
  const text = sanitize(file ? fs.readFileSync(file, 'utf8') : await stdin()).trim();
  if (!text) return fail(2, 'the handoff note is empty\n');
  const dir = sessionDir(data, sid);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'handoff.md');
  writeAtomic(target, `${text}\n`);
  const prev = readMeta(dir);
  writeMeta(dir, { session_id: sid, cwd: cwd || prev?.cwd || '', updated: new Date().toISOString() });
  return ok(`Saved handoff note: ${target}\n`);
}

function list(data: string): Out {
  const rows = listSessions(data);
  if (rows.length === 0) return ok('No saved sessions.\n');
  const lines = rows.map(
    r => `${r.latest ?? '-'}  ${r.sessionId}  snapshots=${r.count}  handoff=${r.hasHandoff ? 'yes' : 'no'}  ${r.cwd}`,
  );
  return ok(`${lines.join('\n')}\n`);
}

export async function run(argv: string[], stdin: () => Promise<string> = readStdin): Promise<Out> {
  const args = parseArgs(argv);
  const cmd = args.positional[0];
  const data = resolveDataDir(flag(args, 'data'));
  if (!cmd || !data) return fail(2, USAGE);
  const sid = validSid(flag(args, 'session'));
  const cwd = flag(args, 'cwd') ?? process.cwd();
  try {
    switch (cmd) {
      case 'resume':
        return resume(data, sid, cwd);
      case 'save':
        return await save(data, sid, flag(args, 'cwd') ?? '', flag(args, 'file'), stdin);
      case 'list':
        return list(data);
      case 'prune': {
        const days = Number(flag(args, 'days') ?? 14);
        if (!Number.isFinite(days) || days <= 0) return fail(2, '--days must be a positive number\n');
        const sessions = pruneSessions(data, days);
        const spool = pruneSpool(data, days);
        return ok(`Removed ${sessions} old sessions and ${spool} old spool files.\n`);
      }
      default:
        return fail(2, USAGE);
    }
  } catch (e) {
    return fail(1, `session ${cmd} failed: ${errText(e)}\n`);
  }
}
