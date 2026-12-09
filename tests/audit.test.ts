// Behavior tests for skills/audit-knowledge-notes/scripts/audit.ts against temporary fixture repos.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type AuditResult,
  audit,
  type Finding,
  localTarget,
  parseArgs,
  parseFrontmatter,
  pathToken,
  scanMarkdown,
  UsageError,
} from '../skills/audit-knowledge-notes/scripts/audit.ts';

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../skills/audit-knowledge-notes/scripts/audit.ts',
);
const temps: string[] = [];
test.after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-mk-audit-test-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return dir;
}

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;
const ROOT_INDEX = lines(
  '---',
  'okf_version: "0.3"',
  'title: Demo',
  'description: Demo bundle.',
  '---',
  '',
  '# Demo',
  '',
  '- [Note](note.md)',
);
const NOTE = lines('---', 'type: Reference', 'description: A note.', '---', '', '# Note');
const by = (result: AuditResult, rule: string): Finding[] => result.findings.filter(f => f.rule === rule);
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 60000 });

test('a clean bundle has no findings', () => {
  const dir = repo({
    'okf/index.md': ROOT_INDEX,
    'okf/note.md': NOTE,
    'AGENTS.md': lines('# Agents', '', 'Read `okf/index.md`.'),
  });
  const result = audit(dir);
  assert.deepEqual(result.findings, []);
  assert.equal(result.files, 3);
});

test('a missing okf/index.md is an error', () => {
  const result = audit(repo({ 'README.md': '# Readme\n' }));
  assert.equal(by(result, 'missing-okf-index').length, 1);
  assert.equal(result.counts.ERROR, 1);
});

test('root index frontmatter needs okf_version 0.3, title and description', () => {
  const result = audit(repo({ 'okf/index.md': lines('---', 'okf_version: "0.2"', '---', '# x') }));
  const messages = by(result, 'index-frontmatter').map(f => f.message);
  assert.equal(messages.length, 3);
  assert.match(messages.join('|'), /0\.2/);
  assert.match(messages.join('|'), /title/);
  assert.match(messages.join('|'), /description/);
});

test('subdirectory index frontmatter, log.md and unindexed notes are flagged', () => {
  const dir = repo({
    'okf/index.md': ROOT_INDEX.replace('- [Note](note.md)', '- [Note](note.md)\n- [Topic](topic/)'),
    'okf/note.md': NOTE,
    'okf/topic/index.md': lines('---', 'title: Topic', '---', '', '- [A](a.md)'),
    'okf/topic/a.md': NOTE,
    'okf/orphan.md': NOTE,
    'okf/log.md': '# Log\n',
  });
  const result = audit(dir);
  assert.deepEqual(
    by(result, 'subindex-frontmatter').map(f => f.file),
    ['okf/topic/index.md'],
  );
  assert.deepEqual(
    by(result, 'log-file').map(f => f.file),
    ['okf/log.md'],
  );
  assert.deepEqual(
    by(result, 'unindexed-note').map(f => f.file),
    ['okf/orphan.md'],
  );
});

test('broken links and stale paths are found outside code fences only', () => {
  const dir = repo({
    'okf/index.md': ROOT_INDEX,
    'okf/note.md': NOTE,
    'docs/guide.md': '# Guide\n',
    'README.md': lines(
      '# Readme',
      '',
      'See [the guide](docs/guide.md) and [missing](docs/missing.md#part).',
      'External [site](https://example.com/x.md), [anchor](#top) and [template](<{{x}}.md>).',
      'Run `scripts/gone.ts` and `docs/guide.md:12`. Visit `github.com/a/b.md` and `a/*.md`.',
      '',
      '```text',
      '[fenced](nowhere.md) and `fenced/path.md`',
      '```',
    ),
  });
  const result = audit(dir);
  assert.deepEqual(
    by(result, 'broken-link').map(f => [f.file, f.line, f.message]),
    [['README.md', 3, 'link target docs/missing.md not found']],
  );
  assert.deepEqual(
    by(result, 'stale-path').map(f => [f.file, f.line]),
    [['README.md', 5]],
  );
});

test('missing @imports are errors and big modules or long AGENTS.md are warnings', () => {
  const dir = repo({
    'okf/index.md': ROOT_INDEX,
    'okf/note.md': NOTE,
    'AGENTS.md': lines('# A', '', '- Role: @rules/role.md', '- Gone: @rules/gone.md', '- Code: `@not/import.md`'),
    'rules/role.md': `${'x'.repeat(3000)}\n\nSee @more.md\n`,
    'rules/more.md': 'y'.repeat(2500),
  });
  const result = audit(dir, { maxModuleKb: 2, maxAgentsLines: 3 });
  assert.deepEqual(
    by(result, 'missing-import').map(f => [f.file, f.line, f.severity]),
    [['AGENTS.md', 4, 'ERROR']],
  );
  assert.equal(result.counts.ERROR, 1);
  for (const rule of ['module-size', 'agents-length']) {
    assert.ok(
      by(result, rule).every(f => f.severity === 'WARN'),
      `${rule} findings are warnings`,
    );
  }
  assert.deepEqual(
    by(result, 'module-size')
      .map(f => f.file)
      .sort(),
    ['rules/more.md', 'rules/role.md'],
  );
  assert.deepEqual(
    by(result, 'agents-length').map(f => f.file),
    ['AGENTS.md'],
  );
  assert.equal(by(result, 'stale-path').length, 0);
});

