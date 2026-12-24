/** What the commands say and ask, and how they end. */
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { again } from './product.mjs';

export const say = (...lines) => console.log(lines.join('\n'));

/** A few things in one sentence: "a, b and c". */
export const inWords = (things) => things.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** Ends a command with one line for the person, after what was begun is put back. */
export class Stop extends Error {
  constructor(line, code = 1) {
    super(line);
    this.code = code;
  }
}

// ---- Ctrl+C ----

const stopping = new AbortController();
/** Fires when the person stops the command or closes its terminal. */
export const stopped = stopping.signal;
let finishing = false;

/** Does a part that must not end halfway, such as the change from one version to the other. */
export async function toTheEnd(work) {
  stopped.throwIfAborted();
  finishing = true;
  try {
    return await work();
  } finally {
    finishing = false;
  }
}

function onSignal() {
  if (finishing) say('\nOne moment. This has to finish first.');
  else stopping.abort(new Stop('\nStopped. Nothing was changed.', 130));
}

// ---- Questions and steps ----

/** Asks before anything changes. Enter means `usual`. Without a terminal to ask in, only `--yes` goes on. */
export async function agree(question, yes, usual = 'yes') {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new Stop(`Nothing was changed. To go on without this question, run:${again('--yes')}`, 2);
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  terminal.on('SIGINT', onSignal);
  const closed = new Promise((resolve) => terminal.once('close', () => resolve('no')));
  try {
    const answer = await Promise.race([terminal.question(`${question} ${usual === 'yes' ? '[Y/n]' : '[y/N]'} `, { signal: stopped }), closed]);
    return /^y(es)?$/i.test(answer.trim() || usual);
  } catch (err) {
    throw stopped.reason ?? err;
  } finally {
    terminal.close();
  }
}

/** One step of a command, with the time it took. */
export async function step(label, work) {
  const started = Date.now();
  const line = (mark) => {
    const seconds = Math.round((Date.now() - started) / 1000);
    return `${mark} ${label}${seconds > 1 ? ` (${seconds} s)` : ''}`;
  };
  const live = process.stdout.isTTY;
  if (live) process.stdout.write(line('…'));
  const clock = live ? setInterval(() => process.stdout.write(`\r${line('…')}`), 1000) : undefined;
  let mark = '✗';
  try {
    const result = await work();
    mark = '✓';
    return result;
  } finally {
    clearInterval(clock);
    console.log(`${live ? '\r' : ''}${line(mark)}`);
  }
}

// ---- Options and the end ----

/** The comment at the top of a command's `.sh` file, which is its help. */
export function helpOf(name) {
  const lines = fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').split('\n').slice(1);
  return lines.slice(0, lines.findIndex((line) => !line.startsWith('#'))).map((line) => line.replace(/^# ?/, '')).join('\n');
}

/** The options after the command, and up to `most` other words in `rest`. Anything else ends it with its help. */
export function options(known, help, most = 0) {
  const given = { rest: [] };
  const args = process.argv.slice(2);
  while (args.length) {
    const arg = args.shift();
    const kind = known[arg];
    if (arg === '-h' || arg === '--help') {
      say(help);
      process.exit(0);
    }
    if (kind === undefined && arg.startsWith('-')) throw new Stop(`There is no option ${arg}.\n\n${help}`, 2);
    if (kind === undefined && given.rest.length === most) throw new Stop(`This is one word too many: ${arg}\n\n${help}`, 2);
    if (kind === undefined) given.rest.push(arg);
    else if (kind === 'value' && !args[0]) throw new Stop(`${arg} needs a value.\n\n${help}`, 2);
    else given[arg.slice(2)] = kind === 'value' ? args.shift() : true;
  }
  return given;
}

/** Runs a command to its end, and says a `Stop` in one line. Anything else is a fault with its stack. */
export async function main(command) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, onSignal);
  // A terminal that was closed must not end a command that is between two versions.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
  try {
    await command();
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    console.error(err.message);
    process.exitCode = err.code;
  }
}
