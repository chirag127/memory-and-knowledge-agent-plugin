// A small stdio MCP server (newline-delimited JSON-RPC) with four read tools over every store.
// No dependencies. It never writes memory; writes go through the command line and the privacy module.
import readline from 'node:readline';
import { resolveConfig } from '../lib/config.ts';
import { errText, isRec, type Rec, str } from '../lib/util.ts';
import { memoryGet, memoryRecallRemote, memorySearch, memoryTimeline, type ToolOut } from '../recall.ts';
import { SOURCES } from '../search.ts';
import { geminiStore } from '../stores/gemini.ts';

export const SERVER_INFO = { name: 'memory', version: '0.2.0' };
export const PROTOCOL_VERSION = '2025-06-18';

export const TOOLS = [
  {
    name: 'memory_search',
    description:
      'Search every memory store: OKF notes, dream lessons, auto-memory, the fact queue, session snapshots, the capture spool and Gemini. Returns compact rows: id, source, date, title, snippet.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to look for.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Most rows per store. Default 10.' },
        sources: { type: 'array', items: { type: 'string', enum: [...SOURCES] }, description: 'Only these stores.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_timeline',
    description:
      'Show what came before and after one result, in time order. Pass an id from memory_search, or a query to use its top hit.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'A result id from memory_search.' },
        query: { type: 'string', description: 'Used when no id is given.' },
        before: { type: 'integer', minimum: 0, maximum: 20, description: 'Items before. Default 3.' },
        after: { type: 'integer', minimum: 0, maximum: 20, description: 'Items after. Default 3.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_get',
    description: 'Get the full text of results by id, up to 20 at once.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Result ids.' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_recall_remote',
    description:
      'Ask Gemini itself for past context. Slow: it drives a browser. Use only when the user or task needs past context that memory_search did not find.',
    inputSchema: {
      type: 'object',
      properties: { session: { type: 'string', description: 'Optional session id.' } },
      additionalProperties: false,
    },
  },
];

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export async function callTool(name: string, raw: unknown, env: NodeJS.ProcessEnv = process.env): Promise<ToolOut> {
  const a = isRec(raw) ? raw : {};
  const cfg = resolveConfig(null, env);
  const gemini = geminiStore(cfg.gemini);
  switch (name) {
    case 'memory_search':
      return memorySearch(
        cfg,
        {
          query: str(a.query) ?? '',
          limit: num(a.limit),
          sources: Array.isArray(a.sources) ? a.sources.map(String) : undefined,
        },
        gemini,
      );
    case 'memory_timeline':
      return memoryTimeline(
        cfg,
        { id: str(a.id), query: str(a.query), before: num(a.before), after: num(a.after) },
        gemini,
      );
    case 'memory_get':
      return memoryGet(cfg, { ids: Array.isArray(a.ids) ? a.ids.map(String) : [] }, gemini);
    case 'memory_recall_remote':
      return memoryRecallRemote({ session: str(a.session) }, gemini);
    default:
      return { text: `Unknown tool: ${name}`, isError: true };
  }
}

const result = (id: unknown, value: unknown): Rec => ({ jsonrpc: '2.0', id, result: value });
const rpcError = (id: unknown, code: number, message: string): Rec => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** Handles one JSON-RPC message. Returns the reply, or null for a notification. */
export async function handle(msg: unknown, env: NodeJS.ProcessEnv = process.env): Promise<Rec | null> {
  if (!isRec(msg) || typeof msg.method !== 'string') {
    return isRec(msg) && msg.id !== undefined ? rpcError(msg.id, -32600, 'Invalid request') : null;
  }
  const id = msg.id;
  if (id === undefined || id === null) return null;
  const params = isRec(msg.params) ? msg.params : {};
  switch (msg.method) {
    case 'initialize':
      return result(id, {
        protocolVersion: str(params.protocolVersion) ?? PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          'Search past work with memory_search first, then memory_timeline or memory_get. Use memory_recall_remote only when local results are not enough.',
      });
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: TOOLS });
    case 'tools/call': {
      const name = str(params.name);
      if (!name || !TOOLS.some(t => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
      try {
        const r = await callTool(name, params.arguments, env);
        return result(id, { content: [{ type: 'text', text: r.text }], isError: r.isError });
      } catch (e) {
        return result(id, { content: [{ type: 'text', text: `${name} failed: ${errText(e)}` }], isError: true });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

if (import.meta.main) {
  const rl = readline.createInterface({ input: process.stdin });
  let chain: Promise<void> = Promise.resolve();
  const write = (v: Rec) => process.stdout.write(`${JSON.stringify(v)}\n`);
  rl.on('line', line => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        write(rpcError(null, -32700, 'Parse error'));
        return;
      }
      try {
        const reply = await handle(msg);
        if (reply) write(reply);
      } catch (e) {
        process.stderr.write(`memory server: ${errText(e)}\n`);
      }
    });
  });
}
