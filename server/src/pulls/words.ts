import { clipLine } from '@dusk/shared/comms-people';

/** Characters that nobody sees, among them those that turn the order of a line around. */
const UNSEEN = /[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/gu;

/** Somebody else's words on one line, without the marks of Markdown, cut at a length. Null when nothing is left. */
export const lineOf = (text: string | null | undefined, max = 200): string | null =>
  clipLine((text ?? '').slice(0, max * 8).replace(UNSEEN, ' ').replace(/`+|\*\*(?=\S)|(?<=\S)\*\*/g, ''), max) || null;

/** An address that may open from here: http or https, and nothing else. */
export function webUrl(url: unknown): string | null {
  return typeof url === 'string' && url.length <= 2_000 && /^https?:\/\/[^\s/]/i.test(url) && !/\s/.test(url) ? url : null;
}

/** A moment, always written in the same way, so that two of them compare as text. Null for what is none. */
export function momentOf(at: unknown): string | null {
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}
