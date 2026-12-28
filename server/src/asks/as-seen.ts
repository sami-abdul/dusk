import { askTextHash, hashDecisionItem } from '@dusk/shared/decisions';
import { movesItem } from '@dusk/shared/moves';
import type { InboxCard, NeedsOperatorItem } from '@dusk/shared/types';
import { matchesCleanedMaskedText, stripMaskedMarkdownLinks } from '../collectors/t3-sign-in-links.js';
import { extractDecisionProgress, isAsSeen, type DecisionRequestPayload, type DecisionSelectionInput, type NamedAnswer } from '../services/decisions.js';
import { hasWords, isAllOf } from './agents-words.js';
import { allItems, asksOf } from './laid.js';
import { withReading } from './on-card.js';
import { asksForSecret } from './reading.js';
import { placeOf, placesOf, plainWords, touches } from './words.js';

/** The agent's words that an item was made of. */
const wordsOf = ({ ask, reading }: NeedsOperatorItem): string => stripMaskedMarkdownLinks(reading?.quote ?? ask);

/** The words of the agent that somebody saw, cut out of its message or of what was kept of it. Null when the agent did not write them. */
function wordsSeen(card: InboxCard, { expectedQuote, expectedAsk }: DecisionSelectionInput): string | null {
  const seen = expectedQuote ?? expectedAsk ?? '';
  if (!hasWords(seen)) return null;
  // The card of a very long message has only its start and its end.
  const kept = [card.body, ...[...card.items, ...allItems(card), ...asksOf(card)].flatMap(({ ask, reading }) => [ask, reading?.quote ?? ask])];
  const same = kept.find((words) => matchesCleanedMaskedText(words, seen));
  if (same !== undefined) return plainWords(stripMaskedMarkdownLinks(same));
  for (const words of kept.map((one) => stripMaskedMarkdownLinks(one))) {
    const place = placeOf(words, seen);
    if (place) return plainWords(words.slice(place.start, place.end));
  }
  return null;
}

/**
 * Answers in the person's own words, and "Not now", for the questions that the card has by now. A plan can have cut the agent's
 * message another way since the person saw it. What is still one question gets its answer there. Everything else goes out with the
 * words of the agent that it is for, and settles each question whose words lie within them. An answer that cannot be placed so
 * stays as it is, and is then refused like every other one to a question that changed.
 */
export function withAnswersAsSeen<Payload extends DecisionRequestPayload & { expectedTextHash?: string }>(card: InboxCard, payload: Payload): Payload & Pick<DecisionRequestPayload, 'named'> {
  const shown = withReading(card).items;
  // A plan can word two questions the same, so the agent's words have to be the same too.
  const hasItsQuote = ({ reading }: NeedsOperatorItem, { expectedQuote }: DecisionSelectionInput) =>
    !reading || expectedQuote === undefined || matchesCleanedMaskedText(reading.quote, expectedQuote);
  const isPlaced = (one: DecisionSelectionInput) => (one.choice !== 'override' && one.choice !== 'hold') ||
    (shown[one.index] && isAsSeen(shown[one.index], one) && hasItsQuote(shown[one.index], one));
  if (payload.decisions.every(isPlaced)) return payload;
  const all = allItems(card);
  const words = all.map(wordsOf);
  const body = stripMaskedMarkdownLinks(card.body);
  const { revisions } = extractDecisionProgress(card);
  const isSameText = payload.expectedAskMessageId !== undefined && (payload.expectedAskMessageId ?? null) === (card.askMessageId ?? null) &&
    payload.expectedTextHash === askTextHash(card);
  const decisions = payload.decisions.filter(isPlaced);
  const named: NamedAnswer[] = [];
  let markDone = payload.markDone;

  for (const one of payload.decisions.filter((each) => !isPlaced(each))) {
    const seen = wordsSeen(card, one);
    const answer = (index: number): DecisionSelectionInput => ({
      index, choice: one.choice, ...(one.overrideText !== undefined && { overrideText: one.overrideText }), ...(one.until !== undefined && { until: one.until }),
      expectedItemHash: hashDecisionItem(all[index]), expectedPriorAnsweredAt: revisions[index] === undefined ? null : one.expectedPriorAnsweredAt,
    });
    const isFree = (index: number) => !decisions.some((other) => other.index === index);
    const isSameQuestion = (index: number) => isAllOf(seen!, words[index], words.filter((other) => other !== words[index]));
    const same = seen === null ? [] : [...all.keys()].filter(isSameQuestion);
    const home = same.includes(one.index) || same.length > 1 ? one.index : same[0];
    // An older page says nothing of the text, but the question itself is there in the words of the agent.
    const isKnown = isSameText || (all[one.index] !== undefined && isAsSeen({ ...all[one.index], mark: undefined }, { ...one, expectedItemHash: undefined }));
    if (seen === null || !isKnown || asksForSecret(seen) || (same.length > 0 && (!same.includes(home) || !isFree(home)))) {
      decisions.push(one);
      continue;
    }
    // Several can have the very same words. A plan tells them apart by `nth` when they are different questions.
    if (same.length > 0 && (same.length === 1 || !isSameText || same.some((index) => all[index].reading?.nth))) {
      decisions.push(answer(home));
      continue;
    }
    const places = placesOf(body, seen);
    /** Whether all of these words of the agent were before the person. The same ones elsewhere in the message can be another question. */
    const isWithin = (part: string) => {
      const its = placesOf(body, part);
      return placeOf(seen, part) !== null && (!places.length || its.every((at) => places.some(({ start, end }) => start <= at.start && at.end <= end)));
    };
    const settles = [...all.keys()].filter((index) => isWithin(words[index]));
    const partly = [...all.keys()].filter((index) => !settles.includes(index) &&
      (placeOf(words[index], seen) !== null || placesOf(body, words[index]).some((at) => places.some((place) => touches(at, place)))));
    const about = [...settles, ...partly];
    if (!isSameText || about.some((index) => asksForSecret(words[index]))) {
      decisions.push(one);
      continue;
    }
    // A card without questions asks what its message says. Words that move it to another day do not answer it.
    if (!all.length && (one.choice === 'hold' || movesItem(one.overrideText ?? '') || !isWithin(asksOf(card)[0].ask))) markDone = false;
    const numbers = new Set([...about.map((index) => (all[index].reading ? all[index].reading.number : all[index].itemNumber)),
      ...card.items.filter(({ ask }) => placeOf(ask, seen)).map(({ itemNumber }) => itemNumber)].filter((number) => typeof number === 'number'));
    const free = settles.filter(isFree);
    named.push({
      index: Math.min(...(about.length ? about : [one.index])), choice: one.choice, overrideText: one.overrideText, until: one.until, settles: free,
      touches: partly, asked: {
        ask: seen, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
        reading: {
          kind: 'ask', number: numbers.size === 1 ? [...numbers][0] : null, sharesNumber: true, oneOfSeveral: true, about: '', quote: seen, open: true,
          answers: [], default: null, brings: [], missing: null, priority: 'normal',
        },
      },
    });
    decisions.push(...free.map(answer));
  }
  return { ...payload, decisions, ...(named.length > 0 && { named }), ...(markDone !== undefined && { markDone }) };
}
