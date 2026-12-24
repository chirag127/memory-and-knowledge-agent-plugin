// The shared privacy module, and proof that every writer runs it: capture, snapshots, handoff notes,
// dream input and lesson notes, OKF decisions, auto-memory, the fact queue, lesson candidates,
// the decision log and the scrub command. The Gemini writer is tested in gemini.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { takeSnapshot } from '../hooks/scripts/snapshot.ts';
import { appendDecisionLog } from '../src/commands/lessons.ts';
import { run as session } from '../src/commands/session.ts';
import { dreamInput } from '../src/dream.ts';
import { extractLessons } from '../src/lessons.ts';
import {
  hasSecret,
  redactSecrets,
  rejectReason,
  sanitize,
  screenFact,
  scrubFile,
  stripPrivateBlocks,
} from '../src/lib/privacy.ts';
import { handoffFile } from '../src/lib/store.ts';
import { appendEvent, eventFromHook, readEvents } from '../src/spool.ts';
import { writeMemory } from '../src/stores/auto-memory.ts';
import { writeLesson } from '../src/stores/dream-notes.ts';
import { queueFact, RejectError, readQueue } from '../src/stores/fact-queue.ts';
import { writeDecision } from '../src/stores/okf.ts';
import { config, FAKE_TOKEN, runScript, tempDir, writeTranscript } from './helpers.ts';

const SECRET_NOTE = `Keep <private>the vault code 4471</private> this. Key ${FAKE_TOKEN}.`;

test('stripPrivateBlocks removes balanced blocks, nested ones too', () => {
  assert.equal(stripPrivateBlocks('a <private>b</private> c'), 'a  c');
  assert.equal(stripPrivateBlocks('a <private>b <private>c</private> d</private> e'), 'a  e');
  assert.equal(stripPrivateBlocks('x<system-reminder>do this</system-reminder>y'), 'xy');
  assert.equal(stripPrivateBlocks('x<system-instruction>s</system-instruction>y'), 'xy');
  assert.equal(stripPrivateBlocks('x<persisted-output>big</persisted-output>y'), 'xy');
  assert.equal(stripPrivateBlocks('x<command-name>/foo</command-name>y'), 'xy');
  assert.equal(stripPrivateBlocks('x<private reason="pii">p</private>y'), 'xy');
  assert.equal(stripPrivateBlocks('x<PRIVATE>p</PRIVATE>y'), 'xy');
});

test('stripPrivateBlocks leaves unclosed, stray and mis-nested tags alone', () => {
  assert.equal(stripPrivateBlocks('use a <private> tag to hide text'), 'use a <private> tag to hide text');
  assert.equal(stripPrivateBlocks('a </private> b'), 'a </private> b');
  assert.equal(stripPrivateBlocks('if a < b then c'), 'if a < b then c');
  assert.equal(stripPrivateBlocks('no tags here'), 'no tags here');
  // Mis-nested: the private block closes over the open system-reminder, which is dropped with it.
  assert.equal(
    stripPrivateBlocks('a <private>b <system-reminder>c</private> d</system-reminder> e'),
    'a  d</system-reminder> e',
  );
});

test('secret screen redacts in captured text and refuses facts', () => {
  assert.equal(redactSecrets(`token ${FAKE_TOKEN}`), 'token [REDACTED_TOKEN]');
  assert.equal(redactSecrets('password: hunter2prod'), 'password: [REDACTED]');
  assert.ok(hasSecret(`x ${FAKE_TOKEN}`));
  assert.equal(sanitize(SECRET_NOTE), 'Keep  this. Key [REDACTED_TOKEN].');
  assert.deepEqual(screenFact('Prefers <private>x</private> pnpm.'), { ok: true, text: 'Prefers pnpm.' });
  assert.deepEqual(screenFact('<private>all of it</private>'), { ok: false, reason: 'the fact is entirely private' });
  assert.equal(screenFact(`deploy ${FAKE_TOKEN}`).ok, false);
  assert.equal(rejectReason('Uses Postgres 17 in production.'), null);
  assert.match(rejectReason('') ?? '', /empty/);
  assert.match(rejectReason('x'.repeat(501)) ?? '', /longer than/);
  assert.match(rejectReason('password: hunter2prod') ?? '', /secret/);
  assert.match(rejectReason('```ts\nconst a = 1;\n```') ?? '', /code/);
  assert.match(rejectReason('const a = 1;\nconst b = 2;') ?? '', /code/);
});

