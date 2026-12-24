// Dream lesson notes: small dated notes in <okf>/dream/<topic>/<note>.md, the format the dream pass has
// always written. Each lesson is one dated bullet. Every write goes through the privacy module.
import fs from 'node:fs';
import path from 'node:path';
import { sanitize, screenFact } from '../lib/privacy.ts';
import { validSid } from '../lib/store.ts';
import { clip, normText, slug } from '../lib/util.ts';
import { ensureIndexLink, requireBundle, type WriteResult } from './okf.ts';

export interface LessonInput {
  text: string;
  topic?: string;
  note?: string;
  session?: string;
  date: string;
}

function titleOf(note: string): string {
  const t = note.replace(/-/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function writeLesson(okfDir: string, dreamDir: string, l: LessonInput): WriteResult {
  requireBundle(okfDir);
  const s = screenFact(l.text, 600);
  if (!s.ok) throw new Error(`Not written: ${s.reason}.`);
  const topic = slug(sanitize(l.topic ?? 'general'), 4);
  const note = slug(sanitize(l.note ?? s.text), 6);
  const dir = path.join(dreamDir, topic);
  const file = path.join(dir, `${note}.md`);
  const sid = validSid(l.session);
  const bullet = `- (${l.date}) ${s.text}${sid ? ` Source: session ${sid}.` : ''}`;
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (normText(text).includes(normText(s.text))) return { file, added: false };
    fs.appendFileSync(file, `${text.endsWith('\n') ? '' : '\n'}${bullet}\n`);
  } else {
    fs.mkdirSync(dir, { recursive: true });
    const fm = `---\ntype: Reference\ndescription: ${JSON.stringify(clip(s.text, 150))}\ngenerated: { by: dream, at: ${l.date} }\n---\n`;
    fs.writeFileSync(file, `${fm}\n# ${titleOf(note)}\n\n${bullet}\n`);
  }
  ensureIndexLink(
    path.join(dir, 'index.md'),
    `${note}.md`,
    `- [${titleOf(note)}](${note}.md): ${clip(s.text, 100)}`,
    `# ${titleOf(topic)}\n`,
  );
  ensureIndexLink(
    path.join(dreamDir, 'index.md'),
    `${topic}/index.md`,
    `- [${titleOf(topic)}](${topic}/index.md)`,
    '# Dream lessons\n',
  );
  const rel = path.relative(okfDir, dreamDir).split(path.sep).join('/');
  ensureIndexLink(
    path.join(okfDir, 'index.md'),
    `${rel}/index.md`,
    `- [Dream lessons](${rel}/index.md): lessons distilled from past sessions.`,
    '',
  );
  return { file, added: true };
}
