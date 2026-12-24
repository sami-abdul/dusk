/** Why a card closed, by the note the server keeps of it, in a person's words. */
const REASONS: Record<string, string> = {
  answered_in_dusk: 'answered here',
  answered_in_t3: 'answered in T3',
  superseded_in_t3: 'the agent went on',
  behind_another_ask: 'the thread waits for something else first',
  t3_request_completed: 'no longer asked in T3',
  run_recovered: 'a later run went through',
  recovered_automatically: 'the cause is gone',
  archived_or_deleted: 'its thread left the list in T3',
  settled_in_t3: 'its thread left the list in T3',
  machine_removed: 'its machine was taken out of Connections',
  suppressed_by_rule: 'one of your rules hides it',
};
/** Notes of a button a person pressed, which "Done" or "Hidden" says already. */
const OWN_DOING = ['marked_done_in_inbox', 'batch_done_in_inbox', 'hidden_by_operator', 'batch_hidden_in_inbox'];

/** What to say after "Done" or "Hidden", or null when there is nothing to add. What a person answered stays as they wrote it. */
export function closedReason(note: string | null): string | null {
  if (!note || OWN_DOING.includes(note)) return null;
  return REASONS[note] ?? (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(note) ? note.replaceAll('_', ' ') : note);
}
