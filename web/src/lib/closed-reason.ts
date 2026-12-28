import { plainWords } from '@dusk/shared/markdown';
import { capital } from '@/lib/comms-words';
import type { InboxCard } from '@/lib/types';

/** Why a card closed, by the note the server keeps of it, in a person's words. */
const REASONS: Record<string, string> = {
  answered_in_dusk: 'answered here',
  answered_in_t3: 'answered in T3',
  superseded_in_t3: 'the agent went on',
  behind_another_ask: 'the thread waits for something else first',
  saved_in_dusk: 'answered here, saved in T3',
  declined_in_dusk: 'declined here',
  saved_in_t3: 'saved in T3',
  declined_in_t3: 'declined in T3',
  connected_in_t3: 'connected in T3',
  not_connected_in_t3: 'T3 could not connect the machine',
  allowed_in_dusk: 'allowed here',
  allowed_in_t3: 'allowed in T3',
  allowed_for_session_in_dusk: 'allowed here for the session',
  allowed_for_session_in_t3: 'allowed in T3 for the session',
  cancelled_in_t3: 'cancelled in T3',
  t3_request_withdrawn: 'T3 stopped asking before it got an answer',
  t3_request_completed: 'no longer asked in T3',
  t3_request_cancelled: 'the agent was stopped before it got an answer',
  t3_request_canceled: 'the agent was stopped before it got an answer',
  t3_request_interrupted: 'the agent was stopped before it got an answer',
  t3_request_expired: "the agent's session ended before it got an answer",
  t3_request_failed: "the agent's session ended before it got an answer",
  t3_request_archived: 'its thread left the list in T3',
  t3_request_removed: 'no longer asked in T3',
  run_recovered: 'a later run went through',
  recovered_automatically: 'the cause is gone',
  machine_connected: 'it is connected now',
  no_longer_linked: 'T3 no longer links to it',
  archived_or_deleted: 'its thread left the list in T3',
  settled_in_t3: 'its thread left the list in T3',
  machine_removed: 'its machine was taken out of Machines',
  suppressed_by_rule: 'one of your rules hides it',
  operator_confirmed: 'you said that it is done',
  confirmed_sent_in_comms: 'you said that it was sent',
  comms_closed: 'closed in Comms',
  draft_archived_in_comms: 'archived in Comms',
  all_decisions_answered: 'every decision on it is answered',
  non_user_thread_filtered: 'an agent started its thread, not you',
  no_operator_action_needed: 'it needed nothing from you',
  asked_again_later: 'the agent asked again, on a newer card',
  pr_merged: 'its pull request was merged',
  pr_closed: 'its pull request was closed',
  cleared_at_source: 'settled where it came from',
  all_due_items_cleared: 'nothing on it is due any more',
  superseded_duplicate: 'another card has the same',
};
/** Ends that nobody here or in T3 brought about with an answer, so "Done" would be untrue. */
const BY_ITSELF = /^(?:agent_wrote: |t3_request_|not_connected_in_t3$|superseded_in_t3$|behind_another_ask$|run_recovered$|archived_or_deleted$|settled_in_t3$|machine_removed$|superseded_duplicate$|non_user_thread_filtered$|no_operator_action_needed$|asked_again_later$)/;

/** Whether T3 is done with what it asked for on a card, by the note that closed it. It takes no other answer then. */
export const isOverInT3 = (note: string | null) =>
  /^(?:t3_request_|(?:answered|saved|declined|connected|not_connected|allowed|allowed_for_session|cancelled)_in_)/.test(note ?? '');

/** What a closed card says it is: "Done" for what a person did or answered, "Closed" for what ended without them. */
export const doneLabel = (note: string | null): 'Done' | 'Closed' => (note && BY_ITSELF.test(note) ? 'Closed' : 'Done');

/** Begins the note of a card that a later message of the agent settled. Its words follow. */
const BY_AGENT = 'agent_wrote: ';
/** Notes of a button a person pressed, which "Done" or "Hidden" says already. */
const OWN_DOING = ['marked_done_in_inbox', 'batch_done_in_inbox', 'hidden_by_operator', 'batch_hidden_in_inbox'];
/** Whether a person put this card away in the Inbox, in whichever window, so Undo there may still bring it back. */
export const putAwayByPerson = ({ resolutionNote }: Pick<InboxCard, 'resolutionNote'>): boolean =>
  Boolean(resolutionNote && OWN_DOING.includes(resolutionNote));
/** Ends at the place that a card was about. Nobody can do anything any more with words for it. */
const AT_SOURCE = [
  'cleared_at_source', 'pr_merged', 'pr_closed', 'all_due_items_cleared', 'run_recovered', 'recovered_automatically', 'machine_connected',
  'no_longer_linked', 'machine_removed', 'comms_closed', 'confirmed_sent_in_comms', 'draft_archived_in_comms',
];
/** How a closed card ended: over where it came from, settled in its conversation, or put away by the person or a rule. */
export type Ending = 'at_source' | 'in_conversation' | 'put_away';
/** The ends after which what was only typed for a card is over. */
export type Over = Exclude<Ending, 'put_away'>;
/** How a card stood, as it is kept with what was written for it: over, or not any more, and the time of the card that said so. */
export interface End { as: Over | null; at: string }

