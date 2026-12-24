/**
 * Shows for each ask of a list what the rules make of it and what a plan reads in it, side by side, with the time it took.
 *
 *   npx tsx src/asks/compare.ts --file asks.json --plan claudeAgent --model claude-haiku-5-5
 *   npx tsx src/asks/compare.ts --open --plan claudeAgent --model claude-haiku-5-5 --out ~/asks.txt
 *
 * `--file`: made-up conversations, `[{ "name": "...", "right": "...", "messages": [{ "by": "agent", "text": "...", "at": "..." }], "open": [{ "message": 0, "ask": "..." }] }]`.
 * `--open`: the asks that are open in T3 on this computer. With `--db <file>` only those that are open cards of that Dusk.
 * `--newest`: only the newest ask of each conversation. `--most 20`: no more than that many. `--effort low`.
 * `--out <file>`: writes it to a file that only its owner can read. `--numbers`: no words of any message, for sharing.
 * `--answers`: also what the plan wrote, as it came.
 */

import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { NeedsOperatorItem } from '@dusk/shared/types';
import { readClosingAsk, readPlainQuestion } from '../collectors/closing-card.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { collectFromT3, parseClosingBlock } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { runStructuredLlm } from '../services/automation-llm.js';
import type { RuntimeConfig } from '../types.js';
import { ANSWER_SCHEMA, answerValidator, askQuestion, type OpenItem, type ThreadMessage } from './question.js';
import { readAnswer, type Reading } from './reading.js';
import { short } from './words.js';

interface Ask {
  name: string;
  /** What is right, in the words of whoever wrote a made-up conversation. */
  right?: string;
  thread: ThreadMessage[];
  askedId: string;
  rules: NeedsOperatorItem[];
  open: OpenItem[];
}

const { values: given } = parseArgs({
  options: {
    file: { type: 'string' }, open: { type: 'boolean' }, db: { type: 'string' }, plan: { type: 'string' }, model: { type: 'string' },
    effort: { type: 'string' }, most: { type: 'string' }, newest: { type: 'boolean' }, out: { type: 'string' }, numbers: { type: 'boolean' }, answers: { type: 'boolean' },
    together: { type: 'string', default: '3' },
  },
});

/** What the rules find in one message, as a card would show it. */
function byRules(text: string, at: string | null): NeedsOperatorItem[] {
  const block = parseClosingBlock(text, at ?? undefined);
  if (block?.state === 'NEEDS YOU' || block?.state === 'FAILED') return readClosingAsk('t', 'T', text, block).items;
  const plain = readPlainAsk(text);
  return plain ? readPlainQuestion('t', 'T', text, plain).items : [];
}

async function fromFile(file: string): Promise<Ask[]> {
  const list = JSON.parse(await readFile(file, 'utf8')) as {
    name?: string; right?: string; messages: { by: ThreadMessage['by']; text: string; at?: string }[]; open?: { message?: number; ask: string }[];
  }[];
  return list.map(({ name, right, messages, open = [] }, index) => {
    const thread = messages.map((message, place): ThreadMessage => ({ id: `${index}.${place}`, by: message.by, text: message.text, at: message.at ?? null }));
    const asked = thread.findLast(({ by }) => by === 'agent')!;
    return {
      name: name ?? `Ask ${index + 1}`, right, thread, askedId: asked.id, rules: byRules(asked.text, asked.at),
      open: open.map(({ message, ask }, place) => ({
        id: `${index}:${place}`, ask, messageId: message === undefined ? null : thread[message].id, at: message === undefined ? null : thread[message].at,
      })),
    };
  });
}

