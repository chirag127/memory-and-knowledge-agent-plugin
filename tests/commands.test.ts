// Behavior tests for the command line: session, lesson gate, fact queue, remember and the MCP server.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { takeSnapshot } from '../hooks/scripts/snapshot.ts';
import { main as cli } from '../src/cli.ts';
import { judge, run as promote } from '../src/commands/lessons.ts';
import { run as resume } from '../src/commands/session.ts';
import { appendCandidates, type Candidate, readCandidates, sessionDir } from '../src/lib/store.ts';
import { handle, TOOLS } from '../src/mcp/server.ts';
import { run as queue, readQueue } from '../src/stores/fact-queue.ts';
import { config, FAKE_TOKEN, root, runScript, storeFlags, tempDir, writeTranscript } from './helpers.ts';

function snap(data: string, sid: string, cwd: string, transcript: string) {
  const input = { session_id: sid, transcript_path: transcript, cwd, hook_event_name: 'PreCompact', trigger: 'manual' };
  assert.ok(takeSnapshot(input, data).ok);
}

test('resume prints the snapshot and the handoff note of this session', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  snap(data, 's1', dir, writeTranscript(dir));
  const saved = await resume(
    ['save', '--data', data, '--session', 's1', '--cwd', dir],
    async () => 'Next step: add tests',
  );
  assert.equal(saved.code, 0, saved.stderr);
  const r = await resume(['resume', '--data', data, '--session', 's1', '--cwd', dir]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Session s1 \(this session\)/);
  assert.match(r.stdout, /# Session snapshot/);
  assert.match(r.stdout, /## Handoff note\n\nNext step: add tests/);
});

test('resume falls back to the newest session in the same folder', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const transcript = writeTranscript(dir);
  snap(data, 'old', dir, transcript);
  snap(data, 'other-folder', path.join(dir, 'elsewhere'), transcript);
  const r = await resume(['resume', '--data', data, '--session', 'new-session', '--cwd', dir]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^Session old,/);
  const none = await resume(['resume', '--data', data, '--session', 'x', '--cwd', path.join(dir, 'nowhere')]);
  assert.equal(none.code, 1);
  assert.match(none.stdout, /No saved session/);
});

test('save rejects empty notes and bad ids', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  assert.equal((await resume(['save', '--data', data, '--session', 's2'], async () => '  ')).code, 2);
  assert.equal((await resume(['save', '--data', data, '--session', '../x'], async () => 'note')).code, 2);
  assert.equal(
    (await resume(['save', '--data', data, '--session', 's2'], async () => '<private>all</private>')).code,
    2,
    'an all-private note is empty',
  );
});

test('list, prune and usage errors', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  snap(data, 's3', dir, writeTranscript(dir));
  const list = await resume(['list', '--data', data]);
  assert.match(list.stdout, /s3 {2}snapshots=1 {2}handoff=no/);
  assert.equal((await resume(['prune', '--data', data, '--days', '0'])).code, 2);
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  fs.utimesSync(sessionDir(data, 's3'), old, old);
  assert.match((await resume(['prune', '--data', data, '--days', '14'])).stdout, /Removed 1 old sessions and 0 old/);
  assert.equal((await resume(['resume'])).code, 2, 'no --data and no env is a usage error');
  assert.equal((await resume(['bogus', '--data', data])).code, 2);
});

test('cli.ts runs as a script', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const r = runScript('src/cli.ts', ['session', 'list', '--data', data]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'No saved sessions.\n');
  const q = runScript('src/cli.ts', ['list', '--data', data]);
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.stdout, /empty/);
  assert.equal(runScript('src/cli.ts', ['list']).status, 2);
  assert.equal(runScript('src/cli.ts', ['bogus']).status, 2);
});

