// Structure tests: manifest, skills, agents, hooks, MCP, templates, evals, privacy and a self-audit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit, parseFrontmatter, scanMarkdown } from '../skills/audit-knowledge-notes/scripts/audit.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const dirs = (rel: string): string[] =>
  fs
    .readdirSync(path.join(root, rel), { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);
const MODEL_ALIASES = new Set(['inherit', 'default', 'opus', 'sonnet', 'haiku']);
const SKILLS = [
  'audit-knowledge-notes',
  'distill-session-lessons',
  'promote-proven-lessons',
  'recall-past-work',
  'save-and-recall-memory',
  'save-and-resume-session',
  'write-knowledge-notes',
];
const SKILL_VERBS = new Set(['audit', 'distill', 'promote', 'recall', 'save', 'write']);

function allFiles(rel = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!['node_modules', '.git', 'results'].includes(entry.name)) out.push(...allFiles(child));
    } else if (entry.isFile()) out.push(child);
  }
  return out;
}

test('plugin.json has the required metadata and the store options', () => {
  const manifest = JSON.parse(read('.claude-plugin/plugin.json')) as Record<string, unknown>;
  assert.equal(manifest.name, 'ak-memory-and-knowledge');
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.repository, 'https://github.com/chirag127/memory-and-knowledge-agent-plugin');
  assert.deepEqual(manifest.author, { name: 'chirag127', url: 'https://github.com/chirag127' });
  assert.equal(typeof manifest.description, 'string');
  assert.ok(Array.isArray(manifest.keywords) && manifest.keywords.length > 0);
  assert.equal(manifest.dependencies, undefined, 'no plugin dependencies');
  const pkg = JSON.parse(read('package.json')) as { name: string; version: string };
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.name, 'memory-and-knowledge-agent-plugin');
  const config = manifest.userConfig as Record<string, Record<string, unknown>>;
  for (const key of ['gemini_memory_cli', 'auto_memory_dir', 'okf_dir']) {
    assert.equal(config[key]?.type, 'string', key);
    assert.equal(config[key]?.default, '', `${key}: empty by default, so the public repo names no private path`);
    assert.equal(config[key]?.sensitive, undefined, `${key} is used in skill content, so it is not sensitive`);
    for (const field of ['title', 'description'])
      assert.equal(typeof config[key]?.[field], 'string', `${key}.${field}`);
  }
});

test('every skill starts with a verb, matches its folder and has a one-line description under 200 characters', () => {
  const skills = dirs('skills');
  assert.deepEqual(skills.sort(), SKILLS);
  for (const name of skills) {
    const text = read(`skills/${name}/SKILL.md`);
    const fm = parseFrontmatter(text);
    assert.equal(fm.data.name, name, `${name}: name`);
    assert.ok(SKILL_VERBS.has(name.split('-')[0] ?? ''), `${name}: starts with a verb`);
    const description = fm.data.description;
    assert.equal(typeof description, 'string', `${name}: description`);
    assert.ok((description as string).length < 200, `${name}: ${(description as string).length} characters`);
    assert.doesNotMatch(description as string, /\n/, `${name}: one line`);
    assert.doesNotMatch(description as string, /: /, `${name}: plain YAML scalar must not contain ": "`);
    for (const link of scanMarkdown(text, fm.bodyStart).links) {
      if (/^[a-z]+:/i.test(link.target) || link.target.startsWith('#')) continue;
      assert.ok(fs.existsSync(path.join(root, 'skills', name, link.target)), `${name}: link ${link.target}`);
    }
    for (const m of text.matchAll(/`(references\/[\w.-]+\.md)`/g)) {
      assert.ok(fs.existsSync(path.join(root, 'skills', name, m[1] as string)), `${name}: ${m[1]} exists`);
    }
    for (const m of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+)/g)) {
      assert.ok(fs.existsSync(path.join(root, m[1] as string)), `${name}: ${m[1]} exists`);
    }
    for (const m of text.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/([\w./-]+)/g)) {
      assert.ok(fs.existsSync(path.join(root, 'skills', name, m[1] as string)), `${name}: ${m[1]} exists`);
    }
    for (const m of text.matchAll(/\$\{user_config\.(\w+)\}/g)) {
      const config = (JSON.parse(read('.claude-plugin/plugin.json')) as { userConfig: Record<string, unknown> })
        .userConfig;
      assert.ok(config[m[1] as string], `${name}: user_config.${m[1]} is declared`);
    }
  }
});

