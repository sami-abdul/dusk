/*
 * What the tries with a real plan share. Each has made-up cases, and asks about them in the very way the app does: the same
 * question, the same program, the same check of the answer. The report says how often it was right and how long it took.
 *
 *   node scripts/<try>/try.mjs --plan <plan> --with <model>[:<effort>] [--with ...] [case ...]
 *
 * <plan> is the ID that T3 gives it, such as `claudeAgent`, from the settings of the T3 in `--t3 <folder>` or
 * ~/.t3/userdata. Without a case it runs all of them, and a part of a name stands for all that have it. `--at-once <n>` says
 * how many at a time, 2 if not given, and `--times <n>` asks each one again. `--words` only shows the questions. The results
 * go to `--out <folder>`, or to a new folder for temporary files.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { tsImport } = await import(pathToFileURL(createRequire(new URL('../../server/package.json', import.meta.url)).resolve('tsx/esm/api')).href);
/** A file of the server as the app runs it, by its path in `server/src`. */
export const fromServer = (file) => tsImport(new URL(`../../server/src/${file}`, import.meta.url).href, import.meta.url);

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const at = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * part) - 1)];

/**
 * Runs the cases that the command line names. `questionOf`: what the app asks about a case, and `asked` the prompt, the schema
 * and the validator for that. `next`: what it asks after an answer that leaves something open, or null. `judge`: all that is wrong
 * with the last answer, where the first words say how bad it is. `counts`: how often each of these came, by the name for it in the
 * report.
 */
export async function tryPlans({ name: folder, cases, questionOf, asked: askedFor, next = () => null, judge, counts }) {
  const { values: asked, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      plan: { type: 'string' }, with: { type: 'string', multiple: true, default: [] }, t3: { type: 'string', default: process.env.T3_DATA_DIR ?? join(homedir(), '.t3', 'userdata') },
      'at-once': { type: 'string', default: '2' }, times: { type: 'string', default: '1' }, out: { type: 'string' }, words: { type: 'boolean' },
    },
  });
  const named = (part) => (cases[part] ? [part] : Object.keys(cases).filter((name) => name.includes(part)));
  const unknown = positionals.filter((part) => !named(part).length);
  const names = positionals.length ? [...new Set(positionals.flatMap(named))] : Object.keys(cases);
  if (unknown.length || (!asked.words && (!asked.plan || !asked.with.length))) {
    console.error(`${unknown.length ? `No such case: ${unknown.join(', ')}\n` : ''}Usage: node scripts/${folder}/try.mjs --plan <plan> --with <model>[:<effort>] [case ...]\n\nCases:\n${
      Object.entries(cases).map(([name, { words }]) => `  ${name.padEnd(28)} ${words.replaceAll('\n', ' / ').slice(0, 90)}`).join('\n')}`);
    process.exit(2);
  }
  if (asked.words) {
    for (const name of names) console.log(`===== ${name}\n${askedFor(questionOf(cases[name])).prompt}\n`);
    process.exit(0);
  }

  const { runStructuredLlm } = await fromServer('services/automation-llm.ts');
  const { resolveProviderHomePath } = await fromServer('services/provider-catalog.ts');
  const config = { t3DataDir: asked.t3 };
  const out = asked.out ?? mkdtempSync(join(tmpdir(), `${folder}-`));
  mkdirSync(out, { recursive: true });

  /** How long the program takes to start and to say which version it is: this much of each answer is no reading. */
  async function startTime() {
    const home = resolveProviderHomePath(config, asked.plan);
    if ('reason' in home || !home.binaryPath) return null;
    const times = [];
    for (let run = 0; run < 3; run += 1) {
      const from = performance.now();
      await new Promise((done) => execFile(home.binaryPath, ['--version'], { env: { ...process.env, ...home.variables }, timeout: 20_000 }, done));
      times.push(performance.now() - from);
    }
    return Math.min(...times);
  }

  async function tryWith(pick) {
    const [model, effort = ''] = pick.split(':');
    const results = [];
    const waiting = Array.from({ length: Number(asked.times) }, () => names).flat();
    console.log(`\n===== ${asked.plan}, ${model}${effort ? ` at ${effort}` : ''}: ${waiting.length} questions, ${asked['at-once']} at a time`);
    await Promise.all(Array.from({ length: Number(asked['at-once']) }, async () => {
      for (let name = waiting.shift(); name; name = waiting.shift()) {
        const from = performance.now();
        let question, answer, rounds = 0;
        for (let after = questionOf(cases[name]); after; after = answer.ok ? next(question, answer.data) : null) {
          question = after;
          const { prompt, schema, validator } = askedFor(question);
          answer = await runStructuredLlm(config, { provider: asked.plan, model, effort }, prompt, schema, validator);
          rounds += 1;
        }
        const ms = performance.now() - from;
        const wrong = answer.ok ? judge(cases[name], question, answer.data) : [`NO ANSWER: ${answer.error}`];
        results.push({ name, words: cases[name].words, ms: Math.round(ms), rounds, wrong, answer: answer.ok ? answer.data : null });
        console.log(`${wrong.length ? 'WRONG' : 'right'}  ${name.padEnd(28)} ${seconds(ms).padStart(7)}${rounds > 1 ? `, asked ${rounds} times` : ''}`);
        for (const text of wrong) console.log(`       ${text}`);
      }
    }));
    const times = results.filter(({ answer }) => answer).map(({ ms }) => ms).sort((a, b) => a - b);
    const count = (start) => results.flatMap(({ wrong }) => wrong).filter((text) => text.startsWith(start)).length;
    const line = [
      `${results.filter(({ wrong }) => !wrong.length).length} of ${results.length} right`,
      ...Object.entries({ ...counts, 'no answer': 'NO ANSWER' }).map(([label, start]) => `${label}: ${count(start)}`),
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
}
