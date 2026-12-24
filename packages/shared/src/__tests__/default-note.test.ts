import { describe, expect, it } from 'vitest';
import { proposedDefaultAction, readDefaultNote } from '../index.js';

describe('what a default says when it proposes no action', () => {
  it.each([
    ['wait, because a sent message cannot be taken back', 'a sent message cannot be taken back'],
    ['wait, because the old prices stay in search results for days.', 'the old prices stay in search results for days'],
    ['wait, nothing is imported until you choose.', 'nothing is imported until you choose'],
    ['Wait. The domain cannot be returned.', 'The domain cannot be returned'],
    ['none, because the deletion cannot be undone', 'the deletion cannot be undone'],
    ['None (nothing is published until you say so).', 'nothing is published until you say so'],
    ['wait because the bank needs two people', 'the bank needs two people'],
    ['none - I cannot do this without you', 'I cannot do this without you'],
    ['I will wait for your answer, as the refund goes out at once', 'the refund goes out at once'],
    ['Hold the release until you confirm; the old version stays live.', 'the old version stays live'],
    ['Do not proceed: the key is missing', 'the key is missing'],
    ['wait, because I use the small plan at 18:00 anyway', 'I use the small plan at 18:00 anyway'],
    ['wait, 412 files would be gone', '412 files would be gone'],
    ["wait, we don't have the key", "we don't have the key"],
    ['hold, because main is red', 'main is red'],
    ['Hold because the key is missing.', 'the key is missing'],
    ['I will pause (because the quota is used up).', 'the quota is used up'],
    ['stop, as the refund goes out at once', 'the refund goes out at once'],
    ['Hold, as a merge to main deploys at once', 'a merge to main deploys at once'],
    ['wait, as agreed', 'as agreed'],
  ])('keeps the reason in "%s"', (line, reason) => {
    expect(readDefaultNote(line)).toEqual({ waits: true, text: reason });
  });

  it.each([
    'wait', 'Wait.', 'none', 'None.', 'N/A', 'hold it', 'Hold off for now', 'do nothing', 'tbd',
    'Wait for your answer.', 'wait until you decide', 'Do nothing until you confirm.', 'leave it open', '', '   ', null, undefined,
  ])('has nothing to add for "%s"', (line) => {
    expect(readDefaultNote(line)).toBeNull();
  });

  it.each([
    'Wait until 18:00, then use the small plan',
    'wait until Friday',
    'Wait. Then I use the small plan.',
    'wait for the next window',
    'use the recommended option above',
    'make no changes',
    'wait until you answer; if nothing by 18:00, use the small plan',
    'wait. At 22:00 PKT I use the small plan.',
    'none, I decide at 22:05 PKT',
    "hold for now, we'll go on at 22:05 PKT",
    'wait, as soon as CI is green I merge',
  ])('keeps the agent\'s own words when they are more than waiting: "%s"', (line) => {
    expect(readDefaultNote(line)).toEqual({ waits: false, text: line });
  });

  it.each([
    'yes', 'use the small plan at 22:05', 'nothing but the header changes', 'Stop the old server and start the new one',
    'hold, and ship the old build instead', 'pause, then restart the worker', 'hold as a draft',
    'Stop, as agreed, the nightly job', 'Hold, as a draft, the release notes', 'Hold: as soon as CI is green, I merge and deploy',
  ])('leaves the proposal "%s" alone', (line) => {
    expect(proposedDefaultAction(line)).toBe(line);
    expect(readDefaultNote(line)).toBeNull();
  });
});
