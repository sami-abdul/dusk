/** What stands in the place of the middle of a very long message. */
const GAP = '\n...[truncated]...\n';

/** A message as the cards and the conversations hold it: one of more than 24,000 characters keeps its start and its end. */
export function asCollectedText(text: string): string {
  // One character is one or two units of a string.
  if (text.length <= 24_000 || (text.length <= 48_000 && Array.from(text).length <= 24_000)) return text;
  return Array.from(text.slice(0, 20_000)).slice(0, 10_000).join('') + GAP + Array.from(text.slice(-27_000)).slice(-13_500).join('');
}

/** Whether `text` is all of the message that a card shows as `shown`, with the same start and the same end. */
export function isWholeOf(text: string, shown: string): boolean {
  const [whole, parts] = [text.trim(), shown.trim().split(GAP)];
  // The message can hold the words of the gap itself, so any of them can be the one that was put there.
  return whole === shown.trim() || parts.some((_, i) => i > 0
    && whole.startsWith(parts.slice(0, i).join(GAP)) && whole.endsWith(parts.slice(i).join(GAP)));
}
