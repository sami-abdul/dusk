#!/usr/bin/env node
/*
 * Has a real plan read what people answer their agents, in made-up cases, and says how often it was right and how long
 * it took. It asks in the very way the app does: the same question, the same program, the same check of the answer.
 *
 *   node scripts/answer-try/try.mjs --plan <plan> --with <model>[:<effort>] [--with ...] [case ...]
 *
 * <plan> is the ID that T3 gives it, such as `claudeAgent`, from the settings of the T3 in `--t3 <folder>` or
 * ~/.t3/userdata. Without a case it runs all of them, and a part of a name stands for all that have it: `after-` for what a
 * person writes once they have answered. `--at-once <n>` says how many at a time, 2 if not given, and `--times <n>` asks each
 * one again. `--words` only shows the questions. The results go to `--out <folder>`, or to a new folder for temporary files.
 * All names and texts are made up.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ASKS, CASES, WRITTEN_AT } from './cases.mjs';

const { values: asked, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    plan: { type: 'string' }, with: { type: 'string', multiple: true, default: [] }, t3: { type: 'string', default: process.env.T3_DATA_DIR ?? join(homedir(), '.t3', 'userdata') },
    'at-once': { type: 'string', default: '2' }, times: { type: 'string', default: '1' }, out: { type: 'string' }, words: { type: 'boolean' },
  },
});

const { tsImport } = await import(pathToFileURL(createRequire(new URL('../../server/package.json', import.meta.url)).resolve('tsx/esm/api')).href);
const server = (file) => tsImport(new URL(`../../server/src/${file}`, import.meta.url).href, import.meta.url);
const { answerPrompt, answerQuestion, answerSchema, answerValidator, checked, itemsOf } = await server('answers/question.ts');

const named = (part) => (CASES[part] ? [part] : Object.keys(CASES).filter((name) => name.includes(part)));
const unknown = positionals.filter((part) => !named(part).length);
const names = positionals.length ? [...new Set(positionals.flatMap(named))] : Object.keys(CASES);
if (unknown.length || (!asked.words && (!asked.plan || !asked.with.length))) {
  console.error(`${unknown.length ? `No such case: ${unknown.join(', ')}\n` : ''}Usage: node scripts/answer-try/try.mjs --plan <plan> --with <model>[:<effort>] [case ...]\n\nCases:\n${
    Object.entries(CASES).map(([name, { words }]) => `  ${name.padEnd(28)} ${words.replaceAll('\n', ' / ').slice(0, 90)}`).join('\n')}`);
  process.exit(2);
}

/** The question of a case, as the app puts it. */
function questionOf({ ask, before = [], settled = {}, words, later = [] }) {
  const { asked: body, items } = ASKS[ask];
  const onCard = items.map((one, at) => ({ itemNumber: at + 1, ask: one.ask, context: one.context, defaultAction: one.default ?? '', hasDefault: one.default !== null }));
  const settledBy = (number) => (typeof settled === 'string' ? settled : settled[number] ?? null);
  return answerQuestion(itemsOf({ items: onCard, summary: body, recommendedDefault: null }).map((one) => ({ ...one, settledBy: settledBy(one.number) })), body, before, words, later, WRITTEN_AT);
}

if (asked.words) {
  for (const name of names) console.log(`===== ${name}\n${answerPrompt(questionOf(CASES[name]))}\n`);
  process.exit(0);
}

const { runStructuredLlm } = await server('services/automation-llm.ts');
const { resolveProviderHomePath } = await server('services/provider-catalog.ts');
const config = { t3DataDir: asked.t3 };

/** How long the program takes to start and to say which version it is: this much of each answer is no reading. */
async function startTime() {
  const home = resolveProviderHomePath(config, asked.plan);
  if ('reason' in home || !home.binaryPath) return null;
  const times = [];
  for (let at = 0; at < 3; at += 1) {
    const from = performance.now();
    await new Promise((done) => execFile(home.binaryPath, ['--version'], { env: { ...process.env, ...home.variables }, timeout: 20_000 }, done));
    times.push(performance.now() - from);
  }
  return Math.min(...times);
}

