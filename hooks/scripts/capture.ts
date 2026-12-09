// Async capture hook for UserPromptSubmit, PostToolUse, Stop and SessionEnd. It appends one compact,
// privacy-stripped event to the spool and returns. At SessionEnd it also starts a detached worker that
// collects lesson candidates, because Claude Code may exit before an async SessionEnd hook finishes.
// It never blocks and never fails the session. Run it by hand with --transcript to scan a file.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { captureLessons } from '../../src/lessons.ts';
import { resolveDataDir, validSid } from '../../src/lib/store.ts';
import { type Args, appendLog, errText, flag, isRec, parseArgs, readStdinJson, str } from '../../src/lib/util.ts';
import { appendEvent, eventFromHook, pruneSpool } from '../../src/spool.ts';

/** Worker arguments for a SessionEnd input, or null when the input is not usable. */
export function workerArgs(input: unknown, data: string): string[] | null {
  if (!isRec(input) || input.hook_event_name !== 'SessionEnd') return null;
  const sid = validSid(input.session_id);
  if (!sid) return null;
  const transcript = str(input.transcript_path);
  return [
    '--worker',
    `--data=${data}`,
    `--session=${sid}`,
    ...(transcript ? [`--transcript=${transcript}`] : []),
    `--cwd=${str(input.cwd) ?? ''}`,
  ];
}

/** Collects lesson candidates for one session. Returns the exit code. */
export function runWorker(args: Args, out: (s: string) => void = s => process.stdout.write(s)): number {
  const data = resolveDataDir(flag(args, 'data'));
  const transcript = flag(args, 'transcript');
  const sid = validSid(flag(args, 'session')) ?? 'manual';
  if (!data || (!transcript && sid === 'manual')) {
    process.stderr.write(
      'Usage: node capture.ts --transcript <file.jsonl> [--session <id>] [--cwd <dir>] [--data <dir>]\n',
    );
    return 2;
  }
  try {
    const r = captureLessons(data, sid, transcript, flag(args, 'cwd') ?? '');
    appendLog(data, `lessons from ${sid} (${r.source}): found ${r.found}, added ${r.added}`);
    out(`found ${r.found} lesson candidates, added ${r.added} new\n`);
    return 0;
  } catch (e) {
    appendLog(data, `lesson capture failed for ${sid}: ${errText(e)}`);
    process.stderr.write(`lesson capture failed: ${errText(e)}\n`);
    return 1;
  }
}

export function hookMain(input: unknown, data: string | null, detach = process.env.AK_MK_NO_DETACH !== '1'): void {
  if (!data) {
    process.stderr.write('memory capture: CLAUDE_PLUGIN_DATA is not set; nothing captured\n');
    return;
  }
  const ev = eventFromHook(input);
  if (ev) appendEvent(data, ev);
  const worker = workerArgs(input, data);
  if (!worker) return;
  pruneSpool(data);
  if (!detach) {
    runWorker(parseArgs(worker), () => {});
    return;
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...worker], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', e => appendLog(data, `lesson worker could not start: ${errText(e)}`));
  child.unref();
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.has('worker') || args.flags.has('transcript')) {
    process.exitCode = runWorker(args);
  } else {
    const data = resolveDataDir();
    try {
      hookMain(await readStdinJson(), data);
    } catch (e) {
      if (data) appendLog(data, `capture failed: ${errText(e)}`);
      process.stderr.write(`memory capture skipped: ${errText(e)}\n`);
    }
    process.exitCode = 0;
  }
}
