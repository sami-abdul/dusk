/**
 * Shows for each conversation of a list what the rules make of its newest ask and what a plan reads in it, side by side,
 * with what the card gets of it and the time it took. No card is changed.
 *
 *   npx tsx src/asks/compare.ts --file asks.json --plan claudeAgent --model claude-haiku-5-5
 *   npx tsx src/asks/compare.ts --open --plan claudeAgent --model claude-haiku-5-5 --out ~/asks.txt
 *
 * `--file`: made-up conversations, `[{ "name": "...", "right": "...", "messages": [{ "by": "agent", "text": "...", "at": "..." }], "card": 0 }]`.
 * `card` is the place of the message that asks, when that is not the last one of the agent.
 * `--open`: the asks that are open in T3 on this computer. With `--db <file>` only those that are open cards of that Dusk.
 * `--each`: every open ask as if it were the newest. `--most 20`: no more than that many. `--effort high`: it is `low` otherwise.
 * `--out <file>`: writes it to a file that only its owner can read. `--numbers`: no words of any message, for sharing.
 * `--answers`: also what the plan wrote, as it came.
 */

import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import type { InboxCard, Needed, NeedsOperatorItem } from '@dusk/shared/types';
import { readClosingAsk, readPlainQuestion } from '../collectors/closing-card.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { collectFromT3, isScheduledPrompt, parseClosingBlock } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { runStructuredLlm } from '../services/automation-llm.js';
import type { RuntimeConfig } from '../types.js';
import { namedDay } from './needed.js';
import { asksOf } from './laid.js';
import { outcomeOf, type CardOutcome } from './outcome.js';
import { ANSWER_SCHEMA, answerValidator, askQuestion, givesAccess, wall, type ThreadMessage } from './question.js';
import { readAnswer, type Reading } from './reading.js';
import { short } from './words.js';

interface Ask {
  name: string;
  /** What is right, in the words of whoever wrote a made-up conversation. */
  right?: string;
  thread: ThreadMessage[];
  askedId: string;
  rules: NeedsOperatorItem[];
  card: Card;
  /** The open cards of later messages, by the message. */
  newer: Map<string, Card>;
}
type Card = Parameters<typeof outcomeOf>[0] & Pick<InboxCard, 'status'>;

const cardOf = (askMessageId: string, items: NeedsOperatorItem[], more: Partial<Card> = {}): Card =>
  ({ kind: 'decision', status: 'open', summary: '', recommendedDefault: null, metadata: {}, ...more, askMessageId, items });

const { values: given } = parseArgs({
  options: {
    file: { type: 'string' }, open: { type: 'boolean' }, db: { type: 'string' }, plan: { type: 'string' }, model: { type: 'string' },
    effort: { type: 'string', default: 'low' }, most: { type: 'string' }, each: { type: 'boolean' }, out: { type: 'string' }, numbers: { type: 'boolean' }, answers: { type: 'boolean' },
    together: { type: 'string', default: '3' },
  },
});

/** What the rules find in one message, as a card would show it. */
function byRules(text: string, at: string | null): NeedsOperatorItem[] {
  const block = parseClosingBlock(text, at ?? undefined);
  if (block?.state === 'NEEDS YOU' || block?.state === 'FAILED') return readClosingAsk('t', text, block).items;
  const plain = readPlainAsk(text);
  return plain ? readPlainQuestion('t', text, plain).items : [];
}

async function fromFile(file: string): Promise<Ask[]> {
  const list = JSON.parse(await readFile(file, 'utf8')) as {
    name?: string; right?: string; messages: { by: ThreadMessage['by']; text: string; at?: string }[]; card?: number;
  }[];
  return list.map(({ name, right, messages, card }, index) => {
    const thread = messages.map((message, place): ThreadMessage => ({ id: `${index}.${place}`, by: message.by, text: message.text, at: message.at ?? null }));
    const asked = card === undefined ? thread.findLast(({ by }) => by === 'agent')! : thread[card];
    const rules = byRules(asked.text, asked.at);
    const newer = thread.slice(thread.indexOf(asked) + 1).filter(({ by }) => by === 'agent').map(({ id, text, at }) => cardOf(id, byRules(text, at))).filter(({ items }) => items.length);
    return { name: name ?? `Ask ${index + 1}`, right, thread, askedId: asked.id, rules, card: cardOf(asked.id, rules), newer: new Map(newer.map((one) => [one.askMessageId!, one])) };
  });
}