test('every skill that reads or writes memory points at the one command line or the MCP tools', () => {
  for (const name of SKILLS.filter(s => s !== 'audit-knowledge-notes')) {
    const text = read(`skills/${name}/SKILL.md`);
    assert.match(text, /\$\{CLAUDE_PLUGIN_ROOT\}\/src\/cli\.ts|memory_search/, `${name}: uses the shared tools`);
  }
  assert.match(read('skills/recall-past-work/SKILL.md'), /memory_search[\s\S]*memory_timeline[\s\S]*memory_get/);
  assert.match(read('skills/recall-past-work/SKILL.md'), /memory_recall_remote/);
  const save = read('skills/save-and-recall-memory/SKILL.md');
  assert.match(save, /Gemini/);
  assert.match(save, /Never save[\s\S]*Guesses[\s\S]*Code[\s\S]*secrets/);
});

test('every agent has name, description under 300 characters and an alias model', () => {
  const agents = fs
    .readdirSync(path.join(root, 'agents'))
    .filter(f => f.endsWith('.md'))
    .sort();
  assert.deepEqual(agents, ['docs-keeper.md', 'learning-curator.md']);
  for (const file of agents) {
    const fm = parseFrontmatter(read(`agents/${file}`));
    assert.equal(fm.data.name, file.replace(/\.md$/, ''));
    const description = fm.data.description;
    assert.equal(typeof description, 'string');
    assert.ok((description as string).length < 300, `${file}: ${(description as string).length} characters`);
    if (fm.data.model !== undefined) assert.ok(MODEL_ALIASES.has(fm.data.model as string), `${file}: model`);
    for (const banned of ['permissionMode', 'hooks', 'mcpServers', 'initialPrompt']) {
      assert.equal(fm.data[banned], undefined, `${file}: ${banned} is ignored for plugin agents`);
    }
    const tools = String(fm.data.tools);
    assert.doesNotMatch(tools, /Bash|PowerShell/, `${file}: edits Markdown only and has no shell`);
  }
});

test('hooks.json wraps events in "hooks", every entry is async and every script exists', () => {
  const config = JSON.parse(read('hooks/hooks.json')) as {
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
  };
  assert.deepEqual(Object.keys(config.hooks).sort(), [
    'PostToolUse',
    'PreCompact',
    'SessionEnd',
    'Stop',
    'UserPromptSubmit',
  ]);
  assert.equal(config.hooks.SessionStart, undefined, 'no SessionStart injection');
  let count = 0;
  for (const [event, groups] of Object.entries(config.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        count++;
        assert.equal(hook.type, 'command', `${event}: command hook`);
        assert.equal(hook.async, true, `${event}: async true`);
        assert.equal(hook.asyncRewake, undefined, `${event}: never wakes Claude`);
        assert.equal(hook.command, 'node', `${event}: exec form`);
        const script = String((hook.args as string[])[0] ?? '').replace(/^\$\{CLAUDE_PLUGIN_ROOT\}\//, '');
        assert.ok(fs.existsSync(path.join(root, script)), `${event}: ${script} exists`);
        assert.ok(typeof hook.timeout === 'number' && hook.timeout <= 30, `${event}: short timeout`);
      }
    }
  }
  assert.equal(count, 5);
});

