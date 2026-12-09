// Where each store lives. Flags win, then environment variables, then defaults.
// - data: the plugin data folder (CLAUDE_PLUGIN_DATA). It holds the spool, snapshots, lessons, the fact
//   queue and the search cache.
// - okf: the project's OKF bundle, default <project>/okf. Dream lessons live in <okf>/dream.
// - auto-memory: Claude Code auto memory, default ~/.claude/projects/<project key>/memory.
// - gemini: the path of the Gemini memory CLI script. Empty means the Gemini store is off.
import os from 'node:os';
import path from 'node:path';
import { type Args, flag } from './util.ts';

export interface Config {
  data: string | null;
  project: string;
  okfDir: string;
  dreamDir: string;
  autoMemoryDir: string;
  gemini: string | null;
}

/** A usable value: trimmed, not empty, and not an unsubstituted `${...}` placeholder. */
export function clean(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t && !t.includes('${') ? t : undefined;
}

/** Claude Code names a project's folder after its path with every non-alphanumeric character as '-'. */
export function projectKey(project: string): string {
  return path.resolve(project).replace(/[^A-Za-z0-9]/g, '-');
}

function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  return p.startsWith('~/') || p.startsWith('~\\') ? path.join(home, p.slice(2)) : p;
}

export function resolveConfig(args: Args | null, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): Config {
  const f = (name: string) => (args ? clean(flag(args, name)) : undefined);
  const data = f('data') ?? clean(env.AK_MK_DATA) ?? clean(env.CLAUDE_PLUGIN_DATA);
  const project = path.resolve(f('project') ?? clean(env.CLAUDE_PROJECT_DIR) ?? process.cwd());
  const okf = f('okf') ?? clean(env.AK_MK_OKF_DIR) ?? clean(env.CLAUDE_PLUGIN_OPTION_OKF_DIR);
  const okfDir = okf ? path.resolve(project, expandHome(okf, home)) : path.join(project, 'okf');
  const auto = f('auto-memory') ?? clean(env.AK_MK_AUTO_MEMORY_DIR) ?? clean(env.CLAUDE_PLUGIN_OPTION_AUTO_MEMORY_DIR);
  const autoMemoryDir = auto
    ? path.resolve(project, expandHome(auto, home))
    : path.join(home, '.claude', 'projects', projectKey(project), 'memory');
  const gemini = f('gemini') ?? clean(env.AK_MK_GEMINI_CLI) ?? clean(env.CLAUDE_PLUGIN_OPTION_GEMINI_MEMORY_CLI);
  return {
    data: data ? path.resolve(data) : null,
    project,
    okfDir,
    dreamDir: path.join(okfDir, 'dream'),
    autoMemoryDir,
    gemini: gemini ? path.resolve(expandHome(gemini, home)) : null,
  };
}
