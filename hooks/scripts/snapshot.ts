// PreCompact hook (async). Saves a snapshot of the session before compaction, so details the summary drops
// can be read back with the save-and-resume-session skill. Writes only under the plugin data folder. All
// text passes the privacy module. Never fails the session.
import { sanitize } from '../../src/lib/privacy.ts';
import { pruneSessions, resolveDataDir, validSid, writeSnapshot } from '../../src/lib/store.ts';
import { type Digest, digest, parseEntries, readTailLines } from '../../src/lib/transcript.ts';
import { appendLog, clip, errText, isRec, oneLine, readStdinJson, str } from '../../src/lib/util.ts';

export interface SnapshotInfo {
  sessionId: string;
  transcriptPath: string;
  cwd: string;
  trigger: string;
  customInstructions: string;
}

function section(title: string, items: string[]): string[] {
  return ['', `## ${title}`, '', ...(items.length > 0 ? items : ['- none'])];
}

/** One field: sanitized first, then clipped, so a clip never cuts a private block or a token in half. */
const field = (text: string, max: number) => clip(oneLine(sanitize(text)), max);

/** Renders the snapshot as Markdown. All text passes through the privacy module before it is clipped. */
export function render(d: Digest, info: SnapshotInfo, now: Date): string {
  const lines = [
    '# Session snapshot',
    '',
    `- Session: ${info.sessionId}`,
    `- Taken: ${now.toISOString()} (before ${info.trigger || 'unknown'} compaction)`,
    `- Folder: ${info.cwd || 'unknown'}`,
    `- Transcript: ${info.transcriptPath}`,
  ];
  if (info.customInstructions.trim()) {
    lines.push(...section('Compact instructions', [field(info.customInstructions, 1000)]));
  }
  const last = sanitize(d.lastAssistant).trim();
  lines.push(
    ...section(
      'Recent requests (newest last)',
      d.prompts.map((p, i) => `${i + 1}. ${field(p, 1200)}`),
    ),
    ...section(
      'Open tasks',
      d.todos.map(t => `- ${field(t, 300)}`),
    ),
    ...section(
      'Files changed (newest last)',
      d.files.map(f => `- ${field(f, 500)}`),
    ),
    ...section(
      'Recent commands',
      d.commands.map(c => `- \`${field(c, 300).replace(/`/g, "'")}\``),
    ),
    ...section('Last reply (excerpt)', last ? [clip(last, 2000)] : []),
  );
  return `${sanitize(lines.join('\n'))}\n`;
}

export interface SnapshotResult {
  ok: boolean;
  file?: string;
  reason?: string;
}

export function takeSnapshot(input: unknown, data: string | null, now = new Date()): SnapshotResult {
  if (!isRec(input) || input.hook_event_name !== 'PreCompact') return { ok: false, reason: 'not a PreCompact event' };
  const sid = validSid(input.session_id);
  if (!sid) return { ok: false, reason: 'missing or invalid session_id' };
  if (!data) return { ok: false, reason: 'no data folder (CLAUDE_PLUGIN_DATA is not set)' };
  const transcriptPath = str(input.transcript_path) ?? '';
  if (!transcriptPath) return { ok: false, reason: 'no transcript_path' };
  const info: SnapshotInfo = {
    sessionId: sid,
    transcriptPath,
    cwd: str(input.cwd) ?? '',
    trigger: str(input.trigger) ?? '',
    customInstructions: str(input.custom_instructions) ?? '',
  };
  let d: Digest;
  try {
    d = digest(parseEntries(readTailLines(transcriptPath)));
  } catch (e) {
    return { ok: false, reason: `transcript not readable: ${errText(e)}` };
  }
  const file = writeSnapshot(data, sid, info.cwd, render(d, info, now), now);
  pruneSessions(data, undefined, now);
  return { ok: true, file };
}

if (import.meta.main) {
  const data = resolveDataDir();
  try {
    const r = takeSnapshot(await readStdinJson(), data);
    if (data) appendLog(data, r.ok ? `snapshot saved: ${r.file}` : `snapshot skipped: ${r.reason}`);
    if (!r.ok) process.stderr.write(`memory snapshot skipped: ${r.reason}\n`);
  } catch (e) {
    if (data) appendLog(data, `snapshot failed: ${errText(e)}`);
    process.stderr.write(`memory snapshot failed: ${errText(e)}\n`);
  }
  process.exitCode = 0;
}