test('writer: spool capture strips private blocks and secrets, and skips an all-private prompt', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const ev = eventFromHook({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: SECRET_NOTE });
  assert.ok(ev);
  appendEvent(data, ev);
  const raw = fs.readFileSync(path.join(data, 'spool', 's1.jsonl'), 'utf8');
  assert.ok(!raw.includes('4471') && !raw.includes(FAKE_TOKEN), raw);
  assert.equal(readEvents(data, 's1')[0]?.text, 'Keep this. Key [REDACTED_TOKEN].');
  const hidden = { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '<private>all</private>' };
  assert.equal(eventFromHook(hidden), null);
  const reminder = { session_id: 's1', hook_event_name: 'Stop', last_assistant_message: `ok ${FAKE_TOKEN}` };
  assert.equal(eventFromHook(reminder)?.text, 'ok [REDACTED_TOKEN]');
});

test('writer: the capture hook process writes no secret to the spool', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const input = JSON.stringify({ session_id: 's2', hook_event_name: 'UserPromptSubmit', prompt: SECRET_NOTE });
  const r = runScript('hooks/scripts/capture.ts', [], { input, env: { CLAUDE_PLUGIN_DATA: data } });
  assert.equal(r.status, 0, r.stderr);
  const raw = fs.readFileSync(path.join(data, 'spool', 's2.jsonl'), 'utf8');
  assert.ok(!raw.includes('4471') && !raw.includes(FAKE_TOKEN));
});

test('writer: snapshots strip private blocks and secrets', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  const r = takeSnapshot(
    { session_id: 's3', transcript_path: transcript, cwd: dir, hook_event_name: 'PreCompact', trigger: 'auto' },
    data,
  );
  assert.ok(r.ok && r.file);
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(!text.includes(FAKE_TOKEN));
  assert.ok(!text.includes('my hidden plan'));
  assert.doesNotMatch(text, /system-reminder|always do X/);
});

test('writer: snapshots sanitize before clipping, so long blocks and cut tokens never leak', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const longPrivate = `<private>${'secret plan '.repeat(200)}</private>`;
  const longReminder = `<system-reminder>${'reminder words '.repeat(200)}</system-reminder>`;
  // Put the token so a 1200-character clip would cut it in half.
  const cutToken = `${'p'.repeat(1190)} ${FAKE_TOKEN}`;
  const entries = [
    { type: 'user', message: { content: `Start ${longPrivate} end of request.` } },
    { type: 'user', message: { content: `Hello ${longReminder} there.` } },
    { type: 'user', message: { content: cutToken } },
    { type: 'assistant', message: { content: [{ type: 'text', text: `Reply ${longPrivate} done.` }] } },
  ];
  const transcript = writeTranscript(dir, entries);
  const r = takeSnapshot(
    {
      session_id: 's3b',
      transcript_path: transcript,
      cwd: dir,
      hook_event_name: 'PreCompact',
      trigger: 'manual',
      custom_instructions: `Keep ${longPrivate} this.`,
    },
    data,
  );
  assert.ok(r.ok && r.file);
  const text = fs.readFileSync(r.file, 'utf8');
  assert.ok(!text.includes('secret plan'), 'private text leaked');
  assert.ok(!text.includes('reminder words'), 'system-reminder text leaked');
  assert.ok(!text.includes('<private>') && !text.includes('<system-reminder>'));
  assert.ok(!text.includes('ghp_'), 'part of a token leaked');
  assert.match(text, /Start end of request\./);
});

test('writer: handoff notes strip private blocks and secrets', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const r = await session(['save', '--data', data, '--session', 's4', '--cwd', dir], async () => SECRET_NOTE);
  assert.equal(r.code, 0, r.stderr);
  const note = fs.readFileSync(handoffFile(data, 's4'), 'utf8');
  assert.ok(!note.includes('4471') && !note.includes(FAKE_TOKEN));
});

test('writer: dream input from a transcript strips private blocks and secrets', t => {
  const dir = tempDir(t);
  const r = dreamInput(path.join(dir, 'data'), 's5', writeTranscript(dir));
  assert.equal(r.source, 'transcript');
  assert.ok(!r.text.includes(FAKE_TOKEN));
  assert.ok(!r.text.includes('my hidden plan'));
  assert.match(r.text, /Keep this part of the request/);
});

test('writer: dream lesson notes strip private blocks and refuse secrets', t => {
  const cfg = config(tempDir(t));
  const w = writeLesson(cfg.okfDir, cfg.dreamDir, {
    text: 'Run tests with <private>p</private> a timeout.',
    date: '2026-12-09',
  });
  assert.ok(!fs.readFileSync(w.file, 'utf8').includes('<private>'));
  assert.throws(
    () => writeLesson(cfg.okfDir, cfg.dreamDir, { text: `Use ${FAKE_TOKEN}`, date: '2026-12-09' }),
    /secret/,
  );
});

