import type { InboxCard } from './types';

/** Why a card closed, by the note the server keeps of it, in a person's words. */
const REASONS: Record<string, string> = {
  answered_in_dusk: 'answered here',
  answered_in_t3: 'answered in T3',
  superseded_in_t3: 'the agent went on',
  behind_another_ask: 'the thread waits for something else first',
  saved_in_t3: 'saved in T3',
  declined_in_t3: 'declined in T3',
  connected_in_t3: 'connected in T3',
  not_connected_in_t3: 'T3 could not connect the machine',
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
  machine_removed: 'its machine was taken out of Connections',
  suppressed_by_rule: 'one of your rules hides it',
  superseded_duplicate: 'another card has the same',
  capped_by_per_thread_limit: 'newer cards of its thread took its place',
};
/** Ends that nobody here or in T3 brought about with an answer, so "Done" would be untrue. */
const BY_ITSELF = /^(?:t3_request_|not_connected_in_t3$|superseded_in_t3$|behind_another_ask$|run_recovered$|archived_or_deleted$|settled_in_t3$|machine_removed$|superseded_duplicate$|capped_by_per_thread_limit$)/;

/** What a closed card says it is: "Done" for what a person did or answered, "Closed" for what ended without them. */
export const doneLabel = (note: string | null): 'Done' | 'Closed' => (note && BY_ITSELF.test(note) ? 'Closed' : 'Done');

/** Notes of a button a person pressed, which "Done" or "Hidden" says already. */
const OWN_DOING = ['marked_done_in_inbox', 'batch_done_in_inbox', 'hidden_by_operator', 'batch_hidden_in_inbox'];

/** Whether what an alert was about is over, so that nothing is left to press on it. */
export const isOver = ({ resolutionNote }: Pick<InboxCard, 'resolutionNote'>) =>
  ['recovered_automatically', 'machine_connected', 'no_longer_linked', 'machine_removed'].includes(resolutionNote ?? '');

/** What to say after "Done" or "Hidden", or null when there is nothing to add. What a person answered stays as they wrote it. */
export function closedReason(note: string | null): string | null {
  if (!note || OWN_DOING.includes(note)) return null;
  return REASONS[note] ?? (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(note) ? note.replaceAll('_', ' ') : note);
}
