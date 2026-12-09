// One command line for every memory and knowledge store. Skills run it as
//   node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command> ...
// The Bash tool does not export plugin variables, so skills pass --data, --project, --okf, --auto-memory
// and --gemini. Empty values fall back to the defaults in src/lib/config.ts.
import { run as lessons } from './commands/lessons.ts';
import { run as session } from './commands/session.ts';
import { run as dream } from './dream.ts';
import { resolveConfig } from './lib/config.ts';
import { scrubFile } from './lib/privacy.ts';
import { errText, fail, flag, type Out, parseArgs } from './lib/util.ts';
import { OBS_TYPES, remember } from './observations.ts';
import { memoryGet, memoryRecallRemote, memorySearch, memoryTimeline, type ToolOut } from './recall.ts';
import { run as queue } from './stores/fact-queue.ts';
import { geminiStore } from './stores/gemini.ts';

export const HELP = `Usage: node cli.ts <command> [options]

Store flags (all commands): --data <dir> --project <dir> --okf <dir> --auto-memory <dir> --gemini <cli>

Write
  remember --type <${OBS_TYPES.join('|')}> --text "<fact>" [--title <t>] [--why <reason>]
           [--replaces "<old fact>"] [--topic <t>] [--note <slug>] [--session <id>]
  queue --category <c> --text "<fact>" [--replaces "<old>"] [--session <id>]
  list [--category <c>]
  scrub --file <note.md> [--file <note.md> ...]

Read
  search --query "<words>" [--limit 10] [--sources okf,dream,memory,queue,session,spool,gemini]
  timeline --id <id> | --query "<words>" [--before 3] [--after 3]
  get --ids <id,id>
  recall [--session <id>]

Sessions, lessons and the dream pass
  session <resume|save|list|prune> ...
  lesson <list|set|gate|scan> ...
  dream <sessions|input|done> ...
`;

const toOut = (r: ToolOut): Out =>
  r.isError ? { code: 1, stdout: '', stderr: `${r.text}\n` } : { code: 0, stdout: `${r.text}\n`, stderr: '' };

const numFlag = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v));
const list = (v: string | undefined): string[] | undefined =>
  v
    ?.split(',')
    .map(s => s.trim())
    .filter(Boolean);

export async function main(argv: string[]): Promise<Out> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'queue':
      case 'list':
        return queue(argv);
      case 'session':
        return await session(rest);
      case 'lesson':
        return await lessons(rest);
      case 'dream':
        return dream(rest);
      case 'remember': {
        const args = parseArgs(rest);
        const type = OBS_TYPES.find(t => t === flag(args, 'type'));
        if (!type) return fail(2, `--type must be one of ${OBS_TYPES.join(', ')}\n`);
        const text = flag(args, 'text');
        if (!text) return fail(2, 'remember needs --text\n');
        const r = remember(resolveConfig(args), {
          type,
          text,
          title: flag(args, 'title'),
          why: flag(args, 'why'),
          replaces: flag(args, 'replaces'),
          topic: flag(args, 'topic'),
          note: flag(args, 'note'),
          session: flag(args, 'session'),
        });
        return {
          code: r.code,
          stdout: r.lines.length ? `${r.lines.join('\n')}\n` : '',
          stderr: r.errors.length ? `${r.errors.join('\n')}\n` : '',
        };
      }
      case 'scrub': {
        const files = rest.filter((_, i) => rest[i - 1] === '--file');
        if (files.length === 0) return fail(2, 'scrub needs --file <note.md>\n');
        const lines = files.map(f => `${scrubFile(f) ? 'scrubbed' : 'clean'}: ${f}`);
        return { code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
      }
      case 'search':
      case 'timeline':
      case 'get':
      case 'recall': {
        const args = parseArgs(rest);
        const cfg = resolveConfig(args);
        const gemini = geminiStore(cfg.gemini);
        if (cmd === 'search') {
          return toOut(
            await memorySearch(
              cfg,
              {
                query: flag(args, 'query') ?? '',
                limit: numFlag(flag(args, 'limit')),
                sources: list(flag(args, 'sources')),
              },
              gemini,
            ),
          );
        }
        if (cmd === 'timeline') {
          return toOut(
            await memoryTimeline(
              cfg,
              {
                id: flag(args, 'id'),
                query: flag(args, 'query'),
                before: numFlag(flag(args, 'before')),
                after: numFlag(flag(args, 'after')),
              },
              gemini,
            ),
          );
        }
        if (cmd === 'get') return toOut(await memoryGet(cfg, { ids: list(flag(args, 'ids')) ?? [] }, gemini));
        return toOut(memoryRecallRemote({ session: flag(args, 'session') }, gemini));
      }
      default:
        return fail(2, HELP);
    }
  } catch (e) {
    return fail(1, `${cmd} failed: ${errText(e)}\n`);
  }
}

if (import.meta.main) {
  const r = await main(process.argv.slice(2));
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
