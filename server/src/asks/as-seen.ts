import { askTextHash, hashDecisionItem, itemPrefix } from '@dusk/shared/decisions';
import { movesItem } from '@dusk/shared/moves';
import type { InboxCard, NeedsOperatorItem } from '@dusk/shared/types';
import { matchesCleanedMaskedText, stripMaskedMarkdownLinks } from '../collectors/t3-sign-in-links.js';
import { extractDecisionProgress, isAsSeen, type DecisionRequestPayload, type DecisionSelectionInput, type NamedAnswer } from '../services/decisions.js';
import { hasWords, isAllOf } from './agents-words.js';
import { allItems, asksOf, laidOn } from './laid.js';
import { withReading } from './on-card.js';
import { agentsWordsOf, numbersIn, standingIn } from './places.js';
import { asksForSecret } from './reading.js';
import { placeOf, placesOf, plainWords, touches, type Span } from './words.js';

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
 * words of the agent that it is for, and settles each question whose words lie within them. Where the message holds these words more
 * than once, the page has to say at which place the person saw them. An answer that cannot be placed so for certain is refused
 * like every other one to a question that changed.
 */
export function withAnswersAsSeen<Payload extends DecisionRequestPayload & { expectedTextHash?: string }>(card: InboxCard, payload: Payload): Payload & Pick<DecisionRequestPayload, 'named' | 'onlyThisText' | 'seenAt'> {
  const shown = withReading(card).items;
  // A plan can word two questions the same, so the agent's words and their place have to be the same too.
  // Where nobody can say the place, the question is the one of the page in the very reading that this showed. In another one it is
  // when it has the same wording, number and order, and as many questions have its words as before.
  const isItsQuote = ({ reading }: NeedsOperatorItem, { expectedQuote, expectedPlace, expectedApart, reading: seenIn }: DecisionSelectionInput) =>
    !reading || expectedQuote === undefined ||
    (matchesCleanedMaskedText(reading.quote, expectedQuote) && reading.place === expectedPlace && (expectedPlace !== 0 || seenIn === laidOn(card)?.id || (expectedApart !== undefined && reading.apart === expectedApart)));
  // A word of the agent that was pressed is a button. It is for the question as it stood there, and never goes to another one.
  const isPlaced = (one: DecisionSelectionInput) => one.quoted || (one.choice !== 'override' && one.choice !== 'hold') ||
    (shown[one.index] && isAsSeen(shown[one.index], one) && isItsQuote(shown[one.index], one));
  if (payload.decisions.every(isPlaced)) return payload;
  const all = allItems(card);
  const words = all.map(agentsWordsOf);
  const body = stripMaskedMarkdownLinks(card.body);
  const standing = standingIn(body, all);
  const numberOf = numbersIn(body);
  const { revisions } = extractDecisionProgress(card);
  const isSameText = payload.expectedAskMessageId !== undefined && (payload.expectedAskMessageId ?? null) === (card.askMessageId ?? null) &&
    payload.expectedTextHash === askTextHash(card);
  /** What no plan had read when the person saw it had the label of the rules. */
  const labelOf = ({ expectedLabel, expectedQuote, index }: DecisionSelectionInput) =>
    expectedLabel ?? (expectedQuote === undefined && card.items[index] ? itemPrefix(card.items[index], index, card.items.length > 1) : undefined);
  const decisions = payload.decisions.filter(isPlaced).map((one) => ({ ...one, expectedLabel: labelOf(one) }));
  const seenAt: Record<number, number> = {};
  const named: NamedAnswer[] = [];
  let { markDone, onlyThisText } = payload;

  // The question at its place in the list can have the same wording, and no item has this hash.
  const refused = (one: DecisionSelectionInput) => ({ ...one, expectedLabel: undefined, expectedItemHash: '' });

  for (const one of payload.decisions.filter((each) => !isPlaced(each))) {
    const seen = wordsSeen(card, one);
    const answer = (index: number) => ({
      index, expectedLabel: labelOf(one), choice: one.choice, ...(one.overrideText !== undefined && { overrideText: one.overrideText }), ...(one.until !== undefined && { until: one.until }),
      expectedItemHash: hashDecisionItem(all[index]), expectedPriorAnsweredAt: revisions[index] === undefined ? null : one.expectedPriorAnsweredAt,
    });
    const isFree = (index: number) => !decisions.some((other) => other.index === index);
    // What no plan had read when the person saw it is in the words of the rules, and these keep their order while the ask is the same.
    const isUnread = one.expectedQuote === undefined && one.index < card.items.length && isAsSeen({ ...all[one.index], mark: undefined }, { ...one, expectedItemHash: undefined });
    if (seen === null || asksForSecret(seen)) {
      decisions.push(refused(one));
      continue;
    }
    if (isUnread && isAllOf(seen, words[one.index], words.slice(card.items.length)) && isFree(one.index)) {
      decisions.push(answer(one.index));
      continue;
    }
    const spots = placesOf(body, seen);
    const at: Span | undefined = !isSameText ? undefined : isUnread ? standingIn(body, card.items)[one.index].own
      : one.expectedPlace === undefined ? (spots.length === 1 ? spots[0] : undefined) : spots[one.expectedPlace - 1];
    if (!at) {
      decisions.push(refused(one));
      continue;
    }
    const isIn = ({ start, end }: Span) => at.start <= start && end <= at.end;
    /** Whether all of these words of the agent were before the person. The same ones elsewhere in the message are another question. */
    const settles = [...all.keys()].filter((index) => {
      const { own, spots: its } = standing[index];
      return own ? isIn(own) : its.length > 0 && its.every(isIn);
    });
    const partly = [...all.keys()].filter((index) => {
      const { own, spots: its } = standing[index];
      return !settles.includes(index) && (own ? [own] : its).some((spot) => touches(spot, at));
    });
    const about = [...settles, ...partly];
    const same = settles.filter((index) => isAllOf(seen, words[index], about.map((other) => words[other]).filter((other) => other !== words[index])));
    if (about.some((index) => asksForSecret(words[index])) || (same.length === 1 && !isFree(same[0]))) {
      decisions.push(refused(one));
      continue;
    }
    onlyThisText = true;
    if (same.length === 1) {
      decisions.push(answer(same[0]));
      seenAt[same[0]] = one.index;
      continue;
    }
    // A card without questions asks what its message says. Words that move it to another day do not answer it.
    if (!all.length && (one.choice === 'hold' || movesItem(one.overrideText ?? '') || placeOf(seen, asksOf(card)[0].ask) === null)) markDone = false;
    const number = numberOf(at);
    const numbers = new Set([...about.map((index) => (all[index].reading ? all[index].reading.number : all[index].itemNumber)),
      ...card.items.filter(({ ask }) => placeOf(ask, seen)).map(({ itemNumber }) => itemNumber)].filter((other) => typeof other === 'number'));
    // The same words under one number are told apart by their order in the message.
    const alike = spots.filter((spot) => numberOf(spot) === number);
    const free = settles.filter(isFree);
    named.push({
      index: Math.min(...(about.length ? about : [one.index])), seenAt: one.index, expectedLabel: labelOf(one), choice: one.choice, overrideText: one.overrideText, until: one.until, settles: free,
      touches: partly, asked: {
        ask: seen, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null,
        reading: {
          kind: 'ask', number: spots.length > 1 ? number : numbers.size === 1 ? [...numbers][0] : null, sharesNumber: true, oneOfSeveral: true, about: '', quote: seen, open: true,
          ...(alike.length > 1 && { nth: alike.findIndex(isIn) + 1 }), answers: [], default: null, brings: [], missing: null, priority: 'normal',
        },
      },
    });
    decisions.push(...free.map(answer));
  }
  return { ...payload, decisions, seenAt, ...(named.length > 0 && { named }), ...(markDone !== undefined && { markDone }), ...(onlyThisText && { onlyThisText }) };
}
