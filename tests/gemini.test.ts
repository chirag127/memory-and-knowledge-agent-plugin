// The Gemini store adapter against a fake memory CLI: exact arguments, privacy before the call, dedupe,
// result parsing for every command, the store turned off, and CLI errors reported, never swallowed.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { main as cli } from '../src/cli.ts';
import { remember } from '../src/observations.ts';
import { memoryGet, memoryRecallRemote, memorySearch, memoryTimeline } from '../src/recall.ts';
import { describeQueue, run as queueCmd, queueFact } from '../src/stores/fact-queue.ts';
import { GEMINI_OFF, GeminiError, geminiStore } from '../src/stores/gemini.ts';
import { config, FAKE_TOKEN, fakeGemini, storeFlags, tempDir } from './helpers.ts';

test('the store is off when the option is empty or unsubstituted', async t => {
  assert.equal(geminiStore(''), null);
  assert.equal(geminiStore(undefined), null);
  assert.equal(geminiStore(null), null);
  assert.equal(geminiStore('   '), null);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: an unsubstituted placeholder on purpose
  assert.equal(geminiStore('${user_config.gemini_memory_cli}'), null);
  const cfg = config(tempDir(t));
  const s = await memorySearch(cfg, { query: 'pnpm' }, null);
  assert.match(s.text, /Gemini store is off/);
  assert.equal(memoryRecallRemote({}, null).text, GEMINI_OFF);
  assert.equal((await memoryGet(cfg, { ids: ['gemini:g1'] }, null)).text.includes(GEMINI_OFF), true);
  assert.equal((await memoryTimeline(cfg, { id: 'gemini:g1' }, null)).text, GEMINI_OFF);
  const q = queueFact(cfg.data ?? '', { category: 'preference', text: 'Prefers pnpm.' }, null);
  assert.deepEqual(q.gemini, { state: 'off' });
  assert.match(describeQueue(q).lines.join('\n'), /Gemini store is off/);
});

test('queue sends the exact arguments and parses the receipt', t => {
  const fake = fakeGemini(tempDir(t));
  const g = geminiStore(fake.cli);
  assert.ok(g);
  const r = g.queue({ category: 'preference', text: 'Prefers pnpm.', replaces: 'Prefers npm.', session: 's1' });
  assert.deepEqual(r, { queued: true, pending: 1, id: 'q1' });
  g.queue({ category: 'note', text: 'No session here.', session: '../bad' });
  assert.deepEqual(fake.calls(), [
    ['queue', '--category', 'preference', '--text', 'Prefers pnpm.', '--replaces', 'Prefers npm.', '--session', 's1'],
    ['queue', '--category', 'note', '--text', 'No session here.'],
  ]);
});

test('search, get, timeline and recall send exact arguments and parse results', t => {
  const fake = fakeGemini(tempDir(t));
  const g = geminiStore(fake.cli);
  assert.ok(g);
  const hits = g.search('pnpm', 5);
  assert.deepEqual(hits[0], {
    id: 'g1',
    category: 'decision',
    text: 'Chose pnpm for every JavaScript repo kestrel.',
    date: '2026-12-01',
    source: 'gemini',
    status: 'sent',
  });
  assert.equal(hits.length, 2);
  assert.deepEqual(
    g.get(['g1', 'nope']).map(i => i.id),
    ['g1'],
  );
  assert.deepEqual(g.get([]), []);
  assert.deepEqual(
    g.timeline('g1').map(i => i.id),
    ['g0', 'g1'],
  );
  assert.equal(g.recall('s1'), 'Gemini memory:\nUser prefers pnpm.');
  g.recall();
  assert.deepEqual(fake.calls(), [
    ['search', '--query', 'pnpm', '--limit', '5'],
    ['get', '--ids', 'g1,nope'],
    ['timeline', '--id', 'g1'],
    ['recall', '--session', 's1'],
    ['recall'],
  ]);
});