test('skill descriptions over the limit warn and a truncated listing is an error', () => {
  const dir = repo({
    'okf/index.md': ROOT_INDEX,
    'okf/note.md': NOTE,
    'skills/ok/SKILL.md': lines('---', 'name: ok', 'description: Use when testing.', '---'),
    'skills/long/SKILL.md': lines('---', 'name: long', `description: ${'a'.repeat(301)}`, '---'),
    'skills/huge/SKILL.md': lines(
      '---',
      'name: huge',
      'description: >-',
      `  ${'b'.repeat(1000)}`,
      '  more words',
      `when_to_use: ${'c'.repeat(600)}`,
      '---',
    ),
    'skills/bare/SKILL.md': '# No frontmatter\n',
    'skills/noname/SKILL.md': lines('---', 'description: Fine.', '---'),
  });
  const result = audit(dir);
  assert.deepEqual(
    by(result, 'skill-description-length')
      .map(f => f.file)
      .sort(),
    ['skills/huge/SKILL.md', 'skills/long/SKILL.md'],
  );
  assert.deepEqual(
    by(result, 'skill-listing-truncated').map(f => [f.file, f.line, f.severity]),
    [['skills/huge/SKILL.md', 3, 'ERROR']],
  );
  assert.deepEqual(
    by(result, 'skill-frontmatter').map(f => [f.file, f.severity]),
    [
      ['skills/bare/SKILL.md', 'WARN'],
      ['skills/noname/SKILL.md', 'INFO'],
    ],
  );
});

test('concept lifecycle and provenance checks', () => {
  const index = lines(
    '---',
    'okf_version: "0.3"',
    'title: Demo',
    'description: Demo.',
    '---',
    '- [Old](old.md)',
    '- [Bad](bad.md)',
    '- [Src](src.md)',
    '- [Plain](plain.md)',
  );
  const dir = repo({
    'okf/index.md': index,
    'okf/old.md': lines(
      '---',
      'type: Reference',
      'description: Old.',
      'status: deprecated',
      'stale_after: 2026-01-01',
      '---',
    ),
    'okf/bad.md': lines('---', 'type: Reference', 'status: final', 'stale_after: soon', '---'),
    'okf/src.md': lines(
      '---',
      'type: Reference',
      'description: Sources.',
      'sources:',
      '  - id: s1',
      '    resource: https://example.com/one',
      '    title: One',
      '  - id: s2',
      '    resource: https://example.com/two',
      '---',
      '',
      'Claim.[^s1]',
      '',
      '[^s1]: One.',
    ),
    'okf/plain.md': '# Plain note\n',
  });
  const result = audit(dir, { today: '2026-06-01' });
  assert.deepEqual(
    by(result, 'deprecated-without-successor').map(f => [f.file, f.line]),
    [['okf/old.md', 4]],
  );
  assert.deepEqual(
    by(result, 'stale-after').map(f => f.file),
    ['okf/bad.md', 'okf/old.md'],
  );
  assert.deepEqual(
    by(result, 'bad-status').map(f => f.file),
    ['okf/bad.md'],
  );
  assert.deepEqual(
    by(result, 'missing-description').map(f => f.file),
    ['okf/bad.md'],
  );
  assert.deepEqual(
    by(result, 'source-footnote').map(f => f.message),
    ['source "s2" has no [^s2] footnote'],
  );
  assert.deepEqual(
    by(result, 'not-a-concept').map(f => [f.file, f.severity]),
    [['okf/plain.md', 'INFO']],
  );
  assert.equal(audit(dir, { today: '2025-12-31' }).findings.filter(f => f.file === 'okf/old.md').length, 1);
});

test('--ignore and the custom okf dir are honored', () => {
  const dir = repo({
    'knowledge/index.md': ROOT_INDEX,
    'knowledge/note.md': NOTE,
    'vendor-docs/README.md': '[x](missing.md)\n',
    'third/okf/log.md': '# log\n',
  });
  const result = audit(dir, { okfDir: 'knowledge', ignore: ['third'] });
  assert.deepEqual(result.findings, []);
});

test('parseFrontmatter reads the YAML subset notes use', () => {
  const fm = parseFrontmatter(
    [
      '---',
      'type: Playbook # trailing comment',
      'title: "Quoted: value"',
      "single: 'it''s'",
      'tags: [okf, "two words"]',
      'generated: { by: agent, at: 2026-12-09 }',
      'list:',
      '- a',
      '- b',
      'sources:',
      '  - id: s1',
      '    resource: https://example.com',
      'nested:',
      '  by: me',
      'literal: |',
      '  line one',
      '  line two',
      'url: https://example.com/a#b',
      '---',
      'body',
    ].join('\r\n'),
  );
  assert.equal(fm.present, true);
  assert.equal(fm.bodyStart, 19);
  assert.deepEqual(fm.data, {
    type: 'Playbook',
    title: 'Quoted: value',
    single: "it's",
    tags: ['okf', 'two words'],
    generated: { by: 'agent', at: '2026-12-09' },
    list: ['a', 'b'],
    sources: [{ id: 's1', resource: 'https://example.com' }],
    nested: { by: 'me' },
    literal: 'line one\nline two',
    url: 'https://example.com/a#b',
  });
  assert.equal(parseFrontmatter('# no frontmatter').present, false);
  assert.equal(parseFrontmatter('---\nunclosed: yes').present, false);
});