test('the MCP server loads as names only and its script exists', () => {
  const mcp = JSON.parse(read('.mcp.json')) as { mcpServers: Record<string, Record<string, unknown>> };
  assert.deepEqual(Object.keys(mcp.mcpServers), ['memory']);
  for (const [name, server] of Object.entries(mcp.mcpServers)) {
    assert.equal(server.alwaysLoad, undefined, `${name}: no alwaysLoad`);
    const script = String((server.args as string[])[0] ?? '').replace(/^\$\{CLAUDE_PLUGIN_ROOT\}\//, '');
    assert.ok(fs.existsSync(path.join(root, script)), `${name}: ${script} exists`);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal placeholder in .mcp.json
    assert.equal((server.env as Record<string, string>).AK_MK_GEMINI_CLI, '${user_config.gemini_memory_cli}');
  }
});

test('no daemon, telemetry or cloud; state goes to the data folder', () => {
  for (const rel of allFiles().filter(f => /^(src|hooks)\/.*\.ts$/.test(f))) {
    const text = read(rel);
    assert.doesNotMatch(text, /\b(?:createServer|listen\(|fetch\(|https?\.request)\b/, `${rel}: no network`);
    assert.doesNotMatch(text, /process\.env\.CLAUDE_PLUGIN_ROOT/, `${rel}: never writes under the plugin root`);
  }
  assert.equal(fs.existsSync(path.join(root, 'bin')), false, 'no bin/ folder');
});

test('note templates carry an OKF type', () => {
  const dir = 'skills/write-knowledge-notes/references/note-templates';
  const templates = fs.readdirSync(path.join(root, dir)).sort();
  assert.deepEqual(templates, ['concept.md', 'decision.md', 'playbook.md', 'reference.md']);
  for (const file of templates) {
    const fm = parseFrontmatter(read(`${dir}/${file}`));
    assert.equal(typeof fm.data.type, 'string', file);
    assert.ok(fm.data.description, `${file}: description`);
    assert.ok(Array.isArray(fm.data.tags), `${file}: tags`);
  }
});

test('every eval case has a prompt and typed graders', () => {
  const types = new Set(['regex', 'tool_used', 'tool_order', 'file_exists', 'llm', 'baseline']);
  const cases = dirs('evals');
  assert.ok(cases.length >= 3);
  for (const name of cases) {
    const prompt = read(`evals/${name}/prompt.md`);
    assert.ok(prompt.replace(/^---[\s\S]*?---/, '').trim().length > 10, `${name}: prompt body`);
    const graders = fs.readdirSync(path.join(root, 'evals', name, 'graders')).filter(f => f.endsWith('.md'));
    assert.ok(graders.length > 0, `${name}: graders`);
    for (const grader of graders) {
      const type = parseFrontmatter(read(`evals/${name}/graders/${grader}`)).data.type;
      assert.ok(types.has(type as string), `${name}/${grader}: type ${String(type)}`);
    }
  }
});

test('Skill graders name skills that exist', () => {
  for (const name of dirs('evals')) {
    const dir = `evals/${name}/graders`;
    for (const grader of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.md'))) {
      const data = parseFrontmatter(read(`${dir}/${grader}`)).data;
      if (data.type !== 'tool_used' || data.tool !== 'Skill') continue;
      const named = String(data.input_match).match(/[a-z]+(?:-[a-z]+)+/g) ?? [];
      assert.ok(named.length > 0, `${name}/${grader}: names a skill`);
      for (const skill of named) assert.ok(SKILLS.includes(skill), `${name}/${grader}: ${skill} exists`);
    }
  }
});

test('negative Skill graders are scored in both arms', () => {
  for (const name of dirs('evals')) {
    const dir = `evals/${name}/graders`;
    for (const grader of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.md'))) {
      const data = parseFrontmatter(read(`${dir}/${grader}`)).data;
      if (data.type === 'tool_used' && data.tool === 'Skill' && String(data.max) === '0') {
        assert.equal(data.arm, 'both', `${name}/${grader}: a must-not-invoke check needs arm: both`);
      }
    }
  }
});

test('gated eval tools are covered by the documented eval command', () => {
  // Write, Edit and Bash are removed from an eval run unless --allow-tools grants them.
  const gated = new Set(['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'PowerShell']);
  const wanted = new Set<string>();
  for (const name of dirs('evals')) {
    const tools = parseFrontmatter(read(`evals/${name}/prompt.md`)).data.allowed_tools;
    if (Array.isArray(tools)) for (const t of tools) if (gated.has(String(t))) wanted.add(String(t));
  }
  for (const doc of ['AGENTS.md', 'README.md']) {
    const line = read(doc)
      .split(/\r?\n/)
      .find(l => l.includes('claude plugin eval . ') && l.includes('--allow-tools'));
    assert.ok(line, `${doc}: documents the eval command with --allow-tools`);
    const grant = line.slice(line.indexOf('--allow-tools'));
    for (const tool of wanted) {
      assert.match(grant, new RegExp(`(^|[\\s"])${tool}(\\(|\\s|"|$)`), `${doc}: grants ${tool}`);
    }
  }
});

test('npm scripts include build, typecheck, lint and test', () => {
  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
  for (const name of ['build', 'typecheck', 'lint', 'test']) assert.ok(scripts[name], `script ${name}`);
});

test('old plugin and skill names appear only in a CHANGELOG "renamed from" line', () => {
  const old =
    /\bak-(?:okf|memory|verify|workflows|reviewers|format|research|browser|code-intel|notebooks|ops|forge)\b(?!-)/;
  const oldSkill =
    /skills\/(?:okf|okf-audit|memory|learn-eval|save-session)\/|`(?:okf-audit|learn-eval|save-session)`|:(?:okf-audit|learn-eval|save-session)\b/;
  for (const rel of allFiles()) {
    if (rel === 'package-lock.json' || rel === 'tests/structure.test.ts') continue;
    const lines = read(rel).split(/\r?\n/);
    lines.forEach((line, i) => {
      if (rel === 'CHANGELOG.md' && /renamed from|merged from/i.test(line)) return;
      assert.doesNotMatch(line, old, `${rel}:${i + 1}: old plugin name`);
      assert.doesNotMatch(line, oldSkill, `${rel}:${i + 1}: old skill name`);
    });
  }
  const removed = /\bak-(?:delegate|prose|security|guard|red-team|git-and-github|jupyter-notebooks|harness-health)\b/;
  for (const rel of allFiles()) {
    if (rel === 'package-lock.json' || rel === 'tests/structure.test.ts') continue;
    assert.doesNotMatch(read(rel), removed, `${rel}: removed plugin`);
  }
});

// The private denylist never lives in this public repo. It comes from the
// AK_PRIVATE_PATTERNS env var (CI secret) or from a file outside the repo:
// AK_PRIVATE_PATTERNS_FILE, else ~/.config/ak-plugins/private-patterns.txt.
// Format: one regular expression per line, matched case-insensitively.
// Blank lines and lines that start with # are ignored.
export function parsePrivatePatterns(text: string): RegExp[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => new RegExp(line, 'i'));
}

export function loadPrivatePatterns(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): { source: string; patterns: RegExp[] } | undefined {
  if (env.AK_PRIVATE_PATTERNS?.trim()) {
    const patterns = parsePrivatePatterns(env.AK_PRIVATE_PATTERNS);
    return patterns.length > 0 ? { source: 'AK_PRIVATE_PATTERNS', patterns } : undefined;
  }
  const file = env.AK_PRIVATE_PATTERNS_FILE || path.join(home, '.config', 'ak-plugins', 'private-patterns.txt');
  if (!fs.existsSync(file)) return undefined;
  const patterns = parsePrivatePatterns(fs.readFileSync(file, 'utf8'));
  return patterns.length > 0 ? { source: file, patterns } : undefined;
}

test('private pattern loader reads env text, skips comments and falls back to a file', () => {
  const patterns = parsePrivatePatterns('# comment\n\nfoo\\d+\r\n  bar  \n');
  assert.deepEqual(
    patterns.map(p => p.source),
    ['foo\\d+', 'bar'],
  );
  assert.ok(patterns.every(p => p.flags.includes('i')));
  assert.equal(loadPrivatePatterns({}, path.join(root, 'no-such-home')), undefined);
  const fromEnv = loadPrivatePatterns({ AK_PRIVATE_PATTERNS: 'alpha\nbeta' }, path.join(root, 'no-such-home'));
  assert.equal(fromEnv?.source, 'AK_PRIVATE_PATTERNS');
  assert.equal(fromEnv?.patterns.length, 2);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-mk-patterns-'));
  try {
    const file = path.join(tmp, 'patterns.txt');
    fs.writeFileSync(file, 'gamma\n');
    const fromFile = loadPrivatePatterns({ AK_PRIVATE_PATTERNS_FILE: file }, tmp);
    assert.equal(fromFile?.source, file);
    assert.ok(fromFile?.patterns[0]?.test('GAMMA'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('no private patterns in any file', t => {
  const loaded = loadPrivatePatterns();
  if (!loaded) {
    t.skip(
      'no private patterns: set AK_PRIVATE_PATTERNS or AK_PRIVATE_PATTERNS_FILE, ' +
        'or create ~/.config/ak-plugins/private-patterns.txt',
    );
    return;
  }
  for (const rel of allFiles()) {
    if (rel === 'package-lock.json') continue;
    const text = read(rel);
    for (const pattern of loaded.patterns) {
      assert.doesNotMatch(text, pattern, `${rel} matches a private pattern from ${loaded.source}`);
    }
  }
});

test('no email addresses except the GitHub noreply address', () => {
  const email = /[\w.+-]+@[\w-]+\.[\w.-]*[a-z]/gi;
  const allowedEmail = '76880977+chirag127@users.noreply.github.com';
  for (const rel of allFiles()) {
    if (rel === 'package-lock.json') continue;
    const text = read(rel);
    for (const m of text.matchAll(email)) {
      if (/\.(md|ts|js|json)$/i.test(m[0]) && !m[0].includes('.com')) continue;
      // RFC 2606 reserved domain, used only in test fixtures.
      if (m[0].endsWith('@example.com')) continue;
      assert.equal(m[0], allowedEmail, `${rel}: email ${m[0]}`);
    }
  }
});

test('the plugin passes its own audit', () => {
  const result = audit(root, { ignore: ['evals'] });
  const problems = result.findings.filter(f => f.severity !== 'INFO');
  assert.deepEqual(problems, []);
});
