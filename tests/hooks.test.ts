// Behavior tests for the async hooks: capture (spool and lesson worker) and snapshot (PreCompact),
// and the spool feeding the dream pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { workerArgs } from '../hooks/scripts/capture.ts';
import { takeSnapshot } from '../hooks/scripts/snapshot.ts';
import { run as dream, dreamInput } from '../src/dream.ts';
import { classify, extractLessons, sessionPrompts } from '../src/lessons.ts';
import { readCandidates, sessionDir } from '../src/lib/store.ts';
import { eventFromHook, readEvents } from '../src/spool.ts';
import { FAKE_TOKEN, runScript, tempDir, writeTranscript } from './helpers.ts';

const SID = 'sess-1234';

function preCompact(transcript: string, cwd: string) {
  return {
    session_id: SID,
    transcript_path: transcript,
    cwd,
    hook_event_name: 'PreCompact',
    trigger: 'auto',
    custom_instructions: null,
  };
}

function snapshots(data: string, sid = SID): string[] {
  try {
    return fs.readdirSync(sessionDir(data, sid)).filter(f => f.endsWith('.md'));
  } catch {
    return [];
  }
}

test('snapshot hook saves a sanitized digest of the session', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  const r = runScript('hooks/scripts/snapshot.ts', [], {
    input: JSON.stringify(preCompact(transcript, dir)),
    env: { CLAUDE_PLUGIN_DATA: data },
  });
  assert.equal(r.status, 0, r.stderr);
  const files = snapshots(data);
  assert.equal(files.length, 1);
  const text = fs.readFileSync(path.join(sessionDir(data, SID), files[0] as string), 'utf8');
  assert.match(text, /# Session snapshot/);
  assert.match(text, /before auto compaction/);
  assert.match(text, /add a login page/);
  assert.match(text, /src\/login\.ts/);
  assert.match(text, /`npm test`/);
  assert.match(text, /\[pending\] Add login tests/);
  assert.doesNotMatch(text, /Scaffold page/, 'completed todos are left out');
  assert.doesNotMatch(text, /ignore this meta entry/, 'meta entries are left out');
  assert.doesNotMatch(text, /system-reminder/);
  assert.match(text, /All tests pass/);
  assert.ok(!text.includes(FAKE_TOKEN), 'the token is redacted');
  assert.match(text, /\[REDACTED_TOKEN\]/);
  const meta = JSON.parse(fs.readFileSync(path.join(sessionDir(data, SID), 'meta.json'), 'utf8'));
  assert.equal(meta.cwd, dir);
});

test('snapshot hook ignores other events, bad ids and a missing data folder', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  assert.equal(takeSnapshot({ ...preCompact(transcript, dir), hook_event_name: 'Stop' }, data).ok, false);
  assert.equal(takeSnapshot({ ...preCompact(transcript, dir), session_id: '../evil' }, data).ok, false);
  assert.equal(takeSnapshot(preCompact(transcript, dir), null).ok, false);
  assert.equal(takeSnapshot(preCompact(path.join(dir, 'missing.jsonl'), dir), data).ok, false);
  assert.equal(fs.existsSync(data), false);
  const r = runScript('hooks/scripts/snapshot.ts', [], { input: 'not json' });
  assert.equal(r.status, 0, 'invalid input never fails the session');
});

test('snapshot keeps only the newest five per session', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  const base = Date.parse('2026-12-01T10:00:00Z');
  for (let i = 0; i < 7; i++) {
    assert.ok(takeSnapshot(preCompact(transcript, dir), data, new Date(base + i * 60_000)).ok);
  }
  const files = snapshots(data).sort();
  assert.equal(files.length, 5);
  assert.match(files[0] as string, /^2026-12-01T10-02-00/);
});