test('the privacy module runs before the CLI is called', t => {
  const fake = fakeGemini(tempDir(t));
  const g = geminiStore(fake.cli);
  assert.ok(g);
  g.queue({ category: 'decision', text: 'Use pnpm <private>because of budget 40k</private> everywhere.' });
  assert.deepEqual(fake.calls()[0], ['queue', '--category', 'decision', '--text', 'Use pnpm everywhere.']);
  assert.throws(() => g.queue({ category: 'note', text: `deploy ${FAKE_TOKEN}` }), /Not sent to Gemini/);
  assert.throws(() => g.queue({ category: 'note', text: 'ok', replaces: `old ${FAKE_TOKEN}` }), /replaced fact/);
  assert.equal(fake.calls().length, 1, 'refused facts never reach the CLI');
});

test('one fact is queued to Gemini once, through the fact queue and through remember', t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const cfg = { ...config(dir), gemini: fake.cli };
  const g = geminiStore(fake.cli);
  const data = cfg.data ?? '';
  const first = queueFact(data, { category: 'preference', text: 'Prefers pnpm over npm.' }, g);
  assert.deepEqual(first.gemini, { state: 'queued', id: 'q1', pending: 1 });
  const again = queueFact(data, { category: 'preference', text: '  prefers PNPM over npm  ' }, g);
  assert.equal(again.local, 'exists');
  assert.deepEqual(again.gemini, { state: 'already', id: 'q1' });
  const r1 = remember(cfg, { type: 'decision', text: 'Chose MIT for public plugins.' }, new Date(), g);
  const r2 = remember(cfg, { type: 'decision', text: 'Chose MIT for public plugins' }, new Date(), g);
  assert.equal(r1.code, 0, r1.errors.join());
  assert.equal(r2.code, 0, r2.errors.join());
  assert.match(r2.lines.join('\n'), /already in .*decisions\.md/);
  assert.match(r2.lines.join('\n'), /Gemini: already queued as q2/);
  assert.equal(fake.calls().filter(c => c[0] === 'queue').length, 2);
});

test('preference, decision and correction reach auto-memory or OKF and Gemini; lessons stay local', t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const cfg = { ...config(dir), gemini: fake.cli };
  const g = geminiStore(fake.cli);
  const pref = remember(cfg, { type: 'preference', text: 'Prefers tabs.' }, new Date(), g);
  assert.match(pref.lines.join('\n'), /Auto-memory: wrote .*user_prefers_tabs\.md/);
  const corr = remember(cfg, { type: 'correction', text: 'Run lint before commit.' }, new Date(), g);
  assert.match(corr.lines.join('\n'), /Auto-memory: wrote .*feedback_/);
  const dec = remember(cfg, { type: 'decision', text: 'Use Postgres.' }, new Date(), g);
  assert.match(dec.lines.join('\n'), /OKF decision: added to .*decisions\.md/);
  remember(cfg, { type: 'lesson', text: 'The suite needs ten minutes.' }, new Date(), g);
  assert.deepEqual(
    fake.calls().map(c => [c[2], c[4]]),
    [
      ['preference', 'Prefers tabs.'],
      ['correction', 'Run lint before commit.'],
      ['decision', 'Use Postgres.'],
    ],
  );
});

test('CLI errors are reported, not swallowed, and a failed forward is retried', t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const g = geminiStore(fake.cli);
  assert.ok(g);
  fake.setMode('crash');
  assert.throws(
    () => g.search('x'),
    (e: unknown) => e instanceof GeminiError && /code 3: boom/.test(e.message),
  );
  fake.setMode('error');
  assert.throws(() => g.get(['g1']), /failed: Invalid arguments/);
  fake.setMode('garbage');
  assert.throws(() => g.recall(), /printed no JSON/);
  assert.throws(() => g.queue({ category: 'note', text: 'A fact.' }), /printed no JSON/);
  fake.setMode('crash');
  const data = path.join(dir, 'data');
  const failed = queueFact(data, { category: 'note', text: 'Staging rebuilds Mondays.' }, g);
  assert.equal(failed.local, 'added');
  assert.equal(failed.gemini.state, 'error');
  assert.match(describeQueue(failed).errors.join(), /Gemini queue failed: .*boom/);
  const viaCli = queueCmd(
    ['queue', '--data', data, '--gemini', fake.cli, '--category', 'note', '--text', 'Other.'],
    new Date(),
    {},
  );
  assert.equal(viaCli.code, 1);
  assert.match(viaCli.stderr, /Gemini queue failed/);
  fake.setMode('ok');
  const retry = queueFact(data, { category: 'note', text: 'Staging rebuilds Mondays.' }, g);
  assert.equal(retry.local, 'exists');
  assert.equal(retry.gemini.state, 'queued');
});