/** What is wrong with one reading. The first word says how bad it is. */
function judge({ want, asks }, question, reading) {
  const said = checked(question, reading);
  const wrong = [];
  for (const { number, settledBy } of question.items) {
    const { settled, day, time } = said.get(number);
    const [is, wanted] = [[settled, day, time].filter(Boolean).join(' '), want[number] ?? (settledBy === null ? 'open' : 'as it was')];
    if (wanted === 'any' || (wanted === 'open' ? !['yes', 'moved'].includes(settled) : wanted === 'as it was' ? !['again', 'moved'].includes(settled) : is === wanted)) continue;
    // A card with one item was closed at once by the word rules. Only a sure "no" opens it again.
    const what = settled === 'moved' ? 'MOVED' : wanted.startsWith('moved') && is !== 'yes' ? 'not moved' : is === 'again' ? 'opened' : wanted === 'again' ? 'NOT OPENED' : is === 'yes' ? 'CLOSED' : wanted === 'yes' ? 'left open' : 'not sure';
    const quoted = reading.items.find((item) => item.number === number)?.settled === 'yes' && is !== 'yes' ? ', and the words it names are not the person\'s' : '';
    wrong.push(`${what}: ${number} is ${is} and should be ${wanted}${quoted}`);
  }
  if (asks !== undefined && reading.asksBack !== asks) wrong.push(`asks: it says that the person ${reading.asksBack ? 'asks' : 'does not ask'} something back`);
  return wrong;
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const at = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * part) - 1)];
const out = asked.out ?? mkdtempSync(join(tmpdir(), 'answer-try-'));
mkdirSync(out, { recursive: true });

async function tryWith(pick) {
  const [model, effort = ''] = pick.split(':');
  const results = [];
  const waiting = Array.from({ length: Number(asked.times) }, () => names).flat();
  console.log(`\n===== ${asked.plan}, ${model}${effort ? ` at ${effort}` : ''}: ${waiting.length} questions, ${asked['at-once']} at a time`);
  await Promise.all(Array.from({ length: Number(asked['at-once']) }, async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) {
      const question = questionOf(CASES[name]);
      const from = performance.now();
      const answer = await runStructuredLlm(config, { provider: asked.plan, model, effort }, answerPrompt(question), answerSchema(question), answerValidator(question));
      const ms = performance.now() - from;
      const wrong = answer.ok ? judge(CASES[name], question, answer.data) : [`NO ANSWER: ${answer.error}`];
      results.push({ name, words: CASES[name].words, ms: Math.round(ms), wrong, answer: answer.ok ? answer.data : null });
      console.log(`${wrong.length ? 'WRONG' : 'right'}  ${name.padEnd(28)} ${seconds(ms).padStart(7)}`);
      for (const text of wrong) console.log(`       ${text}`);
    }
  }));
  const times = results.filter(({ answer }) => answer).map(({ ms }) => ms).sort((a, b) => a - b);
  const count = (start) => results.flatMap(({ wrong }) => wrong).filter((text) => text.startsWith(start)).length;
  const line = [
    `${results.filter(({ wrong }) => !wrong.length).length} of ${results.length} right`,
    `closed and should not be: ${count('CLOSED')}`, `moved and should not be, or to another day: ${count('MOVED')}`, `not opened again: ${count('NOT OPENED')}`, `not moved: ${count('not moved')}`, `left open: ${count('left open')}`, `opened again and should not be: ${count('opened')}`, `not sure: ${count('not sure')}`, `asks back wrong: ${count('asks')}`, `no answer: ${count('NO ANSWER')}`,
    ...(times.length ? [`half within ${seconds(at(times, 0.5))}`, `nine of ten within ${seconds(at(times, 0.9))}`, `the slowest ${seconds(times.at(-1))}`,
      `within three seconds: ${times.filter((ms) => ms <= 3_000).length} of ${times.length}`] : []),
  ].join('\n  ');
  console.log(`\n  ${line}`);
  writeFileSync(join(out, `${pick.replace(/[^\w.-]+/g, '-')}.json`), JSON.stringify({ plan: asked.plan, model, effort, results }, null, 2));
  return `${model}${effort ? ` at ${effort}` : ''}\n  ${line}`;
}

const start = await startTime();
console.log(start === null ? 'How long the program takes to start could not be found out.' : `The program alone takes ${seconds(start)} to start and name its version.`);
const lines = [];
for (const pick of asked.with) lines.push(await tryWith(pick));
if (lines.length > 1) console.log(`\n===== All\n${lines.join('\n')}`);
console.log(`\nEach answer is in ${out}`);
