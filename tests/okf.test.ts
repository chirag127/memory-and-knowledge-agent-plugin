// OKF store tests: bundle checks, decision writes, dedupe and index links.
// These tests exercise src/stores/okf.ts directly and fail without it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ensureIndexLink, hasBundle, requireBundle, writeDecision } from '../src/stores/okf.ts';
import { tempDir } from './helpers.ts';

test('hasBundle returns true only when index.md exists', t => {
  const dir = tempDir(t);
  const okfDir = path.join(dir, 'okf');
  assert.equal(hasBundle(okfDir), false);
  fs.mkdirSync(okfDir, { recursive: true });
  fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntitle: Demo\n---\n\n# Demo\n');
  assert.equal(hasBundle(okfDir), true);
});

test('requireBundle throws when the bundle is missing', t => {
  const dir = tempDir(t);
  assert.throws(() => requireBundle(path.join(dir, 'okf')), /no OKF bundle/);
  const okfDir = path.join(dir, 'okf');
  fs.mkdirSync(okfDir, { recursive: true });
  fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntitle: Demo\n---\n\n# Demo\n');
  assert.doesNotThrow(() => requireBundle(okfDir));
});

test('writeDecision writes a dated decision section and links it from the index', t => {
  const dir = tempDir(t);
  const okfDir = path.join(dir, 'okf');
  fs.mkdirSync(okfDir, { recursive: true });
  fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntitle: Demo\n---\n\n# Demo\n');
  const r = writeDecision(okfDir, {
    text: 'Use Postgres for state.',
    date: '2026-12-02',
    title: 'DB choice',
    why: 'ACID.',
  });
  assert.equal(r.added, true);
  assert.match(r.file, /decisions\.md$/);
  const text = fs.readFileSync(r.file, 'utf8');
  assert.match(text, /type: Decision/);
  assert.match(text, /## 2026-12-02: DB choice/);
  assert.match(text, /- Choice: Use Postgres for state\./);
  assert.match(text, /- Why: ACID\./);
  const index = fs.readFileSync(path.join(okfDir, 'index.md'), 'utf8');
  assert.match(index, /\[Decisions\]\(decisions\.md\)/);
});

test('writeDecision does not duplicate an existing decision', t => {
  const dir = tempDir(t);
  const okfDir = path.join(dir, 'okf');
  fs.mkdirSync(okfDir, { recursive: true });
  fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntitle: Demo\n---\n\n# Demo\n');
  const first = writeDecision(okfDir, { text: 'Use Postgres for state.', date: '2026-12-02', title: 'DB choice' });
  const again = writeDecision(okfDir, { text: 'Use Postgres for state.', date: '2026-12-03', title: 'DB choice' });
  assert.equal(first.added, true);
  assert.equal(again.added, false);
  const text = fs.readFileSync(first.file, 'utf8');
  const count = (text.match(/## 2026-12-02:/g) ?? []).length;
  assert.equal(count, 1);
});

test('writeDecision rejects secrets and empty facts', t => {
  const dir = tempDir(t);
  const okfDir = path.join(dir, 'okf');
  fs.mkdirSync(okfDir, { recursive: true });
  fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntitle: Demo\n---\n\n# Demo\n');
  assert.throws(
    () => writeDecision(okfDir, { text: `key ${'ghp_' + 'a1b2c3d4e5'.repeat(4)}`, date: '2026-12-02' }),
    /Not written/,
  );
  assert.throws(() => writeDecision(okfDir, { text: '   ', date: '2026-12-02' }), /the fact is empty/);
});

test('ensureIndexLink adds a link once and does not duplicate', t => {
  const dir = tempDir(t);
  const indexFile = path.join(dir, 'index.md');
  assert.equal(ensureIndexLink(indexFile, 'decisions.md', '- [Decisions](decisions.md)', '# Index\n'), true);
  assert.equal(ensureIndexLink(indexFile, 'decisions.md', '- [Decisions](decisions.md)', '# Index\n'), false);
  const text = fs.readFileSync(indexFile, 'utf8');
  const count = (text.match(/\[Decisions\]\(decisions\.md\)/g) ?? []).length;
  assert.equal(count, 1);
});

test('ensureIndexLink creates the file with header when missing', t => {
  const dir = tempDir(t);
  const indexFile = path.join(dir, 'nested', 'index.md');
  assert.equal(ensureIndexLink(indexFile, 'a.md', '- [A](a.md)', '# Notes\n'), true);
  const text = fs.readFileSync(indexFile, 'utf8');
  assert.match(text, /^# Notes$/m);
  assert.match(text, /- \[A\]\(a\.md\)/);
});
