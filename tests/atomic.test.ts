import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { run as session } from '../src/commands/session.ts';
import { handoffFile } from '../src/lib/store.ts';
import { writeAtomic } from '../src/lib/util.ts';
import { tempDir } from './helpers.ts';

for (const phase of ['write', 'rename'] as const) {
  test(`atomic replacement preserves the previous file and cleans staging after ${phase} failure`, t => {
    const dir = tempDir(t);
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, 'previous state');
    if (phase === 'write') {
      const write = fs.writeFileSync;
      t.mock.method(fs, 'writeFileSync', (target: fs.PathOrFileDescriptor) => {
        write(target, 'partial state');
        throw new Error('synthetic disk failure');
      });
    } else {
      t.mock.method(fs, 'renameSync', () => {
        throw new Error('synthetic rename failure');
      });
    }
    assert.throws(() => writeAtomic(file, 'replacement state'), /synthetic/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous state');
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  });
}

test('session save preserves the previous handoff when replacement writing fails', async t => {
  const data = tempDir(t);
  const args = ['save', '--data', data, '--session', 'atomic', '--cwd', data];
  assert.equal((await session(args, async () => 'Previous handoff')).code, 0);
  const file = handoffFile(data, 'atomic');
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target: fs.PathOrFileDescriptor) => {
    write(target, 'partial handoff');
    throw new Error('synthetic disk failure');
  });
  const result = await session(args, async () => 'Replacement handoff');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /synthetic disk failure/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Previous handoff\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['handoff.md', 'meta.json']);
});