test('pathToken accepts repo paths and rejects everything else', () => {
  assert.equal(pathToken('src/a.ts'), 'src/a.ts');
  assert.equal(pathToken('src/a.ts:12'), 'src/a.ts');
  assert.equal(pathToken('.claude-plugin/plugin.json'), '.claude-plugin/plugin.json');
  assert.equal(pathToken('../up/x.md'), '../up/x.md');
  for (const bad of [
    'README.md',
    'npm run build',
    'src/',
    'a/*.md',
    'https://x.io/a.md',
    '/abs/a.md',
    '~/a.md',
    'C:/a/b.md',
    '@types/node.d.ts',
    '$ROOT/a.md',
    '{root}/a.md',
    '1.2/3.4',
    'node:fs/promises.js',
  ]) {
    assert.equal(pathToken(bad), null, bad);
  }
});

test('localTarget strips anchors and skips external or templated links', () => {
  assert.equal(localTarget('a/b.md#x'), 'a/b.md');
  assert.equal(localTarget('my%20note.md'), 'my note.md');
  assert.equal(localTarget('bad%zz.md'), 'bad%zz.md');
  for (const skip of ['#top', 'https://x.io', 'mailto:dev@example.com', '//cdn/x', '{{x}}.md', '']) {
    assert.equal(localTarget(skip), null, skip);
  }
});

test('scanMarkdown skips fences and finds footnotes and reference links', () => {
  const scan = scanMarkdown(
    ['[a](a.md) `code/x.md` @mod.md', '~~~~', '[b](b.md)', '~~~~', '[^n]: note', '[ref]: c.md', 'mail me@x.md'].join(
      '\n',
    ),
  );
  assert.deepEqual(
    scan.links.map(l => l.target),
    ['a.md', 'c.md'],
  );
  assert.deepEqual(
    scan.codes.map(c => c.target),
    ['code/x.md'],
  );
  assert.deepEqual(
    scan.imports.map(i => i.target),
    ['mod.md'],
  );
  assert.deepEqual([...scan.footnotes], ['n']);
});

test('parseArgs validates flags', () => {
  assert.deepEqual(parseArgs(['repo', '--json', '--strict', '--max-module-kb=5', '--ignore', 'a', '--ignore', 'b']), {
    root: 'repo',
    json: true,
    strict: true,
    help: false,
    opts: { maxModuleKb: 5, ignore: ['a', 'b'] },
  });
  assert.throws(() => parseArgs(['--bogus']), UsageError);
  assert.throws(() => parseArgs(['--max-description', '-1']), UsageError);
  assert.throws(() => parseArgs(['--today', '2026/01/01']), UsageError);
  assert.throws(() => parseArgs(['--okf-dir']), UsageError);
  assert.throws(() => parseArgs(['a', 'b']), UsageError);
  assert.throws(() => audit(path.join(os.tmpdir(), 'ak-mk-does-not-exist-9f3c')), UsageError);
});

test('CLI exit codes and JSON output', () => {
  const clean = repo({ 'okf/index.md': ROOT_INDEX, 'okf/note.md': NOTE });
  const warn = repo({ 'okf/index.md': ROOT_INDEX, 'okf/note.md': NOTE, 'okf/orphan.md': NOTE });
  const broken = repo({ 'README.md': '# r\n' });

  const ok = run(clean);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Summary: 0 errors, 0 warnings, 0 info in 2 files\./);

  assert.equal(run(warn).status, 0);
  const strict = run(warn, '--strict');
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /WARN {2}okf\/orphan\.md unindexed-note/);

  const err = run(broken, '--json');
  assert.equal(err.status, 1);
  const parsed = JSON.parse(err.stdout) as AuditResult;
  assert.equal(parsed.counts.ERROR, 1);
  assert.equal(parsed.findings[0]?.rule, 'missing-okf-index');

  const badImport = repo({ 'okf/index.md': ROOT_INDEX, 'okf/note.md': NOTE, 'AGENTS.md': '# A\n\n- Gone: @gone.md\n' });
  const imp = run(badImport, '--json');
  assert.equal(imp.status, 1, 'a missing import alone exits 1');
  const impParsed = JSON.parse(imp.stdout) as AuditResult;
  assert.equal(impParsed.counts.ERROR, 1);
  assert.deepEqual(
    impParsed.findings.filter(f => f.severity === 'ERROR').map(f => f.rule),
    ['missing-import'],
  );

  const usage = run('--bogus');
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /unknown option --bogus/);

  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: node audit\.ts/);
});