function evalResult(over: { score?: number; delta?: number | null; partial?: boolean; error?: string | null } = {}) {
  const delta = over.delta === undefined ? 0.4 : over.delta;
  return {
    schemaVersion: 1,
    partial: over.partial ?? false,
    aggregates: {
      overallScore: over.score ?? 0.9,
      casesPassed: 1,
      casesTotal: 1,
      ...(delta === null ? {} : { meanDelta: delta }),
    },
    cases: [
      {
        name: 'case-a',
        aggregates: { score: over.score ?? 0.9, ...(delta === null ? {} : { delta }) },
        arms: { with: [{ error: over.error ?? null }], without: [{ error: null }] },
      },
    ],
  };
}

test('judge passes only on threshold and baseline delta', () => {
  assert.equal(judge(evalResult()).pass, true);
  assert.match(judge(evalResult({ score: 0.5 })).reasons.join(), /below the threshold/);
  assert.match(judge(evalResult({ delta: 0.05 })).reasons.join(), /delta \+0\.05 is below/);
  assert.match(judge(evalResult({ delta: -0.2 })).reasons.join(), /delta -0\.20/);
  assert.match(judge(evalResult({ delta: null })).reasons.join(), /no baseline delta/);
  assert.match(judge(evalResult({ partial: true })).reasons.join(), /partial run/);
  assert.match(judge(evalResult({ error: 'timed out after 300s' })).reasons.join(), /ended with an error/);
  assert.equal(judge(null).pass, false);
  assert.equal(judge({ ...evalResult(), schemaVersion: 2 }).pass, false);
  assert.equal(judge(evalResult({ score: 0.7 }), 0.6, 0.1).pass, true, 'custom thresholds apply');
});

function batchResult() {
  const arms = { with: [{ error: null }], without: [{ error: null }] };
  return {
    schemaVersion: 1,
    partial: false,
    aggregates: { overallScore: 0.85, meanDelta: 0.25, casesPassed: 1, casesTotal: 2 },
    cases: [
      { name: 'winner', aggregates: { score: 1, delta: 0.6 }, arms },
      { name: 'loser', aggregates: { score: 0.7, delta: -0.1 }, arms },
    ],
  };
}

test('judge gates the named case of a batched run, not the suite average', () => {
  const loser = judge(batchResult(), 0.8, 0.1, 'loser');
  assert.equal(loser.pass, false);
  assert.equal(loser.score, 0.7);
  assert.equal(loser.delta, -0.1);
  assert.match(loser.reasons.join(), /case loser: score 0\.70 is below the threshold/);
  assert.match(loser.reasons.join(), /case loser: delta -0\.10 is below/);
  const winner = judge(batchResult(), 0.8, 0.1, 'winner');
  assert.equal(winner.pass, true, winner.reasons.join());
  assert.equal(winner.score, 1);
  const all = judge(batchResult());
  assert.equal(all.pass, false, 'without --case every case must pass');
  assert.match(all.reasons.join(), /case loser/);
  assert.match(judge(batchResult(), 0.8, 0.1, 'missing').reasons.join(), /no case named missing/);
});

test('judge rejects aborted runs, missing arms and a missing partial field', () => {
  const aborted = evalResult();
  aborted.cases[0]?.arms.without.push({ error: null, aborted: { reason: 'mock call budget exceeded' } } as never);
  const a = judge(aborted);
  assert.equal(a.pass, false);
  assert.match(a.reasons.join(), /without-arm run was aborted \(mock call budget exceeded\)/);
  const noArms = evalResult() as { cases: Array<Record<string, unknown>> };
  delete noArms.cases[0]?.arms;
  const n = judge(noArms);
  assert.equal(n.pass, false);
  assert.match(n.reasons.join(), /no with-arm runs/);
  assert.match(n.reasons.join(), /no without-arm runs/);
  const empty = evalResult() as { cases: Array<Record<string, unknown>> };
  if (empty.cases[0]) empty.cases[0].arms = { with: [], without: [] };
  assert.equal(judge(empty).pass, false);
  const { partial: _drop, ...noPartial } = evalResult();
  const p = judge(noPartial);
  assert.equal(p.pass, false);
  assert.match(p.reasons.join(), /no partial field/);
});

function candidate(id: string): Candidate {
  return {
    id,
    session_id: 's',
    date: '2026-12-09',
    cwd: '/w',
    kind: 'rule',
    text: 'Always run lint first.',
    status: 'pending',
  };
}

