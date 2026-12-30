import { api } from './api';
import type { Ending } from './closed-reason';
import type { InboxCard } from './types';

/**
 * What the server says of cards that something was written for and that this page does not have, such as one that closed
 * long ago. It lasts as long as the page: what is kept in the browser would be old once another window knows more.
 */

/** Such a card, or why there is none: Dusk has it no more, it stands in a hidden group, or nobody could say. */
export type Asked = InboxCard | 'gone' | 'hidden' | 'failed';
/** The server takes as many in one question. */
const AT_ONCE = 100;
/** Leave half of Node's usual 16 KiB for headers. A single longer field travels alone. */
const QUERY_BYTES = 8 * 1024 - '/api/cards/closed'.length;

function* groups(ids: readonly string[]) {
  let group: string[] = [];
  let size = 0;
  for (const id of ids) {
    // URLSearchParams writes ASCII. Count the leading ? or & as well as the encoded id field.
    const bytes = 1 + new URLSearchParams({ id }).toString().length;
    if (group.length === AT_ONCE || (group.length > 0 && size + bytes > QUERY_BYTES)) {
      yield group;
      group = [];
      size = 0;
    }
    group.push(id);
    size += bytes;
  }
  if (group.length) yield group;
}

const answers = new Map<string, Asked>();
/** Those that the server gave before something changed that can make them wrong. */
const old = new Set<string>();
interface Question { isOver: boolean }
/** The newest question about each card. The answer to any other comes too late. */
const asked = new Map<string, Question>();
const readers = new Set<() => void>();

export const askedCard = (id: string): Asked | undefined => answers.get(id);
/** Whether the server has said it since `askAnew`. */
export const isAskedAnew = (id: string): boolean => answers.has(id) && !old.has(id);
export function subscribeAskedCards(reader: () => void): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}

const tell = (): void => { for (const reader of [...readers]) reader(); };

function take(ids: readonly string[], question: Question, answerOf: (id: string) => Asked, isNew = true): void {
  question.isOver = true;
  for (const id of ids) {
    if (asked.get(id) !== question) continue;
    answers.set(id, answerOf(id));
    if (isNew) old.delete(id);
    else old.add(id);
  }
  tell();
}

/**
 * Asks once for each of these cards that the page does not have, and with `again` also for those with an answer. What was
 * said of one that the page has again is over.
 */
export function askForCards(ids: Iterable<string>, onPage: ReadonlySet<string>, again = false): void {
  for (const id of onPage) {
    asked.delete(id);
    answers.delete(id);
    old.delete(id);
  }
  const wanted = [...ids].filter((id) => !onPage.has(id) && (!asked.has(id) || (again && asked.get(id)!.isOver)));
  for (const some of groups(wanted)) {
    const question: Question = { isOver: false };
    for (const id of some) asked.set(id, question);
    void api.closedCards(some).then(
      ({ cards, gone }) => {
        const found = new Map<string, Asked>([...gone.map((id) => [id, 'gone'] as const), ...cards.map((card) => [card.id, card] as const)]);
        take(some, question, (id) => found.get(id) ?? 'hidden');
      },
      // What the server said before still counts, but a group that was hidden then may be back.
      () => take(some, question, (id) => {
        const before = answers.get(id);
        return !before || before === 'hidden' ? 'failed' : before;
      }, false)
    );
  }
}

/** Has every card asked for again. Until then what is known of it counts, except where a group is hidden. */
export function askAnew(): void {
  asked.clear();
  for (const id of answers.keys()) old.add(id);
  if (old.size > 0) tell();
}

/** How a card stands for what was written for it: how it closed, that Dusk has it no more, or that it may still wait. */
export type Standing = Exclude<Ending, 'asked_again'> | 'gone' | 'waits';
/** Whether text and files that were never sent are over with it. */
export const endsTyped = (one: Standing): boolean => one === 'at_source' || one === 'in_conversation' || one === 'gone';
/** Whether a message that the person sent and that stopped is over with it too. */
export const endsSent = (one: Standing): boolean => one === 'at_source';

const nobodyKnows = (): Standing => 'waits';
let here: (cardId: string) => Standing = nobodyKnows;
/** By the cards that this window shows, where another one can show the same card as closed already. */
export const standsHere = (cardId: string): Standing => here(cardId);
/** Has the page say it. Returns how to end that. */
export function sayStandsHere(says: (cardId: string) => Standing): () => void {
  here = says;
  return () => { if (here === says) here = nobodyKnows; };
}
