import { clipLine } from '@dusk/shared/comms-people';
import { pullBuild } from '@dusk/shared/types';

/*
 * What a message says by itself of the work it is about: keys, addresses and numbers. Nothing here knows any work,
 * so a text is read once, and held against each new list after that.
 */

export interface Signs {
  /** `sure` as its tracker writes it, or with a number that no version and no step has. "ios-18" is a system as often as a task. */
  keys: readonly { key: string; written: string; sure: boolean }[];
  /** As `addressOf` spells them. */
  addresses: readonly string[];
  /** Numbers of pull requests, each with what stands beside it and can be its repository. */
  numbers: readonly { number: number; beside: readonly string[] }[];
}

/** What is longer is no message that somebody wrote. */
const READ_CHARS = 20_000;
/** Only at the start of a word, so that a long text without a space is not read again for each of its letters. */
const START = String.raw`(?<![\p{L}\p{N}._/-])`;
const ADDRESS = new RegExp(String.raw`(?<![\p{L}\p{N}.-])(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?\/[^\s<>|"'\x60\]]+`, 'giu');
const KEY = /(?<![\p{L}\p{N}])([a-z0-9]+)-(\d{1,7})(?![\p{L}\p{N}])/giu;
const NAME = String.raw`[\p{L}\p{N}][\p{L}\p{N}._-]*(?:\/[\p{L}\p{N}][\p{L}\p{N}._-]*)?`;
const PULL = String.raw`(?:PRs?|MRs?|(?:pull|merge)[ -]requests?)[\s#!:-]{0,3}(\d{1,7})(?![\p{L}\p{N}])`;
const IN = String.raw`\s{1,3}(?:in|of|on|from|for|at)\s{1,3}(?:the\s{1,3})?(${NAME})`;
/** "acme/shop#214" and "shop#214". */
const GLUED = new RegExp(`${START}(${NAME})#(\\d{1,7})(?![\\p{L}\\p{N}])`, 'giu');
/** "PR 214 in shop" and "the shop PR #214". */
const SAID = new RegExp(`${START}(?:(${NAME})\\s{1,3})?${PULL}(?:${IN})?`, 'giu');
/** "checkout-service #214". A word of every day, as in "the shop #214", can be a shop with that number. */
const BESIDE = new RegExp(`${START}(${NAME})\\s{1,3}#(\\d{1,7})(?![\\p{L}\\p{N}])`, 'giu');
const BARE = new RegExp(`(?<![\\p{L}\\p{N}#&/])#(\\d{1,7})(?![\\p{L}\\p{N}])(?:${IN})?`, 'giu');

/** One spelling for two links to the same thing. A pull request's ends with its number and a Linear task's with its key. */
export function addressOf(url: string): string {
  const plain = url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/u, '').replace(/[^\p{L}\p{N}]+$/u, '');
  return pullBuild(plain).slice('pull:'.length).replace(/^(linear\.app\/[^/]+\/issue\/[^/]+)\/.*$/u, '$1');
}

const slug = (name: string) => name.toLowerCase().replace(/[._-]+$/u, '');
const isSlug = (name: string) => /[-_./\d]/u.test(slug(name));

/** What a text names. A link names only what its address does, never a key that stands in it. */
export function signsIn(text: string): Signs {
  const whole = text.slice(0, READ_CHARS);
  const addresses = [...new Set([...whole.matchAll(ADDRESS)].map(([url]) => addressOf(url)))];
  const rest = whole.replace(ADDRESS, ' ');
  const keys = new Map<string, Signs['keys'][number]>();
  for (const [written, code, digits] of rest.matchAll(KEY)) {
    // A date, as in "24-12".
    if (/^\d+$/.test(code)) continue;
    const key = written.toUpperCase();
    const isSure = code === code.toUpperCase() || digits.length > 2;
    if (!keys.get(key)?.sure) keys.set(key, { key, written, sure: isSure });
  }
  const numbers = new Map<number, Set<string>>();
  const add = (digits: string, ...beside: (string | undefined)[]) => {
    const known = numbers.get(Number(digits)) ?? new Set();
    numbers.set(Number(digits), known);
    for (const name of beside) if (name) known.add(slug(name));
  };
  for (const [, name, digits] of rest.matchAll(GLUED)) add(digits, name);
  for (const [, before, digits, after] of rest.matchAll(SAID)) add(digits, before, after);
  for (const [, name, digits] of rest.matchAll(BESIDE)) if (isSlug(name)) add(digits, name);
  for (const [, digits, after] of rest.matchAll(BARE)) add(digits, after && isSlug(after) ? after : undefined);
  return { keys: [...keys.values()], addresses, numbers: [...numbers].map(([number, beside]) => ({ number, beside: [...beside] })) };
}

/** Whether a text can name anything at all. */
export const namesNothing = ({ keys, addresses, numbers }: Signs) => !keys.length && !addresses.length && !numbers.length;

/** What a text says without the marks of Slack and Markdown: a link by its label, a list by its lines. */
const plain = (text: string) => text.slice(0, READ_CHARS)
  .replace(/<(?:https?:|mailto:)[^\s|>]{0,999}\|([^>]{0,499})>/gu, '$1').replace(/<((?:https?:|mailto:)[^\s>]{0,999})>/gu, '$1')
  .replace(/<[#@!][^\s|>]{0,99}\|([^>]{0,99})>/gu, '$1').replace(/<[#@!][^\s>]{0,99}>/gu, ' ')
  .replace(/!?\[([^[\]\n]{1,499})\]\([^)\s]{0,999}\)/gu, '$1').replace(/^[ \t]*(?:```|~~~).*$/gmu, '')
  .replace(/^[ \t]*(?:#{1,6}|[-*+>])[ \t]+/gmu, '').replace(/\*\*|__|~~|`/gu, '')
  .replace(/(?<![\p{L}\p{N}*_])([*_])(?=\S)([^*_\n]*\S)\1(?![\p{L}\p{N}*_])/gu, '$2')
  // Signs that nobody sees can hide words or turn the order of the letters around.
  .replace(/[\u00ad\u200b\u200e\u200f\u2060-\u2064\ufeff]/gu, '')
  .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ');

/** How much of a message the log keeps. The whole of it is in Comms. */
const LINE_CHARS = 240;

/** A message in one line. Of a long one it is the part that says `named`, which is why it stands there. */
export function lineOf(text: string, named: string | null = null): string {
  const line = clipLine(plain(text), Infinity);
  const at = named ? line.toLowerCase().indexOf(named.toLowerCase()) : -1;
  if (at < 0 || at + named!.length <= LINE_CHARS) return clipLine(line, LINE_CHARS);
  const before = line.slice(0, at);
  const sentence = Math.max(...['. ', '! ', '? '].map((end) => before.lastIndexOf(end) + 2), 0);
  const start = sentence > 1 && at - sentence < LINE_CHARS / 2 ? sentence : line.lastIndexOf(' ', at - 40) + 1;
  return clipLine(`…${line.slice(start)}`, LINE_CHARS);
}