test('gate promotes a winner and logs a loser', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  appendCandidates(data, [candidate('aaaa'), candidate('bbbb')]);
  const pass = path.join(dir, 'pass.json');
  const lose = path.join(dir, 'lose.json');
  fs.writeFileSync(pass, JSON.stringify(evalResult()));
  fs.writeFileSync(lose, JSON.stringify(evalResult({ delta: 0 })));
  const log = path.join(dir, 'repo', 'okf', 'decisions.md');
  const win = await promote([
    'gate',
    '--data',
    data,
    '--id',
    'aaaa',
    '--result',
    pass,
    '--target',
    'skills/lint',
    '--log',
    log,
  ]);
  assert.equal(win.code, 0, win.stderr);
  assert.match(win.stdout, /^PASS/);
  const loss = await promote(['gate', '--data', data, '--id', 'bbbb', '--result', lose, '--log', log]);
  assert.equal(loss.code, 1);
  assert.match(loss.stdout, /^FAIL/);
  const byId = new Map(readCandidates(data).map(c => [c.id, c]));
  assert.equal(byId.get('aaaa')?.status, 'promoted');
  assert.equal(byId.get('bbbb')?.status, 'dropped');
  const text = fs.readFileSync(log, 'utf8');
  assert.match(text, /^---\ntype: Reference/);
  assert.match(text, /Promoted lesson aaaa .* as skills\/lint/);
  assert.match(text, /Dropped lesson bbbb .*Why: delta \+0\.00 is below/);
  const decisions = fs
    .readFileSync(path.join(data, 'lessons', 'decisions.jsonl'), 'utf8')
    .trim()
    .split('\n');
  assert.equal(decisions.length, 2);
});

test('gate drops the losing case of a batch, needs --log and refuses lax thresholds', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  appendCandidates(data, [candidate('dddd'), candidate('eeee')]);
  const batch = path.join(dir, 'batch.json');
  fs.writeFileSync(batch, JSON.stringify(batchResult()));
  const loseRes = path.join(dir, 'lose.json');
  fs.writeFileSync(loseRes, JSON.stringify(evalResult({ score: 0, delta: -0.5 })));
  const log = path.join(dir, 'okf', 'decisions.md');
  const base = ['gate', '--data', data, '--result', batch, '--log', log];
  const loss = await promote([...base, '--id', 'dddd', '--case', 'loser']);
  assert.equal(loss.code, 1, loss.stdout);
  assert.match(loss.stdout, /^FAIL/);
  const win = await promote([...base, '--id', 'eeee', '--case', 'winner']);
  assert.equal(win.code, 0, win.stdout);
  assert.match(fs.readFileSync(log, 'utf8'), /Dropped lesson dddd .*case loser/);
  const lax = ['gate', '--data', data, '--id', 'dddd', '--result', loseRes, '--log', log];
  assert.equal((await promote([...lax, '--min-delta', '-1', '--threshold', '0'])).code, 2);
  assert.equal((await promote([...lax, '--min-delta', '0'])).code, 2, 'the lesson must beat the baseline');
  assert.equal((await promote([...lax, '--threshold', '0'])).code, 2);
  assert.equal((await promote([...lax, '--threshold', '1.5'])).code, 2);
  appendCandidates(data, [candidate('ffff')]);
  const noLog = await promote(['gate', '--data', data, '--id', 'ffff', '--result', batch, '--case', 'winner']);
  assert.equal(noLog.code, 2);
  assert.match(noLog.stderr, /--log/);
  assert.equal(new Map(readCandidates(data).map(c => [c.id, c])).get('ffff')?.status, 'pending');
});