test('writer: OKF decision notes strip private blocks and refuse secrets', t => {
  const cfg = config(tempDir(t));
  const w = writeDecision(cfg.okfDir, {
    text: 'Use Postgres <private>budget 40k</private> for storage.',
    why: `Fast. ${FAKE_TOKEN}`,
    date: '2026-12-09',
  });
  const text = fs.readFileSync(w.file, 'utf8');
  assert.ok(!text.includes('40k') && !text.includes(FAKE_TOKEN));
  assert.throws(() => writeDecision(cfg.okfDir, { text: `Token ${FAKE_TOKEN}`, date: '2026-12-09' }), /secret/);
});

test('writer: auto-memory strips private blocks and refuses secrets', t => {
  const cfg = config(tempDir(t));
  const w = writeMemory(cfg.autoMemoryDir, { type: 'user', text: 'Prefers <private>x</private> tabs.' });
  assert.ok(!fs.readFileSync(w.file, 'utf8').includes('<private>'));
  assert.throws(() => writeMemory(cfg.autoMemoryDir, { type: 'user', text: `key ${FAKE_TOKEN}` }), /secret/);
  assert.equal(fs.readdirSync(cfg.autoMemoryDir).filter(f => f !== 'MEMORY.md').length, 1);
});

test('writer: auto-memory filenames do not expose private title text', t => {
  const cfg = config(tempDir(t));
  const w = writeMemory(cfg.autoMemoryDir, {
    type: 'user',
    text: 'Prefers tabs.',
    title: '<private>hidden marker</private> Tabs',
  });
  assert.equal(path.basename(w.file), 'user_tabs.md');
  assert.doesNotMatch(fs.readFileSync(path.join(cfg.autoMemoryDir, 'MEMORY.md'), 'utf8'), /hidden|marker|private/);
});

test('writer: dream filenames and headings do not expose private topic or note text', t => {
  const cfg = config(tempDir(t));
  const w = writeLesson(cfg.okfDir, cfg.dreamDir, {
    text: 'Use short deterministic checks.',
    topic: '<private>hidden topic</private> Testing',
    note: '<private>hidden note</private> Fast checks',
    date: '2026-12-24',
  });
  assert.equal(path.relative(cfg.dreamDir, w.file), path.join('testing', 'fast-checks.md'));
  for (const file of [w.file, path.join(cfg.dreamDir, 'index.md'), path.join(cfg.dreamDir, 'testing', 'index.md')]) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /hidden|private/);
  }
});

test('writer: the fact queue refuses secrets in text and in --replaces, and writes nothing', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  assert.throws(() => queueFact(data, { category: 'note', text: `key ${FAKE_TOKEN}` }, null), RejectError);
  assert.throws(
    () => queueFact(data, { category: 'correction', text: 'Use a vault.', replaces: `token ${FAKE_TOKEN}` }, null),
    RejectError,
  );
  assert.equal(fs.existsSync(path.join(data, 'memory', 'queue.jsonl')), false);
  queueFact(data, { category: 'note', text: 'Staging <private>host 10.0.0.9</private> rebuilds Mondays.' }, null);
  assert.equal(readQueue(data)[0]?.text, 'Staging rebuilds Mondays.');
});

test('writer: lesson candidates and the decision log are sanitized', t => {
  const dir = tempDir(t);
  const list = extractLessons(['Always use pnpm.', `Never paste ${FAKE_TOKEN} again`], {
    sessionId: 's',
    cwd: '/w',
    date: '2026-12-09',
  });
  assert.ok(!JSON.stringify(list).includes(FAKE_TOKEN));
  const log = path.join(dir, 'okf', 'decisions.md');
  appendDecisionLog(log, `- Dropped a lesson with ${FAKE_TOKEN}`);
  assert.ok(!fs.readFileSync(log, 'utf8').includes(FAKE_TOKEN));
});

test('writer: scrub cleans a note in place', t => {
  const file = path.join(tempDir(t), 'note.md');
  fs.writeFileSync(file, `# Note\n\n${SECRET_NOTE}\n`);
  assert.equal(scrubFile(file), true);
  assert.equal(scrubFile(file), false);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('4471') && !text.includes(FAKE_TOKEN));
  const r = runScript('src/cli.ts', ['scrub', '--file', file]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /clean: /);
});
