import { expect, it } from 'vitest';
import { closedReason, doneLabel, endedHere, howClosed } from '@/lib/closed-reason';

it('says of a card that a later message of the agent settled what the agent wrote, and that nobody did it here', () => {
  const note = 'agent_wrote: The **branch** is merged.';
  expect([doneLabel(note), closedReason(note), endedHere({ resolutionNote: note })]).toEqual([
    'Closed', 'the agent wrote “The branch is merged.”', false,
  ]);
  expect(howClosed({ status: 'done', resolutionNote: note })).toBe('The agent wrote “The branch is merged.”');
});

it('says so of one that never asked for anything', () => {
  expect([doneLabel('no_operator_action_needed'), closedReason('no_operator_action_needed')]).toEqual(['Closed', 'it needed nothing from you']);
});

it.each(['answered', 'saved', 'declined', 'allowed', 'allowed_for_session'])('tells what a person %s here from what happened in T3', (what) => {
  expect([`${what}_in_dusk`, `${what}_in_t3`].map((resolutionNote) => endedHere({ resolutionNote }))).toEqual([true, false]);
});

it('leaves what the person answered in their words', () => {
  expect([doneLabel('Take the green one.'), closedReason('Take the green one.'), endedHere({ resolutionNote: 'Take the green one.' })]).toEqual([
    'Done', 'Take the green one.', true,
  ]);
});
