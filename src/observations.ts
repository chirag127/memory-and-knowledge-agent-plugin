// Typed observations land in the existing stores, in today's formats:
//   preference -> auto-memory (user)       + fact queue -> Gemini
//   correction -> auto-memory (feedback)   + fact queue -> Gemini
//   decision   -> OKF decision note (or auto-memory project when there is no bundle) + fact queue -> Gemini
//   note       -> auto-memory (reference)  + fact queue -> Gemini
//   work       -> fact queue -> Gemini
//   lesson     -> dream lesson note
// The privacy module screens the text once up front, and each store screens it again on write.
import type { Config } from './lib/config.ts';
import { screenFact } from './lib/privacy.ts';
import { day, errText } from './lib/util.ts';
import { type MemoryType, writeMemory } from './stores/auto-memory.ts';
import { writeLesson } from './stores/dream-notes.ts';
import { describeQueue, queueFact } from './stores/fact-queue.ts';
import { type GeminiStore, geminiStore } from './stores/gemini.ts';
import { hasBundle, writeDecision } from './stores/okf.ts';

export const OBS_TYPES = ['preference', 'correction', 'decision', 'work', 'note', 'lesson'] as const;
export type ObsType = (typeof OBS_TYPES)[number];

export interface Observation {
  type: ObsType;
  text: string;
  title?: string;
  why?: string;
  replaces?: string;
  topic?: string;
  note?: string;
  session?: string;
}

export interface RememberResult {
  code: number;
  lines: string[];
  errors: string[];
}

const MEMORY_TYPE: Partial<Record<ObsType, MemoryType>> = {
  preference: 'user',
  correction: 'feedback',
  decision: 'project',
  note: 'reference',
};

export function remember(
  cfg: Config,
  o: Observation,
  now = new Date(),
  gemini: GeminiStore | null = geminiStore(cfg.gemini),
): RememberResult {
  const s = screenFact(o.text);
  if (!s.ok) return { code: 1, lines: [], errors: [`Not saved: ${s.reason}.`] };
  const date = day(now);
  const lines: string[] = [];
  const errors: string[] = [];
  const step = (label: string, fn: () => string) => {
    try {
      lines.push(`${label}: ${fn()}`);
    } catch (e) {
      errors.push(`${label} failed: ${errText(e)}`);
    }
  };

  if (o.type === 'lesson') {
    step('Dream lesson', () => {
      const r = writeLesson(cfg.okfDir, cfg.dreamDir, {
        text: o.text,
        topic: o.topic,
        note: o.note,
        session: o.session,
        date,
      });
      return `${r.added ? 'added to' : 'already in'} ${r.file}`;
    });
    return { code: errors.length ? 1 : 0, lines, errors };
  }

  if (o.type === 'decision' && hasBundle(cfg.okfDir)) {
    step('OKF decision', () => {
      const r = writeDecision(cfg.okfDir, { text: o.text, title: o.title, why: o.why, date });
      return `${r.added ? 'added to' : 'already in'} ${r.file}`;
    });
  } else {
    const type = MEMORY_TYPE[o.type];
    if (type) {
      step('Auto-memory', () => {
        const r = writeMemory(cfg.autoMemoryDir, { type, text: o.text, title: o.title });
        return `${r.added ? 'wrote' : 'already in'} ${r.file}${r.warning ? `. ${r.warning}` : ''}`;
      });
    }
  }

  if (!cfg.data) {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal placeholder shown to the user
    errors.push('Fact queue skipped: no data folder. Pass --data "${CLAUDE_PLUGIN_DATA}".');
  } else {
    try {
      const q = queueFact(
        cfg.data,
        { category: o.type, text: o.text, replaces: o.replaces, session: o.session },
        gemini,
        now,
      );
      const d = describeQueue(q);
      lines.push(...d.lines.map(l => `Fact queue: ${l}`));
      errors.push(...d.errors);
    } catch (e) {
      errors.push(`Fact queue failed: ${errText(e)}`);
    }
  }
  return { code: errors.length ? 1 : 0, lines, errors };
}
