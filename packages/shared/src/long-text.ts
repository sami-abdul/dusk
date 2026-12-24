/** What stands in the place of the middle of a very long message. */
export const TEXT_GAP = '\n...[truncated]...\n';
/** What a very long closed card ends with in the lists. */
export const LIST_CUT = '\n...[truncated in archive view]';

/** A message as the cards and the conversations hold it: one of more than 24,000 characters keeps its start and its end. */
export function asCollectedText(text: string): string {
  // One character is one or two units of a string.
  if (text.length <= 24_000 || (text.length <= 48_000 && Array.from(text).length <= 24_000)) return text;
  return Array.from(text.slice(0, 20_000)).slice(0, 10_000).join('') + TEXT_GAP + Array.from(text.slice(-27_000)).slice(-13_500).join('');
}

/** The longest text that one message brings to a page. Of a longer one it has the start and the end, where the question is. */
const WHOLE_TEXT = 500_000;
export const asWholeText = (text: string): string =>
  (text.length > WHOLE_TEXT ? text.slice(0, WHOLE_TEXT / 2) + TEXT_GAP + text.slice(-WHOLE_TEXT / 2) : text);