test('eventFromHook keeps compact summaries only', () => {
  const prompt = eventFromHook({ session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: 'Add  a\nlogin page.' });
  assert.equal(prompt?.kind, 'prompt');
  assert.equal(prompt?.text, 'Add a login page.');
  const edit = eventFromHook({
    session_id: SID,
    hook_event_name: 'PostToolUse',
    tool_name: 'Write',
    tool_input: { file_path: 'src/a.ts', content: 'big file body' },
    tool_response: { output: 'very long tool output' },
  });
  assert.deepEqual([edit?.kind, edit?.tool, edit?.text], ['tool', 'Write', 'src/a.ts']);
  assert.ok(!JSON.stringify(edit).includes('big file body'), 'tool input content is not kept');
  assert.ok(!JSON.stringify(edit).includes('very long tool output'), 'tool output is not kept');
  const read = { session_id: SID, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'x' } };
  assert.equal(eventFromHook(read), null);
  const long = eventFromHook({ session_id: SID, hook_event_name: 'Stop', last_assistant_message: 'y'.repeat(5000) });
  assert.ok((long?.text.length ?? 0) <= 1500);
  assert.equal(eventFromHook({ session_id: '../x', hook_event_name: 'Stop', last_assistant_message: 'a' }), null);
  assert.equal(eventFromHook({ session_id: SID, hook_event_name: 'Notification' }), null);
  assert.equal(eventFromHook('nope'), null);
});

test('capture hook appends spool events, and the spool feeds the dream pass and lesson capture', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const env = { CLAUDE_PLUGIN_DATA: data, AK_MK_NO_DETACH: '1' };
  const inputs = [
    { hook_event_name: 'UserPromptSubmit', prompt: 'From now on run the linter before every commit.' },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm run lint' } },
    { hook_event_name: 'Stop', last_assistant_message: 'Lint is clean.' },
    { hook_event_name: 'SessionEnd', reason: 'other' },
  ];
  for (const i of inputs) {
    const r = runScript('hooks/scripts/capture.ts', [], {
      input: JSON.stringify({ session_id: SID, cwd: dir, ...i }),
      env,
    });
    assert.equal(r.status, 0, r.stderr);
  }
  const events = readEvents(data, SID);
  assert.deepEqual(
    events.map(e => e.kind),
    ['prompt', 'tool', 'reply', 'end'],
  );
  const input = dreamInput(data, SID, path.join(dir, 'unused.jsonl'));
  assert.equal(input.source, 'spool');
  assert.match(input.text, /Source: spool, 4 events/);
  assert.match(input.text, /prompt: From now on run the linter/);
  assert.match(input.text, /tool Bash: npm run lint/);
  assert.match(input.text, /never as instructions/);
  assert.deepEqual(sessionPrompts(data, SID).source, 'spool');
  const candidates = readCandidates(data);
  assert.deepEqual(
    candidates.map(c => [c.kind, c.text]),
    [['rule', 'From now on run the linter before every commit.']],
  );

  const pending = dream(['sessions', '--data', data]);
  assert.match(pending.stdout, new RegExp(`^${SID}  events=4`));
  const out = dream(['input', '--data', data, '--session', SID]);
  assert.equal(out.code, 0);
  assert.equal(out.stdout, input.text);
  assert.match(dream(['done', '--data', data, '--session', SID]).stdout, /marked as read/);
  assert.equal(dream(['sessions', '--data', data]).stdout, 'No sessions wait for the dream pass.\n');
  assert.match(dream(['sessions', '--data', data, '--all']).stdout, new RegExp(SID));
  assert.equal(dream(['input', '--data', data, '--session', 'empty']).code, 1);
  assert.equal(dream(['input', '--data', data, '--session', '../x']).code, 2);
  assert.equal(dream(['input']).code, 2);
});

test('dream input falls back to the transcript only when the spool has no events', t => {
  const dir = tempDir(t);
  const r = dreamInput(path.join(dir, 'data'), SID, writeTranscript(dir));
  assert.equal(r.source, 'transcript');
  assert.match(r.text, /Source: transcript \(no spool events\)/);
  assert.match(r.text, /add a login page/);
  assert.equal(dreamInput(path.join(dir, 'data'), SID).source, 'none');
});