test('gate, set and list handle bad input', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  appendCandidates(data, [candidate('cccc')]);
  assert.equal((await promote(['gate', '--data', data, '--id', 'zzzz', '--result', 'x.json'])).code, 2);
  assert.equal(
    (await promote(['gate', '--data', data, '--id', 'cccc', '--result', path.join(dir, 'no.json')])).code,
    2,
  );
  assert.equal(
    (await promote(['gate', '--data', data, '--id', 'cccc', '--result', 'x', '--threshold', 'abc'])).code,
    2,
  );
  assert.equal(
    (await promote(['set', '--data', data, '--id', 'cccc', '--status', 'promoted'])).code,
    2,
    'only the gate promotes',
  );
  const set = await promote(['set', '--data', data, '--id', 'cccc', '--status', 'absorbed', '--note', 'in AGENTS.md']);
  assert.equal(set.code, 0);
  assert.match((await promote(['list', '--data', data])).stdout, /cccc {2}absorbed/);
  assert.equal((await promote(['list', '--data', data, '--status', 'pending'])).stdout, 'No lesson candidates.\n');
});

test('scan finds candidates in a transcript', async t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const r = await promote(['scan', '--data', data, '--transcript', writeTranscript(dir)]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /found 2 lesson candidates, added 2 new/);
});

test('queue stores facts, dedupes and rejects unsafe text', t => {
  const dir = tempDir(t);
  const data = path.join(dir, 'data');
  const now = new Date('2026-12-09T08:00:00Z');
  const q = (args: string[]) => queue(['queue', '--data', data, ...args], now, {});
  const first = q(['--category', 'preference', '--text', 'Prefers pnpm over npm.']);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /Gemini store is off/);
  assert.match(q(['--category', 'preference', '--text', 'prefers  pnpm over npm']).stdout, /Already queued/);
  const fix = q([
    '--category',
    'correction',
    '--text',
    'Prefers bun.',
    '--replaces',
    'Prefers pnpm over npm.',
    '--session',
    's9',
  ]);
  assert.equal(fix.code, 0);
  const facts = readQueue(data);
  assert.equal(facts.length, 2);
  assert.deepEqual(facts[1], {
    date: '2026-12-09',
    category: 'correction',
    text: 'Prefers bun.',
    replaces: 'Prefers pnpm over npm.',
  });
  assert.equal(q(['--category', 'mood', '--text', 'x is y']).code, 2);
  const secret = q(['--category', 'note', '--text', `key ${FAKE_TOKEN}`]);
  assert.equal(secret.code, 1);
  assert.match(secret.stderr, /Not queued: .*secret/);
  assert.match(
    queue(['list', '--data', data, '--category', 'correction'], now, {}).stdout,
    /Prefers bun\. \(replaces: /,
  );
});