/** The messages that open cards of a Dusk ask with, and their conversations. Its database is only read. */
async function openCards(file: string): Promise<{ messages: Set<string>; threads: string[] }> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT ask_message_id AS message, thread_id AS thread FROM cards
      WHERE status IN ('open', 'snoozed') AND ask_message_id IS NOT NULL AND thread_id IS NOT NULL`).all();
    return { messages: new Set(rows.map(({ message }) => String(message))), threads: [...new Set(rows.map(({ thread }) => String(thread)))] };
  } finally {
    db.close();
  }
}

async function fromT3(config: RuntimeConfig): Promise<Ask[]> {
  const cards = given.db ? await openCards(given.db) : null;
  const { threadEvalInputsByThread, t3Error } = await collectFromT3(config, undefined, undefined, cards?.threads);
  if (t3Error) throw new Error('T3 could not be read: ' + t3Error);
  const asks: Ask[] = [];
  for (const { messages, evalResult } of threadEvalInputsByThread?.values() ?? []) {
    const waiting = (evalResult?.unresolvedAsks ?? [])
      .filter(({ messageId }) => messageId && (!cards || cards.messages.has(messageId)))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    const thread = messages.filter(({ text }) => text?.trim()).map((one): ThreadMessage => ({
      id: one.message_id, by: one.role === 'assistant' ? 'agent' : one.created_by === 'user' ? 'person' : 'other', text: one.text!, at: one.created_at,
    }));
    waiting.forEach((ask, index) => {
      if (index > 0 && given.newest) return;
      const items = ask.block?.items.length ? ask.block.items : ask.items ?? byRules(ask.bodyText, ask.createdAt);
      asks.push({
        name: `Conversation ${asks.length + 1}, ${waiting.length} open${index ? `, ${index} newer` : ''}`,
        thread, askedId: ask.messageId!, rules: items,
        // The newest one says as well what became of the others.
        open: index ? [] : waiting.slice(1).map((other) => ({ id: other.messageId!, messageId: other.messageId, at: other.createdAt, ask: other.askText })),
      });
    });
  }
  return asks;
}

const when = ({ deadlinePkt, deadlineAt }: NeedsOperatorItem) => (deadlineAt || deadlinePkt ? `      until: ${deadlinePkt ?? ''} = ${deadlineAt ?? 'no moment'}\n` : '');

function show({ rules, right }: Ask, reading: Reading | { none: string }): string {
  const lines = [...(right ? [`  RIGHT: ${right}\n`] : []), `  RULES, ${rules.length} to do\n`];
  rules.forEach((item, index) => {
    lines.push(`    ${item.itemNumber ?? index + 1}. ${short(item.ask, 400)}\n${item.hasDefault ? `      default: ${item.defaultAction}\n` : ''}${when(item)}`);
  });
  if ('none' in reading) return lines.join('') + `  READ: no answer, ${reading.none}\n`;
  if ('wrong' in reading) return lines.join('') + `  READ: thrown away. ${reading.wrong}\n`;
  lines.push(`  READ, ${reading.needsYou ? 'needs you' : 'a report'}: ${reading.title}\n`);
  reading.items.forEach((item, index) => {
    const { kind, number, answers, default: agent, brings, missing, about, quote, open, priority } = item.reading!;
    const press = ({ confirm, effect }: { confirm: boolean; effect: string }) => (confirm ? `, asks once more: ${effect}` : '');
    lines.push(`    ${index + 1}. ${item.ask}\n      ${kind}, ${priority}${number === null ? '' : `, the agent calls it ${number}`}${open ? ', open question' : ''}\n`);
    if (about) lines.push(`      about: ${about}\n`);
    lines.push(`      from: "${short(quote, 200)}"\n`);
    if (answers.length) lines.push(`      buttons: ${answers.map((one) => `[${one.label}${press(one)}]`).join(' ')}\n`);
    if (agent) lines.push(`      default${agent.waits ? ', only waits' : ''}: ${agent.does}${press(agent)}\n`);
    lines.push(when(item));
    for (const { what, to, via, text, writtenAt } of brings) {
      lines.push(`      ${what}${to ? ` for ${to}` : ''}${via ? ` by ${via}` : ''}, written ${writtenAt ?? 'some time'}, ${text.length} letters:\n${text.replace(/^/gm, '        | ')}\n`);
    }
    if (missing) lines.push(`      missing: ${missing.what}${missing.to ? ` for ${missing.to}` : ''}. One press sends: ${missing.says}\n`);
  });
  for (const { id, state, item, settledBy } of reading.earlier) {
    lines.push(`    before, ${id}: ${state}${item === null ? '' : `, now ${item + 1}`}${settledBy ? `, "${settledBy.quote}"` : ''}\n`);
  }
  return lines.join('');
}

/** The same without a word of any message. */
function count({ rules, open }: Ask, reading: Reading | { none: string }): string {
  const known = `rules ${rules.length}, default ${rules.filter(({ hasDefault }) => hasDefault).length}, until ${rules.filter(({ deadlineAt }) => deadlineAt).length}`;
  if ('none' in reading) return `  ${known} | no answer: ${reading.none}\n`;
  if ('wrong' in reading) return `  ${known} | thrown away: ${reading.wrong}\n`;
  const all = reading.items.map(({ reading: item }) => item!);
  const states = reading.earlier.map(({ state }) => state);
  return `  ${known} | ${reading.needsYou ? 'needs you' : 'report'}, read ${all.length} (${all.map(({ kind }) => kind).join(' ')}), ` +
    `buttons ${all.map(({ answers }) => answers.length).join(' ')}, default ${all.filter((item) => item.default).length}, ` +
    `once more ${all.flatMap((item) => [...item.answers, ...(item.default ? [item.default] : [])]).filter(({ confirm }) => confirm).length}, ` +
    `until ${reading.items.filter(({ deadlineAt }) => deadlineAt).length}, brings ${all.flatMap(({ brings }) => brings.map(({ what }) => what)).join(' ') || 0}, ` +
    `missing ${all.filter(({ missing }) => missing).length}` +
    (open.length ? `, before ${open.length}: again ${states.filter((state) => state === 'again').length}, over ${states.filter((state) => state === 'over').length}` : '') + '\n';
}

async function main() {
  if (!given.plan || !given.model || (!given.file && !given.open)) {
    throw new Error('Say which asks and which plan: --file <list.json> or --open, and --plan <its ID in T3> --model <model>.');
  }
  const config = loadConfig();
  const all = given.file ? await fromFile(given.file) : await fromT3(config);
  const asks = all.slice(0, Number(given.most ?? all.length));
  const plan = { provider: given.plan, model: given.model, effort: given.effort ?? '' };
  const parts: string[] = [];
  const took: number[] = [];
  const sizes: number[] = [];
  const became = { read: 0, thrown: 0, none: 0 };
  const next = asks.entries();
  const worker = async () => {
    for (const [index, ask] of next) {
      const question = askQuestion(ask.thread, ask.askedId, ask.open);
      if (!question) continue;
      const from = performance.now();
      const result = await runStructuredLlm(config, plan, question.prompt, ANSWER_SCHEMA, answerValidator);
      const seconds = (performance.now() - from) / 1000;
      const reading = result.ok ? readAnswer(result.data, question, ask.rules) : { none: result.error };
      became['none' in reading ? 'none' : 'wrong' in reading ? 'thrown' : 'read'] += 1;
      took.push(seconds);
      sizes.push(question.prompt.length);
      parts[index] = `${given.numbers ? `Ask ${index + 1}` : `${index + 1}. ${ask.name}`}, ${seconds.toFixed(1)} s, ${question.prompt.length} letters asked\n` +
        (given.numbers ? count : show)(ask, reading) + (given.answers && result.ok ? `  PLAN: ${JSON.stringify(result.data, null, 1).replace(/^/gm, '    ').trim()}\n` : '');
      console.error(`${index + 1} of ${asks.length}: ${seconds.toFixed(1)} s`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(given.together)) }, worker));
  took.sort((a, b) => a - b);
  sizes.sort((a, b) => a - b);
  const at = (list: number[], share: number) => list[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;
  const text = `${parts.filter(Boolean).join('\n')}\n${asks.length} asks to ${plan.model}${plan.effort ? ` with ${plan.effort} effort` : ''}: ` +
    `${became.read} read, ${became.thrown} thrown away, ${became.none} without an answer.\n` +
    `Seconds: half within ${at(took, 0.5).toFixed(1)}, nine in ten within ${at(took, 0.9).toFixed(1)}, the longest ${at(took, 1).toFixed(1)}. ` +
    `Within eight seconds: ${took.filter((one) => one <= 8).length}. Letters asked: half up to ${at(sizes, 0.5)}, the most ${at(sizes, 1)}.\n`;
  if (given.out) writeFileSync(given.out, text, { mode: 0o600 });
  else process.stdout.write(text);
}

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