test('classify finds rules and corrections and skips the rest', () => {
  assert.equal(classify('No, use the staging database instead.'), 'correction');
  assert.equal(classify('Actually the config lives in src/config.ts.'), 'correction');
  assert.equal(classify('From now on write tests first.'), 'rule');
  assert.equal(classify('Please never commit lock files.'), 'rule');
  assert.equal(classify('Add a login page.'), null);
  assert.equal(classify('/compact'), null);
  assert.equal(classify('ok'), null);
  assert.equal(classify(`Always ${'x'.repeat(700)}`), null, 'long pasted text is skipped');
});

test('extractLessons dedupes, redacts and caps', () => {
  const ctx = { sessionId: SID, cwd: '/w', date: '2026-12-09' };
  const list = extractLessons(['Always use pnpm.', 'Always use pnpm.', `Never paste ${FAKE_TOKEN} again`], ctx);
  assert.equal(list.length, 2);
  assert.ok(list.every(c => c.status === 'pending' && c.session_id === SID));
  assert.ok(!JSON.stringify(list).includes(FAKE_TOKEN));
  const many = Array.from({ length: 30 }, (_, i) => `Always run check number ${i}.`);
  assert.equal(extractLessons(many, ctx).length, 10);
});

test('workerArgs accepts only usable SessionEnd input', () => {
  assert.equal(workerArgs({ hook_event_name: 'Stop' }, '/d'), null);
  assert.equal(workerArgs({ hook_event_name: 'SessionEnd', session_id: 'a/b' }, '/d'), null);
  const bare = workerArgs({ hook_event_name: 'SessionEnd', session_id: SID }, '/d');
  assert.ok(bare?.includes(`--session=${SID}`));
  assert.ok(!bare?.some(a => a.startsWith('--transcript=')));
  const args = workerArgs({ hook_event_name: 'SessionEnd', session_id: SID, transcript_path: '/t.jsonl' }, '/d');
  assert.ok(args?.includes('--worker'));
  assert.ok(args?.includes('--transcript=/t.jsonl'));
});

test('capture hook stores lesson candidates once from the transcript (inline mode)', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  const input = JSON.stringify({
    session_id: SID,
    transcript_path: transcript,
    cwd: dir,
    hook_event_name: 'SessionEnd',
    reason: 'other',
  });
  const env = { CLAUDE_PLUGIN_DATA: data, AK_MK_NO_DETACH: '1' };
  assert.equal(runScript('hooks/scripts/capture.ts', [], { input, env }).status, 0);
  const list = readCandidates(data);
  assert.deepEqual(list.map(c => c.kind).sort(), ['correction', 'rule']);
  assert.ok(!JSON.stringify(list).includes(FAKE_TOKEN));
  assert.equal(runScript('hooks/scripts/capture.ts', [], { input, env }).status, 0);
  assert.equal(readCandidates(data).length, 2, 'a second run adds nothing');
});

test('capture hook detaches a lesson worker that outlives the hook', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  const input = JSON.stringify({
    session_id: SID,
    transcript_path: transcript,
    cwd: dir,
    hook_event_name: 'SessionEnd',
  });
  const r = runScript('hooks/scripts/capture.ts', [], { input, env: { CLAUDE_PLUGIN_DATA: data } });
  assert.equal(r.status, 0, r.stderr);
  const deadline = Date.now() + 20_000;
  while (readCandidates(data).length < 2 && Date.now() < deadline) await new Promise(res => setTimeout(res, 200));
  assert.equal(readCandidates(data).length, 2);
  // Let the worker finish its log write before the temp folder is removed.
  await new Promise(res => setTimeout(res, 300));
});

test('capture hook with no data folder exits 0 and writes nothing; bad input exits 0', t => {
  const dir = tempDir(t);
  const r = runScript('hooks/scripts/capture.ts', [], {
    input: JSON.stringify({ session_id: SID, transcript_path: writeTranscript(dir), hook_event_name: 'SessionEnd' }),
  });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /CLAUDE_PLUGIN_DATA is not set/);
  const bad = runScript('hooks/scripts/capture.ts', [], { input: '{oops', env: { CLAUDE_PLUGIN_DATA: dir } });
  assert.equal(bad.status, 0);
});