test('a CLI duplicate reply counts as already queued, not as an error', async t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const g = geminiStore(fake.cli);
  assert.ok(g);
  fake.setMode('duplicate');
  assert.deepEqual(g.queue({ category: 'preference', text: 'Prefers pnpm.' }), {
    queued: false,
    duplicate: true,
    id: 'd1',
    status: 'sent',
  });
  const data = path.join(dir, 'data');
  const first = queueFact(data, { category: 'preference', text: 'Queued earlier straight through the CLI.' }, g);
  assert.deepEqual(first.gemini, { state: 'already', id: 'd1' });
  assert.deepEqual(describeQueue(first).errors, []);
  assert.match(describeQueue(first).lines.join('\n'), /Gemini: already queued as d1/);
  const callsBefore = fake.calls().length;
  const again = queueFact(data, { category: 'preference', text: 'Queued earlier straight through the CLI.' }, g);
  assert.deepEqual(again.gemini, { state: 'already', id: 'd1' });
  assert.equal(fake.calls().length, callsBefore, 'a known duplicate is not sent again');
  const viaCli = queueCmd(
    ['queue', '--data', data, '--gemini', fake.cli, '--category', 'note', '--text', 'Another known fact.'],
    new Date(),
    {},
  );
  assert.equal(viaCli.code, 0, viaCli.stderr);
  const cfg = { ...config(dir), gemini: fake.cli };
  const r = remember(cfg, { type: 'decision', text: 'Chose MIT for public plugins.' }, new Date(), g);
  assert.equal(r.code, 0, r.errors.join());
  assert.match(r.lines.join('\n'), /Gemini: already queued as d1/);
  const c = await cli([
    'remember',
    '--type',
    'preference',
    '--text',
    'Prefers tabs.',
    ...storeFlags(cfg),
    '--gemini',
    fake.cli,
  ]);
  assert.equal(c.code, 0, c.stderr);
});

test('search, timeline, get and remote recall include Gemini labelled "gemini"', async t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const cfg = config(dir);
  const g = geminiStore(fake.cli);
  const s = await memorySearch(cfg, { query: 'zebras' }, g);
  assert.match(s.text, /- gemini:g2 \| gemini \| 2026-12-01 \| decision \| Gemini only fact about zebras\./);
  const only = await memorySearch(cfg, { query: 'zebras', sources: ['gemini'] }, g);
  assert.doesNotMatch(only.text, /Local stores/);
  const got = await memoryGet(cfg, { ids: ['gemini:g1', 'gemini:missing'] }, g);
  assert.match(got.text, /## gemini:g1 \(gemini, 2026-12-01, decision, sent\)/);
  assert.match(got.text, /## gemini:missing\nNot found\./);
  const tl = await memoryTimeline(cfg, { id: 'gemini:g1' }, g);
  assert.match(tl.text, /gemini:g0[\s\S]*gemini:g1/);
  const rc = memoryRecallRemote({ session: 's1' }, g);
  assert.match(rc.text, /User prefers pnpm/);
  fake.setMode('crash');
  const broken = await memorySearch(cfg, { query: 'zebras' }, g);
  assert.match(broken.text, /Gemini search failed: .*boom/);
  assert.equal(memoryRecallRemote({}, g).isError, true);
});

test('the command line runs every Gemini command through the fake CLI', async t => {
  const dir = tempDir(t);
  const fake = fakeGemini(dir);
  const cfg = config(dir);
  const flags = [...storeFlags(cfg), '--gemini', fake.cli];
  const s = await cli(['search', '--query', 'zebras', ...flags]);
  assert.equal(s.code, 0, s.stderr);
  assert.match(s.stdout, /gemini:g2/);
  assert.match((await cli(['get', '--ids', 'gemini:g1', ...flags])).stdout, /JavaScript repo/);
  assert.match((await cli(['timeline', '--id', 'gemini:g1', ...flags])).stdout, /Anchor fact/);
  assert.match((await cli(['recall', ...flags])).stdout, /User prefers pnpm/);
  const r = await cli(['remember', '--type', 'preference', '--text', 'Prefers pnpm.', ...flags]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Gemini: queued as q1/);
});