/** What is kept once a card is seen again. A window that still has an older state of the card changes nothing. */
export function endSeen(kept: End | undefined, over: Over | null, { status, updatedAt: at = '' }: Pick<InboxCard, 'status' | 'updatedAt'>): End | undefined {
  if (kept && kept.at > at) return kept;
  if (status !== 'done' && status !== 'hidden') return kept?.as ? { as: null, at } : kept;
  return kept?.as === over && kept.at === at ? kept : { as: over, at };
}
/** A reason that nobody knows here counts as settled in the conversation, so a message that stopped is not lost with it. */
export function endingOf({ status, resolutionNote: note }: Pick<InboxCard, 'status' | 'resolutionNote'>): Ending {
  // A page from an earlier version pressed Done without a note.
  if (status === 'hidden' || !note || [...OWN_DOING, 'manual_done', 'suppressed_by_rule'].includes(note)) return 'put_away';
  return AT_SOURCE.includes(note) ? 'at_source' : 'in_conversation';
}
/** A note of the server's own. Any other is what the person answered. */
const isCode = (note: string) => /^[a-z0-9]+(_[a-z0-9]+)+$/.test(note);
/** Codes for what else a person does in the app, besides an answer to T3, whose code ends in `_in_dusk`. */
const DONE_HERE = [
  ...OWN_DOING, 'all_decisions_answered', 'operator_confirmed', 'confirmed_sent_in_comms', 'draft_archived_in_comms', 'comms_closed',
];
/** Whether a person dealt with a card in the app, in whichever window. Every other end came by itself, or from T3. */
export const endedHere = ({ resolutionNote: note }: Pick<InboxCard, 'resolutionNote'>): boolean =>
  Boolean(note) && !note!.startsWith(BY_AGENT) && (DONE_HERE.includes(note!) || note!.endsWith('_in_dusk') || !isCode(note!));

/** Whether what an alert was about is over, so that nothing is left to press on it. */
export const isOver = ({ resolutionNote }: Pick<InboxCard, 'resolutionNote'>) =>
  ['recovered_automatically', 'machine_connected', 'no_longer_linked', 'machine_removed'].includes(resolutionNote ?? '');

/** What to say after "Done" or "Hidden", or null when there is nothing to add. What a person answered stays in their words. */
export function closedReason(note: string | null): string | null {
  if (!note || OWN_DOING.includes(note)) return null;
  if (note.startsWith(BY_AGENT)) return `the agent wrote “${plainWords(note.slice(BY_AGENT.length))}”`;
  // An answer can be any word, also one that every object has, such as "constructor".
  const said = Object.hasOwn(REASONS, note) ? REASONS[note] : (note.startsWith('t3_request_') ? REASONS.t3_request_completed : undefined);
  return said ?? (isCode(note) ? note.replaceAll('_', ' ') : plainWords(note));
}

/** What a person wrote, without what the app sends the agent around it: the lane before it, and the paths of the files after it. */
const ownWords = (note: string) => note.replace(/^(?:min|max) lane\n\n/, '').replace(/(?:^|\n\n)Attached files:\n[\s\S]*$/, '');

/** How a card came to be in Closed, in a few words for its row. Null after a plain Done, as most of them are. */
export function howClosed({ status, resolutionNote: note }: Pick<InboxCard, 'status' | 'resolutionNote'>): string | null {
  if (status === 'hidden') return note === 'suppressed_by_rule' ? 'Hidden by a rule' : 'Hidden';
  const reason = closedReason(note);
  if (!note || !reason) return null;
  if (isCode(note) || note.startsWith('default: ') || note.startsWith(BY_AGENT)) return capital(reason);
  // The app's own words, after a person slid to say that they sent a draft.
  if (note === 'Confirmed sent.') return capital(REASONS.confirmed_sent_in_comms);
  const words = plainWords(ownWords(note));
  return words ? `“${words}”` : capital(REASONS.answered_in_dusk);
}

/** When a card was closed. One that a rule hid as it came in has no such time, and any change of a rule writes to it again. */
export const closedAt = (card: Pick<InboxCard, 'status' | 'resolvedAt' | 'updatedAt' | 'askCreatedAt'>): string =>
  card.resolvedAt ?? (card.status === 'hidden' ? card.askCreatedAt : card.updatedAt);

/** The order of Closed: the card that was closed last is first. */
export const byClosing = (a: InboxCard, b: InboxCard) => closedAt(b).localeCompare(closedAt(a));

/** The order of Later: the card that comes back first is first, and one without a time is last. */
export const byReturn = (a: InboxCard, b: InboxCard) => (a.snoozedUntil ?? '9').localeCompare(b.snoozedUntil ?? '9');