test("remember routes each type to its store, in today's formats", async t => {
  const dir = tempDir(t);
  const cfg = config(dir);
  const flags = storeFlags(cfg);
  const pref = await cli(['remember', '--type', 'preference', '--text', 'Prefers pnpm.', ...flags]);
  assert.equal(pref.code, 0, pref.stderr);
  const memFile = path.join(cfg.autoMemoryDir, 'user_prefers_pnpm.md');
  assert.match(
    fs.readFileSync(memFile, 'utf8'),
    /^---\nname: "Prefers pnpm\."\ndescription: "Prefers pnpm\."\ntype: user\n---\n\nPrefers pnpm\.\n$/,
  );
  assert.match(
    fs.readFileSync(path.join(cfg.autoMemoryDir, 'MEMORY.md'), 'utf8'),
    /- \[Prefers pnpm\.\]\(user_prefers_pnpm\.md\)/,
  );
  assert.match(
    (await cli(['remember', '--type', 'preference', '--text', 'Prefers pnpm', ...flags])).stdout,
    /already in/,
  );

  const dec = await cli(['remember', '--type', 'decision', '--text', 'Use MIT.', '--why', 'Simple.', ...flags]);
  assert.equal(dec.code, 0, dec.stderr);
  const decisions = fs.readFileSync(path.join(cfg.okfDir, 'decisions.md'), 'utf8');
  assert.match(decisions, /^---\ntype: Decision/);
  assert.match(decisions, /## \d{4}-\d{2}-\d{2}: Use MIT\.\n\n- Choice: Use MIT\.\n- Why: Simple\./);
  assert.match(fs.readFileSync(path.join(cfg.okfDir, 'index.md'), 'utf8'), /\]\(decisions\.md\)/);

  const lesson = await cli([
    'remember',
    '--type',
    'lesson',
    '--text',
    'Tests need a timeout.',
    '--topic',
    'tooling',
    ...flags,
  ]);
  assert.equal(lesson.code, 0, lesson.stderr);
  const note = fs.readFileSync(path.join(cfg.dreamDir, 'tooling', 'tests-need-a-timeout.md'), 'utf8');
  assert.match(note, /generated: \{ by: dream, at: \d{4}-\d{2}-\d{2} \}/);
  assert.match(note, /- \(\d{4}-\d{2}-\d{2}\) Tests need a timeout\./);
  assert.match(fs.readFileSync(path.join(cfg.dreamDir, 'index.md'), 'utf8'), /\(tooling\/index\.md\)/);
  assert.match(fs.readFileSync(path.join(cfg.okfDir, 'index.md'), 'utf8'), /\(dream\/index\.md\)/);
  assert.equal(readQueue(cfg.data ?? '').length, 2, 'lessons stay out of the fact queue');

  const noBundle = config(path.join(dir, 'nb'), { bundle: false });
  const d2 = await cli(['remember', '--type', 'decision', '--text', 'Use Rust here.', ...storeFlags(noBundle)]);
  assert.equal(d2.code, 0, d2.stderr);
  assert.ok(fs.existsSync(path.join(noBundle.autoMemoryDir, 'project_use_rust_here.md')));
  const l2 = await cli(['remember', '--type', 'lesson', '--text', 'A lesson.', ...storeFlags(noBundle)]);
  assert.equal(l2.code, 1);
  assert.match(l2.stderr, /no OKF bundle/);
  assert.equal((await cli(['remember', '--type', 'mood', '--text', 'x'])).code, 2);
  assert.equal((await cli(['remember', '--type', 'note', '--text', `k ${FAKE_TOKEN}`, ...flags])).code, 1);
});

test('MCP server lists four tools and answers calls over stdio', async t => {
  assert.deepEqual(
    TOOLS.map(x => x.name),
    ['memory_search', 'memory_timeline', 'memory_get', 'memory_recall_remote'],
  );
  const dir = tempDir(t);
  const cfg = config(dir);
  fs.writeFileSync(path.join(cfg.okfDir, 'arch.md'), '---\ntype: Concept\n---\n\n# Arch\n\nOsprey design.\n');
  const env = {
    AK_MK_DATA: cfg.data ?? '',
    CLAUDE_PROJECT_DIR: cfg.project,
    AK_MK_AUTO_MEMORY_DIR: cfg.autoMemoryDir,
    AK_MK_GEMINI_CLI: '',
  };
  const init = await handle(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    env,
  );
  assert.equal((init?.result as { serverInfo?: { name: string } } | undefined)?.serverInfo?.name, 'memory');
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, env), null);
  const unknown = await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nope' } }, env);
  assert.ok(unknown?.error);
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'osprey' } } },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'memory_get', arguments: { ids: ['okf:arch.md'] } },
    },
  ];
  const childEnv: Record<string, string | undefined> = { ...process.env, ...env };
  delete childEnv.CLAUDE_PLUGIN_OPTION_GEMINI_MEMORY_CLI;
  const r = spawnSync(process.execPath, [path.join(root, 'src/mcp/server.ts')], {
    input: `${lines.map(l => JSON.stringify(l)).join('\n')}\n`,
    env: childEnv,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const replies = r.stdout
    .trim()
    .split('\n')
    .map(l => JSON.parse(l) as { id: number; result: Record<string, unknown> });
  assert.deepEqual(
    replies.map(x => x.id),
    [1, 2, 3, 4],
  );
  assert.equal((replies[1]?.result.tools as unknown[] | undefined)?.length, 4);
  const search = JSON.stringify(replies[2]?.result);
  assert.match(search, /okf:arch\.md \| okf/);
  assert.match(search, /Gemini store is off/);
  assert.match(JSON.stringify(replies[3]?.result), /Osprey design/);
});