/** The open cards of a Dusk by the message that asks, and their conversations. Its database is only read. */
async function openCards(file: string): Promise<{ byMessage: Map<string, Partial<Card>>; threads: string[] }> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT ask_message_id, thread_id, kind, summary, recommended_default, metadata_json, reopened_at FROM cards
      WHERE status IN ('open', 'snoozed') AND ask_message_id IS NOT NULL AND thread_id IS NOT NULL`).all() as Record<string, string | null>[];
    return {
      threads: [...new Set(rows.map((row) => row.thread_id!))],
      byMessage: new Map(rows.map((row) => [row.ask_message_id!, {
        kind: row.kind as InboxCard['kind'], summary: row.summary ?? '', recommendedDefault: row.recommended_default, metadata: JSON.parse(row.metadata_json ?? '{}') as InboxCard['metadata'], reopenedAt: row.reopened_at ?? undefined,
      }])),
    };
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
      .filter(({ messageId }) => messageId && (!cards || cards.byMessage.has(messageId)))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    const thread = messages.filter(({ text }) => text?.trim()).map((one): ThreadMessage => ({
      id: one.message_id, by: one.role === 'assistant' ? 'agent' : one.created_by === 'user' && !isScheduledPrompt(one.message_id) ? 'person' : 'other',
      text: one.role === 'user' ? withoutReplyContext(one.text!) : one.text!, at: one.created_at,
    }));
    const newer = new Map<string, Card>();
    waiting.forEach((ask, index) => {
      const items = ask.block?.items.length ? ask.block.items : ask.items ?? byRules(ask.bodyText, ask.createdAt);
      const card = cardOf(ask.messageId!, items, cards?.byMessage.get(ask.messageId!));
      if (index === 0 || given.each) {
        asks.push({
          name: `Conversation ${asks.length + 1}, ${waiting.length} open${index ? `, ${index} newer` : ''}`,
          thread, askedId: ask.messageId!, rules: items.length || !card.summary ? items : asksOf(card), card, newer: new Map(newer),
        });
      }
      newer.set(ask.messageId!, card);
    });
  }
  return asks;
}

const when = ({ deadlinePkt, deadlineAt }: NeedsOperatorItem) => (deadlineAt || deadlinePkt ? `      until: ${deadlinePkt ?? ''} = ${deadlineAt ?? 'no moment'}\n` : '');
const need = ({ is, day, at, saidBy, quote }: Needed) => `${is} ${at ? `${wall(at)} = ${at}` : namedDay(day)}, said by the ${saidBy}: "${short(quote, 200)}"\n`;

function show({ rules, right }: Ask, reading: Reading | { none: string }): string {
  const lines = [...(right ? [`  RIGHT: ${right}\n`] : []), `  RULES, ${rules.length} to do\n`];
  rules.forEach((item, index) => {
    lines.push(`    ${item.itemNumber ?? index + 1}. ${short(item.ask, 400)}\n${item.hasDefault ? `      default: ${item.defaultAction}\n` : ''}${when(item)}`);
  });
  if ('none' in reading) return lines.join('') + `  READ: no answer, ${reading.none}\n`;
  if ('wrong' in reading) return lines.join('') + `  READ: thrown away. ${reading.wrong}\n`;
  lines.push(`  READ, ${reading.needsYou ? 'needs you' : 'a report'}: ${reading.title}\n`);
  reading.items.forEach((item, index) => {
    const { kind, number, nth, answers, default: agent, brings, missing, about, quote, open, priority } = item.reading!;
    const press = ({ confirm, effect }: { confirm: boolean; effect: string }) => (confirm ? `, asks once more: ${effect}` : '');
    lines.push(`    ${index + 1}. ${item.ask}\n      ${kind}, ${priority}${number === null ? '' : `, the agent calls it ${number}`}${nth ? `, number ${nth} with these words` : ''}${open ? ', open question' : ''}\n`);
    if (about) lines.push(`      about: ${about}\n`);
    lines.push(`      from: "${short(quote, 200)}"\n`);
    if (answers.length) lines.push(`      buttons: ${answers.map((one) => `[${one.label}${one.says.replace(/\.$/, '') === one.label ? '' : ` sends "${short(one.says, 120)}"`}${press(one)}]`).join(' ')}\n`);
    if (agent) lines.push(`      default${agent.waits ? ', only waits' : ''}: ${agent.does}${press(agent)}\n`);
    lines.push(item.needed ? `      needed: ${need(item.needed)}` : when(item));
    for (const { what, to, via, text, writtenAt } of brings) {
      lines.push(`      ${what}${to ? ` for ${to}` : ''}${via ? ` by ${via}` : ''}, written ${writtenAt ?? 'some time'}, ${text.length} letters:\n${text.replace(/^/gm, '        | ')}\n`);
    }
    if (missing) lines.push(`      missing: ${missing.what}${missing.to ? ` for ${missing.to}` : ''}. One press sends: ${missing.says}\n`);
  });
  for (const { rule, settledBy } of reading.gone) lines.push(`    ${rule + 1} of the rules waits no more: ${settledBy ? `"${settledBy.quote}"` : 'it is no ask'}\n`);
  if (reading.finished) lines.push(`    FINISHED: ${reading.finished.what}\n      look: ${reading.finished.look ?? 'it does not say'} ${reading.finished.url ?? ''}\n`);
  if (reading.next) lines.push(`    NEXT: ${reading.next.what}\n      ${need(reading.next)}`);
  return lines.join('');
}

/** What the card gets of it. */
function outcome({ card, rules }: Ask, { closes, folds, needed, undated, needsYou }: CardOutcome): string {
  const words = given.numbers ? '' : closes?.by ? `, by the words of the ${closes.by.by}: "${short(closes.by.quote, 160)}"` : closes?.isAskedAgain ? ', a newer card asks the same' : ', it asked for nothing';
  if (closes) return `  CARD: closes${words}\n`;
  return `  CARD: stays${card.reopenedAt ? ', the person had opened it again' : ''}${folds.length ? `, ${folds.length} of ${rules.length} settled` : ''}` +
    `${Object.keys(needed).length ? `, a day for ${Object.keys(needed).length}` : ''}${Object.keys(undated).length ? `, no day for ${Object.keys(undated).length}` : ''}` +
    `${needsYou ? '' : ', holds nobody up'}\n`;
}

/** The same without a word of any message. */
function count({ rules }: Ask, reading: Reading | { none: string }): string {
  const known = `rules ${rules.length}, default ${rules.filter(({ hasDefault }) => hasDefault).length}, until ${rules.filter(({ deadlineAt }) => deadlineAt).length}`;
  if ('none' in reading) return `  ${known} | no answer: ${reading.none}\n`;
  if ('wrong' in reading) return `  ${known} | thrown away: ${reading.wrong}\n`;
  const all = reading.items.map(({ reading: item }) => item!);
  return `  ${known} | ${reading.needsYou ? 'needs you' : 'report'}, read ${all.length} (${all.map(({ kind }) => kind).join(' ')}), ` +
    `buttons ${all.map(({ answers }) => answers.length).join(' ')}, default ${all.filter((item) => item.default).length}, ` +
    `once more ${all.flatMap((item) => [...item.answers, ...(item.default ? [item.default] : [])]).filter(({ confirm }) => confirm).length}, ` +
    `until ${reading.items.filter(({ deadlineAt }) => deadlineAt).length}, needed ${reading.items.flatMap(({ needed }) => (needed ? [`${needed.is}${needed.at ? ' at' : ''}`] : [])).join(' ') || 0}, brings ${all.flatMap(({ brings }) => brings.map(({ what }) => what)).join(' ') || 0}, ` +
    `missing ${all.filter(({ missing }) => missing).length}, settled ${reading.gone.filter(({ settledBy }) => settledBy).length}, ` +
    `no ask ${reading.gone.filter(({ settledBy }) => !settledBy).length}, finished ${reading.finished ? 1 : 0}, next ${reading.next ? 1 : 0}\n`;
}

async function main() {
  if (!given.plan || !given.model || (!given.file && !given.open)) {
    throw new Error('Say which asks and which plan: --file <list.json> or --open, and --plan <its ID in T3> --model <model>.');
  }
  const config = loadConfig();
  const all = given.file ? await fromFile(given.file) : await fromT3(config);
  const asks = all.slice(0, Number(given.most ?? all.length));
  const plan = { provider: given.plan, model: given.model, effort: given.effort };
  const parts: string[] = [];
  const took: number[] = [];
  const sizes: number[] = [];
  const became = { read: 0, thrown: 0, none: 0 };
  const cards = { closes: 0, settles: 0, days: 0, offers: 0 };
  const next = asks.entries();
  const worker = async () => {
    for (const [index, ask] of next) {
      const question = askQuestion(ask.thread, ask.askedId, ask.rules, { isAccess: givesAccess(ask.card) });
      if (!question) continue;
      const from = performance.now();
      const result = await runStructuredLlm(config, plan, question.prompt, ANSWER_SCHEMA, answerValidator);
      const seconds = (performance.now() - from) / 1000;
      const reading = result.ok ? readAnswer(result.data, question, ask.rules) : { none: result.error };
      became['none' in reading ? 'none' : 'wrong' in reading ? 'thrown' : 'read'] += 1;
      took.push(seconds);
      sizes.push(question.prompt.length);
      // Where the rules find nothing to ask there is no card.
      const gets = 'items' in reading && ask.rules.length ? outcomeOf(ask.card, reading, { cardOf: (messageId) => ask.newer.get(messageId) ?? null }) : null;
      if (gets?.closes) cards.closes += 1;
      else if (gets) {
        if (gets.folds.length) cards.settles += 1;
        if (Object.keys(gets.needed).length) cards.days += 1;
        if (!gets.needsYou) cards.offers += 1;
      }
      parts[index] = `${given.numbers ? `Ask ${index + 1}` : `${index + 1}. ${ask.name}`}, ${seconds.toFixed(1)} s, ${question.prompt.length} letters asked\n` +
        (given.numbers ? count : show)(ask, reading) + (gets ? outcome(ask, gets) : '') + (given.answers && result.ok ? `  PLAN: ${JSON.stringify(result.data, null, 1).replace(/^/gm, '    ').trim()}\n` : '');
      console.error(`${index + 1} of ${asks.length}: ${seconds.toFixed(1)} s`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(given.together)) }, worker));
  took.sort((a, b) => a - b);
  sizes.sort((a, b) => a - b);
  const at = (list: number[], share: number) => list[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;
  const text = `${parts.filter(Boolean).join('\n')}\n${asks.length} asks to ${plan.model}${plan.effort ? ` with ${plan.effort} effort` : ''}: ` +
    `${became.read} read, ${became.thrown} thrown away, ${became.none} without an answer.\n` +
    `Cards: ${cards.closes} close. Of those that stay ${cards.settles} have something settled, ${cards.days} get a day and ${cards.offers} hold nobody up.\n` +
    `Seconds: half within ${at(took, 0.5).toFixed(1)}, nine in ten within ${at(took, 0.9).toFixed(1)}, the longest ${at(took, 1).toFixed(1)}. ` +
    `Within eight seconds: ${took.filter((one) => one <= 8).length}, within twenty: ${took.filter((one) => one <= 20).length}. Letters asked: half up to ${at(sizes, 0.5)}, the most ${at(sizes, 1)}.\n`;
  if (given.out) writeFileSync(given.out, text, { mode: 0o600 });
  else process.stdout.write(text);
}

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
